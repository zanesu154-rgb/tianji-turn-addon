const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaPlaceNamed() {
    const placesPath = 'BP/scripts/bta/places.js', dictionaryPath = 'BP/scripts/bta/i18n.js';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const en = 'script.i18n.str_1002', es = 'script.i18n.str_1892';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-1111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-2222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "place.named": "§aPlace named: {0}" };
const ES = { "place.named": "§aLugar llamado: {0}" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", () => value); }
`;
    const places = `
import { ModalFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
import { valid, send, showForm, wset } from "./core.js";
async function renameMenu(p, k) {
  const z = zones().find(x => x.block === k); if (!z) return;
  const r = await showForm(p, new ModalFormData().title("Rename"));
  if (!r || r.canceled) return;
  const name = String(r.formValues[0] ?? "").trim().slice(0, 32); if (!name) return;
  const list = zones(); const x = list.find((y) => y.block === k); if (x) { x.name = name; wset("bta:zones", list); send(p, t(p, "place.named", name)); }
}
export { renameMenu };
`;
    const section = '## ==== addon-i18n ====\n';
    const enLang = section + `${en}=§aPlace named: {0}\n${es}=§aLugar llamado: {0}\n`;
    const original = new Map([
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [dictionaryPath, dictionary], [placesPath, places], [enPath, enLang],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const prefix = '§6[§cBTA§6]§r ';
    const record = { block: 'test', name: 'Banco', id: 'place', x: 1, z: 2 };
    const run = async (files, { lang = 'en', locale = 'zh_CN', input = '  §bBanco {0} %1$s  ', cancel = false, stale = false, missing = false } = {}) => {
        let records = missing ? [] : [{ ...record }];
        const events = [];
        const player = { lang, clientSystemInfo: locale && { locale },
            sendMessage: value => events.push(['chat', JSON.parse(JSON.stringify(value))]) };
        const box = vm.createContext({
            ModalFormData: class { title() { return this; } },
            valid: p => p === player,
            __lfmcBtaPlaceNamedPrefix: prefix,
            zones: () => records,
            showForm: async () => {
                events.push(['show']);
                if (stale) records = [];
                return { canceled: cancel, formValues: [input] };
            },
            wset: (key, list) => events.push(['write', key, JSON.parse(JSON.stringify(list))]),
            send: (p, text) => p.sendMessage(prefix + text),
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaPlaceNamedLang: getLang });'],
            [placesPath, 'globalThis.renameMenu = renameMenu;'],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration' &&
                (node.type !== 'ExportNamedDeclaration' || node.declaration))
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        }
        await box.renameMenu(player, record.block);
        return events;
    };
    const saved = '§bBanco {0} %1$s';
    const unchanged = [['show'], ['write', 'bta:zones', [{ ...record, name: saved }]]];
    const translated = (key, value) => ['chat', { rawtext: [
        { text: prefix }, { translate: key, with: { rawtext: [{ text: value }] } },
    ] }];
    const author = (lang, value = saved) => ['chat', prefix + '§a' +
        (lang === 'es' ? 'Lugar llamado: ' : 'Place named: ') + value];
    assert.deepEqual(await run(await convert([])), [...unchanged, author('en')]);
    const zh = section + `${en}=§a地点已命名：{0}\n${es}=§a地点已命名：%1$s\n`;
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, zh], ...(bilingual ? [[enPath, enLang]] : [])];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            assert.deepEqual(await run(files), [...unchanged, translated(en, saved)]);
            assert.deepEqual(await run(files, { lang: 'es', locale: null }), [...unchanged, translated(es, saved)]);
            assert.deepEqual(await run(files, { lang: 'es', locale: 'en_US' }), [...unchanged, author('es')]);
            assert.deepEqual(await run(files, { input: 'Banco' }), [
                ['show'], ['write', 'bta:zones', [record]], translated(en, 'Banco'),
            ]);
            for (const options of [{ input: '  ' }, { cancel: true }, { stale: true }]) {
                assert.deepEqual(await run(files, options), [['show']]);
            }
            assert.deepEqual(await run(files, { missing: true }), []);
            assert.deepEqual([...NS.parseLang(files.get(zhPath))].filter(([key]) => key === en || key === es),
                [[en, '§a地点已命名：%1$s'], [es, '§a地点已命名：%1$s']]);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
    const missing = await convert([[zhPath, section + `${en}=§a地点已命名：{0}\n`]]);
    assert.deepEqual(await run(missing), [...unchanged, translated(en, saved)]);
    assert.deepEqual(await run(missing, { lang: 'es' }), [...unchanged, author('es')]);
}

module.exports = { checkBtaPlaceNamed };
if (require.main === module) checkBtaPlaceNamed().then(() => console.log('BTA place named: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
