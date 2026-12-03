const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaEscort() {
    const src = 'BP/scripts/bta/', en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const enKey = 'script.i18n.str_640', esKey = 'script.i18n.str_1560';
    const protectEn = 'script.i18n.str_632', protectEs = 'script.i18n.str_1553';
    const guardEn = 'script.i18n.str_570', guardEs = 'script.i18n.str_1492';
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "mis.escort": "Escort the VIP to {0}", "mis.protect": "Protect the VIP ({0}s)", "job.guard": "Guard the post ({0}s)", "job.on_duty": "On duty: {0}", "job.taxi": "Taxi driver" };
const ES = { "mis.escort": "Escolta al VIP a {0}", "mis.protect": "Protege al VIP ({0}s)", "job.guard": "Vigila el puesto ({0}s)", "job.on_duty": "De servicio: {0}", "job.taxi": "Taxista" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", () => value); }
`;
    const jobs = `
import { t } from "./i18n.js";
import { addProvider } from "./hud.js";
MISSIONS.security = {
    obj: (p, m) => t(p, "job.guard", Math.max(0, Math.ceil((3500 - (now() - m.start)) / 20))),
};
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
function renderBar(p) { try { if (p.valid && !globalThis.__btaIntro?.has(p.id)) p.onScreenDisplay.setActionBar(barText(p)); } catch { } }
const lastBar = new Map();
function tick(p) {
    const b = barText(p);
    if (b || lastBar.get(p.id)) renderBar(p);
    lastBar.set(p.id, b);
}
`;
    const missions = `
import { t } from "./i18n.js";
import { addProvider } from "./hud.js";
const ACTIVE = new Map();
const MISSIONS = {
  protect: { obj: (p, m) => t(p, "mis.protect", Math.max(0, Math.ceil((1800 - (now() - m.start)) / 20))) },
  escort: { obj: (p, m) => t(p, "mis.escort", m.data.dest.name) },
};
export function tell(p) { p.sendMessage("Existing mission text."); }
addProvider((p) => {
  const m = ACTIVE.get(p.id); if (!m) return undefined;
  const left = Math.max(0, Math.ceil((m.limit - (now() - m.start)) / 20));
  let s = "§6► §f" + m.def.obj(p, m);
  if (m.marker) s += \`  §b\${arrowFor(p, m.marker)} §7\${Math.round(hdist(p.location, m.marker))}m\`;
  if (m.limit < 20000) s += \`  §e\${Math.floor(left / 60)}:\${String(left % 60).padStart(2, "0")}\`;
  return { text: s, prio: 3 };
});
`;
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [src + 'missions.js', missions], [src + 'i18n.js', dictionary], [src + 'jobs.js', jobs], [src + 'hud.js', hud],
        [en, `## ==== addon-i18n ====\n${enKey}=Escort the VIP to {0}\n${esKey}=Escolta al VIP a {0}\n${protectEn}=Protect the VIP ({0}s)\n${protectEs}=Protege al VIP ({0}s)\n${guardEn}=Guard the post ({0}s)\n${guardEs}=Vigila el puesto ({0}s)\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const play = (files, lang, locale, control = {}) => {
        const output = [];
        const table = NS.parseLang(files.get(zh));
        const render = value => typeof value === 'string' ? value : value.rawtext ? value.rawtext.map(render).join('') :
            value.text ?? table.get(value.translate).replace('%1$s', () => render(value.with.rawtext?.[0] ?? value.with[0]));
        const p = { id: 'player', valid: true, lang, active: true,
            onScreenDisplay: { setActionBar: value => output.push(JSON.parse(JSON.stringify(value))) } };
        if (locale) p.clientSystemInfo = { locale };
        const box = vm.createContext({ now: () => control.now ?? 40, arrowFor: () => '↓', hdist: () => 120 });
        for (const [file, tail] of [
            ['i18n.js', 'Object.assign(globalThis, { t, __i18n_dutyLang: getLang, __lfmcBtaEscortLang: getLang, __lfmcBtaCountdownLang: getLang });'],
            ['hud.js', 'Object.assign(globalThis, { barText, tick, notes, external, addProvider });'],
            ['missions.js', 'Object.assign(globalThis, { ACTIVE, MISSIONS });'], ['jobs.js', ''],
        ]) {
            const script = files.get(src + file);
            const ast = acorn.parse(script, { ecmaVersion: 'latest', sourceType: 'module' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => script.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext('{\n' + body + '\n' + tail + '\n}', box, { timeout: 1000 });
        }
        const dest = { name: 'Mi Banco Personal' };
        const mission = control.mission ?? (control.protect ? 'protect' : 'escort');
        const limit = { escort: 6000, protect: 2400, security: 3600 }[mission];
        box.ACTIVE.set(p.id, { def: box.MISSIONS[mission], data: { dest }, marker: dest, limit, start: 0 });
        const text = box.barText(p);
        if (control.dedup) box.notes.set(p.id, { text, until: (control.now ?? 40) + 40 });
        if (control.external) box.external.set(p.id, { text: 'External control', until: 80 });
        for (const [text, prio] of control.providers || []) box.addProvider(() => ({ text, prio }));
        box.tick(p);
        if (control.clear) {
            box.ACTIVE.clear();
            box.tick(p);
            box.tick(p);
            assert.equal(output.length, 2);
            assert.equal(output[1], '');
        }
        return { text, display: render(output[0]), payload: output[0] };
    };

    const fresh = await convert([]);
    const translated = await convert([[zh, `${enKey}=护送重要人物前往 {0}\n${esKey}=护送重要人物前往 %1$s\n${protectEn}=保护重要人物 ({0}秒)\n${protectEs}=保护重要人物 (%1$s秒)\n${guardEn}=守卫岗位 ({0}秒)\n${guardEs}=守卫岗位 (%1$s秒)\n`]]);
    const verify = files => {
        const { text, display, payload } = play(files, undefined, 'zh-CN', { clear: true });
        assert.equal(text, '§6► §fEscort the VIP to Mi Banco Personal  §b↓ §7120m  §e4:58');
        assert.equal(display, '§6► §f护送重要人物前往 Mi Banco Personal  §b↓ §7120m  §e4:58');
        assert.deepEqual(payload.rawtext[1], { translate: enKey, with: { rawtext: [{ text: 'Mi Banco Personal' }] } });
        assert.equal(play(files, 'es').payload.rawtext[1].translate, esKey);
        assert.equal(play(files, 'es', 'en_US').display, play(fresh, 'es').display);
        assert.equal(play(files, 'en', 'zh_CN', { providers: [['GPS control', 2]], external: true }).display,
            display + '\nGPS control\nExternal control');
        assert.equal(play(files, 'en', 'zh_CN', { dedup: true, providers: [['GPS control', 2], ['Third control', 1]] }).display,
            text + '\nGPS control');
        assert.equal(play(files, 'en', 'zh_CN', { providers: [['Higher one', 5], ['Higher two', 4]] }).display,
            'Higher one\nHigher two');
        const one = play(files, 'en', 'zh-CN', { protect: true, now: 1799, clear: true });
        assert.equal(one.display, '§6► §f保护重要人物 (1秒)  §b↓ §7120m  §e0:31');
        assert.deepEqual(one.payload.rawtext[1], { translate: protectEn, with: ['1'] });
        const zero = play(files, 'es', undefined, { protect: true, now: 1800 });
        assert.equal(zero.display, '§6► §f保护重要人物 (0秒)  §b↓ §7120m  §e0:30');
        assert.deepEqual(zero.payload.rawtext[1], { translate: protectEs, with: ['0'] });
        assert.equal(play(files, 'es', 'en_US', { protect: true }).display, play(fresh, 'es', undefined, { protect: true }).display);
        assert.equal(play(files, 'en', 'zh_CN', { protect: true, dedup: true }).display,
            play(fresh, 'en', undefined, { protect: true }).display);
        const guard = { mission: 'security', now: 3495 };
        const guardOne = play(files, 'en', 'zh-CN', { ...guard, clear: true });
        assert.equal(guardOne.display, '§6► §f守卫岗位 (1秒)  §b↓ §7120m  §e0:06');
        assert.deepEqual(guardOne.payload.rawtext[1], { translate: guardEn, with: ['1'] });
        const guardZero = play(files, 'es', undefined, { ...guard, now: 3500 });
        assert.equal(guardZero.display, '§6► §f守卫岗位 (0秒)  §b↓ §7120m  §e0:05');
        assert.deepEqual(guardZero.payload.rawtext[1], { translate: guardEs, with: ['0'] });
        assert.equal(play(files, 'es', 'en_US', guard).display, play(fresh, 'es', undefined, guard).display);
        assert.equal(play(files, 'en', 'zh_CN', { ...guard, dedup: true }).display, guardOne.text);
        assert.equal(play(files, 'en', 'zh_CN', { ...guard, providers: [['Higher one', 5], ['Higher two', 4]] }).display,
            'Higher one\nHigher two');
    };
    assert.equal(play(fresh, undefined).text, play(fresh, undefined).display);
    verify(translated);
    for (const locales of [[en, zh], [zh]]) {
        let previous = translated;
        for (let round = 0; round < 2; round++) {
            previous = await convert(locales.map(path => [path, previous.get(path)]));
            verify(previous);
            const table = NS.parseLang(previous.get(zh));
            for (const key of [enKey, esKey]) assert.equal(table.get(key), '护送重要人物前往 %1$s');
            for (const key of [protectEn, protectEs]) assert.equal(table.get(key), '保护重要人物 (%1$s秒)');
            for (const key of [guardEn, guardEs]) assert.equal(table.get(key), '守卫岗位 (%1$s秒)');
        }
    }
}

module.exports = { checkBtaEscort };
