const vm = require('node:vm');

module.exports = async function commandHistory(NS, MemFS, check) {
    const key = 'script.demo.command', extra = 'script.extra.command';
    const mark = '## ==== addon-i18n ====\n';
    const rows = (...values) => mark + values.map((v, i) => (i ? key + '_' + i : key) + '=' + v + '\n').join('');
    const manifest = type => JSON.stringify({format_version:2, header:{
        name:'Chimes', description:'Demo', version:[1,0,0],
        uuid:(type === 'data' ? '3543' : '3544') + 'def0-dddd-4222-bbbb-0123456789ab'
    }, modules:type === 'data' ? [{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}] : [{type}]});
    const a = 'Welcome ${read(0)} and @p!', b = 'Welcome @p and ${read(1)}!', far = 'Farewell @p and @s!';
    const old = 'Welcome \ue0000\ue001 and %1$s!', other = 'Welcome %1$s and \ue0000\ue001!';
    const clean = 'Welcome %1$s and %2$s!', farewell = 'Farewell %1$s and %2$s!';
    const zh = '甲\ue0000\ue001与%1$s', zh2 = '乙%1$s与\ue0000\ue001', bye = '再见%1$s和%2$s';
    async function run(commands, previous = {}, split = false, reverse = false) {
        const title = (body, target = '@s') => 'p.runCommand(`title ' + target + ' title ' + body + '`);';
        const scripts = [['BP/scripts/demo.js', commands.map(c => title(c)).join('\n')]];
        if (Array.isArray(split)) scripts.push(['BP/scripts/extra.js', split.map(c => title(c)).join('\n')]);
        else if (split) scripts.push(['BP/scripts/extra.js', title(a, '${read(2)}')]);
        const fs = new MemFS([['BP/manifest.json', manifest('data')], ['RP/manifest.json', manifest('resources')],
            ...(reverse ? [...scripts].reverse() : scripts)]);
        const path = lang => 'RP/texts/' + lang + '.lang';
        for (const lang of ['en_US','zh_CN']) if (previous[lang]) fs.writeText(path(lang), previous[lang]);
        const {ctx} = await NS.runPipeline(fs, {targetLangs:['en_US','zh_CN']});
        const keys = [];
        for (const [file] of scripts) {
            const js = fs.files.get(file);
            acorn.parse(js, {sourceType:'module', ecmaVersion:'latest'});
            vm.runInNewContext(js, {read:i => ['Alex','Bob','@s'][i],
                p:{runCommand:c => keys.push(JSON.parse(c.slice(c.indexOf('{'))).rawtext[0].translate)}});
        }
        const en_US = fs.files.get(path('en_US')), zh_CN = fs.files.get(path('zh_CN'));
        return {keys, en_US, zh_CN, en:NS.parseLang(en_US), zh:NS.parseLang(zh_CN),
            warned:k => ctx.warnings.some(w => w.includes(k))};
    }
    const fresh = (r, k) => r.en.get(k) === clean && r.zh.get(k) === clean;

    let previous = {zh_CN:rows(zh, bye)}, ok = true;
    for (let i = 0; i < 3; i++) {
        const r = await run([a, far], {zh_CN:previous.zh_CN});
        ok &&= r.zh.get(key) === zh && !r.en.has(key) && r.warned(key) && fresh(r, r.keys[0]) &&
            r.keys[1] === key + '_1' && r.zh.get(r.keys[1]) === bye && r.en.get(r.keys[1]) === farewell;
        previous = r;
    }
    check('#354 仅中文连续回填不借用下一条参数数量相同的译文', ok);

    const selector = 'Welcome @p and @s!', selected = '选择%1$s和%2$s';
    const added = await run([a,selector,far], {zh_CN:rows(zh,bye)});
    check('#354 同文选择器为新增项时保留下一句旧译', fresh(added, added.keys[0]) &&
        fresh(added, added.keys[1]) && added.zh.get(added.keys[2]) === bye);
    const existing = await run([a,far,selector], {zh_CN:rows(zh,bye,selected)});
    check('#354 同文选择器已有译稿时保留中间一句旧译', existing.keys[0] === existing.keys[2] &&
        existing.zh.get(existing.keys[0]) === selected && existing.zh.get(existing.keys[1]) === bye);

    const ambiguous = await run([a,b,far], {en_US:rows(old,other,farewell), zh_CN:rows(zh,zh2,bye)});
    check('#354 两个旧稿折叠为同文时不借用第三条正常译文',
        ambiguous.keys.slice(0,2).every(k => fresh(ambiguous,k)) && ambiguous.zh.get(ambiguous.keys[2]) === bye &&
        ambiguous.zh.get(key) === zh && ambiguous.zh.get(key + '_1') === zh2);

    for (const note of ['##note', '\t#note']) {
        const r = await run([a], {en_US:rows(old + note), zh_CN:rows(zh + note)});
        check('#354 保留行尾注释并更新其前的旧标记 ' + note, r.keys[0] === key &&
            r.en_US.includes(key + '=' + clean + note) && r.zh_CN.includes(key + '=甲%1$s与%2$s' + note));
    }
    const padded = v => mark + '  ' + key + ' =' + v + '\t#note\r\n';
    const spaced = await run([a], {en_US:padded(old), zh_CN:padded(zh)});
    check('#354 行首缩进不阻止旧命令回填', spaced.keys[0] === key && spaced.en.get(key) === clean &&
        spaced.zh_CN.includes('  ' + key + ' =甲%1$s与%2$s\t#note'));
    for (const token of ['%s', '%2$d', '\ue0022\ue003', '\ue0040\ue005']) {
        const draft = zh + '和' + token;
        const r = await run([a], {en_US:rows(old), zh_CN:rows(draft)});
        check('#354 额外参数不迁移且保留手稿 ' + JSON.stringify(token),
            fresh(r,r.keys[0]) && r.zh.get(key) === draft && r.warned(key));
    }

    for (const body of [b, 'Welcome @p and @s!', 'Welcome ${read(1)} and ${read(0)}!']) {
        let prior = {en_US:rows(old), zh_CN:rows(zh)}, stable = true;
        for (const pair of [[a,body], [body,a], [a,body]]) {
            const r = await run(pair,prior);
            stable &&= r.warned(key) && r.zh.get(key) === zh && r.keys.every(k => fresh(r,k)) &&
                r.keys[0] === r.keys[1] && (!prior.keys || prior.keys[0] === r.keys[0]);
            prior = r;
        }
        check('#354 单条旧稿新增同文后换序不迁移给相邻命令 ' + body, stable);
    }

    const pair = (v,w) => rows(v) + extra + '=' + w + '\n';
    let prior = {en_US:pair(old,old.replace('\ue0000','\ue0001')), zh_CN:pair(zh,'乙\ue0001\ue001与%1$s')};
    let stable = true;
    for (const reverse of [false,true,false]) {
        const r = await run([a], prior, true, reverse);
        stable &&= r.keys[0] === key && r.keys[1] === extra && r.en.get(key) === clean && r.en.get(extra) === clean &&
            r.zh.get(key) === '甲%1$s与%2$s' && r.zh.get(extra) === '乙%1$s与%2$s';
        prior = r;
    }
    check('#354 不同脚本修复后同文，换序仍各自使用原稿', stable);

    // 正常命令和旧版已经合并的同文命令都不能挤占另一份脚本的译文。
    const shared = await run([a, far], {zh_CN:rows(zh, bye) + extra + '=写%1$s或%2$s!\n'},
        [far, 'Write ${read(0)} or ${read(1)}!']);
    check('#354 普通同文跨脚本共享，保留第二个脚本自己的译文',
        shared.keys[1] === shared.keys[2] && shared.zh.get(shared.keys[2]) === bye &&
        shared.keys[3] === extra && shared.zh.get(extra) === '写%1$s或%2$s!');
    const tail = await run([selector, a, 'Congratulations!'], {zh_CN:rows(selected, zh, '祝贺!')});
    check('#354 同文的混合标题不挤掉后面的静态标题', tail.keys[0] === tail.keys[1] &&
        tail.zh.get(tail.keys[0]) === selected && tail.zh.get(tail.keys[2]) === '祝贺!');
    const inner = await run([a, 'Now @a[tag=${read(1)}] go home!'], {zh_CN:rows(zh, '现在%1$s回家!')});
    check('#354 只在选择器内插值的标题沿用正常翻译', inner.zh.get(inner.keys[1]) === '现在%1$s回家!');
    for (const reverse of [false,true]) {
        const repeated = await run([a], {zh_CN:pair(zh,bye)}, [a,far], reverse);
        check('#354 两个脚本共享旧式标题时不误认另一句 ' + (reverse ? '逆序' : '正序'),
            repeated.keys[1] !== extra && repeated.keys[2] === extra && repeated.zh.get(extra) === bye);
    }
};
