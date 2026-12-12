const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function loreVersions(NS, MemFS, check) {
    const manifest = (type, id, version) => JSON.stringify({
        format_version: 2,
        header: { name: 'Garden', description: 'A garden', uuid: '11111111-1111-1111-1111-11111111111' + id, version: [1, 0, 0] },
        modules: [{ type, uuid: '22222222-2222-2222-2222-22222222222' + id, version: [1, 0, 0] }],
        dependencies: version ? [{ module_name: '@minecraft/server', version }] : [],
    });
    const source = [
        'const room = {room_name:"Library Hall"};',
        'function give(it) { it.setLore([`${room.room_name} Special Item`]); }',
        'function owns(it) { return it.getLore()[0] === `${room.room_name} Special Item`; }',
    ].join('\n');
    const run = async (version, other, zh) => {
        const fs = new MemFS([['BP/manifest.json', manifest('data', 1, version)],
            ['BP/scripts/rooms.js', source], ['RP/manifest.json', manifest('resources', 2)]]);
        if (other) {
            fs.writeText('Other/manifest.json', manifest('data', 3, other));
            fs.writeText('Other/scripts/legacy.js', 'function give(it) { it.setLore(["A different label"]); }');
        }
        if (zh) fs.writeText('RP/texts/zh_CN.lang', zh);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true });
        const js = await fs.readText('BP/scripts/rooms.js');
        acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
        const api = vm.runInNewContext(js + '\n({give,owns})', {}, { timeout: 1000 });
        let line;
        const item = { setLore(v) { line = v[0]; }, getLore() { return ['']; }, getRawLore() { return [line]; } };
        api.give(item);
        return { line, owns: api.owns, item, js, zh: await fs.readText('RP/texts/zh_CN.lang'),
            legacy: other && await fs.readText('Other/scripts/legacy.js') };
    };
    const old = await run('1.15.0');
    const saved = old.zh.replace('=%1$s Special Item', '=%1$s 特殊物品').replace('=Library Hall', '=图书馆');
    const a = await run([2, 10, 0], null, saved);
    const part = a.line.rawtext?.[0];
    const zh = NS.parseLang(a.zh);
    check('#195 数组版本复用旧版模板及房间名，并保留仅中文回填',
        part?.translate === 'script.rooms.fmt' && zh.get(part.translate) === '%1$s 特殊物品' &&
        part.with.rawtext[0].rawtext[0].translate === 'script.rooms.str' && zh.get('script.rooms.str') === '图书馆');
    check('#195 任务物品读回保留原身份、兼容旧存档并拒绝其他物品',
        a.owns(a.item) && a.owns({ getLore: () => ['Library Hall Special Item'] }) &&
        !a.owns({ getLore: () => ['Other Hall Special Item'] }));
    for (const v of [[2, 2, 0], '2.10.0', 'beta']) {
        const current = await run(v);
        assert.ok(current.line.rawtext?.[0].translate && current.owns(current.item), String(v));
    }
    for (const v of [[2, 1, 99], [1, 15, 0], [2, 10], [2, '10', 0], [2, 10, -1], '1.15.0']) {
        const legacy = await run(v);
        assert.equal(legacy.line, 'Library Hall Special Item');
        assert.ok(!legacy.js.includes('__i18n.GL('));
    }
    const mixed = await run([2, 10, 0], '1.15.0');
    check('#195 新旧 API 能力按行为包隔离，保留旧版纯文本',
        !!mixed.line.rawtext && mixed.legacy.includes('it.setLore(["A different label"])'));
};
