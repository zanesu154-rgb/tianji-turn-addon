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
    const winKeys = ['script.lang.str_171', 'script.lang.str_631'];
    const winSources = ['§a§lYOU WIN {0}!', '§a§l¡GANAS {0}!'];
    const winZh = '§a§l你赢得了 %1$s！';
    const multKeys = ['script.lang.str_389', 'script.lang.str_833'];
    const multSources = ['Multiplier §ex{0}', 'Multiplicador §ex{0}'];
    const multZh = '倍率 §ex%1$s';
    const dailyKeys = ['script.lang.str_387', 'script.lang.str_831'];
    const dailySources = ['Daily prize: §a{0}§r in chips!', 'Premio diario: ¡§a{0}§r en fichas!'];
    const dailyZh = '每日奖励：§a%1$s§r 筹码！';
    const mark = '## ==== addon-i18n ====\n';
    const sourceLang = mark + `${en}=${english}\n${es}=${spanish}\n` +
        winKeys.map((key, i) => `${key}=${winSources[i]}\n${multKeys[i]}=${multSources[i]}\n${dailyKeys[i]}=${dailySources[i]}\n`).join('');
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const source = new Map([
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts+'lang.js', `
const en = { balance: '${english}', you_win: '${winSources[0]}', 'lw.mult': '${multSources[0]}', 'lw.daily_won': '${dailySources[0]}' };
const es = { balance: '${spanish}', you_win: '${winSources[1]}', 'lw.mult': '${multSources[1]}', 'lw.daily_won': '${dailySources[1]}' };
export const L = { en, es };
`],
        [scripts+'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  return f.show(p);
}
`],
        [scripts+'games/dice.js', `
import { menu, balanceLine } from '../ui.js';
export async function playLucky(p, ent) {
  const btn = [];
  const act = ['spin', 'up', 'daily'];
  let last = t(p, 'lw.ready'), free = false;
  while (true) {
    const c = await menu(p, t(p, 'game.lucky_wheel'), balanceLine(p) + '\\n\\n' + last, btn);
    const a = act[c];
    if (!a) return;
    if (a === 'spin' || a === 'daily') {
      if (a === 'spin' && !free && !p.paid.shift()) continue;
      const usedFree = a === 'spin' && free;
      free = false;
      if (a === 'daily') {
        const ret = p.dailyAmount;
        last = t(p, 'lw.daily_won', fmt(ret));
      } else {
        const ret = p.payouts.shift();
        free = ret === -1;
        if (free) {
          last = t(p, 'lw.got_free') + '\\n';
          continue;
        }
        const m = ret / 5;
        last = m ? t(p, 'lw.mult', m) : t(p, 'no_win');
        last += '\\n' + (ret ? t(p, 'you_win', fmt(ret)) : '');
      }
    }
  }
}
export function playOther(p) { return balanceLine(p); }
export function other(p) { p.sendMessage('Lucky wheel balance'); }
`],
        [enPath, sourceLang], [esPath, sourceLang],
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
    async function bodies(files, author, locale, { chipAmount = 995, cashAmount = 200, choices = [], paid = [], payouts = [], dailyAmount = 100 } = {}) {
        const views = [];
        class ActionFormData {
            title() { return this; }
            body(value) { this.value = value; return this; }
            show() {
                views.push(JSON.parse(JSON.stringify(this.value)));
                return choices.shift();
            }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const chips = () => chipAmount, cash = () => cashAmount;
        const box = vm.createContext({ ActionFormData, __lfmcBtaBalanceLang: getLang, __lfmcBtaLuckyWinLang: getLang,
            __lfmcBtaChips: chips, __lfmcBtaCash: cash, chips, cash, fmt,
            t: (p, key, ...args) => (key === 'lw.ready' ? last : box.L[getLang(p)][key] ?? key)
                .replace(/\{([01])\}/g, (_, i) => args[i]),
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
        const player = { author, paid, payouts, dailyAmount, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...(locale ? {locale} : {}) } };
        assert.equal(box.playOther(player), formatBalance(author === 'es' ? spanish : english, chipAmount, cashAmount));
        await box.playLucky(player, {});
        return views;
    }
    const body = async (...args) => (await bodies(...args))[0];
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
    for (const omitted of [null, en, es, ...winKeys, ...multKeys]) {
        const rows = [[en, chinese], [es, chinese], [winKeys[0], winZh.replace('%1$s', '{0}')], [winKeys[1], winZh],
            [multKeys[0], multZh.replace('%1$s', '{0}')], [multKeys[1], multZh]];
        let feedback = [[zhPath, mark + rows.filter(([key]) => key !== omitted).map(([key, text]) => `${key}=${text}\n`).join('')]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const zhTable = NS.parseLang(files.get(zhPath));
            for (const [i, author] of [undefined, 'es'].entries()) {
                const otherLang = NS.parseLang(files.get(i ? enPath : esPath));
                const views = await bodies(files, author, undefined,
                    { choices: [0, 1, 0, 0, 0, 2, 0], paid: [true, false, true, true], payouts: [20, -1, 20, 0] });
                const original = winSources[i].replace('{0}', '$20');
                const expected = omitted === winKeys[i] ? original : winZh.replace('%1$s', '$20');
                const originalMult = multSources[i].replace('{0}', '4');
                const expectedMult = omitted === multKeys[i] ? originalMult : multZh.replace('%1$s', '4');
                for (const index of [1, 2, 3, 5]) {
                    const lines = render(views[index], zhTable).split('\n');
                    assert.equal(lines.at(-1), expected);
                    assert.equal(lines.at(-2), expectedMult);
                    assert.equal(lines.at(-3), '');
                    const balance = omitted === [en, es][i] ? [english, spanish][i] : chinese;
                    assert.equal(lines[0], formatBalance(balance, 995, 200));
                    assert.equal(render(views[index], otherLang).split('\n').at(-1), original);
                    assert.equal(render(views[index], otherLang).split('\n').at(-2), originalMult);
                    const route = views[index].rawtext?.at(-1);
                    if (omitted !== winKeys[i]) assert.deepEqual(route, { translate: winKeys[i], with: ['$20'] });
                    const mult = views[index].rawtext?.find(part => part.translate === multKeys[i]);
                    assert.deepEqual(mult, omitted === multKeys[i] ? undefined : { translate: multKeys[i], with: ['4'] });
                }
                for (const [index, result] of [[4, 'lw.got_free\n'], [6, dailySources[i].replace('{0}', '$100')], [7, 'no_win\n']]) {
                    assert.ok(render(views[index], zhTable).endsWith('\n\n' + result));
                    assert.ok(!views[index].rawtext?.some(part => part.translate === winKeys[i]));
                    assert.ok(!views[index].rawtext?.some(part => part.translate === multKeys[i]));
                }
            }
            feedback = [[zhPath, files.get(zhPath)]];
        }
    }
    for (const omitted of [null, ...dailyKeys]) {
        const rows = [[en, chinese], [es, chinese], [dailyKeys[0], dailyZh.replace('%1$s', '{0}')], [dailyKeys[1], dailyZh]];
        let feedback = [[zhPath, mark + rows.filter(([key]) => key !== omitted).map(([key, value]) => `${key}=${value}\n`).join('')]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const zhTable = NS.parseLang(files.get(zhPath));
            for (const [i, author] of [undefined, 'es'].entries()) {
                const other = NS.parseLang(files.get(i ? enPath : esPath));
                const dailyAmount = i ? 50 : 100;
                const views = await bodies(files, author, undefined, { choices: [2, 1, 0], paid: [true], payouts: [0], dailyAmount });
                const amount = fmt(dailyAmount), key = dailyKeys[i];
                const fallback = dailySources[i].replace('{0}', amount);
                for (const view of views.slice(1, 3)) {
                    const expected = omitted === key ? fallback : dailyZh.replace('%1$s', amount);
                    assert.ok(render(view, zhTable).endsWith('\n\n' + expected));
                    assert.ok(render(view, other).endsWith('\n\n' + fallback));
                    assert.deepEqual(view.rawtext?.find(part => part.translate === key),
                        omitted === key ? undefined : { translate: key, with: [amount] });
                }
                assert.ok(!views.at(-1).rawtext?.some(part => part.translate === key));
            }
            feedback = [[zhPath, files.get(zhPath)]];
        }
    }
}
module.exports = { checkBtaLuckyBalance };
if (require.main === module) checkBtaLuckyBalance().then(() => console.log('BTA lucky balance: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
