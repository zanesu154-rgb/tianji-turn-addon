const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaPlaceAdded() {
    const placesPath = 'BP/scripts/bta/places.js';
    const dictionaryPath = 'BP/scripts/bta/i18n.js';
    const enPath = 'RP/texts/en_US.lang';
    const zhPath = 'RP/texts/zh_CN.lang';
    const en = 'script.i18n.str_997';
    const es = 'script.i18n.str_1887';
    const sourceEn = '§aNew place: {0}. Taxi, map, HUD and missions now know it.';
    const sourceEs = '§aNuevo lugar: {0}. El taxi, el mapa, la HUD y las misiones ya lo conocen.';
    const translation = '§a新地点：{0}。出租车、地图、HUD 与任务现已同步识别。';
    const prefix = '§6[§cBTA§6]§r ';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-1111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-2222222222${id}`, version: [2, 7, 0] }],
    });
    const section = '## ==== addon-i18n ====\n';
    const enLang = section + `${en}=${sourceEn}\n${es}=${sourceEs}\n`;
    const original = new Map([
        ['BP/manifest.json', manifest('data', '01')],
        ['RP/manifest.json', manifest('resources', '02')],
        [enPath, enLang],
        [dictionaryPath, `
const EN = { "place.added": ${JSON.stringify(sourceEn)} };
const ES = { "place.added": ${JSON.stringify(sourceEs)} };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", () => value); }
`],
        [placesPath, `
import { system, world } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
import { send, valid } from "./core.js";
function renameMenu() { return new ModalFormData().title("Name this place"); }
world.afterEvents.playerPlaceBlock.subscribe((ev) => {
  const b = ev.block; const id = b?.typeId ?? "";
  if (!id.startsWith("bta:place_")) return;
  register(b, id.slice(10));
  const p = ev.player; send(p, t(p, "place.added", defName(id.slice(10))));
  system.run(() => renameMenu(p, key(b)));
});
`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const run = (files, { lang, worldLang = 'es', locale = 'zh_CN', duplicate = false, id = 'bta:place_bank' } = {}) => {
        const events = [];
        const player = { lang, clientSystemInfo: locale && { locale },
            sendMessage: value => events.push(['chat', JSON.parse(JSON.stringify(value))]) };
        const defaultName = worldLang === 'es' ? 'Banco' : 'Bank';
        let listener;
        const sandbox = vm.createContext({
            world: { afterEvents: { playerPlaceBlock: { subscribe: fn => { listener = fn; } } } },
            system: { run: fn => { assert.equal(typeof fn, 'function'); events.push(['schedule']); } },
            valid: p => p === player,
            __lfmcBtaPlaceAddedPrefix: prefix,
            register: (block, place) => { if (!duplicate) events.push(['write', block.typeId, place, defaultName]); },
            defName: place => { assert.equal(place, 'bank'); return defaultName; },
            send: (p, text) => p.sendMessage(prefix + text),
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaPlaceAddedLang: getLang });'],
            [placesPath, ''],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, sandbox, { timeout: 1000 });
        }
        listener({ player, block: { typeId: id } });
        return events;
    };
    const write = name => ['write', 'bta:place_bank', 'bank', name];
    const author = (source, name) => ['chat', prefix + source.replace('{0}', name)];
    const localized = (key, name) => ['chat', { rawtext: [
        { text: prefix }, { translate: key, with: { rawtext: [{ text: name }] } },
    ] }];
    const schedule = ['schedule'];
    assert.deepEqual(run(await convert([])), [write('Banco'), author(sourceEn, 'Banco'), schedule]);
    const numbered = translation.replace('{0}', '%1$s');
    const zh = section + `${en}=${translation}\n${es}=${numbered}\n`;
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, zh], ...(bilingual ? [[enPath, enLang]] : [])];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            assert.deepEqual(run(files, { lang: 'en' }), [write('Banco'), localized(en, 'Banco'), schedule]);
            assert.deepEqual(run(files, { lang: 'es', worldLang: 'en', locale: null }),
                [write('Bank'), localized(es, 'Bank'), schedule]);
            assert.deepEqual(run(files, { lang: 'es', locale: 'en_US' }),
                [write('Banco'), author(sourceEs, 'Banco'), schedule]);
            assert.deepEqual(run(files, { duplicate: true }), [localized(en, 'Banco'), schedule]);
            assert.deepEqual(run(files, { id: 'minecraft:stone' }), []);
            assert.deepEqual([...NS.parseLang(files.get(zhPath))].filter(([key]) => key === en || key === es),
                [[en, numbered], [es, numbered]]);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
    for (const [key, present, missing] of [[en, 'en', 'es'], [es, 'es', 'en']]) {
        const files = await convert([[zhPath, section + `${key}=${translation}\n`]]);
        assert.deepEqual(run(files, { lang: present }), [write('Banco'), localized(key, 'Banco'), schedule]);
        assert.deepEqual(run(files, { lang: missing }),
            [write('Banco'), author(missing === 'en' ? sourceEn : sourceEs, 'Banco'), schedule]);
    }
}

module.exports = { checkBtaPlaceAdded };
if (require.main === module) checkBtaPlaceAdded().then(() => console.log('BTA place added: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
