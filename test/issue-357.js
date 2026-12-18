const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function commandMarkers(NS, MemFS, check) {
    const file = 'BP/scripts/marker.js';
    function run(js) {
        acorn.parse(js, {sourceType:'module', ecmaVersion:'latest'});
        const commands = [], messages = [], calls = [];
        const p = {runCommand:c=>commands.push(c),sendMessage:m=>messages.push(m)};
        const read = i => {
            calls.push(i);
            return {[Symbol.toPrimitive](hint) { calls.push(hint); return hint === 'default' ? '@s' : 'Alex'; }};
        };
        vm.runInNewContext(js,{p,read},{timeout:1000});
        return {commands,messages,calls};
    }
    function replay(commands, injectRuntime) {
        const src = ['p.sendMessage("Open your inventory.");', ...commands.map(c=>'p.runCommand('+c+');'),
            'p.sendMessage("Try again later.");'].join('\n');
        const ctx = new NS.ExtractContext(), before = run(src);
        const js = NS.processScript(src,file,ctx,{injectRuntime}).content;
        const after = run(js);
        assert.deepEqual(after.calls,before.calls);
        assert.equal(after.commands.length,before.commands.length);
        assert.equal(after.messages.length,2);
        after.messages.forEach((msg,i)=>assert.equal(ctx.entries.get(msg.rawtext[0].translate).value,before.messages[i]));
        if (!injectRuntime) assert.ok(!js.includes('__i18n'));
        assert.ok(!ctx.warnings.some(w=>w.includes('未写入改动')));
        return {before,after};
    }
    for (const enabled of [false,true]) {
        for (const n of [0,2,4]) {
            const open = String.fromCharCode(0xe000+n), close = String.fromCharCode(0xe001+n);
            const literal = open+'0'+close, escaped = '\\uE00'+n+'0\\ue00'+(n+1);
            const target = marker => '`title @a[name='+marker+'] title Open your bag.`';
            const list = [
                target(literal), target(escaped),
                '"title @a[name='+open+'" + "" + "123" + "'+close+'] title Time to leave."',
                '`title @a[name='+literal+'] title Good morning ${read(0)} ${read(1)}!`',
                '`title ${read(2)} title Welcome '+literal+'.`',
                '"title " + read(3) + " title Welcome '+literal+'."',
                JSON.stringify('title @s title Open '+literal+' your inventory.'),
                '`tellraw @s {"rawtext":[{"selector":"@a[name='+escaped.replaceAll('\\','\\\\')+']"},{"text":"Open your bag."}]}`',
            ];
            const label = '#357 '+(enabled?'on':'off')+' U+E00'+n+' literal, escaped, JSON, concatenated and interpolated commands';
            try {
                const {before,after} = replay(list,enabled);
                check(label,after.commands.every((v,i)=>v===before.commands[i]));
            } catch (e) { check(label,false,e.stack); }
        }
        const valid = [
            '`title @a[name=\ue004X\ue005] title Pick a number.`',
            '`title ${read(0)} title Open your inventory.`',
            '`title @s title Good morning ${String(read(1))}!`',
        ];
        const {before,after} = replay(valid,enabled);
        check('#357 ordinary private glyphs and genuine arguments still work, runtime '+enabled,
            after.commands[0].startsWith('titleraw @a[name=\ue004X\ue005] title ') &&
            after.commands[1].startsWith('titleraw Alex title ') &&
            (enabled ? after.commands[2].includes('"translate"') && after.commands[2].includes('Alex')
                : after.commands[2]===before.commands[2]));
    }

    // 旧版能提取部分碰撞命令。回填时漏掉它会让之后的中文译文前移。
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Marker',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'3571':'3572')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/marker.js'}]:[{type}]});
    const first = 'title @s title Open \ue0040\ue005 your inventory.';
    const rows = values => '## ==== addon-i18n ====\n' + values.map((v,i) =>
        'script.marker.command'+(i?'_'+i:'')+'='+v+'\n').join('');
    const zh = rows(['打开背包','早上好','再见']);
    const en = rows([first.slice('title @s title '.length),'Good morning!','See you later!']);
    for (const injectRuntime of [false,true]) for (const bilingual of [false,true]) {
        for (const quote of ['"', '`']) {
            const src = 'p.runCommand('+quote+first+quote+');\n' +
                'p.runCommand("title @s title Good morning!");\np.runCommand("title @s title See you later!");';
            const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
                [file,src],['RP/texts/zh_CN.lang',zh]]);
            if (bilingual) fs.writeText('RP/texts/en_US.lang',en);
            await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime});
            const after = run(await fs.readText(file)).commands;
            const saved = NS.parseLang(await fs.readText('RP/texts/zh_CN.lang'));
            const shown = after.slice(1).map(cmd => saved.get(JSON.parse(cmd.slice('titleraw @s title '.length)).rawtext[0].translate));
            check('#357 保留冲突命令及相邻译文 '+quote+' 注入='+injectRuntime+' 双语='+bilingual,
                after[0]===first && saved.get('script.marker.command')==='打开背包' &&
                shown.length===2 && shown[0]==='早上好' && shown[1]==='再见');
        }
    }
};
