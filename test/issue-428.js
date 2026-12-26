const vm = require('node:vm');

module.exports = async function displayOptions(NS, MemFS, check) {
    const name = 'BP/scripts/main.js';
    const intro = 'const known = ["Approaching the gates", "Your village is under attack"];';
    const source = [
        intro,
        'function show(p, subtitle, tooltip, next) {',
        '  p.onScreenDisplay.setTitle("Incoming attack", { subtitle, fadeInDuration: 10, stayDuration: next() });',
        '  p.onScreenDisplay.setTitle("Incoming attack", { subtitle: next(), fadeOutDuration: 20 });',
        '  p.toggle("Alert sound", { tooltip /* help */, defaultValue: true });',
        '  p.textField("Village name", "Enter a name", { tooltip });',
        '  p.slider("Sound volume", 0, 4, { tooltip, valueStep: 1 });',
        '  p.dropdown("Select a mode", ["Hard mode", "Easy mode"], { tooltip });',
        '  return { subtitle, tooltip };',
        '}',
    ].join('\n');
    for (const injectRuntime of [true, false]) {
        const ctx = new NS.ExtractContext();
        const { content } = NS.processScript(source, name, ctx, { injectRuntime });
        const label = '#428 ' + (injectRuntime ? '启用注入 ' : '关闭注入 ');
        let api;
        try {
            globalThis.acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
            api = vm.runInNewContext(content + '\n({show, known})', {}, { timeout: 2000 });
        } catch (e) { check(label + '简写选项生成合法脚本', false, e.message); continue; }
        check(label + '简写选项生成合法脚本', true);
        const key = text => [...ctx.entries].find(([, row]) => row.value === text)?.[0];
        const matches = (message, text) => injectRuntime
            ? !!key(text) && message?.rawtext?.[0]?.translate === key(text)
            : message === text;
        const calls = [], record = (...args) => calls.push(args.at(-1));
        const player = { onScreenDisplay: { setTitle: record }, toggle: record, textField: record, slider: record, dropdown: record };
        const [subtitle, tooltip] = api.known;
        let reads = 0;
        const copy = api.show(player, subtitle, tooltip, () => ++reads === 1 ? 80 : subtitle);
        check(label + '副标题保留原属性名、动画参数及求值次数',
            calls.length === 6 && matches(calls[0].subtitle, subtitle) && calls[0].fadeInDuration === 10 &&
            calls[0].stayDuration === 80 && calls[1].fadeOutDuration === 20 && reads === 2);
        check(label + '显式副标题的表达式仍能执行', matches(calls[1].subtitle, subtitle));
        check(label + '四种表单的简写 tooltip 与默认值均保留',
            calls.slice(2).every(o => matches(o.tooltip, tooltip)) && calls[2].defaultValue && calls[4].valueStep === 1);
        check(label + '非显示对象和注释不变', copy.subtitle === subtitle && copy.tooltip === tooltip && content.includes('/* help */'));
        if (!injectRuntime) check(label + '保持原简写', content.includes('{ subtitle, fadeInDuration') && content.includes('{ tooltip /* help */'));
        calls.length = 0;
        const raw = { rawtext: [{ text: 'Original' }] };
        api.show(player, raw, '', () => 1);
        check(label + '已有原始消息与空提示不被二次包装', calls[0].subtitle === raw && calls[2].tooltip === '');
    }

    const manifest = (type, i) => JSON.stringify({
        format_version: 2, header: { name: type, version: [1, 0, 0], description: type, uuid: '10000000-0000-4000-8000-00000000000'+i },
        modules: [{ type }],
    });
    const program = 'export function show(p,subtitle){p.onScreenDisplay.setTitle("Incoming attack",{subtitle,fadeInDuration:10})}';
    const files = new MemFS([['BP/manifest.json', manifest('data',1)], ['RP/manifest.json', manifest('resources',2)], [name,program]]);
    await NS.runPipeline(files, { targetLangs: ['en_US','zh_CN'], processScripts: true, injectRuntime: true });
    const result = await files.readText(name);
    try {
        globalThis.acorn.parse(result, { ecmaVersion: 'latest', sourceType: 'module' });
        check('#428 完整管线保留并映射简写副标题', /subtitle:\s*\w+\.M\(subtitle\)/.test(result));
    } catch (e) { check('#428 完整管线保留并映射简写副标题', false, e.message); }
};
