const vm = require('node:vm');

module.exports = function dynamicTranslate(NS, check) {
    const source = [
        'function rows(entry, next) {',
        '  const parts = [{ text: "§r" }];',
        '  parts.push({ translate: `guide.page.${entry.id}.point${next()}` });',
        '  parts.unshift({ "translate": "guide.page." + entry.id + ".title" });',
        '  parts.push({ translate: `§8- ${entry.label} (${entry.count})` });',
        '  return { rawtext: parts };',
        '}',
    ].join('\n');
    const ctx = new NS.ExtractContext({ knownKeys: new Set(['guide.page.apple.point2', 'guide.page.apple.title']) });
    const { content } = NS.processScript(source, 'BP/scripts/pages.js', ctx, { injectRuntime: true });
    acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
    const rows = vm.runInNewContext(content + '\nrows', {}, { timeout: 1000 });
    const calls = [];
    const entry = { get id() { calls.push('id'); return 'apple'; }, label: 'Fruit', count: 4 };
    const { rawtext } = rows(entry, () => { calls.push('index'); return 2; });
    check('#189 动态翻译键保持单节点，push 与 unshift 各参数只按原顺序求值一次',
        JSON.stringify(rawtext.slice(0, 3)) === JSON.stringify([
            { translate: 'guide.page.apple.title' }, { text: '§r' }, { translate: 'guide.page.apple.point2' },
        ]) && calls.join(',') === 'id,index,id');
    check('#189 普通显示句式仍按文本及参数处理，动态键不进入译表',
        rawtext.slice(3).map(x => x.text).join('') === '§8- Fruit (4)' &&
        ![...ctx.entries.values()].some(v => v.value.includes('guide.page.')));
};
