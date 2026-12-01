const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const dictionary = `
const EN = {"job.on_duty":"On duty: {0}", "job.taxi":"Taxi driver", "job.police":"Police officer"};
const ES = {"job.on_duty":"De servicio: {0}", "job.taxi":"Taxista", "job.police":"Policía", "city.police":"Policía"};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    const text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key] ?? key;
    return args.length ? text.replace("{0}", () => args[0]) : text;
}
`;
const jobs = `
import { t } from "./i18n.js";
import { addProvider } from "./hud.js";
function job(p) { return p.job; }
function active(p) { return p.active; }
addProvider((p) => {
    const j = job(p);
    if (!j || active(p)) return undefined;
    return { text: "§b" + t(p, "job.on_duty", t(p, "job." + j)), prio: 1 };
});
`;
const hud = `
const notes = new Map(), external = new Map(), providers = [];
export function addProvider(fn) { providers.push(fn); }
function barText(p) {
    const lines = [];
    const n = notes.get(p.id);
    if (n && n.until > now()) lines.push(n.text);
    const top = [];
    for (const fn of providers) { try { const r = fn(p); if (r) top.push(r); } catch { } }
    top.sort((a, b) => b.prio - a.prio);
    for (const r of top.slice(0, 2)) if (!lines.includes(r.text)) lines.push(r.text);
    const ex = external.get(p.id);
    if (ex && ex.until > now() && ex.text.trim()) lines.push(ex.text);
    return lines.join("\\n");
}
function renderBar(p) {
    try { if (p.valid && !globalThis.__btaIntro?.has(p.id)) p.onScreenDisplay.setActionBar(barText(p)); } catch { }
}
`;

async function checkBtaOnDuty() {
    const manifest = (type, n) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `66666666-1111-4111-8111-11111111111${n}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `66666666-2222-4222-8222-22222222222${n}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [src + 'i18n.js', dictionary], [src + 'jobs.js', jobs], [src + 'hud.js', hud],
    ]);
    const convert = async files => {
        const fs = new MemFS(files);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime: true });
        return fs.files;
    };
    const fresh = await convert(original);
    const enLang = NS.parseLang(fresh.get(enPath));
    const keyFor = text => {
        const match = [...enLang].find(([, value]) => value === text);
        assert.ok(match, text);
        return match[0];
    };
    const keys = {
        en: keyFor('On duty: %1$s'), es: keyFor('De servicio: %1$s'),
        taxi: keyFor('Taxi driver'), taxista: keyFor('Taxista'), police: keyFor('Police officer'),
        city: keyFor('Policía'),
    };
    const capture = (files, state = {}, controls = {}) => {
        const box = vm.createContext({ now: () => 40 });
        const run = (file, code) => {
            const script = files.get(src + file);
            const ast = acorn.parse(script, { ecmaVersion: 'latest', sourceType: 'module' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => script.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${body}\n${code}\n}`, box, { timeout: 1000 });
        };
        run('i18n.js', 'Object.assign(globalThis, { t, __i18n_dutyLang: getLang });');
        run('hud.js', 'Object.assign(globalThis, { notes, external, addProvider, barText, renderBar });');
        run('jobs.js', '');
        const display = [];
        const p = { id: 'p', valid: true, job: 'taxi', ...state,
            onScreenDisplay: { setActionBar: value => display.push(JSON.parse(JSON.stringify(value))) } };
        if (controls.note) box.notes.set(p.id, { text: controls.note, until: 80 });
        if (controls.external) box.external.set(p.id, { text: controls.external, until: 80 });
        for (const [text, prio] of controls.providers || []) box.addProvider(() => ({ text, prio }));
        const plain = box.barText(p);
        box.renderBar(p);
        return { plain, display };
    };
    const render = (value, locale) => {
        if (typeof value === 'string') return value;
        if (value.rawtext) return value.rawtext.map(node => render(node, locale)).join('');
        if (typeof value.text === 'string') return value.text;
        return locale.get(value.translate)?.replace(/%1\$s/g, () => render((value.with.rawtext ?? value.with)[0], locale))
            ?? value.translate;
    };

    for (const [lang, expected] of [[undefined, '§bOn duty: Taxi driver'], ['es', '§bDe servicio: Taxista']]) {
        const { plain, display } = capture(fresh, { lang });
        assert.equal(plain, expected);
        assert.equal(render(display[0], NS.parseLang(fresh.get(zhPath))), expected);
    }
    const history = [
        `${keys.en}=值班：{0}## keep {0}`,
        `${keys.es}=值班：%1$s`,
        `${keys.taxi}=出租车司机`,
        `${keys.taxista}=出租车司机`,
        `${keys.police}=警员`,
        `${keys.city}=警察局`,
    ].join('\n') + '\n';
    let input = new Map(original).set(enPath, fresh.get(enPath)).set(zhPath, history);
    for (let round = 0; round < 3; round++) {
        const output = await convert(input);
        const zh = NS.parseLang(output.get(zhPath));
        assert.match(output.get(zhPath), /值班：%1\$s## keep \{0\}/);
        assert.deepEqual([...zh.keys()].slice(0, Object.keys(keys).length), Object.values(keys));
        const controls = { note: 'Notice!', providers: [['Mission!', 4]], external: 'Ammo\n10/20' };
        const { plain, display } = capture(output, {}, controls);
        assert.equal(plain, 'Notice!\nMission!\n§bOn duty: Taxi driver\nAmmo\n10/20');
        assert.equal(render(display[0], zh), 'Notice!\nMission!\n§b值班：出租车司机\nAmmo\n10/20');
        const duty = display[0].rawtext.find(node => node.translate === keys.en);
        assert.deepEqual(duty.with.rawtext, [{ translate: keys.taxi }]);

        const spanish = capture(output, { lang: 'es', job: 'police' }).display[0];
        assert.equal(render(spanish, zh), '§b值班：Policía');
        assert.deepEqual(spanish.rawtext[1].with.rawtext, [{ text: 'Policía' }]);
        assert.equal(render(capture(output, { job: 'police' }).display[0], zh), '§b值班：警员');
        assert.equal(render(capture(output, { lang: 'es' }).display[0], enLang), '§bDe servicio: Taxista');
        assert.equal(zh.get(keys.city), '警察局');

        for (const state of [{ active: true }, { job: undefined }]) assert.deepEqual(capture(output, state).display, ['']);
        assert.deepEqual(capture(output, { valid: false }).display, []);
        assert.deepEqual(capture(output, { job: 'unknown' }).display, ['§bOn duty: job.unknown']);
        const topTwo = capture(output, {}, { providers: [['GPS', 2], ['Mission!', 4]] });
        assert.deepEqual(topTwo.display, ['Mission!\nGPS']);
        const duplicate = capture(output, {}, { note: '§bOn duty: Taxi driver' });
        assert.deepEqual(duplicate.display, ['§bOn duty: Taxi driver']);
        input = new Map(original).set(enPath, output.get(enPath)).set(zhPath, output.get(zhPath));
    }
}
module.exports = { checkBtaOnDuty };

if (require.main === module) checkBtaOnDuty().then(() => console.log('BTA on duty: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
