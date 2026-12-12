module.exports = async function collectionHistory(NS, MemFS, check) {
    const manifest = type => JSON.stringify({ format_version: 2,
        header: { name: 'Example', description: 'Example data', uuid: '10000000-1111-2222-3333-44444444444' + type.length, version: [1, 0, 0] },
        modules: [{ type }] });
    const rows = { cat: 'Forest Cat', owl: 'White Owl', bee: 'Honey Bee' };
    const table = Object.fromEntries(Object.entries(rows).map(([id, name]) =>
        [id, { id, name, price: 20, tier: 0, income: 5, blurb: 'Meet the ' + name + ' here.' }]));
    const config = 'export const RARITY = [{ name: "Very rare" }];\nexport const BRAINROTS = ' +
        JSON.stringify(table) + ';\nexport const ORDER = ' + JSON.stringify(Object.keys(rows)) + ';';
    const src = Object.entries(rows).map(([id, name]) => 'entity.bh:' + id + '.name=' + name + '\n').join('');
    const run = async (zh, en = src, code = config) => {
        const path = 'BP/scripts/config.js';
        const fs = new MemFS([['BP/manifest.json', manifest('data')], ['RP/manifest.json', manifest('resources')],
            ['RP/texts/en_US.lang', en], [path, code],
            ['BP/scripts/bases.js', 'function spawn(d,item,pos){ d.spawnEntity("bh:" + item[0], pos); }'],
            ['BP/scripts/ui.js', 'export function openItem(it,f){ const b=BRAINROTS[it[0]]; f.title(b.name); }']]);
        if (zh) fs.writeText('RP/texts/zh_CN.lang', zh);
        await NS.runPipeline(fs, { targetLangs: ['en_US', 'zh_CN'], processScripts: true, injectRuntime: true });
        const js = await fs.readText(path);
        acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
        const raw = await fs.readText('RP/texts/zh_CN.lang');
        return { js, raw, zh: NS.parseLang(raw), en: await fs.readText('RP/texts/en_US.lang') };
    };
    const first = await run();
    const keys = Object.values(rows).map(name => [...first.zh].find(([k,v]) => k.startsWith('script.config.str') && v === name)?.[0]);
    const labels = ['收藏猫', '收藏鸮', '收藏蜂'];
    const line = (t,k,v) => t.replace(new RegExp('^' + k.replace(/\./g, '\\.') + '=.*\\r?\\n?', 'm'), v ? k + '=' + v + '\n' : '');
    const marked = keys.reduce((t, k, i) => line(t, k, labels[i]), line(first.raw, 'entity.bh:owl.name', '实体鸮'));
    const linked = (r,i,k) => r.js.includes(JSON.stringify([Object.values(rows)[i], k]));
    const bi = await run(marked, first.en), zh = await run(marked);
    const again = await run(zh.raw);
    check('#290 双语和仅中文的收藏名称均沿用原键，且与同名实体译文独立',
        keys.every(Boolean) && [bi, zh, again].every(r => r.zh.get('entity.bh:owl.name') === '实体鸮' &&
            keys.every((k,i) => linked(r,i,k) && r.zh.get(k) === labels[i])));
    const gap = await run(line(marked, keys[1]));
    const missing = await run(line(line(marked, keys[1]), 'entity.bh:owl.name'));
    check('#290 缺译只回退相应 ID 的实体名称或原文，后续译文不移位',
        linked(gap, 1, 'entity.bh:owl.name') && linked(missing, 1, keys[1]) && missing.zh.get(keys[1]) === rows.owl &&
        [gap, missing].every(r => [0, 2].every(i => linked(r,i,keys[i]) && r.zh.get(keys[i]) === labels[i])));
    const legacy = await run(keys.reduce((t,k) => line(t,k), marked));
    const mismatch = await run(marked, src, config.replace('"id":"owl"', '"id":"dove"'));
    check('#290 兼容只译实体的旧文件，ID 不匹配的表继续走原有查找',
        linked(legacy, 1, 'entity.bh:owl.name') && linked(mismatch, 1, 'entity.bh:owl.name'));
};
