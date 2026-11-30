const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const en = '§aDaily reward: {0} (streak {1}).';
const es = '§aRecompensa diaria: {0} (racha {1}).';
const prefix = '§6[§cBTA§6]§r ';
const dictionary = `
const EN = {"daily.got": ${JSON.stringify(en)}, "daily.already": "Already claimed today.", "other.text": "Other {0}, {1}"};
const ES = {"daily.got": ${JSON.stringify(es)}, "daily.already": "Ya la reclamaste hoy."};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    let text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key];
    for (let i = 0; i < args.length; i++) text = text.split("{" + i + "}").join(String(args[i]));
    return text;
}
`;
const core = `
export const PREFIX = ${JSON.stringify(prefix)};
export function valid(p) { return p.valid; }
export function fmt(n) { return "$" + n; }
export function send(p, text) { if (valid(p)) p.sendMessage(PREFIX + text); }
`;
const achievements = `
import { PREFIX, valid, send, fmt } from "./core.js";
import { getLang, t } from "./i18n.js";
export async function dailyReward(p) {
    await withLock(p, async () => {
        const day = world.getDay();
        if (p.day === day) { send(p, t(p, "daily.already")); return; }
        const streak = p.day === day - 1 ? Math.min(7, p.streak + 1) : 1;
        const amount = streak * 50;
        p.day = day;
        p.streak = streak;
        giveCash(p, amount);
        send(p, t(p, "daily.got", fmt(amount), streak));
    });
}
`;

async function checkBtaDailyReward() {
    const manifest = (type, number) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${number}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${number}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [src + 'core.js', core], [src + 'i18n.js', dictionary], [src + 'achievements.js', achievements],
    ]);
    const convert = async (files, injectRuntime = true) => {
        const mem = new MemFS(files);
        await NS.runPipeline(mem, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime });
        return mem.files;
    };
    const fresh = await convert(original);
    const lookup = NS.parseLang(fresh.get(enPath));
    const keyFor = value => [...lookup].find(([, entry]) => entry === value)?.[0];
    const enKey = keyFor('§aDaily reward: %1$s (streak %2$s).');
    const esKey = keyFor('§aRecompensa diaria: %1$s (racha %2$s).');
    assert.ok(enKey && esKey && enKey !== esKey);
    assert.ok(keyFor('Other {0}, {1}'));
    const history = new Map(original);
    history.set(enPath, fresh.get(enPath));
    history.set(zhPath, `${enKey}=§a奖励：{0}（连续第 {1} 天）## 注释 {1}\n${esKey}=§a连领第 %2$s 天：{0}\n`);
    const converted = await convert(history);
    const lang = NS.parseLang(converted.get(zhPath));
    assert.equal(lang.get(enKey), '§a奖励：%1$s（连续第 %2$s 天）');
    assert.equal(lang.get(esKey), '§a连领第 %2$s 天：%1$s');
    assert.match(converted.get(zhPath), /## 注释 \{1\}/);
    const refeed = new Map(original);
    refeed.set(zhPath, converted.get(zhPath));
    const again = await convert(refeed);
    assert.equal(again.get(zhPath), converted.get(zhPath));

    let day = 0;
    const funds = [], messages = [];
    class Player {
        constructor() { this.lang = 'en'; this.valid = true; }
        sendMessage(message) { messages.push(JSON.parse(JSON.stringify(message))); }
    }
    const sandbox = vm.createContext({
        __i18n_ChatPlayer: Player, world: { getDay: () => day }, withLock: (_, fn) => fn(), giveCash: (_, n) => funds.push(n),
    });
    const run = (file, closure) => {
        const source = converted.get(src + file);
        const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
        const text = ast.body.filter(node => node.type !== 'ImportDeclaration')
            .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
        return vm.runInContext('{\n' + text + '\n' + closure + '\n}', sandbox, { timeout: 1000 });
    };
    run('core.js', 'Object.assign(globalThis, { send, fmt, __i18n_dailyPrefix: PREFIX, __i18n_dailyValid: valid });');
    run('i18n.js', 'Object.assign(globalThis, { t, __i18n_dailyLang: getLang });');
    const dailyReward = run('achievements.js', 'dailyReward;');
    const player = new Player();
    await dailyReward(player);
    day = 1;
    player.lang = 'es';
    await dailyReward(player);
    await dailyReward(player);
    const reward = (key, amount, streak) => ({ rawtext: [{ text: prefix }, {
        translate: key, with: { rawtext: [{ text: amount }, { text: streak }] },
    }] });
    assert.deepEqual(messages.slice(0, 2), [reward(enKey, '$50', '1'), reward(esKey, '$100', '2')]);
    assert.equal(messages.length, 3);
    assert.ok(JSON.stringify(messages[2]).includes(keyFor('Ya la reclamaste hoy.')));
    assert.deepEqual(funds, [50, 100]);
    assert.equal(player.streak, 2);
    const custom = { lang: 'en', valid: true, sendMessage: player.sendMessage };
    await dailyReward(custom);
    assert.ok(JSON.stringify(messages.at(-1)).includes('streak 1'));
    assert.ok(!JSON.stringify(messages.at(-1)).includes(enKey));

    const disabled = await convert(original, false);
    assert.doesNotMatch(disabled.get(src + 'achievements.js'), /_dailyReward\(/);
    const withoutGuard = new Map(original);
    withoutGuard.set(src + 'core.js', core.replace('export function valid', 'function valid'));
    const fallback = await convert(withoutGuard);
    assert.doesNotMatch(fallback.get(src + 'achievements.js'), /_dailyReward\(/);
}

module.exports = { checkBtaDailyReward };
