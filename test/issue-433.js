const vm = require('node:vm');

module.exports = async function nativeInputs(NS, MemFS, check) {
    const root = 'BP/scripts/no_moon/';
    const manifest = (type,n) => JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Panels',description:type,uuid:'40000000-0000-4000-8000-00000000000'+n}});
    const imports = 'import { CustomForm as Panel, ObservableString as Value } from "@minecraft/server-ui";';
    const blocks = [
        imports,
        'function openComputer(player){',
        ' const password=new Value("0000",{clientWritable:true});',
        ' let typed="";password.subscribe(v=>{typed=String(v);});',
        ' const form=new Panel(player,"Computer Block");form.textField("password",password);',
        ' form.button("enter",()=>player.check(typed));return form;',
        '}',
        'function openTerminal(player){',
        ' let eventName="";const className=new Value("",{clientWritable:true});',
        ' className.subscribe(v=>{eventName=String(v).trim();});',
        ' const form=new Panel(player,"TERMINAL");form.textField("Class Name",className);',
        ' form.button("Play Event",()=>{player.fire(eventName);player.sendMessage("Selected event: "+eventName);});',
        ' return form;',
        '}',
        'function fake(Panel,p){return new Panel(p,"TERMINAL");}',
        'function ordinary(form){form.textField("Label here","Enter a value");}',
    ].join('\n');
    const config = [
        imports,
        'const NOTE="Show this setting when the moon rises";',
        'const LIMIT=7;',
        'export function addMobSpawningTab(form,opts){',
        ' form.toggle("First option",opts.value,{visible:opts.visible,description:NOTE});',
        ' form.slider("Second option",opts.value,0,9,{step:1,description:`Chance for this event is ${LIMIT}%.`});',
        '}',
        'function showConfigUI(player){',
        ' const form=new Panel(player,"Night options");',
        ' const eventFreq=new Value("05",{clientWritable:true});',
        ' eventFreq.subscribe(v=>player.check(v));',
        ' form.textField("Event limit",eventFreq,{visible:player.visible,description:"Choose a limit for the event"});',
        ' addMobSpawningTab(form,player);',
        ' return form;',
        '}',
        'function other(form){form.toggle("Unrelated button",true,{description:NOTE});}',
        'function raw(){return NOTE;}',
    ].join('\n');
    class Value {
        constructor(value,options){this.value=value;this.options=options;}
        subscribe(fn){this.write=fn;}
        setData(value){this.value=value;this.write(value);}
        getData(){return this.value;}
        get rawtext(){throw new Error('input was inspected as a message');}
    }
    class Panel {
        constructor(p,title){this.title=title;}
        textField(label,v,o){Object.assign(this,{label,v,o});}
        button(button,cb){Object.assign(this,{button,cb});}
        toggle(l,v,o){this.toggleOptions=o;}
        slider(l,v,a,b,o){this.sliderOptions=o;}
    }
    const run = async (opt={},dir=root,extra=[])=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [dir+'block_components.js',blocks],[dir+'config.js',config],...extra]);
        const out=await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,...opt});
        const words=new Map([...out.ctx.entries].map(([k,e])=>[e.value,k]));
        const load=async (name,body)=>{
            const s=await fs.readText(dir+name+'.js');
            acorn.parse(s,{ecmaVersion:'latest',sourceType:'module'});
            return vm.runInNewContext(s.replace(/^import .*;$/gm,'').replace('export function','function')+'\n({'+body+'})',
                {Value,Panel},{timeout:2000});
        };
        return {words,fs,main:await load('block_components','openComputer,openTerminal,fake,ordinary'),
            ui:await load('config','showConfigUI,other,raw,addMobSpawningTab')};
    };
    const first=await run(), {words,main,ui}=first;
    const has=(v,s)=>!!words.get(s)&&JSON.stringify(v||{}).includes('"translate":"'+words.get(s)+'"');
    const state={visible:{},value:{},check(v){this.last=v;},fire(v){this.event=v;},sendMessage(v){this.message=v;}};
    let pc,terminal,settings;
    try{pc=main.openComputer(state);}catch{}
    try{terminal=main.openTerminal(state);}catch{}
    try{settings=ui.showConfigUI(state);}catch{}
    check('#433 两个表单标题各自使用翻译键',has(pc?.title,'Computer Block')&&has(terminal?.title,'TERMINAL'));
    check('#433 可翻译小写控件，不提取输入值',has(pc?.label,'password')&&has(pc?.button,'enter')&&!words.has('0000')&&!words.has('05'));
    pc?.v.setData('0100');pc?.cb();
    check('#433 密码可写、回调读取原输入',pc?.v instanceof Value&&pc.v.options.clientWritable&&pc.v.getData()==='0100'&&state.last==='0100');
    terminal?.v.setData('  Play Event ');terminal?.cb();
    check('#433 终端输入与按钮同名时，事件及反馈中仍是输入原文',terminal?.v instanceof Value&&has(terminal.button,'Play Event')&&
        state.event==='Play Event'&&state.message?.rawtext?.[0]?.with?.rawtext?.[0]?.text==='Play Event');
    settings?.v.setData('09');
    check('#433 配置输入框保持订阅和可见性对象',settings?.v instanceof Value&&state.last==='09'&&settings.o.visible===state.visible);
    check('#433 输入框、开关与滑块说明分别命中原有词条',has(settings?.o.description,'Choose a limit for the event')&&
        has(settings?.toggleOptions.description,ui.raw())&&has(settings?.sliderOptions.description,'Chance for this event is %1$s.')&&
        JSON.stringify(settings?.sliderOptions.description).includes('7%')&&settings?.sliderOptions.step===1);
    const other={toggle:Panel.prototype.toggle,slider:Panel.prototype.slider};
    ui.addMobSpawningTab(other,state);
    check('#433 导出函数接收其他对象时保持说明字符串',other.toggleOptions.description===ui.raw()&&
        other.sliderOptions.description==='Chance for this event is 7%.');
    const ordinary=new Panel();ui.other(ordinary);main.ordinary(ordinary);
    check('#433 无关接收者、同名构造器和原有占位符语义不变',main.fake(Panel,state).title==='TERMINAL'&&
        ordinary.toggleOptions.description===ui.raw()&&has(ordinary.v,'Enter a value'));
    const off=await run({injectRuntime:false});
    check('#433 关闭注入，输入及说明原样保留',off.main.openComputer(state).label==='password'&&
        off.main.openTerminal(state).title==='TERMINAL'&&off.ui.showConfigUI(state).toggleOptions.description===ui.raw());
    const zh='RP/texts/zh_CN.lang',en='RP/texts/en_US.lang';
    const values=new Map([
        [words.get(ui.raw()),'显示时间'],[words.get('Night options'),'夜间设置'],
        [words.get('Choose a limit for the event'),'设置上限'],
        [words.get('Chance for this event is %1$s.'),'概率为 %1$s。'],
        [words.get('First option'),'第一个'],[words.get('Unrelated button'),'其他按钮'],
    ]);
    const text=await first.fs.readText(zh);
    const edit=(missing)=>text.split(/\r?\n/).map(line=>{
        const id=line.split('=')[0];
        return id===missing?'':values.has(id)?id+'='+values.get(id):line;
    }).join('\n');
    const source='entity.sample:mode.name=Night options\n'+await first.fs.readText(en);
    const title=words.get('Night options'),desc=words.get('Choose a limit for the event');
    const stable=await run({},root,[[en,source],[zh,edit()]]);
    let restored;
    try{restored=stable.ui.showConfigUI(state).title;}catch{}
    check('#433 已有表单标题不被同名实体挤掉',restored?.translate===title&&
        NS.parseLang(await stable.fs.readText(zh)).get(title)==='夜间设置');
    for(const missing of [undefined,title,desc]){
        let history=edit(missing),ok=true;
        for(let i=0;i<3;i++){
            const back=await run({},root,[[zh,history]]);
            history=await back.fs.readText(zh);
            const saved=NS.parseLang(history);
            ok &&= [...values].every(([id,v])=>saved.get(id)===(id===missing?[...words].find(([,k])=>k===id)?.[0]:v));
        }
        check('#433 只回填中文三轮保留标题和说明 '+(missing||'完整'),ok);
    }
    const captions=['password','TERMINAL','enter'].map(v=>[words.get(v),v+' 已译']);
    const translated=edit().split(/\r?\n/).map(line=>{
        const entry=captions.find(([id])=>line.startsWith(id+'='));
        return entry?entry.join('='):line;
    }).join('\n');
    const paused=await run({injectRuntime:false},root,[[zh,translated]]);
    const previous=await paused.fs.readText(zh);
    const resumed=await run({},root,[[zh,previous]]);
    const back=NS.parseLang(await resumed.fs.readText(zh));
    check('#433 关闭注入后继续回填，不丢标题与控件译文',paused.main.openTerminal(state).title==='TERMINAL'&&
        captions.every(([id,v])=>NS.parseLang(previous).get(id)===v&&back.get(id)===v));
    const reason=[root+'crash.js',imports+'\nfunction ask(p,why){const f=new Panel(p,"Warning dialog");f.label("Test reason:\\n\\n"+why);}'];
    const full=await run({},root,[reason]);
    const id='script.crash.label',old=await full.fs.readText(zh);
    const line='问题原因 %1$s';
    const marked=old.split(/\r?\n/).map(s=>s.startsWith(id+'=')?id+'='+line:s).join('\n');
    for (const both of [true,false]) {
        const history=both?[[en,await full.fs.readText(en)]]:[];
        const split=await run({splitNewlines:true},root,[reason,...history,[zh,marked]]);
        const from=NS.parseLang(await split.fs.readText(en)).get(id);
        check('#433 切换为拆行时保留原有参数位置 '+(both?'双语':'仅中文'),from?.endsWith('%1$s')&&
            NS.parseLang(await split.fs.readText(zh)).get(id)===line);
    }
    const divided=await run({splitNewlines:true},root,[reason]);
    const short='问题原因';
    const label=(await divided.fs.readText(zh)).split(/\r?\n/).map(s=>s.startsWith(id+'=')?id+'='+short:s).join('\n');
    for (const both of [true,false]) {
        const history=both?[[en,await divided.fs.readText(en)]]:[];
        const joined=await run({splitNewlines:false},root,[reason,...history,[zh,label]]);
        const script=await joined.fs.readText(root+'crash.js');
        check('#433 切回整段时保留已译的独立标签 '+(both?'双语':'仅中文'),
            NS.parseLang(await joined.fs.readText(en)).get(id)==='Test reason:'&&
            NS.parseLang(await joined.fs.readText(zh)).get(id)===short&&script.includes('.T(why)'));
    }
    const outside=await run({},'BP/scripts/elsewhere/');
    check('#433 不把全大写和小写技术词加入其他脚本',!['password','TERMINAL','enter'].some(v=>outside.words.has(v)));
};
