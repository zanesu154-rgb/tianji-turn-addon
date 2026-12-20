module.exports = async function manifestColumns(NS, MemFS, check, readSyntheticWorld) {
    const manifest = (type, i) => ({
        format_version: 2,
        header: { name: 'Bridge, "Kit" ' + i, description: '§aFirst\nSecond ' + i,
            uuid: '41000000-1111-4222-8333-44444444444' + i, version: [1, 0, 0] },
        modules: [{ type, uuid: '41000001-1111-4222-8333-44444444444' + i, version: [1, 0, 0] }],
    });
    const open = 'The bridge is open to everyone.', closed = 'The bridge is closed today.';
    const dict = {
        es: [{ s: open, v: 'El puente está abierto a todos.' }, { s: closed, v: 'El puente está cerrado hoy.' }],
        vi: [{ s: open, v: 'Cây cầu mở cửa cho tất cả mọi người.' }, { s: closed, v: 'Cầu đóng cửa hôm nay.' }],
    };
    const options = { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true };
    for (const world of [false, true]) {
        const bp = world ? 'behavior_packs/BP/' : 'BP/', rp = world ? 'resource_packs/RP/' : 'RP/';
        const sheet = world ? 'packs_strings.csv' : 'strings.csv';
        for (const multi of [false, true]) {
            const fs = new MemFS(world ? readSyntheticWorld() : []);
            for (const [dir, kind, pack] of [[bp, 'behavior', manifest('data', 1)], [rp, 'resource', manifest('resources', 2)]]) {
                fs.writeText(dir + 'manifest.json', JSON.stringify(pack));
                if (world) fs.writeText('world_' + kind + '_packs.json',
                    JSON.stringify([{ pack_id: pack.header.uuid, version: pack.header.version }]));
            }
            if (multi) fs.writeText(bp + 'scripts/routes.js', 'export const D = ' + JSON.stringify(dict) + ';');
            const book = world ? (await NS.openWorld(fs, options)).workbook() : (await NS.runPipeline(fs, options)).workbook;
            const [head, ...rows] = NS.worldParseCsv(book[sheet].slice(1));
            const packs = rows.filter(r => r[3] === 'manifest');
            const has = (key, value, file) => packs.some(r => r[0] === key && r[1] === value && r[2] === file);
            check('#418 ' + sheet + (multi ? ' 多语言清单行补空列，保留原有译文' : ' 无其他译文时仍为四列'),
                head.length === (multi ? 7 : 4) && rows.every(r => r.length === head.length) &&
                packs.length === 4 && packs.every(r => r.slice(4).every(v => v === '')) &&
                [bp, rp].every((dir, i) => has('pack.name', 'Bridge, "Kit" ' + (i + 1), dir + 'manifest.json') &&
                    has('pack.description', '§aFirst\nSecond ' + (i + 1), dir + 'manifest.json')) &&
                (!multi || rows.some(r => r[1] === open && r[head.indexOf('existing_en_US')] === open &&
                    r[head.indexOf('existing_es_ES')] === dict.es[0].v && r[head.indexOf('existing_vi_VN')] === dict.vi[0].v)));
        }
    }
};
