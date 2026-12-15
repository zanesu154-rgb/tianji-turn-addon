const vm = require('node:vm');

module.exports = async function diceMessages(NS, MemFS, check) {
    const file = 'BP/scripts/demo.js';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Wind chimes',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'31c1':'31c2')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}]:[{type}]});
    const effects = [
        {name:'speed',duration:80,amplifier:1,message:'§bA breeze lifts your boots!'},
        {name:'haste',duration:120,amplifier:2,message:'§eThe quarry rings like a bell!'}
    ];
    const source = [
        'function roll(player) {',
        '  const effects = '+JSON.stringify(effects)+';',
        '  const chosen = effects[Math.floor(Math.random() * effects.length)];',
        '  player.addEffect(chosen.name, chosen.duration, {amplifier:chosen.amplifier, showParticles:true});',
        '  player.runCommand(`tellraw @s {"rawtext":[{"text":"${chosen.message}"}]}`);',
        '}',
        'function echo(player, chosen) {',
        '  player.runCommand(`tellraw @s {"rawtext":[{"text":"${chosen.message}"}]}`);',
        '}'
    ].join('\n');
    async function convert(script=source, injectRuntime=true, previous) {
        const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,script]]);
        if (previous) {
            fs.writeText('RP/texts/en_US.lang',previous.en);
            fs.writeText('RP/texts/zh_CN.lang',previous.zh);
        }
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime});
        return {js:fs.files.get(file),en:fs.files.get('RP/texts/en_US.lang'),zh:fs.files.get('RP/texts/zh_CN.lang')};
    }
    function run(js, i, method='roll') {
        const env = {random:()=>(i+0.5)/effects.length}, calls = [];
        vm.runInNewContext('Math.random=random;\n'+js,env);
        env[method]({
            addEffect:(name,time,options)=>calls.push([name,time,options.amplifier,options.showParticles]),
            runCommand:cmd=>calls.push(cmd)
        },effects[i]);
        return calls;
    }
    function displays(cmd, node, who='@s') {
        const prefix = 'tellraw '+who+' ';
        if (typeof cmd!=='string' || !cmd.startsWith(prefix)) return false;
        try { return JSON.stringify(JSON.parse(cmd.slice(prefix.length)))===JSON.stringify({rawtext:[node]}); }
        catch { return false; }
    }
    const fresh = await convert(), entries = [...NS.parseLang(fresh.en)];
    const ids = effects.map(row=>entries.find(([,v])=>v===row.message)?.[0]);
    check('#192 两个结果各有独立键',ids.every(Boolean) && new Set(ids).size===2);
    const zh = fresh.zh.split('\n').map(line=>{
        const i = ids.indexOf(line.split('=')[0]);
        return i < 0 ? line : ids[i]+'=风铃译文'+i;
    }).join('\n');
    const saved = await convert(source,true,{en:fresh.en,zh});
    for (const [label,pack] of [['首次生成',fresh],['旧译回填',saved]]) {
        const lang = NS.parseLang(pack.zh);
        effects.forEach((row,i)=>{
            const calls = run(pack.js,i);
            check('#192 '+label+' '+row.name+' 效果和消息对应',calls.length===2 &&
                JSON.stringify(calls[0])===JSON.stringify([row.name,row.duration,row.amplifier,true]) &&
                displays(calls[1],{translate:ids[i]}) && lang.get(ids[i])===(pack===fresh ? row.message : '风铃译文'+i));
        });
    }
    // 只在生成后的效果表中改值，运行时字典没有这段文本。
    const unknown = 'A "quiet" \\ trail\nnext line';
    const changed = fresh.js.replace(JSON.stringify(effects),JSON.stringify([{...effects[0],message:unknown},effects[1]]));
    check('#192 未登记内容按原文转义',displays(run(changed,0)[1],{text:unknown}));
    check('#192 用户输入同名字段保持原文',displays(run(fresh.js,0,'echo')[0],{text:effects[0].message}));
    const other = await convert(source.replace('tellraw @s','tellraw @a'));
    check('#192 其他选择器保持原文',displays(run(other.js,1)[1],{text:effects[1].message},'@a'));
    const disabled = await convert(source,false);
    check('#192 关闭运行时保持原文',displays(run(disabled.js,0)[1],{text:effects[0].message}));
};
