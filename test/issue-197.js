const vm = require('node:vm');

module.exports = async function customTitles(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Panels '+type,description:'Dashboard',version:[1,0,0],
        uuid:(type==='resources'?'1111':'9999')+'abcd-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/panels.js'}]});
    const file='BP/scripts/panels.js';
    const src=[
        'import {CustomForm as Panel} from "@minecraft/server-ui";',
        'export function open(p,options,onPick){',
        ' const f=new Panel(p,"§bSignal desk",options);',
        ' const rows=[["Amber lamp",8],["Blue lamp",16]];',
        ' for(const [text,id] of rows){f.label(text);f.button(text,()=>onPick(id))}',
        ' return f;',
        '}',
        'export function more(p){return new Panel(p,"Other settings")}',
        'export function local(Panel,p){return new Panel(p,"§bSignal desk")}',
        'export function other(p){return new Panel(p,new External("Other settings"))}',
        'export function spread(p,args){return new Panel(p,"Other settings",...args)}',
        'export function dynamic(p,name){return new Panel(p,name)}'
    ].join('\n');
    const convert=async (code=src,lang={},opt={},author='')=>{
        const files=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,code]]);
        if(author)files.writeText('RP/texts/en_US.lang',author);
        for(const [l,v] of Object.entries(lang))files.writeText('RP/texts/'+l+'.lang',v);
        await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],...opt});
        const script=files.files.get(file);
        globalThis.acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
        const raw=l=>files.files.get('RP/texts/'+l+'.lang'), en=NS.parseLang(raw('en_US')), zh=NS.parseLang(raw('zh_CN'));
        const key=v=>[...en].find(([,text])=>text===v)?.[0];
        return {script,raw,key,en,zh};
    };
    class Panel {
        constructor(p,title,options){Object.assign(this,{p,title,options,labels:[],buttons:[]})}
        label(s){this.labels.push(s)}
        button(s,cb){this.buttons.push([s,cb])}
    }
    const load=out=>{
        const env={Panel,External:class{constructor(v){this.v=v}}};
        vm.runInNewContext(out.script.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        return env;
    };
    const out=await convert(), control=await convert(src.replace('@minecraft/server-ui','./local.js'));
    const api=load(out),p={},opts={},picked=[],f=api.open(p,opts,id=>picked.push(id));
    const first=out.key('§bSignal desk'),second=out.key('Other settings');
    check('#197 use each registered literal at the native constructor, including aliases and options',
        !!first&&!!second&&first!==second&&f.title.translate===first&&api.more(p).title.translate===second&&
        f.p===p&&f.options===opts&&!out.script.includes('ObservableUIRawMessage'));
    check('#197 keep local, shadowed, spread, unknown and caller-provided values untouched',
        load(control).more(p).title==='Other settings'&&api.local(Panel,p).title==='§bSignal desk'&&
        api.other(p).title.v==='Other settings'&&api.spread(p,[opts]).title==='Other settings'&&
        api.dynamic(p,'Other settings').title==='Other settings');
    const keyOf=x=>x.translate||x.rawtext?.[0]?.translate;
    f.buttons[1][1](); f.buttons[0][1]();
    check('#197 preset names and label references agree and selection uses original ids',
        ['Amber lamp','Blue lamp'].every((v,i)=>!!out.key(v)&&keyOf(f.labels[i])===out.key(v)&&
        keyOf(f.buttons[i][0])===out.key(v))&&picked.join(',')==='16,8');
    check('#197 changing only the native consumer leaves both language files intact',
        ['en_US','zh_CN'].every(l=>out.raw(l)===control.raw(l)));
    for(const bilingual of [true,false]){
        let zh=out.raw('zh_CN').replace('=§bSignal desk','=§b信号台').replace('=Other settings','=其他设置');
        let en=out.raw('en_US'), stable=true;
        for(let i=0;i<3;i++){
            const r=await convert(src,{zh_CN:zh,...(bilingual?{en_US:en}:{})}), env=load(r);
            stable &&= r.zh.get(env.open(p,opts,()=>{}).title.translate)==='§b信号台'&&
                r.zh.get(env.more(p).title.translate)==='其他设置'&&r.key('§bSignal desk')===first&&r.key('Other settings')===second;
            zh=r.raw('zh_CN'); en=r.raw('en_US');
        }
        check('#197 retain actual title payloads for three imports '+(bilingual?'en+zh':'zh only'),stable);
    }
    // A long run of exact hits between edits is still part of the series.
    const hints=Array.from({length:220},(_,i)=>'Help section '+(i+1));
    const mixed=[
        'import {CustomForm as Panel,ObservableString as Text} from "@minecraft/server-ui";',
        'export function work(p,n){',
        ' const form=new Panel(p,"§bStatus panel");',
        ' const state=new Text("New selection");form.label(state);',
        ' const hints='+JSON.stringify(hints)+';',
        ' const options=["Paper badge","First choice","Middle choice","Last choice"];',
        ' form.label("First step");form.label("Middle step");form.label("Last step");',
        ' form.button("Start here",()=>{});',
        ' state.setData(`Count: ${n}`);',
        ' return {form,options,hints};',
        '}'
    ].join('\n');
    const author='entity.pack:stamp.name=Paper badge\n';
    const firstRun=await convert(mixed,{}, {},author);
    const badge=[...firstRun.en].find(([k,v])=>k.startsWith('script.')&&v==='Paper badge')?.[0];
    const expected=new Map([['§bStatus panel','面板'],['First step','步骤甲'],['Middle step','Middle step'],
        ['Last step','步骤乙'],['First choice','选择甲'],['Middle choice','Middle choice'],['Last choice','选择乙']]);
    let history=firstRun.raw('zh_CN').split('\n').flatMap(line=>{
        const i=line.indexOf('='),v=line.slice(i+1);
        if(['Middle step','Middle choice'].includes(v))return [];
        return [expected.has(v)?line.slice(0,i+1)+expected.get(v):line];
    }).join('\n');
    const unchanged=await convert(mixed,{zh_CN:firstRun.raw('zh_CN')},{},author);
    let correct=true, own=!!badge&&unchanged.script.includes(JSON.stringify(['Paper badge',badge]));
    for(let i=0;i<3;i++){
        const r=await convert(mixed,{zh_CN:history},{},author);
        correct &&= [...expected].every(([v,t])=>r.key(v)===firstRun.key(v)&&r.zh.get(r.key(v))===t);
        own &&= r.en.get(badge)==='Paper badge'&&r.script.includes(JSON.stringify(['Paper badge',badge]))&&
            r.en.get('entity.pack:stamp.name')==='Paper badge';
        history=r.raw('zh_CN');
    }
    check('#332 retain independent translations around missing choices and labels across long exact runs',correct);
    check('#332 keep the script registration when an entity shares its text',own);

    const off=await convert(src,{}, {injectRuntime:false});
    check('#197 leave native titles alone with runtime disabled',
        off.script.includes('new Panel(p,"§bSignal desk",options)')&&off.script.includes('new Panel(p,"Other settings")'));
};
