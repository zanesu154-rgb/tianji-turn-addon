const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaCasinoRaise() {
    const scripts = 'BP/scripts/casino/';
    const paths = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const [en, es] = ['script.lang.str_109', 'script.lang.str_575'];
    const english = 'Bet: §l{0}§r  (raise)', spanish = 'Apuesta: §l{0}§r  (subir)';
    const marker = '## ==== addon-i18n ====\n';
    const lang = rows => marker + rows.map(([key, value]) => `${key}=${value}\n`).join('');
    const originals = lang([[en, english], [es, spanish]]);
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const source = [
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts + 'lang.js', `
const en = {'bet.up': '${english}', 'bet.down': 'Lower bet'};
const es = {'bet.up': '${spanish}', 'bet.down': 'Bajar apuesta'};
export const L = { en, es };
`],
        [scripts + 'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export function betButtons(p, game, options) {
  const cur = getBet(p, game, options);
  return [[t(p, 'bet.up', fmt(cur)), ICON.bet], [t(p, 'bet.down'), ICON.bet]];
}
export async function menu(p, game, options) {
  const form = new ActionFormData();
  for (const [label, icon] of betButtons(p, game, options)) form.button(label, icon);
  return form.show(p);
}
`],
        [paths[0], originals], [paths[1], originals],
    ];
    async function convert(feedback) {
        const mem = new MemFS([...source, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return mem.files;
    }
    async function buttons(files, author, locale) {
        class ActionFormData {
            entries = [];
            button(...args) { this.entries.push(args); }
            show() { return JSON.parse(JSON.stringify(this.entries)); }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const box = vm.createContext({
            ActionFormData, ICON: { bet: 'bet-icon' }, __lfmcBtaRaiseLang: getLang,
            t: (p, key, amount) => box.L[getLang(p)][key].replace('{0}', amount),
            getBet: (_p, game, choices) => { assert.equal(game, 'lucky'); return choices[1]; },
            fmt: n => '$' + n.toLocaleString('en-US'),
        });
        for (const [file, expose] of [['lang.js', 'L'], ['ui.js', 'menu']]) {
            const content = files.get(scripts + file);
            const ast = acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });
            const statements = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${statements}\nglobalThis.${expose} = ${expose};\n}`, box, { timeout: 1000 });
        }
        const player = { author, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...locale && { locale } } };
        const actual = await box.menu(player, 'lucky', [5, 1250]);
        const [lower, lowerIcon] = actual[1];
        const table = NS.parseLang(files.get(paths[0]));
        const lowerText = typeof lower === 'string' ? lower : lower.rawtext.map(part => part.text ?? table.get(part.translate)).join('');
        assert.equal(lowerText, author === 'es' ? 'Bajar apuesta' : 'Lower bet');
        assert.equal(lowerIcon, 'bet-icon');
        assert.equal(actual[0][1], 'bet-icon');
        return actual[0][0];
    }
    const fresh = await convert([]);
    assert.equal(await buttons(fresh, 'es'), spanish.replace('{0}', '$1,250'));
    assert.equal(await buttons(fresh, undefined, 'zh_CN'), english.replace('{0}', '$1,250'));
    const zhPattern = '下注：§l%1$s§r（加注）';
    for (const [bilingual, missing] of [[true, null], [false, null], [false, en], [false, es]]) {
        const zh = lang([[en, zhPattern.replace('%1$s', '{0}')], [es, zhPattern]].filter(([key]) => key !== missing));
        const returnPaths = bilingual ? paths : [paths[2]];
        let feedback = [[paths[2], zh]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            for (const [key, author, crossLocale, pattern] of [[en, undefined, 1, english], [es, 'es', 0, spanish]]) {
                const original = pattern.replace('{0}', '$1,250');
                const payload = await buttons(files, author);
                assert.deepEqual(payload, key === missing ? original : { translate: key, with: ['$1,250'] });
                if (key !== missing) {
                    const crossTable = NS.parseLang(files.get(paths[crossLocale]));
                    const zhTable = NS.parseLang(files.get(paths[2]));
                    assert.equal(crossTable.get(key).replace('%1$s', payload.with[0]), original);
                    assert.equal(zhTable.get(key), zhPattern);
                }
                assert.equal(await buttons(files, author, 'en_US'), original);
            }
            feedback = returnPaths.map(path => [path, files.get(path)]);
        }
    }
}

module.exports = { checkBtaCasinoRaise };
if (require.main === module) checkBtaCasinoRaise().then(() => console.log('BTA casino raise: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
