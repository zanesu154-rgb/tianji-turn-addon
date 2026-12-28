'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n', key=n=>'script.lang.str_'+n;
const header=(type,n,v)=>JSON.stringify({format_version:2,header:{name:type,description:type,
    version:[2,7,v],uuid:'d52b574a-ab82-4ebb-b83a-40232a2243d'+n},modules:[{type}]});
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;

const names=['seat_taken','pickup_locked','pickup_busy','custom_amount','custom_hint','need_50',
    'mgr.pickup_off','mgr.pickup_on','mgr.done'];
const terms=[
    ['This seat is taken.','Este asiento está ocupado.'],
    ['Picking up machines is disabled by the casino admin.','El admin del casino desactivó recoger máquinas.'],
    ['Someone is using this machine.','Alguien está usando esta máquina.'],
    ['Or type an amount','O escribe una cantidad'],['example: 150','ejemplo: 150'],
    ['Hold at least 50 sandollars to make a $50 bundle.','Sostén al menos 50 sandollars para hacer un fajo de $50.'],
    ['Block survival pickup','Bloquear recoger en supervivencia'],
    ['Allow survival pickup','Permitir recoger en supervivencia'],['Saved.','Guardado.']
];
const directions=['座席正忙','座席已满','此处禁止带走装置。','有人在用装置。','请指定数额','参考 150',
    '准许带走装置','已记下','这是我的第一句|再来一句|还有一句'];
const hints=['§aSaved.','§aGuardado.','Let LuckyCraft auto-build a casino in new worlds',
    'Permitir que LuckyCraft construya un casino en mundos nuevos'];
const words=['§a已记下','§a已记下','准许自动施工','准许自动施工'];
const resource='sando.settings.friendly',title='Players can hurt their own squad',label='准许队内切磋';
const id=(i,j)=>key(1480+i*9+300*j);
const pairs=[],source=new Map(),translation=new Map();
for (const j of [0,1]) for (const [i,row] of terms.entries()) {
    pairs.push([row[j],id(i,j)]);
    source.set(id(i,j),row[j]);
    translation.set(id(i,j),directions[i]);
}
hints.forEach((s,i)=>{
    const k='script.i18n.str_'+(82+i);
    source.set(k,s);
    translation.set(k,words[i]);
});
const lang=(j,baked)=>Object.fromEntries(names.map((k,i)=>[k,baked?directions[i]:terms[i][j]]));
const dict=baked=>'const en='+JSON.stringify(lang(0,baked))+',es='+JSON.stringify(lang(1,baked))+
    '; export const L={en,es};';
const actor=`import { t, getLang, msg } from './core.js';
import { menu } from './ui.js';
async function adminMenu(p) {
    const pick_ = world.getDynamicProperty('sando:pickup') ?? CFG.allowSurvivalPickup;
    const c = await menu(p, t(p, 'mgr.admin'), t(p, 'mgr.admin_body'), [[t(p, 'mgr.reset_jp', fmt(CFG.slots.jackpot.seed)), ICON.star],
      [t(p, pick_ ? 'mgr.pickup_off' : 'mgr.pickup_on'), ICON.vault], [t(p, 'exit'), ICON.exit]]);
    if (c === 0) { resetJackpot(CFG.slots.jackpot.seed); msg(p, 'mgr.done'); }
    if (c === 1) { world.setDynamicProperty('sando:pickup', !pick_); msg(p, 'mgr.done'); }
}
export function other(p) { p.sendMessage('A different operation has completed.'); }
export function contact(p) { if (p.authorized) return adminMenu(p); }`;
const core=`import { world } from '@minecraft/server';
export const PREFIX = '§6[§eLuckyCraft§6]§r ';
export function getLang(p) { return p.lang; }
export function t(p, key, ...args) { return p.table[key] || key; }
function valid(p) { return !!p.ok; }
export function msg(p, key, ...args) { try { if (valid(p)) p.sendMessage(PREFIX + t(p, key, ...args)); } catch { } }`;
const runtime='// ---- i18n runtime (auto-generated) ----\nconst bridge = {reg(){},T(s){return {text:s};}};\n';
const bakedCore=runtime+core.replace('PREFIX + t(p, key, ...args)',
    '{ rawtext: [{ text: PREFIX }, bridge.T(t(p, key, ...args))] }');
const lines=(k,d)=>resource+'='+k+'\n'+mark+[...d].map(([n,v])=>n+'='+v+'\n').join('');
const convert=async(NS,MemFS,opts={},input={})=>{
    const fs=new MemFS([
        ['BP/manifest.json',header('data',1,input.version||0)],['RP/manifest.json',header('resources',2,0)],
        ['BP/scripts/bta/i18n.js','export const data='+JSON.stringify(hints)+';'],
        ['BP/scripts/other.js','export class Log { sendMessage(v) { this.text = v; } }'],
        [bp+'ui.js',ui],[bp+'core.js',input.core||core],[bp+'lang.js',input.lang||dict(false)],[bp+'npcs.js',input.npc||actor],
        [rp+'en_US.lang',input.en||lines(title,source)],[rp+'zh_CN.lang',input.zh||lines(label,translation)]
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const read=k=>fs.files.get(k);
    const scripts=['core','lang','npcs','ui'].map(k=>read(bp+k+'.js'));
    scripts.forEach(s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'}));
    return {scripts,en:read(rp+'en_US.lang'),zh:read(rp+'zh_CN.lang')};
};

function render(v,table) {
    if (typeof v==='string') return v;
    if (v?.text!=null) return v.text;
    if (v?.translate) return table.get(v.translate)||'?'+v.translate;
    return v?.rawtext?.map(q=>render(q,table)).join('');
}
function mount(result) {
    const events=[],out=[],messages=[];
    class Player { sendMessage(v){ messages.push(v); } }
    const p=new Player();
    const box=vm.createContext({
        __i18n_ChatPlayer:Player,
        world:{
            getDynamicProperty:k=>{events.push(['read',k]);return p.active;},
            setDynamicProperty:(k,v)=>events.push(['write',k,v])
        },
        CFG:{allowSurvivalPickup:true,slots:{jackpot:{seed:250}}},
        ICON:{star:'a',vault:'b',exit:'c'},fmt:String,
        resetJackpot:v=>events.push(['reset',v]),
        ActionFormData:class {
            title(){return this;}
            body(){return this;}
            button(t,i){out.push([t,i]);return this;}
            show(x){return x.sel;}
        }
    });
    const exports=['getLang,t,msg','L','contact','menu'];
    result.scripts.forEach((script,i)=>{
        const ast=acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
        const body=ast.body.map(n=>n.type==='ImportDeclaration'?'':script.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+exports[i]+'});\n}',box,{timeout:1000});
    });
    const reset=()=>{events.length=out.length=messages.length=0;};
    return {box,p,events,messages,out,reset};
}
module.exports=async(NS,MemFS,check)=>{
    const base=await convert(NS,MemFS);
    check('#484 pickup button',base.scripts[2].includes('__lfmcPickup(p, pick_,'));
    check('#484 feedback',base.scripts[0].includes('__lfmcPickupNotice('),base.scripts[0].split('\n').filter(v=>v.includes('export function msg')).join('').slice(0,200));
    check('#484 fields',!!NS.patchBtaPickup&&!!NS.btaPickupLabels);

    const again=await convert(NS,MemFS,{},base);
    const manual='定制停用\t# 交接提醒';
    const hand=await convert(NS,MemFS,{},{zh:lines(label,translation).replace(id(6,0)+'='+directions[6],id(6,0)+'='+manual)});
    for (const [name,r] of [['base',base],['return',again],['hand',hand]]) {
        const {box,p,out,messages,events,reset}=mount(r);
        check('#484 '+name+' unchanged language file and note',name==='hand'?r.zh.includes(manual):NS.parseLang(r.zh).get(id(6,0))===directions[6]);
        for (const [j,lang] of ['en','es'].entries()) for (const locale of ['zh_CN','zh-CN',undefined,'throws','en_US']) {
            Object.assign(p,{authorized:true,ok:true,lang,table:box.L[lang]});
            Object.defineProperty(p,'clientSystemInfo',{configurable:true,get(){
                if(locale==='throws') throw Error('missing locale');
                return {locale};
            }});
            const local=locale!=='en_US', table=NS.parseLang(local?r.zh:r.en);
            for (const active of [true,false,undefined]) for (const sel of [0,1,2,-1]) {
                reset();
                Object.assign(p,{active,sel});
                await box.contact(p);
                const expected=[['read','sando:pickup']];
                if(sel===0) expected.push(['reset',250]);
                if(sel===1) expected.push(['write','sando:pickup',!(active??true)]);
                const block=local&&name==='hand'&&j===0?'定制停用':terms[6][j];
                const allow=local?directions[6]:terms[7][j], saved=local?directions[7]:terms[8][j];
                const feedback=messages.map(m=>render(m,table));
                const text=render(out[1]?.[0],table);
                const tag=['#484',name,lang,locale,active,sel].join(' ');
                const actual=[events,out.map(a=>a[1]),text,feedback];
                const wanted=[expected,['a','b','c'],(active??true)?block:allow,
                    expected.length===1?[]:['§6[§eLuckyCraft§6]§r '+saved]];
                check(tag,JSON.stringify(actual)===JSON.stringify(wanted),JSON.stringify(actual));
            }
            reset();
            p.authorized=false;
            await box.contact(p);
            check('#484 no access',!events.length&&!messages.length&&!out.length);
            p.ok=false;
            box.msg(p,'mgr.done');
            check('#484 invalid player',!messages.length);
        }
    }
    if (!NS.patchBtaPickup||!NS.btaPickupLabels||!NS.btaPickupHistory) return;

    for(const [why,flags,input] of [
        ['off',{injectRuntime:false},{}],
        ['split',{splitNewlines:true},{}],
        ['separate',{scriptLangFields:'lang'},{}],
        ['other layout',{}, {version:1}],
        ['unmarked',{}, {zh:lines(label,translation).replace(mark,'')}],
        ['other function',{}, {npc:actor.replaceAll('adminMenu','visitor')}],
        ['setting moved',{}, {npc:actor.replace('!pick_','pick_')}],
        ['other flag',{}, {npc:actor.replace('sando:pickup','different')}],
        ['status adjusted',{}, {core:core.replace('PREFIX + t(p, key, ...args)',"PREFIX + t(p, key, ...args) + ' extra'")}],
        ['unknown prefix',{}, {core:core.replace('LuckyCraft','Other')}]
    ]) {
        const r=await convert(NS,MemFS,flags,input);
        check('#484 preserve '+why,r.scripts.every(s=>!s.includes('__lfmcPickup')));
    }
    const backed=(list=pairs,baked=true)=>runtime+'bridge.reg('+JSON.stringify(list)+');'+dict(baked);
    const read=(k,s)=>k===resource&&s===title?label:source.get(k)===s?translation.get(k):undefined;
    const word=s=>words[hints.indexOf(s)];
    const lookup=(fn=read,from=backed(),terms=word)=>NS.btaPickupLabels(from,fn,terms);
    const labels=lookup();
    check('#484 stored dictionary',labels?.options.length===4&&labels.messages.length===6);
    const modified=NS.patchBtaPickup(actor,bakedCore,labels);
    check('#484 stored calls',modified?.script.includes('__lfmcPickup(')&&modified.core.includes('__lfmcPickupNotice('));
    if(!modified) return;
    check('#484 keep registered source and avoid rewrapping',!NS.patchBtaPickup(modified.script,modified.core,labels));
    const legacy={scripts:[modified.core,backed(),modified.script,ui]};
    const {box,p,out,messages,reset}=mount(legacy);
    for (const [i,lang] of ['en','es'].entries()) {
        Object.assign(p,{authorized:true,ok:true,lang,table:box.L[lang],sel:1,clientSystemInfo:{locale:'en_US'}});
        for(const active of [true,false]) {
            reset();
            p.active=active;
            await box.contact(p);
            const show=v=>render(v,new Map());
            check('#484 stored menu '+lang+active,show(out[1][0])===(active?terms[6][i]:directions[6]));
            box.msg(p,'pickup_locked');
            box.msg(p,'pickup_busy');
            box.msg(p,'pickup_locked',1);
            box.msg(p,'custom_hint');
            const answers=messages.map(m=>show(m).replace(/^.*§r /,''));
            check('#484 stored notice '+lang+active,answers.join()===
                [directions[7],directions[2],directions[3],directions[1],directions[4]].join(),answers.join());
        }
    }
    const opts=(r,k)=>r?.options.find(a=>a[0]==='en'&&a[1]===k)?.[3];
    const custom=lookup((k,s)=>k===id(6,0)?'店主自行停用':read(k,s));
    check('#484 stored custom choice',opts(custom,'mgr.pickup_off')==='店主自行停用');
    const extra=lookup((k,s)=>k===id(2,0)?'他人正在操作':read(k,s));
    check('#484 stored custom feedback',extra.messages.some(a=>a[1]==='pickup_busy'&&a[3]==='他人正在操作'));
    check('#484 no language evidence',!lookup(()=>undefined));
    check('#484 no registration',!lookup(read,dict(true)));
    check('#484 malformed',!lookup(read,backed()+' }'));
    check('#484 duplicate ownership',!opts(lookup(read,backed([...pairs,pairs[6]])),'mgr.pickup_off'));
    check('#484 shared key',!opts(lookup(read,backed([...pairs,['Something else',id(6,0)]])),'mgr.pickup_off'));
    check('#484 missing anchor',!opts(lookup(read,backed(),()=>undefined),'mgr.pickup_off'));
    const unlinked=lookup((k,s)=>k===id(6,0)?'准许其他模式':read(k,s),backed(pairs,false));
    check('#484 unrelated prefix',!opts(unlinked,'mgr.pickup_off'));
    check('#484 do not wrap another message',!NS.patchBtaPickup(actor,bakedCore.replace('valid(p))','!valid(p))'),labels));
    check('#484 require imported menu',!NS.patchBtaPickup(actor.replace('./ui.js','./other.js'),bakedCore,labels));
    check('#484 require original indexing',!NS.patchBtaPickup(actor.replace('c === 1','c === 2'),bakedCore,labels));

    const pane=acorn.parse(`import { t, fmt } from './core.js';
export const AMOUNTS = [0,5];
export function amountLabels(p) { return AMOUNTS.map(n=>n?fmt(n):t(p,'none')); }`,
        {sourceType:'module',ecmaVersion:'latest'});
    const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
    const current=j=>Object.assign(lang(j,false),{
        none:['-- no bet --','-- sin apuesta --'][j],
        'mgr.admin_body':['Casino settings for admins.','Ajustes del casino para admins.'][j],
        'mgr.reset_jp':['Reset jackpot to {0}','Reiniciar jackpot a {0}'][j]
    });
    const table='const en='+JSON.stringify(current(0))+',es='+JSON.stringify(current(1))+
        ';export const L={en,es};';
    const original=parse(table);
    const bank=new Map();
    for (const start of [429,871]) {
        ['配置','重设为 {0}','禁止带走','准许带走','已记下','欢迎|你好|再见','你好|再见|欢迎']
            .forEach((x,i)=>bank.set(key(start+i),x));
    }
    const detect=(h,a=original,b=pane)=>NS.btaPickupHistory(a,b,h);
    check('#484 complete history unchanged',!detect(bank));
    for (const [i,n] of [431,873].entries()) {
        const one=new Map(bank);
        one.delete(key(n));
        const pair=detect(one);
        check('#484 reserve the matching pair '+n,JSON.stringify(pair?.fields)===
            JSON.stringify([[key(n),terms[6][i]],[key(n+1),terms[7][i]]]));
        const returned=detect(new Map(one).set(key(n),terms[6][i]));
        check('#484 keep the script owner on reimport '+n,JSON.stringify(returned?.fields)===JSON.stringify(pair.fields));
        check('#484 retain a non-default edit '+n,!detect(new Map(one).set(key(n),'我的开关名称')));
        check('#484 verify both anchors '+n,pair?.evidence.length===14&&pair.evidence.includes(key(n)));
        check('#484 require both author tables '+n,!detect(one,parse(table.replace('{en,es}', '{en,other:es}'))));
        check('#484 reject other menu '+n,!detect(one,original,parse(ui)));
        check('#484 reject altered field '+n,!detect(one,parse(table.replace(terms[6][i],'Other setting'))));
        check('#484 reject ambiguous field '+n,!detect(one,parse(table.replace('"mgr.done":','"mgr.done":"x","mgr.done":'))));
        check('#484 require an intact counterpart '+n,!detect(new Map(one).set(key(n===431?873:431),'准许带走')));
        check('#484 confirm independent setting '+n,!detect(new Map(one).set(key(432),'已记下').set(key(874),'已记下')));
        check('#484 reject mismatched dialogue '+n,!detect(new Map(one).set(key(875),'交流|交谈|结束')));
        one.delete(key(n===431?873:431));
        check('#484 two gaps do not claim a label '+n,!detect(one));
    }
    const line=id(6,0)+'='+directions[6]+'\n';
    for (const identical of [true,false]) {
        const another=identical?line:id(6,0)+'=另一项操作\t# 这是手改\n';
        const dup=await convert(NS,MemFS,{},{zh:lines(label,translation).replace(line,line+another)});
        const s=dup.scripts[2];
        check('#484 identical vs conflicting duplicate '+identical,
            s.includes(JSON.stringify(['en','mgr.pickup_off',terms[6][0],terms[6][0],false]))===identical);
        check('#484 other author language still matched '+identical,
            s.includes(JSON.stringify(['es','mgr.pickup_off',terms[6][1],terms[6][1],false])));
    }
    const swapped=(k,s)=>{
        const change=new Map([[id(6,0),'准许带走装置'],[id(7,0),terms[7][0]],
            [id(6,1),'禁止带走装置'],[id(7,1),'准许带走装置'],
            [id(8,0),directions[7]],[id(8,1),directions[7]]]);
        if(k===id(1,0)||k===id(1,1))return '此处禁止带走装置。';
        if(k===id(2,0)||k===id(2,1))return '已占用。';
        return change.get(k)||read(k,s);
    };
    const reversed=lookup(swapped,backed(pairs,false));
    check('#484 only one replacement per direction',reversed?.options.length===2);
    check('#484 previous export of a single gap',opts(reversed,'mgr.pickup_off')==='禁止带走装置'&&
        opts(reversed,'mgr.pickup_on')==='准许带走装置');
    const direct=lookup((k,s)=>k===id(6,0)?terms[7][0]:k===id(7,0)?'准许带走装置':swapped(k,s),
        backed(pairs,false));
    check('#484 later round with misplaced author text',opts(direct,'mgr.pickup_off')==='禁止带走装置');
    const native=(await convert(NS,MemFS,{},{npc:actor.replace('ICON.vault','ICON.other')})).scripts[0];
    check('#484 valid player chat before wrapping',!native.includes('__lfmcPickup')&&
        native.includes('Player as __i18n_ChatPlayer')&&!!NS.patchBtaPickup(actor,native,labels));
    check('#484 missing player import',!NS.patchBtaPickup(actor,native
        .replace('Player as __i18n_ChatPlayer','ItemStack as __i18n_ChatPlayer'),labels));
    check('#484 changed icon',!NS.patchBtaPickup(actor.replace('ICON.vault','ICON.other'),bakedCore,labels));
    check('#484 changed menu',!NS.patchBtaPickup(actor.replace('mgr.admin_body','mgr.changed'),bakedCore,labels));
};
