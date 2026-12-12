const assert = require('node:assert/strict');

module.exports = async function indexedTranslations(NS, MemFS, check) {
    const manifest = (type, id) => JSON.stringify({ format_version: 2,
        header: { name: 'Demo', description: 'Demo pack', uuid: '10000000-1111-2222-3333-44444444444' + id, version: [1, 0, 0] },
        modules: type === 'data' ? [{ type }, { type: 'script', language: 'javascript', entry: 'scripts/main.js' }] : [{ type }] });
    const dict = { EN: [['๑', 'Hidden row'], ['ตอนเช้า', 'Good morning'], ['๒', 'Private item'],
        ['๓', 'Good evening'], ['๔', 'Another item'], ['๕', 'Stay safe']], ES: ['Buenos días', 'Solo tabla'],
        TW: ['早安', '資料表'], JA: ['おはよう', '一覧表'], PT: ['Bom dia', 'Tabela privada'],
        XK: ['Good morning', 'Dictionary only'] };
    const keyFile = name => 'BP/scripts/lang_' + name.toLowerCase() + '.js';
    const main = Object.keys(dict).map(name => 'import { ' + name + ' } from "./lang_' + name.toLowerCase() + '.js";').join('\n') + '\n' + [
        'const XL = { es: ES, tw: TW, ja: JA, pt: PT };',
        'const buildEnRx = () => EN.map(([a,b]) => [a,b]);',
        'function buildXl(code){ const tbl = XL[code] ?? []; const out=[];',
        '  for(let i=0;i<XK.length;i++) { const en=XK[i], x=tbl[i]; out.push([en,x]); } return out; }',
        'function xl(s){ return buildXl("es").find(p=>p[0]===s)?.[1] ?? s; }',
        'function tr(s){ const pairs=buildEnRx(); return xl(s); }',
        'function show(p){ p.sendMessage("Good morning"); p.sendMessage("Other visible text");',
        '  p.sendMessage("Good evening"); p.sendMessage("Stay safe"); p.sendMessage("See\\nyou"); }',
    ].join('\n');
    const run = async (entry, short, previous, source) => {
        const fs = new MemFS([['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)]]);
        const originals = new Map();
        for (const [name, values] of Object.entries(dict)) {
            const text = 'export const ' + name + ' = ' + JSON.stringify(short && name === 'ES' ? values.slice(1) : values) + ';';
            fs.writeText(keyFile(name), text);
            originals.set(keyFile(name), text);
        }
        fs.writeText('BP/scripts/main.js', entry);
        if (previous) fs.writeText('RP/texts/zh_CN.lang', previous);
        if (source) fs.writeText('RP/texts/en_US.lang', source);
        const { workbook } = await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true });
        for (const f of fs.list().filter(f => f.endsWith('.js'))) acorn.parse(await fs.readText(f), { ecmaVersion: 'latest', sourceType: 'module' });
        const en = NS.parseLang(await fs.readText('RP/texts/en_US.lang'));
        const key = [...en].find(([, v]) => v === 'Good morning')?.[0];
        return { fs, originals, key, csv: workbook['strings.csv'], en, zh: await fs.readText('RP/texts/zh_CN.lang') };
    };
    const fresh = await run(main);
    check('#222 作者索引词库保持原字节，专用行不写到语言文件或工作表',
        [...fresh.originals].every(([p, text]) => fresh.fs.files.get(p) === text) &&
        ![...fresh.en.values()].includes('Dictionary only') && !fresh.csv.includes('Dictionary only'));
    const marked = fresh.zh.replace('=Good morning', '=早上好').replace('=Stay safe', '=保重');
    const refilled = await run(main, false, marked);
    check('#222 词库共享显示键继续翻译，普通文字照常提取',
        !!fresh.key && fresh.key === refilled.key && NS.parseLang(refilled.zh).get(fresh.key) === '早上好' &&
        (await fresh.fs.readText('BP/scripts/main.js')).includes(JSON.stringify(fresh.key)) && fresh.csv.includes('Other visible text'));
    const find = value => [...fresh.en].find(([, v]) => v === value)[0];
    const gap = await run(main, false, marked.replace(/^.*=Good evening\r?\n/m, ''));
    const values = NS.parseLang(gap.zh);
    check('#222 仅译文缺一行时独立回退，词库空位和转义换行不改变后续归属',
        gap.key === fresh.key && values.get(gap.key) === '早上好' && values.get(find('Stay safe')) === '保重' &&
        values.get(find('Good evening')) === 'Good evening' && gap.en.get(find('See\\nyou')) === 'See\\nyou');
    dict.EN.unshift(['๖', 'Inserted item']);
    const moved = await run(main, false, marked, await fresh.fs.readText('RP/texts/en_US.lang'));
    check('#222 双语回填中作者插入词库行仍按原文认回旧键',
        moved.key === fresh.key && NS.parseLang(moved.zh).get(moved.key) === '早上好' &&
        moved.en.get(find('Stay safe')) === 'Stay safe' && !moved.csv.includes('Inserted item'));
    for (const result of [await run(main.replace('return xl(s)', 'return s')), await run(main, true)]) {
        assert.ok(result.csv.includes('Dictionary only'), 'incomplete or unrelated tables must use the normal path');
    }
};
