const vm = require('node:vm');

module.exports = async function staticScripts(NS, MemFS, check) {
    const file='BP/scripts/demo.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Sky garden',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'3511':'3512')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}]:[{type}]});
    const source=[
        'function show(p,read){',
        ' p.sendMessage(`Found ${read(0)} in ${read(1)}.`);',
        ' p.sendMessage("Open your inventory.");',
        ' p.sendMessage("Please wait " + read(2) + " seconds.");',
        ' p.runCommand(`tellraw @s {"rawtext":[{"text":"Remaining ${read(3)} seconds!"}]}`);',
        ' p.runCommand(`title @s title ${read(4)} won the game!`);',
        ' p.runCommand(`title ${read(5)} title Choose a class.`);',
        ' p.sendMessage("Try again later.");',
        '}'
    ].join('\n');
    function execute(script){
        acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'});
        const messages=[],commands=[],calls=[];
        const env={ModalFormData:class {dropdown(label,names){return names.join(',')}}};
        vm.runInNewContext(script,env);
        const result=env.show({sendMessage:m=>messages.push(m),runCommand:c=>commands.push(c)},i=>{
            calls.push(i);
            return ['bread','bag',3,9,'Joe','@s'][i];
        });
        return {messages,commands,calls:calls.join(','),result};
    }
    async function run(src,options,zh){
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,src]]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        const {ctx}=await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...options});
        const js=fs.files.get(file),lang=fs.files.get('RP/texts/zh_CN.lang');
        const clean=!js.includes('__i18n')&&!ctx.warnings.some(w=>w.includes('未写入改动'));
        return {...execute(js),clean,lang,zh:NS.parseLang(lang),en:NS.parseLang(fs.files.get('RP/texts/en_US.lang'))};
    }
    const key=m=>m?.rawtext?.[0]?.translate;
    const raw=execute(source),on=await run(source),disabled={injectRuntime:false};
    check('#351 默认开启时动态提示和命令仍可翻译',on.calls===raw.calls&&
        on.en.get(key(on.messages[0]))==='Found %1$s in %2$s.'&&
        on.commands[0].includes('"translate"')&&on.commands[1].startsWith('titleraw @s title '));
    const mixed=source.replace('Choose a class.','Greetings @s ${read(3)}');
    const guarded=await run(mixed,disabled),original=execute(mixed);
    check('#351 选择器与插值混用不能吞掉求值',guarded.clean&&guarded.calls===original.calls&&
        guarded.commands[2]===original.commands[2]&&key(guarded.messages[1])===key(on.messages[1]));
    const marked=on.lang.replace('=Open your inventory.','=打开背包。').replace('=Try again later.','=请稍后再试。');
    for(const [label,zh] of [['首轮',null],['回填',marked]]){
        const r=await run(source,disabled,zh);
        check('#351 '+label+'关闭注入保留静态消息及原有键序',r.clean&&[1,3].every(i=>
            key(r.messages[i])===key(on.messages[i])&&r.en.get(key(r.messages[i]))===raw.messages[i])&&
            (!zh||r.zh.get(key(r.messages[1]))==='打开背包。'&&r.zh.get(key(r.messages[3]))==='请稍后再试。'));
        check('#351 '+label+'动态提示和命令保持原值及求值次序',r.calls===raw.calls&&
            r.messages.length===raw.messages.length&&r.commands.length===raw.commands.length&&
            [0,2].every(i=>r.messages[i]===raw.messages[i])&&[0,1].every(i=>r.commands[i]===raw.commands[i]));
        check('#351 '+label+'仅目标动态的命令仍转换静态正文',r.commands[2]===on.commands[2]&&
            r.commands[2].startsWith('titleraw @s title ')&&r.commands[2].includes('"translate"'));
    }
    // Addition requests the default conversion hint. A template requests
    // string conversion and can therefore select a different command target.
    const coercion = [
        'function show(p,read){',
        ' p.sendMessage("Open your inventory.");',
        ' p.sendMessage(`Hello ${read(0)}`);',
        ' const hints=[];',
        ' const who={valueOf(){hints.push("value");return "@s";},toString(){hints.push("string");return "@a";}};',
        ' p.runCommand("title "+who+" title Open your bag.");',
        ' p.runCommand(`title ${who} title Choose a class.`);',
        ' return hints.join(",");',
        '}'
    ].join('\n');
    const coerced=await run(coercion,disabled);
    check('#351 二元加法保留原始转换方式和命令目标',coerced.clean&&
        coerced.result==='value,string'&&coerced.commands[0]==='title @s title Open your bag.'&&
        coerced.commands[1].startsWith('titleraw @a title ')&&!!key(coerced.messages[0]));
    const choiceSource=[
        'const pretty=id=>id.split("_").map(s=>s[0].toUpperCase()+s.slice(1)).join(" ");',
        'const choices=["indigo","crimson"];',
        'function show(p){p.sendMessage("Choose a color.");return choices.map(pretty).join(",");}'
    ].join('\n');
    const first=await run(choiceSource,disabled);
    const old=first.lang.replace('=Indigo','=靛蓝').replace('=Crimson','=绯红');
    const saved=await run(choiceSource,disabled,old);
    check('#351 关闭运行时仍提取格式化选项并保留已有译文',saved.clean&&
        saved.result==='Indigo,Crimson'&&key(saved.messages[0])&&
        [...saved.zh.values()].includes('靛蓝')&&[...saved.zh.values()].includes('绯红'));
    for(const [label,body] of [
        ['格式化函数','const pretty=id=>id.split("_").map(s=>s.toUpperCase()).join(" ");return pretty(item.typeId);'],
        ['内联名称','return item.typeId.replace(/_/g," ");'],
        ['原版下拉选项','const food={Bread:1};const names=Object.keys(food);return new ModalFormData().dropdown("Choose food",names);']
    ]){
        const src='function show(p){const item={typeId:"cold_snack"};p.sendMessage("Open your inventory.");'+body+'}';
        const r=await run(src,disabled);
        check('#351 '+label+'保持原值且不影响静态提示',r.clean&&r.result===execute(src).result&&
            r.en.get(key(r.messages[0]))==='Open your inventory.');
    }
};
