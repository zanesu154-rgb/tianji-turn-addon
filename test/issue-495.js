'use strict';
const vm=require('node:vm');
const root='BP/scripts/',texts='RP/texts/';
const paths={radio:'bod/sando/lang',warfare:'bod/sando/warfare',ball:'ball/i18n',items:'ball/items',core:'ball/core'};
const rKey='script.lang.str_8014', bKey='script.i18n.str_667', heading='script.i18n.str_751', button='script.lang.str_137';
const opt1='Language / Idioma',opt2='Idioma / Language';
const en='§aLanguage: English',es='§aIdioma: Español';
const ben='§a[Blockball] Language: English',bes='§a[Blockball] Idioma: Español';
const legacy='挑个项目阅读说明。', translated='界面语种',label=translated+' / Idioma';
const radio='§a界面语种：中文',ball='§a[练习场] 界面语种：中文';
const old=new Map([[rKey,radio],[bKey,ball],[heading,legacy],[button,legacy]]);
const english=new Map([[rKey,en],[bKey,ben],[heading,opt2],[button,opt1]]);
const runtime=pairs=>'// ---- i18n runtime (auto-generated) ----\nconst __i18n = api;\n'+
    '// ---- end i18n runtime ----\n__i18n.reg('+JSON.stringify(pairs)+');\n';
const imports='import { Player as __i18n_ChatPlayer } from "@minecraft/server";\n';
function fixture(baked=false) {
    const pack=(a,b,k)=>[[a,k],[b,k]];
    const msg=s=>'p.sendMessage('+(baked?'__i18n.M('+s+')':'__i18n_playerChat(p, ('+s+'))')+');';
    const records=(words,title)=>Object.fromEntries(['en','es'].map((c,i)=>[c,{...words(i),...title(i)}]));
    const str=records(i=>({'lang.set':baked?radio:[en,es][i]}),i=>({'radio.lang':baked?legacy:[opt1,opt2][i]}));
    const l=records(i=>({lang_set:baked?ball:[ben,bes][i]}),()=>({lang_title:baked?legacy:opt2}));
    return {
        radio:runtime([...pack(en,es,rKey),...pack(opt1,opt2,button)])+'export const STR='+JSON.stringify(str)+';',
        ball:runtime([...pack(ben,bes,bKey),[opt2,heading],['Language','script.i18n.str_679'],['Idioma','script.i18n.str_680']])+'export const L='+JSON.stringify(l)+';\n'+
            'export function setLang(player,l){ player.setDynamicProperty("sando:lang", l); }\n'+
            'export function t(p,k){return L[p.lang][k] || k;}',
        core:imports+runtime([])+'import {t} from "./i18n.js";\n'+
            'export function msgT(p,key,params){ '+msg('t(p, key, params)')+' }',
        items:runtime([])+'import {ActionFormData} from "@minecraft/server-ui";\n'+
            'import {t,setLang} from "./i18n.js";\nimport {msgT} from "./core.js";\n'+
            'function languageMenu(player){ const r=player.response;\n'+
            '  const title=new ActionFormData().title(__i18n.M(t(player, "lang_title")));\n'+
            '  if (!r.canceled) { setLang(player, r.selection === 1 ? "en" : "es"); msgT(player, "lang_set"); }\n'+
            '  return title;\n}',
        warfare:imports+runtime([[opt2,heading]])+'import {ActionFormData} from "@minecraft/server-ui";\n'+
            'import {STR} from "./lang.js";\n'+
            'function getLang(p){return p.getDynamicProperty("sando:lang");}\n'+
            'const tr=k=>({__t:k,a:[]}), R=(p,m)=>STR[getLang(p)][m.__t] || m.__t;\n'+
            'function say(p,m){ '+msg('R(p, m)')+' }\n'+
            'function languageMenu(p){ const r=p.response;\n'+
            '  const title=new ActionFormData().title({"rawtext":[{"text":"§l"},{"translate":"'+heading+'"}]});\n'+
            '  if (!r.canceled) { p.setDynamicProperty("sando:lang", r.selection === 1 ? "en" : "es"); say(p, tr("lang.set")); }\n'+
            '  return title;\n}\n'+
            'function LF(p,form){ return {button(a,i){form.button(a.__t ? '+(baked?'__i18n.M(R(p, a))':'R(p, a)')+
            ' : a,i);},get label(){return form.label;},get icon(){return form.icon;}}; }\n'+
            'function radioMenu(player){ const f=LF(player,new ActionFormData());\n'+
            '  const UI=i=>i;\n'+
            '  const btn=(k,i,open)=>{f.button(__i18n.M(tr(k)), UI(i));};\n'+
            '  btn("radio.lang", "rename", () => languageMenu(player).catch(console.warn)); return f; }'
    };
}
function patched(NS,files,values=old,notes=new Set(),title={old:legacy,value:label}) {
    const read=(k,s)=>english.get(k)===s?{value:values.get(k),note:notes.has(k)}:undefined;
    return {...files,...NS.patchBtaLanguages?.(files,read,translated,title,translated+"已切换为中文。",translated+"已切换为中文。")};
}
function execute(files,values=old) {
    class Player {
        constructor(selection,locale){
            this.lang='es';
            this.response={selection,canceled:selection<0};
            this.events=[];
            if(locale==='throws')Object.defineProperty(this,'clientSystemInfo',{get(){throw Error('unavailable');}});
            else if(locale)this.clientSystemInfo={locale};
        }
        getDynamicProperty(k){return k==='sando:lang'?this.lang:null;}
        setDynamicProperty(k,v){this.events.push([k,v]);this.lang=v;}
        sendMessage(msg){this.events.push(['say',show(msg)]);}
    }
    function show(v) {
        if(typeof v==='string')return v;
        if(v.text!=null)return v.text;
        if(v.translate)return values.get(v.translate)||v.translate;
        return v.rawtext.map(show).join('');
    }
    class Form {
        title(value){this.head=show(value);return this;}
        button(value,icon){this.label=show(value);this.icon=icon;return this;}
    }
    const dict=new Map(),api={reg(ps){for(const [v,k]of ps)if(!dict.has(v))dict.set(v,k);},
        M(v){return dict.has(v)?{translate:dict.get(v)}:v;}};
    // The main entry imports the casino dictionary before the radio and the ball modules.
    api.reg([[opt1,'script.lang.str_365'],[opt2,heading]]);
    const ctx=vm.createContext({api,ActionFormData:Form,__i18n_ChatPlayer:Player,__i18n_playerChat:(p,v)=>api.M(v)});
    for(const [id,names]of [['radio','STR'],['ball','L,t,setLang'],['core','msgT'],['items','ballMenu:languageMenu'],['warfare','radioMenu,languageMenu,say']]){
        const code=files[id];
        acorn.parse(code,{ecmaVersion:'latest',sourceType:'module'});
        const s=code.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        Object.assign(ctx,vm.runInContext('(()=>{'+s+'\nreturn {'+names+'}})()',ctx,{timeout:2000}));
    }
    return {Player,ctx};
}

const manifest=(type,n,version)=>JSON.stringify({format_version:2,modules:[{type}],
    header:{name:'Field radio',description:type,version:[2,7,version],uuid:'49500000-0000-4000-8000-00000000000'+n}});
async function convert(NS,MemFS,files,options={},version=0,values=old,extra='',more=[]) {
    const line=(entries,extra='')=>'## ==== addon-i18n ====\n'+[...entries].map(([k,v])=>k+'='+v+'\n').join('')+extra;
    const source=new Map(english),draft=new Map(values);
    for(const [n,word]of ['Language','Idioma'].entries()){
        source.set('script.i18n.str_'+(679+n),word);draft.set('script.i18n.str_'+(679+n),translated);
    }
    const fs=new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2,version)],
        [texts+'en_US.lang',line(source)],[texts+'zh_CN.lang',line(draft,extra)],
        ...Object.entries(files).map(([k,v])=>[root+paths[k]+'.js',v]),...more]);
    await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,targetLangs:['en_US','zh_CN'],...options});
    const results={};
    for(const [id,path]of Object.entries(paths))results[id]=await fs.readText(root+path+'.js');
    const zh=NS.parseLang(await fs.readText(texts+'zh_CN.lang'));
    return {results,zh};
}

module.exports=async function languages(NS,MemFS,check) {
    const test=(k,ok)=>check('#495 '+k,!!ok);
    const play=(app,mode,loc,i)=>{
        const p=new app.Player(i,loc),f=app.ctx[mode](p);
        return {p,title:f.head,body:p.events[1]?.[1]};
    };
    const modes=['languageMenu','ballMenu'],locales=['zh_CN','zh-CN',null,'throws'];
    const checkAll=(app,mode,places,expect)=>places.every(loc=>[0,1].every(i=>{
        const {p,body}=play(app,mode,loc,i);
        return p.lang===(i?'en':'es')&&p.events.length===2&&p.events[0][0]==='sando:lang'&&
            p.events[0][1]===p.lang&&body===expect[i];
    }));
    const custom=new Map([[rKey,'§a电台已设置'],[bKey,'§a[练习场] 首选语言已保存'],[button,'设置用语'],[heading,'球赛用语']]);
    const raw=fixture(),full=fixture(true);
    for(const [name,files]of [['登记原文',raw],['预先写入',full]]){
        const {results,zh}=await convert(NS,MemFS,files),app=execute(results);
        for(const [i,mode]of modes.entries()){
            const what=name+(i?'足球':'无线电');
            const want=['Español','English'].map(s=>(i?'§a[练习场] ':'§a')+translated+'：'+s);
            test(what+'中文或无法读取客户端时按选择提示',checkAll(app,mode,locales,want));
            test(what+'英文和西语客户端可区分两项',checkAll(app,mode,['en_US','es_ES'],
                files===full?want:i?[bes,ben]:[es,en]));
            test(what+'取消不写入也不发送',locales.every(loc=>!play(app,mode,loc,-1).p.events.length));
        }
        test(name+'不把两种选项合并成新的译文行',[...old].every(([k,v])=>zh.get(k)===v));
        const direct=patched(NS,files),ui=execute(direct);
        test(name+'有同一错位来源证据时只修选择页标题',locales.every(loc=>modes.every((mode,i)=>
            play(ui,mode,loc,0).title===(i?'':'§l')+label)));
        test(name+'缺少旧标题依据时不改为推测译名',modes.every(mode=>play(app,mode,'zh_CN',0).title.endsWith(legacy)));
        const edited=execute(patched(NS,files,custom),custom);
        for(const [i,mode]of modes.entries()){
            const s=custom.get(i?bKey:rKey);
            test(name+(i?'足球':'无线电')+'保留明确手改',checkAll(edited,mode,locales,[s,s])&&
                play(edited,mode,'zh_CN',1).title.endsWith(custom.get(heading)));
        }
        test(name+'入口手改只作用到适用的语言',locales.concat('en_US','es_ES').every(loc=>{
            const p=new edited.Player(1,loc),f=edited.ctx.radioMenu(p);
            const expected=files===full||locales.includes(loc)?custom.get(button):opt2;
            return f.label===expected&&f.icon==='rename'&&!p.events.length;
        }));
        const again=patched(NS,direct);
        test(name+'重跑不重复修补',Object.keys(files).every(k=>again[k]===direct[k]));
    }
    const original=execute(patched(NS,raw,english),english);
    test('仅有原文时不猜测中文',modes.every((m,i)=>checkAll(original,m,locales,i?[bes,ben]:[es,en])));
    const replaced=patched(NS,full),baked=execute(replaced),p=new baked.Player(1,'zh_CN');
    const open=baked.ctx.radioMenu(p);
    test('旧整包仅替换对应入口，保留按钮图标',open.label===label&&open.icon==='rename'&&!p.events.length);
    const log=execute(patched(NS,raw)),player=new log.Player(1,'en_US');
    log.ctx.say(player,{__t:'training',a:[]});log.ctx.msgT(player,'score');
    test('两处非语言消息沿用原调用',JSON.stringify(player.events)===JSON.stringify([['say','training'],['say','score']]));
    const missing=new Map(old);
    missing.set(button,opt1);missing.set('script.lang.str_365',legacy);
    const fragment=execute(patched(NS,full,missing),missing);
    test('旧稿缺无线电按钮时不再用同名赌场键查找',locales.every(loc=>{
        const p=new fragment.Player(0,loc),f=fragment.ctx.radioMenu(p);
        return f.label===opt1&&f.icon==='rename'&&!p.events.length;
    }));
    const alike=new Map(old).set(rKey,'§a界面语种：已保存').set(bKey,'§a[练习场] 界面语种：已保存');
    const parallel=execute(patched(NS,raw,alike),alike);
    test('两处手改恰好使用相同句式时保留原稿',modes.every((mode,i)=>{
        const v=alike.get(i?bKey:rKey);
        return checkAll(parallel,mode,locales,[v,v]);
    }));
    const punctuation=new Map(old).set(button,'切换语种。');
    const entry=execute(patched(NS,raw,punctuation),punctuation);
    test('手改按钮允许以句号结尾',locales.every(loc=>{
        const p=new entry.Player(1,loc);
        return entry.ctx.radioMenu(p).label===punctuation.get(button);
    }));
    const cleared=new Map(old).set(heading,'');
    for(const [name,files]of [['原包',raw],['旧整包',full]]){
        const fallback=execute(patched(NS,files,cleared),cleared);
        test(name+'无标题译文时沿用双语标题',modes.every((m,i)=>locales.every(loc=>
            play(fallback,m,loc,1).title===(i?'':'§l')+opt2)));
    }
    // The Spanish caption can be the very same row as both menu titles.
    // Check the rules and the other language independently of that row.
    const key=i=>'script.lang.str_'+(9312+i);
    const rules=['Pick a game to read its rules.','Elige un juego para leer sus reglas.'];
    const history=(caption,first,second)=>{
        const rows=[[opt1,key(0)],[opt2,heading],[rules[0],key(1)],[rules[1],key(2)]];
        const dict=i=>JSON.stringify({'guide.lang':i?opt2:opt1,'guide.games_body':rules[i]});
        const script=runtime(rows)+'const en='+dict(0)+',es='+dict(1)+';export const L={en,es};';
        const table=new Map([[key(0),label],[heading,caption],[key(1),first],[key(2),second]]);
        let anchor;
        NS.btaGuideLabels?.(script,(k,s)=>rows.some(([v,id])=>k===id&&s===v)?table.get(k):undefined,
            s=>['Language','Idioma'].includes(s)?translated:undefined,new Map(),v=>{anchor=v;});
        return anchor;
    };
    const punct='切换语种。',topics=new Map(old).set(heading,'标题手改。').set(button,punct);
    for(const [name,other]of [['旧单语',label],['当前双语',legacy]]){
        const anchor=history(topics.get(heading),legacy,other);
        const app=execute(patched(NS,raw,topics,new Set(),anchor||null),topics);
        test(name+'规则提示与带句号的手改标题分开',anchor?.old===legacy&&anchor.value===label&&
            modes.every(m=>play(app,m,'zh_CN',0).title.endsWith(topics.get(heading))));
        test(name+'手改入口不用其他模块的词条',locales.every(loc=>
            app.ctx.radioMenu(new app.Player(0,loc)).label===punct));
    }
    test('标题不能单独佐证自己错位',!history(legacy,'第一段。','另一段。'));
    const annotated=patched(NS,raw,old,new Set([rKey,bKey,heading]));
    const noted=execute(annotated);
    test('用户注释保留既有译名',modes.every((mode,i)=>checkAll(noted,mode,locales,i?[ball,ball]:[radio,radio])&&
        play(noted,mode,'zh_CN',0).title.endsWith(legacy)));
    for(const [tag,options,v]of [['无注入',{injectRuntime:false},0],['关闭脚本',{processScripts:false},0],
        ['指定字段',{scriptLangFields:'title'},0],['拆行',{splitNewlines:true},0],['其他版本',{},1]]){
        const {results}=await convert(NS,MemFS,raw,options,v);
        test(tag+'不改两处语言回执',!results.core.includes('__lfmcLanguage')&&!results.warfare.includes('__lfmcLanguage'));
    }
    const duplicate=await convert(NS,MemFS,raw,{},0,old,rKey+'=另一条\n');
    test('重复键不认领无线电回执',!duplicate.results.warfare.includes('__lfmcLanguage'));
    for(const [target,broken]of [['core',{items:raw.items.replace('./core.js','./other.js')}],
        ['warfare',{warfare:raw.warfare.replace('./lang.js','./local.js')}],
        ['core',{ball:raw.ball.replace('"sando:lang"','"other:lang"')}],
        ['warfare',{radio:raw.radio.replace(rKey,'script.lang.str_7')}]]){
        const initial={...raw,...broken},out=patched(NS,initial);
        test('来源或归属有歧义时不改回执 '+Object.keys(broken)[0],!out[target].includes('__lfmcLanguage'));
    }
};
