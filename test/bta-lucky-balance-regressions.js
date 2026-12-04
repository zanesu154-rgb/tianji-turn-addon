const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaLuckyBalance() {
    const scripts = 'BP/scripts/casino/';
    const [enPath, esPath, zhPath] = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const en = 'script.lang.str_161', es = 'script.lang.str_620';
    const english = 'Chips: §a{0}§r   Cash: §2{1}§r';
    const spanish = 'Fichas: §a{0}§r   Efectivo: §2{1}§r';
    const chinese = '筹码：§a%1$s§r   现金：§2%2$s§r';
    const mark = '## ==== addon-i18n ====\n';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const source = new Map([
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts+'lang.js', `
const en = { balance: '${english}' };
const es = { balance: '${spanish}' };
export const L = { en, es };
`],
        [scripts+'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export function menu(p, title, body) {
  return new ActionFormData().title(title).body(body).show(p);
}
`],
        [scripts+'games/dice.js', `
import { menu, balanceLine } from '../ui.js';
export async function playLucky(p, ent) {
  const last = ent.last, btn = [];
  return menu(p, t(p, 'game.lucky_wheel'), balanceLine(p) + '\\n\\n' + last, btn);
}
export function playOther(p) { return balanceLine(p); }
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
    const fmt = n => '$' + n.toLocaleString('en-US');
    const render = (message, table) => {
        if (typeof message === 'string') return message;
        if (message.rawtext) return message.rawtext.map(part => render(part, table)).join('');
        return message.text ?? table.get(message.translate).replace(/%(\d+)\$s/g, (_, index) => message.with[index - 1]);
    };
    const last = '§rCurrent result\n';
    const formatBalance = (pattern, chips, cash) => pattern.replace(/\{([01])\}|%(\d)\$s/g,
        (_, zero, one) => [fmt(chips), fmt(cash)][zero ?? Number(one) - 1]);
    async function body(files, author, locale, chipAmount = 995, cashAmount = 200) {
        class ActionFormData {
            title() { return this; }
            body(value) { this.value = value; return this; }
            show() { return JSON.parse(JSON.stringify(this.value)); }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const chips = () => chipAmount, cash = () => cashAmount;
        const box = vm.createContext({ ActionFormData, __lfmcBtaBalanceLang: getLang,
            __lfmcBtaChips: chips, __lfmcBtaCash: cash, chips, cash, fmt,
            t: (p, key, ...args) => (box.L[getLang(p)][key] ?? key).replace(/\{([01])\}/g, (_, i) => args[i]),
        });
        for (const [file, expose] of [
            ['lang.js', '{ L }'], ['ui.js', '{ menu, balanceLine }'], ['games/dice.js', '{ playLucky, playOther }'],
        ]) {
            const content = files.get(scripts + file);
            const ast = acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });
            const statements = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${statements}\nObject.assign(globalThis, ${expose});\n}`, box, {timeout:1000});
        }
        const player = { author, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...(locale ? {locale} : {}) } };
        assert.equal(box.playOther(player), formatBalance(author === 'es' ? spanish : english, chipAmount, cashAmount));
        return box.playLucky(player, { last });
    }
    assert.equal(await body(await convert([]), 'es'), formatBalance(spanish, 995, 200) + '\n\n' + last);
    for (const [bilingual, omitted] of [[true,null], [false,null], [false,en], [false,es]]) {
        const zh = mark + [[en,chinese.replace('%1$s','{0}').replace('%2$s','{1}')],[es,chinese]]
            .filter(([key]) => key !== omitted).map(([key,text]) => `${key}=${text}\n`).join('');
        const paths = bilingual ? [enPath, esPath, zhPath] : [zhPath];
        let feedback = [[zhPath, zh]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const [enTable, esTable, zhTable] = [enPath, esPath, zhPath].map(file => NS.parseLang(files.get(file)));
            for (const [key, author, client, pattern] of [[en,undefined,esTable,english],[es,'es',enTable,spanish]]) {
                const fallback = formatBalance(pattern, 995, 200) + '\n\n' + last;
                const actual = await body(files, author);
                const expected = {rawtext:[{ translate:key, with:['$995','$200'] },{text:'\n\n'},{text:last}]};
                assert.deepEqual(actual, key === omitted ? fallback : expected);
                assert.equal(render(actual, client), fallback);
                assert.equal(render(actual, zhTable), key === omitted ? fallback : formatBalance(chinese, 995, 200) + '\n\n' + last);
                assert.equal(await body(files, author, 'en_US'), fallback);
            }
            feedback = paths.map(path => [path, files.get(path)]);
        }
    }
}
module.exports = { checkBtaLuckyBalance };
if (require.main === module) checkBtaLuckyBalance().then(() => console.log('BTA lucky balance: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
