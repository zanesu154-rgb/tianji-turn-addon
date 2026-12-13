const fs = require('node:fs');
const path = require('node:path');

module.exports = async function packSheet(NS, MemFS, check, readSyntheticWorld) {
    const dir = 'behavior_packs/Sample/', root = 'nested/world/';
    const fixture = p => fs.readFileSync(path.join(__dirname, 'fixture/BP', p));
    const files = readSyntheticWorld();
    files.set(dir + 'manifest.json', fixture('manifest.json'));
    const source = 'function show(e){e.nameTag="Same Label";}';
    const a = dir + 'scripts/main.js', b = dir + 'scripts/extra.js';
    files.set(a, source);
    files.set(b, source);
    const village = dir + 'structures/village.mcstructure';
    files.set(village, fixture('structures/village.mcstructure'));
    const mem = new MemFS([...files].map(([p,v]) => [root + p, v]));
    const s = await NS.openWorld(mem, { prunePacks:false });
    const before = await mem.readText(root+a);
    const parse = t => NS.worldParseCsv(t.slice(1));
    const csv = rows => rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const original = s.workbook(), pack = parse(original['packs_untranslatable.csv']);
    const world = parse(original['untranslatable.csv']);
    const ra = pack.find(r => r[1] === a), rb = pack.find(r => r[1] === b);
    const structure = pack.find(r => r[0].includes('CustomName'));
    const entity = world.find(r => r[3] === 'Gate Warden');
    const edit = (r,t,ref = r[0]) => [ref,...r.slice(1,-1),t];
    const submit = (...rows) => s.importCsv(csv([pack[0], ...rows]));
    const invalid = submit(edit(ra,'wrong',entity[0]), edit(structure,'wrong',entity[0]),
        [ra[0], 'other.js', ...ra.slice(2,-1), 'wrong'], [ra[0], a, ra[2], 'Stale', '', 1, 'wrong']);
    check('#310 pack records cannot select a world entity or a changed source',
        invalid.applied === 0 && invalid.skipped === 4 && !s.edits && s.getText(entity[0]) === entity[3]);
    const changed = submit(edit(ra,'One, "East"',rb[0]), edit(rb,'Two','F|979'), edit(structure,'Storage'));
    check('#310 pack sheet matches file + site + text, keeps structure refs and defers writes',
        changed.applied === 3 && !changed.skipped && s.edits === 3 && await mem.readText(root+a) === before);
    const out = await s.build(mem);
    const reopened = await NS.openStructure('village.mcstructure',await mem.readBytes(root+village));
    const has = async (p,t) => (await mem.readText(root+p)).includes(JSON.stringify(t));
    check('#310 nested pack downloads update scripts and structure independently of the save',
        out.summary.manualEdits === 3 && await has(a,'One, "East"') && await has(b,'Two') &&
        reopened.search('Storage').some(r => r.value === 'Storage') &&
        out.workbook['untranslatable.csv'] === original['untranslatable.csv'] && !mem.list().includes(a));
    const exported = parse(out.workbook['packs_untranslatable.csv']);
    check('#310 re-export retains both files for identical labels',
        exported.length === pack.length && exported.find(r => r[1] === a)[6] === 'One, "East"' &&
        exported.find(r => r[1] === b)[6] === 'Two' && exported.find(r => r[0] === structure[0])[6] === 'Storage');
    submit(edit(ra,'First'),edit(rb,rb[3]));
    const normal = s.importCsv(csv([world[0],edit(entity,'Keeper')]));
    await s.build(mem);
    await s.build(mem);
    check('#310 second edit, undo and ordinary world import survive repeated downloads',
        normal.applied === 1 && s.getText(entity[0]) === 'Keeper' && await has(a,'First') && await has(b,rb[3]));
    const columns = [2,5,6,0,4,1,3];
    const reordered = [pack[0],edit(rb,'West'),edit(ra,'East')].map(r => columns.map(i => r[i]));
    const moved = s.importCsv(csv(reordered));
    await s.build(mem);
    check('#310 moving the ref and translation columns does not join consecutive records',
        moved.applied === 2 && !moved.skipped && await has(a,'East') && await has(b,'West'));
    const plain = await NS.openWorld(new MemFS(readSyntheticWorld()));
    const ignored = plain.importCsv(csv([pack[0],edit(ra,'wrong',entity[0])]));
    check('#310 a world without packs rejects pack rows even on a valid numeric path',
        !ignored.applied && ignored.skipped === 1 && !plain.edits);
};
