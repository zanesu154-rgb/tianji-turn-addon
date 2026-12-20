const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaMapWelcome() {
    const scripts = 'BP/scripts/bta/';
    const en = 'RP/texts/en_US.lang', es = 'RP/texts/es_ES.lang', zh = 'RP/texts/zh_CN.lang';
    const english = 'script.i18n.str_1061', spanish = 'script.i18n.str_1949';
    const prefix = '§o§r§o§e§o';
    const frameKey = key => key + '.lfmc_welcome_1';
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "intro.welcome": "Welcome to..." };
const ES = { "intro.welcome": "Bienvenido a..." };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key) { return (getLang(p) === "es" ? ES : EN)[key]; }
`;
    const mapIntro = `
import { t, getLang } from "./i18n.js";
const MARK = "§o§r§o";
const es = p => getLang(p) === "es";
function title(p, a, b, stay, fin, fout) {
    p.onScreenDisplay.setTitle(MARK + a, { subtitle: b, fadeInDuration: fin, stayDuration: stay, fadeOutDuration: fout });
}
export function playMapIntro(p) {
    const isEs = es(p);
    const w = t(p, "intro.welcome");
    for (let i = 1; i <= w.length; i++) at_(92 + Math.round((i - 1) * 30 / w.length), () => title(p, "§e§o" + w.slice(0, i) + (i < w.length ? "§7_" : ""), "", 40, 0, 0));
    at_(126, () => title(p, "§e§o" + w, "", 10, 0, 6));
}
`;
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [scripts + 'i18n.js', dictionary], [scripts + 'mapintro.js', mapIntro],
        [en, `## ==== addon-i18n ====\n${english}=Welcome to...\n${spanish}=Bienvenido a...\n`],
        [es, `${english}=Welcome to...\n${spanish}=Bienvenido a...\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const replay = (files, author, locale) => {
        const table = NS.parseLang(files.get(locale));
        const scheduled = [], shown = [];
        const render = value => typeof value === 'string' ? value :
            value.rawtext ? value.rawtext.map(render).join('') : value.text ?? table.get(value.translate);
        const box = vm.createContext({ at_(tick, show) { scheduled.push({ tick, show }); },
            p: { lang: author, onScreenDisplay: { setTitle: (value, opts) => shown.push([render(value), JSON.parse(JSON.stringify(opts)), value]) } } });
        const run = (file, tail) => {
            const source = files.get(scripts + file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext('{\n' + body + '\n' + tail + '\n}', box, { timeout: 1000 });
        };
        run('i18n.js', 'Object.assign(globalThis, { t, getLang });');
        run('mapintro.js', 'playMapIntro(p);');
        for (const [i, { tick, show }] of scheduled.entries()) {
            show();
            shown[i].push(tick);
        }
        return shown;
    };

    const fresh = await convert([]);
    assert.ok(!fresh.get(scripts + 'mapintro.js').includes('__lfmcWelcome'));
    const historical = `${english}=欢迎来到...\n${spanish}=欢迎来到...\n`;
    const translated = await convert([[zh, historical]]);
    for (const [author, key, first, last, count] of [
        ['en', english, 'W', 'Welcome to...', 14],
        ['es', spanish, 'B', 'Bienvenido a...', 16],
        [undefined, english, 'W', 'Welcome to...', 14],
    ]) {
        const actual = replay(translated, author, zh);
        const baseline = replay(fresh, author, zh);
        assert.equal(actual.length, count);
        assert.equal(actual[0][0], prefix + '欢§7_');
        assert.equal(actual[0][2].rawtext[1].translate, frameKey(key));
        assert.equal(actual.at(-1)[0], prefix + '欢迎来到...');
        assert.equal(actual.at(-1)[2].rawtext[1].translate, key);
        assert.deepEqual(actual.map(([, opts, , tick]) => [opts, tick]), baseline.map(([, opts, , tick]) => [opts, tick]));
        assert.equal(baseline[0][0], prefix + first + '§7_');
        assert.equal(baseline.at(-1)[0], prefix + last);
        assert.deepEqual(replay(translated, author, en).map(([text]) => text), baseline.map(([text]) => text));
        assert.deepEqual(replay(translated, author, es).map(([text]) => text), baseline.map(([text]) => text));
    }
    for (const locales of [[en, zh], [zh]]) {
        let previous = translated;
        for (let round = 0; round < 2; round++) {
            previous = await convert(locales.map(locale => [locale, previous.get(locale)]));
            assert.deepEqual([...NS.parseLang(previous.get(zh))], [...NS.parseLang(translated.get(zh))]);
        }
    }
    // A translator can add a comment below the generated frames after each export.
    const banner = '\n## ==== addon-i18n ==== BTA welcome animation\n';
    const split = translated.get(zh).indexOf(banner);
    assert.ok(split > 0);
    const note = '# intro\n\n\n# end\n';
    const annotated = await convert([[zh, translated.get(zh) + note]]);
    assert.equal(annotated.get(zh), translated.get(zh).slice(0, split) + note + translated.get(zh).slice(split));
    const collision = await convert([[zh, historical + frameKey(english) + '=独立用语\n']]);
    assert.ok(!collision.get(scripts + 'mapintro.js').includes('__lfmcWelcome'));
    assert.equal(NS.parseLang(collision.get(zh)).get(frameKey(english)), '独立用语');
}

module.exports = { checkBtaMapWelcome };
