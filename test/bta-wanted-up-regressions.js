const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const dictionary = `
const EN = {"wanted.up":"§c{0} WANTED", "wanted.lost":"You lost the police.",
    "crime.robbery":"armed robbery", "crime.murder":"murder", "crime.car_theft":"car theft", "ui.vehicle":"car theft", "job.on_duty":"On duty: {0}", "job.taxi":"Taxi driver"};
const ES = {"wanted.up":"§cSE BUSCA {0}", "wanted.lost":"Perdiste a la policía.",
    "crime.robbery":"robo a mano armada", "crime.murder":"asesinato", "job.on_duty":"On duty now: {0}", "job.taxi":"Taxista"};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    const text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key] ?? key;
    return args.length ? text.replace("{0}", () => args[0]) : text;
}
`;
const wanted = `
import { notify } from "./hud.js";
import { t } from "./i18n.js";
export function setWanted(p, lvl, reason) {
    const before = p.wanted ?? 0;
    p.wanted = lvl;
    if (lvl > before) {
        notify(p, t(p, "wanted.up", "★".repeat(lvl)) + (reason ? " §7(" + t(p, "crime." + reason) + ")" : ""), 4, 9);
    } else if (lvl < before && lvl === 0) {
        notify(p, t(p, "wanted.lost"), 4, 9);
    }
}
`;
const hud = `
const notes = new Map(), external = new Map(), providers = [];
export function addProvider(fn) { providers.push(fn); }
export function notify(p, text, seconds = 3, prio = 5) {
    const cur = notes.get(p.id);
    if (cur && cur.until > now() && cur.prio > prio) return;
    notes.set(p.id, { text, until: now() + seconds * 20, prio });
    renderBar(p);
}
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
function renderBar(p) { p.onScreenDisplay.setActionBar(barText(p)); }
`;
const jobs = `
import { t } from "./i18n.js";
import { addProvider } from "./hud.js";
const job = p => p.job, active = p => p.active;
addProvider((p) => {
    const j = job(p); if (!j || active(p)) return undefined;
    return { text: "§b" + t(p, "job.on_duty", t(p, "job." + j)), prio: 1 };
});
`;

async function checkBtaWantedUp() {
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `89898989-1111-4111-8111-11111111111${id}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `89898989-2222-4222-8222-22222222222${id}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [src + 'i18n.js', dictionary], [src + 'wanted.js', wanted], [src + 'hud.js', hud], [src + 'jobs.js', jobs],
    ]);
    const convert = async files => {
        const fs = new MemFS(files);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime: true });
        return fs.files;
    };
    const fresh = await convert(original);
    const freshEnglish = NS.parseLang(fresh.get(en));
    const key = text => {
        const entry = [...freshEnglish].find(([, value]) => value === text);
        assert.ok(entry, text);
        return entry[0];
    };
    const outer = { en: key('§c%1$s WANTED'), es: key('§cSE BUSCA %1$s') };
    const robbery = { en: key('armed robbery'), es: key('robo a mano armada') };
    const murder = { en: key('murder'), es: key('asesinato') };
    const duty = key('On duty: %1$s');
    const history = [
        `${outer.en}=§c{0} 通缉## keep {0}`, `${outer.es}=§c%1$s 通缉`,
        `${robbery.en}=持械抢劫`, `${robbery.es}=持械抢劫`,
        `${murder.en}=谋杀`, `${murder.es}=谋杀`,
        `${key('car theft')}=存在同文冲突的词条`,
        `${duty}=值班中：%1$s`, `${key('Taxi driver')}=出租车司机`,
        `${key('You lost the police.')}=你成功甩掉了警察。`,
    ].join('\n') + '\n';

    function setup(files, lang = 'en') {
        let tick = 40;
        const box = vm.createContext({ now: () => tick });
        const run = (name, expose = '') => {
            const code = files.get(src + name + '.js');
            const ast = acorn.parse(code, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => code.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        };
        run('i18n', 'Object.assign(globalThis, {t, __i18n_wantedLang:getLang, __i18n_dutyLang:getLang});');
        run('hud', 'Object.assign(globalThis, {notes, external, addProvider, notify, barText, renderBar});');
        run('jobs');
        run('wanted', 'globalThis.setWanted = setWanted;');
        const calls = [], p = { id: 'test', lang, onScreenDisplay: {
            setActionBar: value => calls.push(JSON.parse(JSON.stringify(value))),
        } };
        return { box, calls, p, tick: value => { tick = value; } };
    }
    const render = (message, locale) => {
        if (typeof message === 'string') return message;
        if (message.rawtext) return message.rawtext.map(node => render(node, locale)).join('');
        if (typeof message.text === 'string') return message.text;
        return locale.get(message.translate)?.replace(/%1\$s/g, () => render(message.with.rawtext[0], locale))
            ?? message.translate;
    };

    let input = new Map(original).set(en, fresh.get(en)).set(zh, history);
    for (let round = 0; round < 3; round++) {
        const result = await convert(input);
        const locale = NS.parseLang(result.get(zh));
        assert.match(result.get(zh), /§c%1\$s 通缉## keep \{0\}/);
        assert.equal(locale.get(outer.es), '§c%1$s 通缉');
        for (const lang of ['en', 'es']) {
            const { box, calls, p, tick } = setup(result, lang);
            box.setWanted(p, 2, 'robbery');
            assert.deepEqual(calls[0].rawtext, [
                { translate: outer[lang], with: { rawtext: [{ text: '★★' }] } },
                { text: ' §7(' }, { translate: robbery[lang] }, { text: ')' },
            ]);
            assert.equal(render(calls[0], locale), '§c★★ 通缉 §7(持械抢劫)');
            const retry = setup(result, lang);
            retry.box.setWanted(retry.p, 2, 'murder');
            assert.equal(retry.calls[0].rawtext[2].translate, murder[lang]);
            assert.equal(render(retry.calls[0], locale), '§c★★ 通缉 §7(谋杀)');
            assert.equal(box.notes.get(p.id).until, 120);
            tick(119);
            box.renderBar(p);
            assert.deepEqual(calls.at(-1), calls[0]);
            tick(120);
            box.renderBar(p);
            assert.equal(calls.at(-1), '');
        }
        {
            const { box, calls, p } = setup(result);
            box.notify(p, 'Higher priority', 3, 10);
            box.setWanted(p, 1);
            assert.equal(p.wanted, 1);
            assert.equal(calls.length, 1);
            assert.equal(box.barText(p), 'Higher priority');
        }
        {
            const { box, calls, p } = setup(result);
            p.job = 'taxi';
            box.addProvider(() => ({ text: 'GPS', prio: 2 }));
            box.external.set(p.id, { text: 'Ammo\n10/20', until: 100 });
            box.setWanted(p, 1);
            assert.equal(render(calls.at(-1), locale), '§c★ 通缉\nGPS\n§b值班中：出租车司机\nAmmo\n10/20');
            assert.equal(box.barText(p), '§c★ WANTED\nGPS\n§bOn duty: Taxi driver\nAmmo\n10/20');
            box.setWanted(p, 2, 'car_theft');
            assert.equal(render(calls.at(-1), locale), '§c★★ 通缉 §7(car theft)\nGPS\n§b值班中：出租车司机\nAmmo\n10/20');
            box.setWanted(p, 3, 'unknown');
            assert.equal(render(calls.at(-1), locale), '§c★★★ 通缉 §7(crime.unknown)\nGPS\n§b值班中：出租车司机\nAmmo\n10/20');
            box.notify(p, 'Replacement', 4, 9);
            assert.equal(render(calls.at(-1), locale), 'Replacement\nGPS\n§b值班中：出租车司机\nAmmo\n10/20');
            box.setWanted(p, 0);
            assert.equal(render(calls.at(-1), locale), '你成功甩掉了警察。\nGPS\n§b值班中：出租车司机\nAmmo\n10/20');
        }
        input = new Map(original).set(en, result.get(en)).set(zh, result.get(zh));
    }
    const initial = setup(fresh, 'es');
    initial.box.setWanted(initial.p, 2, 'robbery');
    assert.equal(render(initial.calls[0], NS.parseLang(fresh.get(zh))), '§cSE BUSCA ★★ §7(robo a mano armada)');
}

module.exports = { checkBtaWantedUp, dictionary, wanted, hud };
if (require.main === module) checkBtaWantedUp().then(() => console.log('BTA wanted up: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
