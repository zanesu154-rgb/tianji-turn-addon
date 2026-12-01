const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const prefix = '§6[§cBTA§6]§r ';
const dictionary = `
const EN = {"job.hired":"§aYou are now: {0}", "job.taxi":"Taxi driver", "job.police":"Police officer",
    "job.on_duty":"On duty: {0}"};
const ES = {"job.hired":"§aAhora eres: {0}", "job.taxi":"Taxista", "job.police":"Policía", "city.police":"Policía"};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    let text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key] ?? key;
    for (let i = 0; i < args.length; i++) text = text.split("{" + i + "}").join(String(args[i]));
    return text;
}
`;
const jobs = `
import { pset, valid, send } from "./core.js";
import { t } from "./i18n.js";
export async function jobsMenu(p) {
    const acts = ["taxi", "police", "back", "unknown"];
    const r = await showForm(p);
    if (!r || r.canceled) return;
    const a = acts[r.selection];
    if (a === "back" || a === "police" && p.wanted) return;
    pset(p, "job", a);
    send(p, t(p, "job.hired", t(p, "job." + a)));
    nextTask(p);
}
`;

async function checkBtaJobHired() {
    const manifest = (type, n) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${n}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${n}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [src + 'core.js', `export const PREFIX = ${JSON.stringify(prefix)};
export function valid(p) { return p.valid; }
export function send(p, text) { if (valid(p)) p.sendMessage(PREFIX + text); }`],
        [src + 'i18n.js', dictionary], [src + 'jobs.js', jobs],
    ]);
    const convert = async (files, injectRuntime = true) => {
        const fs = new MemFS(files);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime });
        return fs.files;
    };
    const fresh = await convert(original);
    const lang = NS.parseLang(fresh.get(enPath));
    const keyFor = text => {
        const match = [...lang].find(([, value]) => value === text);
        assert.ok(match, text);
        return match[0];
    };
    const en = keyFor('§aYou are now: %1$s'), es = keyFor('§aAhora eres: %1$s');
    const taxi = keyFor('Taxi driver'), taxista = keyFor('Taxista'), police = keyFor('Police officer');
    keyFor('On duty: {0}');
    const history = new Map(original).set(enPath, fresh.get(enPath)).set(zhPath, [
        `${en}=§a你现在就职于：{0}## comment {0}`, `${es}=§a你现在就职于：%1$s`, `${taxi}=出租车司机`,
        `${taxista}=出租车司机`, `${police}=警员`,
    ].join('\n') + '\n');
    const converted = await convert(history);
    assert.match(converted.get(zhPath), /：%1\$s## comment \{0\}/);
    assert.equal(NS.parseLang(converted.get(zhPath)).get(es), '§a你现在就职于：%1$s');

    const events = [];
    class Player {
        constructor(lang, selection) { this.lang = lang; this.selection = selection; this.valid = true; }
        sendMessage(message) { events.push(['send', JSON.parse(JSON.stringify(message))]); }
    }
    const box = vm.createContext({
        __i18n_ChatPlayer: Player,
        pset: (p, key, value) => { p[key] = value; events.push([key, value]); },
        showForm: async p => ({ selection: p.selection, canceled: p.canceled }),
        nextTask: p => events.push(['nextTask', p.job]),
    });
    const run = (file, expr) => {
        const source = converted.get(src + file);
        const tree = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
        const body = tree.body.filter(n => n.type !== 'ImportDeclaration')
            .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
        return vm.runInContext('{\n' + body + '\n' + expr + '\n}', box, { timeout: 1000 });
    };
    run('core.js', 'Object.assign(globalThis, { __i18n_hiredPrefix: PREFIX, valid, send });');
    run('i18n.js', 'Object.assign(globalThis,{ __i18n_hiredLang: getLang, t });');
    const jobsMenu = run('jobs.js', 'jobsMenu;');
    for (const [locale, selection, id, key, role] of [
        [undefined, 0, 'taxi', en, { translate: taxi }],
        ['es', 0, 'taxi', es, { translate: taxista }],
        ['en', 1, 'police', en, { translate: police }],
        ['es', 1, 'police', es, { text: 'Policía' }],
    ]) {
        await jobsMenu(new Player(locale, selection));
        assert.deepEqual(events.splice(0), [
            ['job', id], ['send', { rawtext: [{ text: prefix }, { translate: key, with: { rawtext: [role] } }] }],
            ['nextTask', id],
        ]);
    }
    await jobsMenu(new Player('en', 2));
    await jobsMenu(Object.assign(new Player('es', 0), { canceled: true }));
    await jobsMenu(Object.assign(new Player('es', 1), { wanted: true }));
    assert.deepEqual(events, []);
    await jobsMenu(new Player('es', 3));
    assert.ok(JSON.stringify(events[1]).includes('Ahora eres: job.unknown'));
    const disabled = await convert(original, false);
    assert.doesNotMatch(disabled.get(src + 'jobs.js'), /_jobHired\(/);
}

module.exports = { checkBtaJobHired };
