'use strict';

const vm = require('node:vm');
const dir='BP/scripts/bta/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n';
const key=n=>'script.i18n.str_'+n;
const manifest=(type,n,v=0)=>JSON.stringify({format_version:2,
    header:{name:'Menus',description:type,version:[2,7,v],uuid:'ae3a4083-7212-4869-95cf-03fc51057dc'+n},
    modules:[{type}]});
const english={yes:'Yes',back:'Back',exit:'Exit',error:'Something went wrong.',player:'Player',amount:'Amount'};
const spanish={back:'Atrás',exit:'Salir',error:'Algo salió mal.',player:'Jugador',amount:'Cantidad'};
const from=new Map([[310,'§3Idioma / Language'],[311,'§4OFF'],[1237,'BTA HUD']]);
const saved=new Map([[310,'§3语言'],[311,'§4关闭'],[1237,'BTA HUD']]);
for(const [side,n]of [[english,312],[spanish,1238]]) {
    const labels=['确认','后退','离开','出错了','人物','数量'].slice(n===312?0:1);
    Object.values(side).forEach((s,i)=>{from.set(n+i,s);saved.set(n+i,labels[i]);});
}
// Preserve the continuous sequence across the ball and BTA dictionaries.
const mid={};
for (const n of [456,612,768,924,1080,1210]) {
    mid['a'+n]='§aGuide '+n;
    from.set(n,mid['a'+n]);
    saved.set(n,'§a指南 '+n);
}
const mismatch='Everyone can place a bet.';
const rules='Bonus = 2. '+mismatch;
const details='script.lang.str_824='+rules+'\nscript.lang.str_825=Three x1, two x2, one x3.\\n'+rules+'\n';
const lang=map=>mark+[...map].sort(([a],[b])=>a-b).map(([n,s])=>key(n)+'='+s+'\n').join('');
const dictionary=`const EN = ${JSON.stringify({...english,...mid,hud:'BTA HUD'})}, ES = ${JSON.stringify(spanish)};
export const STRINGS = { en: EN, es: ES };
export function getLang(p) { return p.lang === 'es' ? 'es' : 'en'; }
export function t(p,key) { return STRINGS[getLang(p)][key]; }`;
const imports=`import { ActionFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
`;
const menu=(name,id)=>`export async function ${name}(p) {
    const f = new ActionFormData().title('Menu');
    f.button('Apply').button(t(p, "back"), "textures/sando_ui/exit");
    const ${id} = (await f.show(p)).selection === 1 ? "back" : "other";
    if (${id} === "back") return;
    apply(p);
}`;
const bank=imports+menu('walletMenu','o')+`
export async function deliveriesMenu(p) {
    const r = await new ActionFormData().button('Claim').button(t(p, "back")).show(p);
    if (!r || r.canceled || r.selection !== 0) return;
    apply(p);
}`;
const jobs=imports+menu('jobsMenu','a');
const shops=imports+`import { HOOKS } from "./core.js";
HOOKS.waiterMenu = async (p) => {
    const menu=['Drink'];
    const r=await new ActionFormData().button(menu[0]).button(t(p, "exit"), "textures/sando_ui/exit").show(p);
    if (!r || r.selection >= menu.length) return;
    apply(p);
};`;
module.exports=async (NS,MemFS,check)=>{
    async function convert(map,opt={}) {
        const files=[
            ['BP/manifest.json',manifest('data',1,opt.version)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/ball/i18n.js','export const pref={language:"§3Idioma / Language",off:"§4OFF"};'],
            [dir+'bank.js',opt.bank||bank],[dir+'jobs.js',jobs],[dir+'shops.js',opt.shops||shops],
            [dir+'i18n.js',opt.dict||dictionary],
            [rp+'zh_CN.lang',opt.raw||lang(map)+(opt.rules===false?'':details)]
        ];
        if(opt.en)files.push([rp+'en_US.lang',lang(opt.en)]);
        if(opt.other)files.push([rp+'fr_FR.lang',lang(opt.other)]);
        const fs=new MemFS(files);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opt.flags});
        const script=n=>fs.files.get(dir+n+'.js');
        const text=fs.files.get(rp+'zh_CN.lang'),enFile=fs.files.get(rp+'en_US.lang');
        const regs=new Map([...script('i18n').matchAll(/\["([^"]*)","(script\.i18n\.str_\d+)"\]/g)].map(m=>[m[1],m[2]]));
        return {script,text,regs,en:NS.parseLang(enFile),zh:NS.parseLang(text)};
    }
    async function play(r,origin,locale,which=1) {
        const moves=[],labels=[];
        const box=vm.createContext({
            HOOKS:{},apply:()=>moves.push(1),
            ActionFormData:class {
                constructor(){this.labels=[];}
                title(){return this;}
                button(text){this.labels.push(text);return this;}
                show(){labels.push(this.labels.at(-1));return {selection:which};}
            }
        });
        for(const [name,ids] of [['i18n',['t','getLang']],['bank',['walletMenu','deliveriesMenu']],['jobs',['jobsMenu']],['shops',[]]]) {
            const code=r.script(name);
            const ast=acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
            const body=ast.body.map(n=>{
                if(n.type==='ImportDeclaration')return n.specifiers.filter(s=>s.imported?.name==='getLang')
                    .map(s=>'const '+s.local.name+'=getLang;').join('');
                return code.slice(n.declaration?.start??n.start,n.end);
            }).join('\n');
            vm.runInContext('{\n'+body+'\n'+ids.map(k=>'globalThis.'+k+'='+k+';').join('')+'\n}',box,{timeout:1000});
        }
        const p={lang:origin,clientSystemInfo:{locale}};
        for(const f of [box.walletMenu,box.deliveriesMenu,box.jobsMenu,box.HOOKS.waiterMenu])await f(p);
        const tbl=locale==='en_US'?r.en:r.zh;
        const draw=v=>typeof v==='string'?v:v.rawtext?v.rawtext.map(draw).join(''):v.text??tbl.get(v.translate);
        return {labels:labels.map(draw),moves:moves.length};
    }
    const own=(r,i,v)=>r.regs.get(from.get(i))===key(i)&&r.en.get(key(i))===from.get(i)&&r.zh.get(key(i))===v;
    const old=new Map(saved).set(313,mismatch).set(1238,mismatch);
    for (const base of [saved,old]) for (const omit of [[313],[1238],[313,1238],[314],[1239],[312],[313,314],[1238,1239]]) {
        const map=new Map(base);
        for(const n of omit)map.delete(n);
        const r=await convert(map);
        const next=await convert(null,{raw:r.text});
        const ids=omit.some(n=>n>1200)?[1238,1239]:[];
        if(omit.some(n=>n<1200))ids.push(312,313,314);
        const last=await convert(null,{raw:next.text});
        for(const out of [r,next,last])
            check('#475 '+(base===old?'old':'new')+' '+omit+' pass '+(out===r?1:out===next?2:3),
                ids.every(n=>own(out,n,map.get(n)??from.get(n))));
    }
    for (const rows of [[313,312],[314,313],[1238,1239]]) {
        const [hole,keep]=rows;
        const map=new Map(saved).set(keep,'手改 '+keep);
        map.delete(hole);
        const edited=await convert(map);
        const en=hole<1000;
        const labels=(await play(edited,en?'en':'es','zh_CN')).labels;
        const back=hole===314?'手改 313':from.get(hole);
        check('#475 missing '+hole+' with adjacent edit',own(edited,keep,map.get(keep)) &&
            own(edited,hole,from.get(hole)) && labels.slice(0,3).every(v=>v===back) &&
            labels[3]===(hole===314?'Exit':hole===1238?'手改 1239':'离开'));
    }
    const blank=await convert(new Map(saved).set(313,'').set(1238,''));
    check('#475 explicit blanks remain',own(blank,313,'')&&own(blank,1238,'')&&
        !blank.script('bank').includes('__lfmcNavigation'));
    const mixed=new Map(saved).set(313,'Exit').set(1238,'Salir').set(314,'Back').set(1239,'Atrás');
    // Other shops in this add-on assign the callback by name. A hook
    // can also be disabled. Leave unsupported bindings untouched.
    for (const [name,head,tail] of [
        ['named','HOOKS.waiterMenu = waiterMenu;\nasync function waiterMenu(p) {',''],
        ['disabled','HOOKS.waiterMenu = null;\nasync function waiterMenu(p) {',''],
        ['indirect','const waiterAlias = async (p) => {','\nHOOKS.waiterMenu = waiterAlias;']
    ]) {
        const changed = shops.replace('HOOKS.waiterMenu = async (p) => {',head) + tail;
        let out;
        try { out = await convert(mixed,{shops:changed}); }
        catch (e) {
            check('#475 '+name+' hook converts',false,String(e));
            continue;
        }
        const code = out.script('shops');
        acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
        check('#475 '+name+' hook converts',code.includes(head) && code.includes(tail) &&
            !code.includes('__lfmcNavigation'));
    }
    const repaired=await convert(mixed);
    for (const [lang,back,exit] of [['en','Back','Exit'],['es','Atrás','Salir']]) {
        const result=await play(repaired,lang,'zh_CN');
        check('#475 distinguish both operations '+lang,result.labels.slice(0,3).every(v=>v===back) &&
            result.labels[3]===exit && !result.moves);
    }
    const dup=await convert(mixed,{raw:lang(mixed)+key(313)+'=Exit\n'});
    check('#475 ignore duplicate displacement',['bank','jobs','shops'].every(s=>!dup.script(s).includes('__lfmcNavigation')));
    const outside=await convert(mixed,{other:new Map([[314,'Quitter']])});
    check('#475 another language occupies exit',['bank','jobs','shops'].every(s=>!outside.script(s).includes('__lfmcNavigation')));
    const pre=await convert(old,{en:from});
    check('#475 old back protected in bank and jobs',['bank','jobs'].every(s=>pre.script(s).includes('__lfmcNavigation')));
    check('#475 exit unchanged on old histories',!pre.script('shops').includes('__lfmcNavigation'));
    check('#475 both stored values retained',[313,1238].every(n=>own(pre,n,mismatch)));
    for(const opts of [{},{en:from}]) {
        const converted=await convert(old,opts);
        for (const origin of ['en','es',undefined]) for(const locale of ['zh_CN',undefined,'en_US']) {
            const en=origin!=='es',name=en?'Back':'Atrás';
            const trial=await play(converted,origin,locale);
            const tag='#475 '+(opts.en?'parallel':'single')+' '+origin+'/'+locale;
            check(tag+' cancel labels',trial.labels.length===4 && trial.labels.slice(0,3).every(s=>s===name) &&
                trial.labels[3]===(locale==='en_US'?en?'Exit':'Salir':'离开'));
            check(tag+' back actions',trial.moves===0 && (await play(converted,origin,locale,0)).moves===4);
        }
    }
    for(const [i,wrong]of [[313,'Yes'],[313,'Exit'],[1238,'Salir'],[314,'Yes']]){
        const out=await convert(new Map(saved).set(i,wrong));
        const result=await play(out,i===1238?'es':'en','zh_CN');
        check('#475 displaced '+i+' '+wrong,own(out,i,wrong) && result.labels.slice(0,3).every(v=>v===(i===314?'后退':from.get(i))) &&
            result.labels[3]===(i===314?'Exit':'离开'));
    }
    const custom=await convert(new Map(old).set(313,'上一层'));
    check('#475 hand edit on just one side',(await play(custom,'en')).labels[0]==='上一层' &&
        (await play(custom,'es')).labels[0]==='Atrás');
    const commented=await convert(old,{raw:(lang(old)+details).replace('='+mismatch,'='+mismatch+'\t# comment').replaceAll('\n','\r\n')});
    check('#475 comments retained',commented.text.includes(mismatch+'\t# comment') && (await play(commented,'en')).labels[0]==='Back');
    const altered=new Map(old).set(313,mismatch+'!').set(1238,'Other '+mismatch);
    for(const [name,map,opts]of [
        ['user wording',altered,{}],['no rules',old,{rules:false}],['unmarked',old,{raw:lang(old).slice(mark.length)+details}],
        ['version',old,{version:1}],['runtime off',old,{flags:{injectRuntime:false}}],
        ['unrelated lookup',old,{dict:dictionary.replace('STRINGS[getLang(p)]','STRINGS.en')}],
        ['unrelated language property',old,{dict:dictionary.replace('STRINGS[getLang(p)]','STRINGS[getLang(key)]')}],
        ['owner',old,{dict:dictionary.replace('en: EN, es: ES','en: ES, es: EN')}],
        ['other source',old,{en:new Map(from).set(313,'Earlier').set(1238,'Earlier 2')}]
    ]){
        const out=await convert(map,opts);
        check('#475 no routing for '+name,['bank','jobs','shops'].every(s=>!out.script(s).includes('__lfmcNavigation')));
    }
    for(const [name,code]of [
        ['icon',bank.replace('textures/sando_ui/exit','textures/sando_ui/accept')],
        ['extra choice',bank.replace('.button(t(p, "back")).show', '.button(t(p, "back")).button(t(p, "back")).show')],
        ['binding',bank.replace('./i18n.js','./alternate.js')],
        ['choice',bank.replace('r.selection !== 0','r.selection !== 1')],
        ['return',bank.replace('if (o === "back") return;', 'if (o === "back") apply(p);')]
    ]){
        const out=await convert(old,{bank:code});
        check('#475 ignore changed bank '+name,!out.script('bank').includes('__lfmcNavigation'));
    }
    // Casino stats use direct ActionFormData buttons. Exit uses the
    // common menu with an icon, where other labels must remain mapped.
    check('#475 casino language export',NS.btaCasinoHasLanguage?.(null,'export function getLang(p) { return "en"; }'));
    check('#475 ignore commented or unexported language definitions',[
        '/*\nexport function getLang(p) {\n}\n*/','function getLang(p) {}',
        'export function getLang() {}', 'export function getLang(p) {'
    ].every(s=>!NS.btaCasinoHasLanguage?.(null,s)));
    const header=`// ---- i18n runtime (auto-generated) ----
const local = { M:v=>({text:'mapped '+v}) };
import { t, ICON } from './core.js';
import { ActionFormData } from '@minecraft/server-ui';
`;
    const direct=(id,expr)=>`export function ${id}(p) {
    const f = new ActionFormData().title(${expr}).button(local.M(t(p, 'back')), ICON.exit);
    return f;
}`;
    const displays={
        stats:direct('showStats',"t(p, 'st.title')")+direct('showTop',"t(p, 'top.title')"),
        npcs:`export function gamesInfo(p) {
    const f = new ActionFormData();
    f.button(local.M(t(p, 'back')), ICON.exit);
    if (r.selection >= GAMES.length) return f;
}`,
        ui:`export function menu(p, title, body, buttons) {
    const f = new ActionFormData();
    for (const [txt, ic] of buttons) f.button(local.M(txt), ic);
    return f;
}`
    };
    for(const [kind,body]of Object.entries(displays)) {
        const ui=kind==='ui',value=ui?'Exit':'Back';
        const route=[['en',value,value,['zh_cn']]];
        const patch=code=>NS.patchBtaNavigation?.(code,kind,route) ?? code;
        const input=header+body,code=patch(input);
        check('#475 '+kind+' applied once',code!==input && patch(code)===code);
        const wrong=ui?input.replace('.M(txt)', '.M(title)'):input.replace('ICON.exit','ICON.other');
        const different=input.replace('./core.js','./other.js');
        check('#475 '+kind+' target verified',patch(wrong)===wrong && patch(different)===different);
        const tree=acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
        const src=tree.body.filter(n=>n.type!=='ImportDeclaration').map(n=>
            code.slice(n.declaration?.start??n.start,n.end)).join('\n');
        const context=vm.createContext({
            t:()=>value,ICON:{exit:1},GAMES:[],r:{selection:1},__lfmcNavigationLang:p=>p.lang,
            ActionFormData:class {
                constructor(){this.lines=[];}
                title(){return this;}
                button(label,icon){this.lines.push(label.text,icon);return this;}
            }
        });
        vm.runInContext(src,context,{timeout:1000});
        for(const locale of ['zh_CN','en_US',undefined]) {
            const p={lang:'en',clientSystemInfo:{locale}};
            const forms=ui?[context.menu(p,'','',[[value,2],[value,1]])]:kind==='stats'?
                [context.showStats(p),context.showTop(p)]:[context.gamesInfo(p)];
            const expected=locale==='en_US'?'mapped '+value:value;
            const want=ui?['mapped '+value,2,expected,1]:[expected,1];
            check('#475 '+kind+' display and icons '+locale,
                forms.every(f=>JSON.stringify(f.lines)===JSON.stringify(want)));
        }
    }
};
