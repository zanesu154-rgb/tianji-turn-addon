const vm = require('node:vm');

module.exports = async function sharedTitles(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2, header:{
        name:'Chimes', description:'Demo', version:[1,0,0],
        uuid:(type === 'data' ? '3710' : '3711') + 'def0-dddd-4222-bbbb-0123456789ab'
    }, modules:type === 'data' ? [{type},{type:'script',language:'javascript',entry:'scripts/main.js'}] : [{type}]});
    const path = name => 'BP/scripts/' + name + '.js', lang = id => 'RP/texts/' + id + '.lang';
    const title = text => 'p.runCommand(`title @s title ' + text + '`);';
    async function run(files, previous = {}, reverse = false, injectRuntime = true) {
        const scripts = Object.entries(files).map(([name, list]) => [path(name), list.map(title).join('\n')]);
        const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            ...(reverse ? scripts.reverse() : scripts)]);
        for (const id of ['en_US','zh_CN']) if (previous[id]) fs.writeText(lang(id), previous[id]);
        const {ctx} = await NS.runPipeline(fs, {targetLangs:['en_US','zh_CN'],injectRuntime});
        const keys = {};
        for (const name of Object.keys(files)) {
            keys[name] = [];
            const js = fs.files.get(path(name));
            acorn.parse(js, {sourceType:'module',ecmaVersion:'latest'});
            vm.runInNewContext(js, {p:{runCommand:cmd => {
                keys[name].push(cmd.includes('{') ? JSON.parse(cmd.slice(cmd.indexOf('{'))).rawtext[0].translate : null);
            }}, read:i => ['Alex','Bob'][i]});
        }
        const en_US = fs.files.get(lang('en_US')), zh_CN = fs.files.get(lang('zh_CN'));
        return {keys,en_US,zh_CN,zh:NS.parseLang(zh_CN),en:NS.parseLang(en_US),warnings:ctx.warnings};
    }
    const a = 'Welcome ${read(0)} and @p!', b = 'Farewell @p and @s!', c = 'Goodbye @s and @p!';
    const f = 'Congratulations!', g = 'This is a new day!';
    const main = 'script.main.command', other = 'script.other.command';
    const source = 'Farewell %1$s and %2$s!', bye = '再见 %2$s 和 %1$s！', second = '别了 %1$s 和 %2$s！';
    const rows = (...lines) => '## ==== addon-i18n ====\n' + lines.join('\n') + '\n';
    const files = {main:[f,b,b],other:[b,c,g],third:[b,c]};
    const first = await run(files);
    check('#371 首次转换仍共用标题键', first.keys.main[1] === main + '_1' &&
        first.keys.main[2] === first.keys.other[0] && first.keys.other[0] === first.keys.third[0] &&
        first.keys.other[1] === first.keys.third[1]);
    const zh_CN = first.zh_CN.replace(source,bye).replace('Goodbye','告别').replace(f,'恭喜！').replace(g,'新的一天！');
    // 只有中文且缺一行时，仍可确认完整原脚本或编号唯一的行。
    const pair = {main:[b],other:[b,c]};
    for (const reverse of [false,true]) {
        const order = reverse ? '逆序' : '正序';
        const gap = await run(pair,{zh_CN:rows(main + '=' + bye)},reverse);
        check('#371 仅中文' + order + '缺相邻标题仍保留原脚本的共享键',
            gap.keys.main[0] === main && gap.keys.other[0] === main && gap.zh.get(main) === bye &&
            gap.zh.get(gap.keys.other[1]) === 'Goodbye %1$s and %2$s!');
        const unique = await run({main:[b],other:[b,'Open gate @s!']},{zh_CN:rows(other + '=开门 %1$s！')},reverse);
        check('#371 仅中文' + order + '缺共享标题时不借用不同编号的旧行',
            unique.keys.other[1] === other && unique.zh.get(other) === '开门 %1$s！' &&
            unique.zh.get(unique.keys.other[0]) === source && unique.zh.get(unique.keys.main[0]) === source);
    }
    // 先导入 main 丢掉 main 行，与先导入 other 丢掉 other_1 行，
    // 均可能只剩 other；两种历史的该键分别属于 Goodbye 和 Farewell。
    const unknown = '一路平安 %1$s 和 %2$s！';
    const partial = await run(pair,{zh_CN:rows(other + '=' + unknown)},true);
    check('#371 仅中文缺行且编号相同时，提示并保留旧稿，不按导入顺序借用',
        partial.zh.get(other) === unknown && partial.warnings.some(w => w.includes(other)) &&
        partial.zh.get(partial.keys.main[0]) === source && partial.zh.get(partial.keys.other[0]) === source &&
        partial.zh.get(partial.keys.other[1]) === 'Goodbye %1$s and %2$s!');
    let refill = partial.zh_CN.replaceAll('Farewell','再会').replaceAll('Goodbye','告辞'), safe = true;
    for (const reverse of [false,true,false]) {
        const r = await run(pair,{zh_CN:refill},reverse);
        safe &&= r.zh.get(other) === unknown && r.zh.get(r.keys.main[0]) === '再会 %1$s and %2$s!' &&
            r.zh.get(r.keys.other[0]) === '再会 %1$s and %2$s!' && r.zh.get(r.keys.other[1]) === '告辞 %1$s and %2$s!';
        refill = r.zh_CN;
    }
    check('#371 仅中文歧义行重新补译后三轮换序不串译',safe);
    for (const bilingual of [true,false]) {
        const kind = bilingual ? '双语' : '仅中文';
        const history = (en_US,zh_CN) => bilingual ? {en_US,zh_CN} : {zh_CN};
        let data = history(first.en_US,zh_CN), stable = true;
        for (const reverse of [true,false,true]) {
            const r = await run(files,data,reverse);
            stable &&= JSON.stringify(r.keys) === JSON.stringify(first.keys) &&
                r.en.get(main + '_1') === source && r.zh.get(main + '_1') === bye &&
                r.zh.get(main) === '恭喜！' && r.zh.get(other) === '告别 %1$s and %2$s!' &&
                r.zh.get(other + '_1') === '新的一天！';
            data = history(r.en_US,r.zh_CN);
        }
        check('#371 ' + kind + '连续换序保留共享标题、相邻标题及原有键名',stable);
        const h = 'Welcome @p and ${read(0)}!';
        const mixed = {main:[a,b],other:[h,b]};
        const seed = await run(mixed);
        const translated = seed.zh_CN.replace('Welcome','甲').replace('Welcome','乙').replace(source,bye);
        for (const reverse of [false,true]) {
            const r = await run(mixed,history(seed.en_US,translated),reverse);
            check('#371 ' + kind + (reverse ? '逆序' : '正序') + '只共用普通标题，各自的插值写法保留自己的译稿',
                r.zh.get(r.keys.main[0]) === '甲 %1$s and %2$s!' && r.zh.get(r.keys.other[0]) === '乙 %1$s and %2$s!' &&
                r.keys.main[1] === r.keys.other[1] && r.zh.get(r.keys.main[1]) === bye);
        }
        const saved = await run({main:[b],other:[b,c]});
        const previous = history(saved.en_US,saved.zh_CN.replace(source,bye).replace('Goodbye','告别'));
        const added = await run({main:[b],other:[b,c,g]},previous);
        check('#371 ' + kind + '相邻脚本新增一条静态标题不打散原有共享关系',
            added.keys.main[0] === added.keys.other[0] && added.zh.get(added.keys.main[0]) === bye &&
            added.zh.get(added.keys.other[1]) === '告别 %1$s and %2$s!' && added.zh.get(added.keys.other[2]) === g);
        if (bilingual) {
            for (const reverse of [false,true]) {
                const edited = await run({main:[c],other:[b,c]},previous,reverse);
                check('#371 双语' + (reverse ? '逆序' : '正序') + '正文变动时未修改的相邻标题不被借用',
                    edited.keys.main[0] === edited.keys.other[1] && edited.zh.get(edited.keys.main[0]) === '告别 %1$s and %2$s!' &&
                    edited.zh.get(edited.keys.other[0]) === source && edited.zh.get(main) === bye);
            }
        }
        const independent = await run({main:[b],other:[b]}, history(
            rows(main + '=' + source,other + '=' + source),rows(main + '=' + bye,other + '=' + second)),true);
        check('#371 ' + kind + '同文但有两份译稿时分别使用各自的键',
            independent.keys.main[0] === main && independent.keys.other[0] === other &&
            independent.zh.get(main) === bye && independent.zh.get(other) === second);
        const gone = await run({other:[b],third:[b]}, history(rows(main + '=' + source),rows(main + '=' + bye)),true);
        check('#371 ' + kind + '原脚本删除后其他脚本不认领旧译',
            gone.keys.other[0] === gone.keys.third[0] && gone.keys.other[0] !== main &&
            gone.zh.get(gone.keys.other[0]) === source);
        for (const reverse of [true,false]) {
            const uncertain = await run({main:[b],other:[b]}, history(
                rows(main + '=' + source,main + '_1=' + source),rows(main + '=' + bye,main + '_1=' + second)),reverse);
            check('#371 ' + kind + (reverse ? '逆序' : '正序') + '同一脚本有两条候选时保留旧稿并提示核对',
                uncertain.zh.get(main) === bye && uncertain.zh.get(main + '_1') === second &&
                uncertain.zh.get(uncertain.keys.other[0]) === source && uncertain.warnings.some(w => w.includes(main)));
        }
        for (const inject of [true,false]) {
            const old = rows(main + '=Welcome \ue0000\ue001 and %1$s!',main + '_1=' + source,other + '=Goodbye %1$s and %2$s!');
            const r = await run({main:[a,b],other:[b,c]},history(old,
                old.replace('Welcome','欢迎').replace(source,bye).replace('Goodbye','告别')),true,inject);
            check('#371 ' + kind + '与旧式脚本插值相邻，运行库' + (inject ? '开启' : '关闭'),
                r.keys.main[1] === main + '_1' && r.keys.other[0] === main + '_1' &&
                r.zh.get(main + '_1') === bye && r.zh.get(r.keys.other[1]) === '告别 %1$s and %2$s!');
        }
    }
};
