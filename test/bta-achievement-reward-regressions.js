const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaAchievementReward() {
    const root = 'BP/scripts/bta/';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const en = 'script.i18n.str_771', es = 'script.i18n.str_1686';
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "ach.unlocked": "Achievement · +{0}", "ach.veteran": "War veteran" };
const ES = { "ach.unlocked": "Logro · +{0}", "ach.veteran": "Veterano de guerra" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", value); }
`;
    const achievements = `
import { t } from "./i18n.js";
const ACH = { veteran: 3000 };
export function notify(p) { p.sendMessage("Existing achievement message."); }
export function unlock(p, id) {
  const a = pget(p, "ach", {}); if (a[id] !== undefined || ACH[id] === undefined) return;
  a[id] = Date.now(); pset(p, "ach", a);
  title(p, "§6★ " + t(p, "ach." + id), t(p, "ach.unlocked", fmt(ACH[id])), 60);
  sound(p, "random.levelup");
  giveCash(p, ACH[id]);
}
`;
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [root + 'achievements.js', achievements], [root + 'i18n.js', dictionary],
        [enPath, `## ==== addon-i18n ====\n${en}=Achievement · +{0}\n${es}=Logro · +{0}\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const replay = (files, lang, locale) => {
        const calls = [];
        let saved = {};
        const p = { lang };
        if (locale) p.clientSystemInfo = { locale };
        const box = vm.createContext({
            p, Date: { now: () => 100 }, pget: () => saved,
            pset: (_, key, value) => { saved = value; calls.push([key, { ...value }]); },
            fmt: amount => '$' + amount.toLocaleString('en-US'),
            title: (_, text, subtitle, stay) => calls.push(['title', text, JSON.parse(JSON.stringify(subtitle)), stay]),
            sound: (_, effect) => calls.push(['sound', effect]),
            giveCash: (_, amount) => calls.push(['giveCash', amount]),
        });
        const releases = [
            ['i18n.js', 'Object.assign(globalThis, { t, __lfmcBtaAwardLang: getLang });'],
            ['achievements.js', 'unlock(p, "unknown"); unlock(p, "veteran"); unlock(p, "veteran");'],
        ];
        for (const [name, tail] of releases) {
            const source = files.get(root + name);
            const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext('{\n' + body + '\n' + tail + '\n}', box, { timeout: 1000 });
        }
        assert.deepEqual(calls, [
            ['ach', { veteran: 100 }],
            ['title', lang === 'es' ? '§6★ Veterano de guerra' : '§6★ War veteran', calls[1][2], 60],
            ['sound', 'random.levelup'],
            ['giveCash', 3000],
        ]);
        return calls[1][2];
    };

    const fresh = await convert([]);
    assert.equal(replay(fresh, undefined, 'zh_CN'), 'Achievement · +$3,000');
    const input = `unrelated.label=序号 {0}\n${en}=成就 · +{0}\n${es}=成就 · +%1$s\n`;
    const translated = await convert([[zhPath, input]]);
    const verify = files => {
        const table = NS.parseLang(files.get(zhPath));
        for (const [author, locale, key] of [['en', 'zh-CN', en], ['es', undefined, es], [undefined, 'zh_CN', en]]) {
            const subtitle = replay(files, author, locale);
            assert.deepEqual(subtitle, { translate: key, with: ['$3,000'] });
            assert.equal(table.get(key).replace('%1$s', () => subtitle.with[0]), '成就 · +$3,000');
        }
        assert.equal(replay(files, 'es', 'en_US'), 'Logro · +$3,000');
        assert.equal(table.get('unrelated.label'), '序号 {0}');
    };
    verify(translated);
    for (const locales of [[enPath, zhPath], [zhPath]]) {
        let previous = translated;
        for (let round = 0; round < 2; round++) {
            previous = await convert(locales.map(path => [path, previous.get(path)]));
            verify(previous);
            assert.deepEqual([...NS.parseLang(previous.get(zhPath))], [...NS.parseLang(translated.get(zhPath))]);
        }
    }
}

module.exports = { checkBtaAchievementReward };
