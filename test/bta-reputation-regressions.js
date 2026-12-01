const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const prefix = '§6[§cBTA§6]§r ';
const factions = `
import { pget, pset, valid, send } from "./core.js";
import { t } from "./i18n.js";
export function addRep(p, f, d, quiet = false) {
    if (!d) return;
    const r = pget(p, "rep", {});
    r[f] = Math.max(-100, Math.min(100, (r[f] ?? 0) + d));
    pset(p, "rep", r);
    syncTags(p);
    if (!quiet && Math.abs(d) >= 5) send(p, t(p, d > 0 ? "rep.up" : "rep.down", t(p, "fac." + f), (d > 0 ? "+" : "") + d));
}
function syncTags(p) {
    const tag = "bta_enemy_vipers";
    if ((p.rep.vipers ?? 0) <= -25) p.tags.add(tag);
    else p.tags.delete(tag);
}
`;
const dictionary = `
const EN = {
    "rep.up": "§aReputation with {0}: {1}", "rep.down": "§cReputation with {0}: {1}",
    "fac.vipers": "Vipers", "fac.reyes": "Reyes del Barrio", "fac.azules": "Los Azules", "fac.police": "Police",
    "city.police": "Police", "fac.civilians": "Civilians", "another.template": "Notified {0}: {1}",
};
const ES = {
    "rep.up": "§aReputación con {0}: {1}", "rep.down": "§cReputación con {0}: {1}",
    "fac.vipers": "Vipers", "fac.reyes": "Reyes del Barrio", "fac.azules": "Los Azules", "fac.police": "Policía",
    "city.police": "Policía", "fac.civilians": "Civiles",
};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    let text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key] ?? key;
    for (let i = 0; i < args.length; i++) text = text.split("{" + i + "}").join(String(args[i]));
    return text;
}
`;

async function checkBtaReputation() {
    const manifest = (type, n) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${n}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${n}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [src + 'bod.js', 'export const GANG_NAMES = { vipers: "Vipers", reyes: "Reyes del Barrio", azules: "Los Azules" };'],
        [src + 'core.js', `export const PREFIX = ${JSON.stringify(prefix)};
export function valid(p) { return !!p; }
export function send(p, text) { p.sendMessage(PREFIX + text); }`],
        [src + 'i18n.js', dictionary], [src + 'factions.js', factions],
    ]);
    const convert = async (files, injectRuntime = true) => {
        const fs = new MemFS(files);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime });
        return fs.files;
    };
    const fresh = await convert(original);
    const lang = NS.parseLang(fresh.get(enPath));
    const keyFor = text => {
        const found = [...lang].find(([, value]) => value === text);
        assert.ok(found, text);
        return found[0];
    };
    const keys = ['§aReputation with', '§cReputation with', '§aReputación con', '§cReputación con']
        .map(text => keyFor(text + ' %1$s: %2$s'));
    assert.equal(new Set(keys).size, 4);
    const gangKeys = ['Vipers', 'Reyes del Barrio', 'Los Azules'].map(keyFor);
    assert.ok(gangKeys.every(key => key.startsWith('script.bod.')));
    const civilian = keyFor('Civiles');
    keyFor('Notified {0}: {1}');
    const history = new Map(original).set(enPath, fresh.get(enPath)).set(zhPath,
        keys.map(key => key + '={0} 声望：%2$s## {1} comment').join('\n') + '\n');
    const converted = await convert(history);
    for (const key of keys) assert.equal(NS.parseLang(converted.get(zhPath)).get(key), '%1$s 声望：%2$s');
    assert.match(converted.get(zhPath), /## \{1\} comment/);

    const messages = [];
    class Player {
        constructor() { this.lang = 'en'; this.rep = { vipers: -20, police: 98 }; this.tags = new Set(); }
        sendMessage(value) { messages.push(JSON.parse(JSON.stringify(value))); }
    }
    const box = vm.createContext({
        __i18n_ChatPlayer: Player, pget: (p, key, fallback) => p[key] ?? fallback, pset: (p, key, value) => {p[key] = value;},
    });
    const run = (file, expr) => {
        const source = converted.get(src + file);
        const tree = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
        const body = tree.body.filter(n => n.type !== 'ImportDeclaration')
            .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
        return vm.runInContext('{\n' + body + '\n' + expr + '\n}', box, { timeout: 1000 });
    };
    run('core.js', 'Object.assign(globalThis, { __i18n_repPrefix: PREFIX, valid, send });');
    run('i18n.js', 'Object.assign(globalThis,{ __i18n_repLang:getLang, t });');
    const addRep = run('factions.js', 'addRep;');
    const player = new Player();
    const verify = (key, name, delta) => assert.deepEqual(messages.pop(), { rawtext: [
        { text: prefix }, { translate: key, with: { rawtext: [name, { text: delta }] } },
    ] });
    addRep(player, 'vipers', -8);
    verify(keys[1], { translate: gangKeys[0] }, '-8');
    assert.equal(player.rep.vipers, -28);
    assert.ok(player.tags.has('bta_enemy_vipers'));
    player.lang = 'es';
    addRep(player, 'vipers', 6);
    verify(keys[2], { translate: gangKeys[0] }, '+6');
    assert.equal(player.rep.vipers, -22);
    assert.equal(player.tags.size, 0);
    addRep(player, 'police', 6);
    verify(keys[2], { text: 'Policía' }, '+6');
    assert.equal(player.rep.police, 100);
    addRep(player, 'civilians', 6);
    verify(keys[2], { translate: civilian }, '+6');
    for (const [id, key] of [['reyes', gangKeys[1]], ['azules', gangKeys[2]]]) {
        addRep(player, id, -20);
        verify(keys[3], { translate: key }, '-20');
    }
    addRep(player, 'vipers', -8, true);
    addRep(player, 'vipers', 3);
    addRep(player, 'vipers', 0);
    assert.equal(player.rep.vipers, -27);
    assert.equal(messages.length, 0);
    addRep(player, 'external', 6);
    assert.ok(JSON.stringify(messages.pop()).includes('fac.external: +6'));
    const disabled = await convert(original, false);
    assert.doesNotMatch(disabled.get(src + 'factions.js'), /_reputation\(/);
}

module.exports = { checkBtaReputation };
