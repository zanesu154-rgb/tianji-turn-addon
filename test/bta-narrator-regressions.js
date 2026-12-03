const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaNarrator() {
    const dictionary = 'BP/scripts/ball/i18n.js', match = 'BP/scripts/ball/match.js';
    const enPath = 'RP/texts/en_US.lang', esPath = 'RP/texts/es_ES.lang', zhPath = 'RP/texts/zh_CN.lang';
    const en = {
        tackle: ['Great tackle by {p}!', '{p} wins the ball back!', 'Clean tackle from {p}!'],
        handball: ['HANDBALL by {p}! The referee sees everything.', '{p} handles it! Foul.'],
        prefix: '§7[§6Commentator§7] §f',
    };
    const es = {
        tackle: ['¡Gran entrada de {p}!', '¡{p} recupera el balón!', '¡Robo limpio de {p}!'],
        handball: ['¡MANO de {p}! El árbitro lo ve todo.', '¡{p} la toca con la mano! Falta.'],
        prefix: '§7[§6Narrador§7] §f',
    };
    const variants = Object.entries({ tackle: [260, 261, 262], handball: [268, 269] })
        .flatMap(([type, ids]) => ids.map((id, index) => ({ type, index, key: 'script.i18n.str_' + id })));
    const section = '## ==== addon-i18n ====\n';
    const enLang = section + variants.map(({ type, index, key }) => `${key}=${en[type][index]}\n`).join('');
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-1111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-2222222222${id}`, version: [2, 7, 0] }],
    });
    const original = new Map([
        ['BP/manifest.json', manifest('data', '01')],
        ['RP/manifest.json', manifest('resources', '02')],
        [dictionary, `
export const NARR = ${JSON.stringify({ es, en })};
export function langOf(p) { return p.lang || "es"; }
`],
        [match, `
import { Player, world } from "@minecraft/server";
import { NARR, langOf } from "./i18n.js";
let lastCommentTick = -999;
export function comment(type, name, force = false) {
  if (!M.settings.commentary) return;
  if (!force && S.tick - lastCommentTick < 30) return;
  lastCommentTick = S.tick;
  const idx = Math.floor(Math.random() * 10);
  for (const p of world.getPlayers()) {
    if (!nearGame(p)) continue;
    const n = NARR[langOf(p)] ?? NARR.es;
    const arr = n[type];
    if (!arr) continue;
    try { p.sendMessage(n.prefix + arr[idx % arr.length].replace("{p}", name ?? "?")); } catch {}
  }
}
const logger = { sendMessage(value) { return value; } };
export function control(p) { p.sendMessage("Commentary settings"); }
`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'] });
        return mem.files;
    };
    function harness(files) {
        const events = [];
        class Player {
            sendMessage(value) { events.push([this.id, JSON.parse(JSON.stringify(value))]); }
        }
        const players = [
            { id: 'en', lang: 'en', locale: 'zh_CN' },
            { id: 'default', locale: 'zh_CN' },
            { id: 'es', lang: 'es', locale: 'en_US' },
            { id: 'far', lang: 'en', locale: 'zh_CN', far: true },
            { id: 'es-api26', lang: 'es' },
            { id: 'en-api26', lang: 'en' },
            { id: 'default-api26' },
        ].map(entry => Object.assign(new Player(), entry, {
            clientSystemInfo: entry.locale ? { locale: entry.locale } : { platformType: 'Desktop', memoryTier: 2 },
        }));
        const M = { settings: { commentary: true } }, S = { tick: 60 };
        const math = Object.create(Math);
        let seed, draws = 0;
        math.random = () => { draws++; return (seed + 0.05) / 10; };
        const box = vm.createContext({ Player, M, S, Math: math, nearGame: p => !p.far, world: { getPlayers: () => players } });
        for (const [file, expose] of [[dictionary, '{ NARR, langOf }'], [match, '{ comment }']]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            for (const node of ast.body) if (node.source?.value === '@minecraft/server') {
                for (const specifier of node.specifiers) if (specifier.imported?.name === 'Player') box[specifier.local.name] = Player;
            }
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${body}\nObject.assign(globalThis, ${expose});\n}`, box, { timeout: 1000 });
        }
        return (type, index, name, { force = true, tick = 60, enabled = true, expectedDraws = 1 } = {}) => {
            events.length = 0;
            draws = 0;
            seed = index;
            S.tick = tick;
            M.settings.commentary = enabled;
            box.comment(type, name, force);
            assert.equal(draws, expectedDraws);
            return events.slice();
        };
    }
    const raw = (prefix, key, name) => ({ rawtext: [
        { text: prefix }, { translate: key, with: { rawtext: [{ text: name }] } },
    ] });
    const author = (table, type, index, name) => table.prefix + table[type][index].replace('{p}', name);
    const translation = (index, slot) => `解说 ${index} ${slot}！`;
    const alias = (key, lang) => `${key}.lfmc_narrator_${lang}`;
    const render = (message, table) => typeof message === 'string' ? message : message.rawtext.map(entry =>
        entry.text ?? table.get(entry.translate).replace('%1$s', () => entry.with.rawtext[0].text)).join('');
    const zhLang = missingKey => section + variants.map(({ key }, i) => key === missingKey ? '' :
        `${key}=${translation(i, i % 2 ? '%1$s' : '{p}')}\n`).join('');
    const empty = harness(await convert([]));
    assert.deepEqual(empty('handball', 1, 'Banco'), [
        ['en', author(en, 'handball', 1, 'Banco')],
        ['default', author(es, 'handball', 1, 'Banco')],
        ['es', author(es, 'handball', 1, 'Banco')],
        ['es-api26', author(es, 'handball', 1, 'Banco')],
        ['en-api26', author(en, 'handball', 1, 'Banco')],
        ['default-api26', author(es, 'handball', 1, 'Banco')],
    ]);
    const modes = [
        [true, null], [false, null], [true, 'script.i18n.str_269'], [false, 'script.i18n.str_261'],
    ];
    for (const [bilingual, missingKey] of modes) {
        let feedback = [[zhPath, zhLang(missingKey)], ...(bilingual ? [[enPath, enLang]] : [])];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback), run = harness(files);
            const [enTable, esTable, zhTable] = [enPath, esPath, zhPath].map(file => NS.parseLang(files.get(file)));
            for (const [i, { type, index, key }] of variants.entries()) {
                const missing = key === missingKey;
                const value = zhTable.get(key);
                if (!missing) assert.equal(value, translation(i, '%1$s'));
                const events = run(type, index, 'Banco');
                assert.deepEqual(events, [
                    ['en', missing ? author(en, type, index, 'Banco') : raw(en.prefix, key, 'Banco')],
                    ['default', missing ? author(es, type, index, 'Banco') : raw(es.prefix, key, 'Banco')],
                    ['es', author(es, type, index, 'Banco')],
                    ['es-api26', missing ? author(es, type, index, 'Banco') : raw(es.prefix, alias(key, 'es'), 'Banco')],
                    ['en-api26', missing ? author(en, type, index, 'Banco') : raw(en.prefix, alias(key, 'en'), 'Banco')],
                    ['default-api26', missing ? author(es, type, index, 'Banco') : raw(es.prefix, alias(key, 'es'), 'Banco')],
                ]);
                assert.equal(render(events[3][1], enTable), author(es, type, index, 'Banco'));
                assert.equal(render(events[4][1], esTable), author(en, type, index, 'Banco'));
                assert.equal(render(events[5][1], zhTable), missing ? author(es, type, index, 'Banco')
                    : es.prefix + translation(i, 'Banco'));
            }
            const derivedRows = files.get(zhPath).split('\n').filter(line => line.includes('.lfmc_narrator_'));
            assert.equal(derivedRows.length, missingKey ? 8 : 10);
            assert.equal(new Set(derivedRows.map(line => line.split('=')[0])).size, derivedRows.length);
            const key = variants[0].key;
            assert.deepEqual(run('tackle', 0, '§bBanco {p} %1$s $&')[0][1], raw(en.prefix, key, '§bBanco {p} %1$s $&'));
            assert.deepEqual(run('tackle', 0, null)[0][1], raw(en.prefix, key, '?'));
            assert.deepEqual(run('tackle', 0, 'Banco', { force: false, tick: 89, expectedDraws: 0 }), []);
            assert.equal(run('tackle', 0, 'Banco', { force: false, tick: 90 }).length, 6);
            assert.equal(run('handball', 0, 'Banco', { tick: 91 }).length, 6);
            assert.deepEqual(run('handball', 0, 'Banco', { enabled: false, expectedDraws: 0 }), []);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
    const reserved = alias(variants[0].key, 'es');
    const conflict = await convert([[zhPath, zhLang() + `${reserved}=独立条目\n`]]);
    assert.equal(NS.parseLang(conflict.get(zhPath)).get(reserved), '独立条目');
    const messages = harness(conflict)('tackle', 0, 'Banco');
    assert.deepEqual(messages[3], ['es-api26', author(es, 'tackle', 0, 'Banco')]);
    assert.deepEqual(messages[4], ['en-api26', raw(en.prefix, alias(variants[0].key, 'en'), 'Banco')]);
}

module.exports = { checkBtaNarrator };
if (require.main === module) checkBtaNarrator().then(() => console.log('BTA narrator: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
