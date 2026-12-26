// 只用合成词典跑完整流程。实际原版文件可另用 build-vanilla-1905.js 校验。
module.exports = async function vanillaEnglish(NS, MemFS, check) {
    const { signature, build } = require('./build-vanilla-1905');
    const original = NS.vanillaEnglish1905;
    const ids = new Set(original?.rows.match(/.{16}/g));
    check('#439 索引逐对匹配原版菜单、物品和名称，不匹配定制值', ids.size === 6765 &&
        ids.has(signature('menu.play', 'Play')) && ids.has(signature('item.diamond.name', 'Diamond')) &&
        ids.has(signature('entity.creeper.name', 'Creeper')) && !ids.has(signature('entity.creeper.name', 'Test mascot')));
    const ref = new Map([['menu.play','Play'], ['item.diamond.name','Diamond'], ['entity.creeper.name','Creeper'],
        ['action.interact.sit','Sit'], ['sample.test','Use %1$s with %s'], ['example.sender','Contact the courier'],
        ['example.space','Space '], ['feedbackScreen.helpLink','Open help'], ...Array.from({length: 132}, (_,i) => ['sample.'+i, 'Sample '+i])]);
    const marker = '## ==== addon-i18n ==== ', fill = marker + '从其他语言补全（待翻译）';
    const rows = m => [...m].map(([k,v]) => k+'='+v).join('\n');
    const edited = new Map(ref);
    edited.set('entity.creeper.name','Test mascot');
    edited.set('example.space','Space');
    edited.set('map.other','Diamond');
    const input = rows(edited).replace('sample.7=Sample 7\n','sample.7=Sample 7\t# seven\n');
    const manifest = i => JSON.stringify({format_version:2,header:{name:'Archive '+i,description:'Test world',
        uuid:'43900000-0000-4000-8000-00000000000'+i},modules:[{type:'resources'}]});
    const run = async (en = input, zh = '', options = {}, more = {}) => {
        const fs = new MemFS([['A/manifest.json',manifest(1)], ['A/texts/en_US.lang',en],
            ['B/manifest.json',manifest(2)], ['B/texts/en_US.lang','menu.play=Play\nsample.1=Sample 1'],
            ...Object.entries({...more,...(zh ? {zh_CN:zh} : {})}).map(([l,v]) => ['A/texts/'+l+'.lang',v])]);
        const result = await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['en_US','zh_CN','fr_FR'],...options});
        const read = (l,p='A') => fs.files.get(p+'/texts/'+l+'.lang') || '';
        return {en:read('en_US'),zh:read('zh_CN'),map:NS.parseLang(read('zh_CN')),fr:NS.parseLang(read('fr_FR')),
            second:NS.parseLang(read('zh_CN','B')),csv:result.workbook['strings.csv']};
    };
    try {
        NS.vanillaEnglish1905 = build(NS, ref);
        const first = await run();
        check('#439 原版英文仍在英文文件，未覆盖其他客户端语言', first.en.startsWith(input) &&
            !first.map.has('menu.play') && !first.fr.has('item.diamond.name') && !first.map.has('sample.test'));
        check('#439 作者改名、增键和尾空格差异均可翻译', first.map.get('entity.creeper.name')==='Test mascot' &&
            first.map.get('map.other')==='Diamond' && first.map.get('example.space')==='Space' &&
            first.csv.includes('Test mascot,A/texts/') && !first.csv.includes('menu.play,Play,A/texts/') &&
            first.csv.includes('menu.play,Play,B/texts/') && !first.csv.includes('sample.32'));
        check('#439 旁包单独补全，不共享匹配结果',first.second.get('menu.play')==='Play' && first.second.has('sample.1'));
        const tiny = await run('menu.play=Play\nitem.diamond.name=Diamond');
        const unrelated = await run('menu.play=Play\n'+rows(new Map([...ref].map(([k,v])=>['x.'+k,v]))));
        check('#439 普通短表及同等规模的非原版词表仍补全',tiny.map.has('menu.play') && unrelated.map.has('menu.play'));
        const version = await run(input.replace('feedbackScreen.helpLink=','archive.other='));
        check('#439 未匹配版本特征的近似词表沿用原行为', version.map.get('menu.play')==='Play');
        const update = await run(input.replace('menu.play=Play','menu.play=Start trial'),fill+'\nmenu.play=Play\n');
        check('#439 作者改名后刷新旧自动副本', update.map.get('menu.play')==='Start trial' &&
            update.csv.includes('menu.play,Start trial,A/texts/'));
        const mixed = await run(input,'menu.play=进入\nitem.diamond.name=Diamond\nexample.sender=Contact the courier\n'+
            'action.interact.sit=坐\n',{removeJunkLang:true});
        check('#439 保留原有简中，包括与英文恰好相同的多词条及黑名单重叠项',
            mixed.zh.startsWith('menu.play=进入\nitem.diamond.name=Diamond\nexample.sender=Contact the courier\naction.interact.sit=坐\n'));
        const old = 'sample.0=Sample 0\r\n'+fill+'\r\nmenu.play=Play\r\nitem.diamond.name=宝石\r\n'+
            'sample.7=Sample 7\t# seven\r\nsample.8=Sample 8\t# 手工\r\nsample.9=Sample 9 \r\n'+
            marker+'自动提取（源语言 en_US，待翻译）\r\nsample.10=Sample 10\r\n';
        const cleaned = await run(input,old);
        check('#439 只清理旧补全段中未改动的原版副本',!cleaned.map.has('menu.play') && !cleaned.map.has('sample.7') &&
            cleaned.map.get('item.diamond.name')==='宝石' && cleaned.map.has('sample.0') &&
            cleaned.zh.includes('sample.8=Sample 8\t# 手工') && cleaned.map.get('sample.9')==='Sample 9 ' && cleaned.map.has('sample.10'));
        const fixed = NS.fixMixedPlaceholders(ref.get('sample.test'));
        const before = input.replace(ref.get('sample.test'),fixed)+'\n'+marker+'自动提取（源语言 en_US）\n';
        const oldTest = fill+'\nsample.test='+ref.get('sample.test')+'\n';
        const both = await run(before,oldTest), one = await run(input,oldTest.replace(ref.get('sample.test'),fixed));
        check('#439 双语及单语旧稿兼容旧版自动编号',!both.map.has('sample.test') && !one.map.has('sample.test'));
        const next = await run(cleaned.en,cleaned.zh);
        check('#439 重导不复活原版副本，不覆盖译文',!next.map.has('menu.play') && next.map.get('item.diamond.name')==='宝石');
        const manual = await run(input,'',{sourceLang:'ja_JP',removeJunkLang:false},{ja_JP:'menu.play=はじめる'});
        check('#439 手动指定源的独有值沿用，回退的原版英文仍不复制',manual.map.get('menu.play')==='はじめる' &&
            !manual.map.has('item.diamond.name'));
        const tail = await run(input,fill+'\nmenu.play=Play ');
        const repeat = await run(tail.en,tail.zh);
        check('#439 保留文件最后一行的手工尾空格，避免重导时误认原版副本',
            tail.map.get('menu.play')==='Play ' && repeat.map.get('menu.play')==='Play ');
        const off = await run(input,old,{fillMissing:false});
        check('#439 关闭补全保留输入数据，不另清理旧补全段',off.map.get('menu.play')==='Play' && !off.map.has('entity.creeper.name'));
    } finally {
        NS.vanillaEnglish1905 = original;
    }
};
