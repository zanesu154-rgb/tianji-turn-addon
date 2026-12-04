const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaSlotSpin() {
    const scripts = 'BP/scripts/casino/';
    const [enPath, esPath, zhPath] = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const en = 'script.lang.str_225', es = 'script.lang.str_678';
    const mark = '## ==== addon-i18n ====\n';
    const english = 'SPIN ({0})', spanish = 'GIRAR ({0})', chinese = '旋转 (%1$s)';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const source = new Map([
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts+'lang.js', `
const en = {'slot.spin': '${english}', 'lw.spin': '${english}', 'lw.free_spin': 'FREE SPIN!'};
const es = {'slot.spin': '${spanish}', 'lw.spin': '${spanish}', 'lw.free_spin': '¡GIRO GRATIS!'};
export const L = { en, es };
`],
        [scripts+'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, buttons) {
  const f = new ActionFormData().title('Slot machine');
  for (const [txt, ic] of buttons) f.button(txt, ic);
  return f.show(p);
}
`],
        [scripts+'games/slots.js', `
import { menu } from '../ui.js';
import { t, fmt, ICON } from '../core.js';
export async function playSlot(p, ent) {
  const kind = ent.kind, opts = [5, 50, 500], bet = ent.bet;
  return menu(p, [[t(p, 'slot.spin', fmt(bet)), ICON.spin], ...betButtons(p, 'slot' + kind, opts)]);
}
export function other(p) { p.sendMessage('Slot machine balance'); }
`],
        [scripts+'games/dice.js', `
import { menu } from '../ui.js';
import { t, fmt, ICON } from '../core.js';
export async function playLucky(p, ent) {
  const free = ent.free, opts = [5, 50, 500], bet = ent.bet;
  const btn = [[free ? t(p, 'lw.free_spin') : t(p, 'lw.spin', fmt(bet)), ICON.wheel], ...betButtons(p, 'lucky', opts)];
  return menu(p, btn);
}
export function other(p) { p.sendMessage('Lucky wheel balance'); }
`],
        [enPath, mark+`${en}=${english}\n${es}=${spanish}\n`],
        [esPath, mark+`${en}=${english}\n${es}=${spanish}\n`],
    ]);
    async function convert(feedback) {
        const mem = new MemFS([...source, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return mem.files;
    }
    const render = (message, table) => {
        if (typeof message === 'string') return message;
        if (message.rawtext) return message.rawtext.map(part => render(part, table)).join('');
        return message.with ? table.get(message.translate).replace('%1$s', () => message.with[0])
            : table.get(message.translate);
    };
    async function buttons(files, author, locale, bet = 500, game = 'playSlot', free = false) {
        class ActionFormData {
            constructor() { this.buttons = []; }
            title() { return this; }
            button(...args) { this.buttons.push(args); return this; }
            show() { return JSON.parse(JSON.stringify(this.buttons)); }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const box = vm.createContext({ ActionFormData, __lfmcBtaSlotLang: getLang, __lfmcBtaLuckyLang: getLang,
            t: (p, key, amount) => box.L[getLang(p)][key].replace('{0}', amount),
            fmt: n => { assert.equal(free, false); return '$' + n; },
            ICON: { spin: 'textures/sando_ui/spin', wheel: 'textures/sando_ui/wheel' },
            betButtons: () => [['Increase bet', 'bet'], ['Decrease bet', 'bet']],
        });
        const gameFile = game === 'playSlot' ? 'games/slots.js' : 'games/dice.js';
        for (const [file, expose] of [['lang.js','L'], ['ui.js','menu'], [gameFile,game]]) {
            const content = files.get(scripts + file);
            const ast = acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });
            const statements = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${statements}\nglobalThis.${expose} = ${expose};\n}`, box, { timeout: 1000 });
        }
        const player = { author, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...locale && {locale} } };
        const actual = await box[game](player, { kind: 'classic', bet, free });
        assert.deepEqual(actual.slice(1), [['Increase bet', 'bet'], ['Decrease bet', 'bet']]);
        assert.equal(actual[0][1], game === 'playSlot' ? 'textures/sando_ui/spin' : 'textures/sando_ui/wheel');
        return actual[0][0];
    }
    const fresh = await convert([]);
    assert.equal(await buttons(fresh, 'es', null), 'GIRAR ($500)');
    assert.equal(await buttons(fresh, undefined, 'zh_CN', 5), 'SPIN ($5)');
    assert.equal(await buttons(fresh, 'es', null, 500, 'playLucky'), 'GIRAR ($500)');
    assert.equal(await buttons(fresh, undefined, 'zh_CN', 5, 'playLucky'), 'SPIN ($5)');
    for (const [bilingual, omitted] of [[true,null], [false,null], [false,en], [false,es]]) {
        const zh = mark + [[en,'旋转 ({0})'],[es,chinese]].filter(([key]) => key !== omitted)
            .map(([key,text]) => `${key}=${text}\n`).join('');
        const paths = bilingual ? [enPath, esPath, zhPath] : [zhPath];
        let feedback = [[zhPath, zh]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const [enTable, esTable, zhTable] = [enPath, esPath, zhPath].map(file => NS.parseLang(files.get(file)));
            for (const [key, author, client, expected] of [[en,undefined,esTable,'SPIN ($500)'],[es,'es',enTable,'GIRAR ($500)']]) {
                for (const game of ['playSlot','playLucky']) {
                    const actual = await buttons(files, author, null, 500, game);
                    assert.deepEqual(actual, key === omitted ? expected : { translate: key, with: ['$500'] });
                    assert.equal(render(actual, client),expected);
                    assert.equal(render(actual, zhTable),key === omitted ? expected : '旋转 ($500)');
                    assert.equal(await buttons(files, author, 'en_US', 500, game),expected);
                }
                const free = await buttons(files, author, null, 500, 'playLucky', true);
                const authorTable = author === 'es' ? esTable : enTable;
                assert.equal(render(free, authorTable), author === 'es' ? '¡GIRO GRATIS!' : 'FREE SPIN!');
            }
            feedback = paths.map(path => [path, files.get(path)]);
        }
    }
}
module.exports = { checkBtaSlotSpin };
if (require.main === module) checkBtaSlotSpin().then(() => console.log('BTA slot spin: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
