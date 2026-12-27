const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaCoinResult() {
    const scripts = 'BP/scripts/casino/';
    const paths = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const keys = [381, 382, 383, 825, 826, 827, 171, 172, 631, 632, 176, 636, 161, 620].map(id => 'script.lang.str_' + id);
    const source = ['Heads ($)', 'Tails (Star)', 'Result: §e{0}', 'Cara ($)', 'Cruz (Estrella)', 'Resultado: §e{0}',
        '§a§lYOU WIN {0}!', '§cYou lost {0}.', '§a§l¡GANAS {0}!', '§cPerdiste {0}.', 'pays x{0}', 'paga x{0}',
        'Chips: §a{0}§r   Cash: §2{1}§r', 'Fichas: §a{0}§r   Efectivo: §2{1}§r'];
    const balanceZh = '筹码：§a%1$s§r   现金：§2%2$s§r';
    const translations = ['正面 ($)', '反面 (星星)', '结果：§e{0}', '正面 ($)', '反面 (星星)', '结果：§e%1$s',
        '§a§l你赢得了 {0}！', '§c你输掉了 {0}。', '§a§l你赢得了 %1$s！', '§c你输掉了 %1$s。', '赔率 x{0}', '赔率 x%1$s',
        balanceZh, balanceZh];
    const lang = (values, omitted) => '## ==== addon-i18n ====\n' + keys.map((key, i) =>
        i === omitted ? '' : `${key}=${values[i]}\n`).join('');
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}` }],
    });
    const original = [
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts + 'lang.js', `
const en = {'cf.heads': '${source[0]}', 'cf.tails': '${source[1]}', 'cf.result': '${source[2]}', you_win: '${source[6]}', you_lose: '${source[7]}', pays_x: '${source[10]}', balance: '${source[12]}'};
const es = {'cf.heads': '${source[3]}', 'cf.tails': '${source[4]}', 'cf.result': '${source[5]}', you_win: '${source[8]}', you_lose: '${source[9]}', pays_x: '${source[11]}', balance: '${source[13]}'};
export const L = { en, es };
`],
        [scripts + 'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [text, icon] of buttons) f.button(text, icon);
  return f.show(p);
}
`],
        [scripts + 'games/dice.js', `
import { menu } from '../ui.js';
const outcome = (p, ret, bet) => ret > bet ? t(p, 'you_win', fmt(ret)) : ret === bet ? t(p, 'returned', fmt(ret)) : t(p, 'you_lose', fmt(bet - ret));
export async function playCoin(p, ent) {
  let last = t(p, 'cf.ready');
  let bet = 5;
  while (true) {
    const c = await menu(p, t(p, 'game.coin_flip'), balanceLine(p) + '\\n' + t(p, 'pays_x', CFG.coin.pay) + '\\n\\n' + last, [
      [t(p, 'cf.heads'), ICON.coin], [t(p, 'cf.tails'), ICON.star], [t(p, 'exit'), ICON.exit]]);
    if (c === 0 || c === 1) {
      if (!payBet(p, bet)) continue;
      const res = p.rolls.shift();
      const ret = p.refund ? bet : res === c ? bet * CFG.coin.pay : 0;
      p.chips += ret;
      last = t(p, 'cf.result', t(p, res === 0 ? 'cf.heads' : 'cf.tails')) + '\\n' + outcome(p, ret, bet);
    } else if (c === 2) bet = 10;
    else break;
  }
}
export function coinNotice(p) { p.sendMessage('Coin flip is ready.'); }
`],
        [paths[0], lang(source)], [paths[1], lang(source)],
    ];
    async function convert(feedback) {
        const files = new MemFS([...original, ...feedback]);
        await NS.runPipeline(files, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return files.files;
    }
    async function replay(files, author, face, selection, refund = false, pay = 2, locale) {
        const views = [];
        const picks = [selection, 2, selection];
        class ActionFormData {
            icons = [];
            title() { return this; }
            body(value) { this.value = value; return this; }
            button(_, icon) { this.icons.push(icon); return this; }
            show() {
                assert.deepEqual(this.icons, ['coin', 'star', 'exit']);
                views.push(JSON.parse(JSON.stringify(this.value)));
                return picks.shift();
            }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const amounts = [];
        const chips = p => p.chips, cash = () => 200;
        const box = vm.createContext({
            ActionFormData, ICON: { coin: 'coin', star: 'star', exit: 'exit' }, __lfmcBtaCoinLang: getLang,
            t: (p, key, ...args) => (box.L[getLang(p)][key] ?? key).replace(/\{(\d+)\}/g, (_, i) => args[i]),
            chips, cash, __lfmcCoinChips: chips, __lfmcCoinCash: cash,
            fmt: amount => '$' + amount.toLocaleString('en-US'), CFG: { coin: { pay } },
            payBet: (p, bet) => { amounts.push(bet); if (bet !== 5) return false; p.chips -= bet; return true; },
        });
        for (const [file, expose] of [['lang.js', 'L'], ['ui.js', 'menu'], ['games/dice.js', 'playCoin']]) {
            const text = files.get(scripts + file);
            const ast = acorn.parse(text, { sourceType: 'module', ecmaVersion: 'latest' });
            const code = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => text.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            const extra = file === 'games/dice.js' ? 'globalThis.outcome = outcome;' : file === 'ui.js' ? 'globalThis.balanceLine = balanceLine;' : '';
            vm.runInContext(`{\n${code}\nglobalThis.${expose} = ${expose};\n${extra}\n}`, box, { timeout: 1000 });
        }
        const p = { author, refund, chips: 1000, rolls: [face], clientSystemInfo: { platformType: 'Desktop', memoryTier: 2 } };
        if (locale) p.clientSystemInfo.locale = locale;
        assert.equal(box.outcome(p, 5, 5), 'returned');
        assert.equal(box.outcome(p, 10, 5), source[author === 'es' ? 8 : 6].replace('{0}', '$10'));
        assert.equal(box.outcome(p, 2, 5), source[author === 'es' ? 9 : 7].replace('{0}', '$3'));
        await box.playCoin(p, {});
        assert.deepEqual(amounts, [5, 10]);
        assert.equal(views.length, 4);
        assert.deepEqual(views[2], views[1]);
        assert.deepEqual(views[3], views[1]);
        return views[1];
    }
    const render = (message, table) => {
        if (typeof message === 'string') return message;
        if (message.rawtext) return message.rawtext.map(part => render(part, table)).join('');
        return message.text ?? table.get(message.translate).replace(/%(\d+)\$s/g,
            (_, n) => render(message.with.rawtext?.[n - 1] ?? message.with[n - 1], table));
    };
    const fresh = await convert([]);
    assert.equal((await replay(fresh, 'en', 1, 0)).split('\n').at(-2), 'Result: §eTails (Star)');
    for (const omitted of [null, 2, 5, 0, 4, 6, 7, 8, 9, 10, 11, 12, 13]) {
        let feedback = [[paths[2], lang(translations, omitted)]];
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            const zh = NS.parseLang(files.get(paths[2]));
            for (const [author, offset, client] of [['en', 0, 1], ['es', 3, 0]]) {
                const cross = NS.parseLang(files.get(paths[client]));
                assert.equal(render(await replay(files, author, 0, 0, true), zh).split('\n').at(-1), 'returned');
                const odds = author === 'es' ? 11 : 10;
                const highPay = render(await replay(files, author, 0, 0, false, 3), zh).split('\n');
                assert.equal(highPay[1], omitted === odds ? source[odds].replace('{0}', '3') : '赔率 x3');
                for (const face of [0, 1]) for (const selection of [0, 1]) {
                    const payload = await replay(files, author, face, selection);
                    const outer = offset + 2, inner = offset + face;
                    const authorLine = source[outer].replace('{0}', source[inner]);
                    const expected = omitted === outer ? authorLine :
                        '结果：§e' + (omitted === inner ? source[inner] : translations[inner]);
                    const won = selection === face;
                    const settlement = (author === 'es' ? 8 : 6) + (won ? 0 : 1);
                    const amount = won ? '$10' : '$5';
                    const authorOutcome = source[settlement].replace('{0}', amount);
                    const localizedOutcome = translations[settlement].replace(/\{0\}|%1\$s/, amount);
                    const authorOdds = source[odds].replace('{0}', '2');
                    const balance = author === 'es' ? 13 : 12;
                    const funds = [won ? '$1,005' : '$995', '$200'];
                    const authorBalance = source[balance].replace('{0}', funds[0]).replace('{1}', funds[1]);
                    const balanceLine = omitted === balance ? authorBalance : balanceZh.replace('%1$s', funds[0]).replace('%2$s', funds[1]);
                    assert.equal(render(payload, zh), [balanceLine, omitted === odds ? authorOdds : '赔率 x2', '', expected,
                        omitted === settlement ? authorOutcome : localizedOutcome].join('\n'));
                    assert.equal(render(payload, cross).split('\n').at(-2), authorLine);
                    assert.equal(render(payload, cross).split('\n').at(-1), authorOutcome);
                    assert.equal(render(payload, cross).split('\n')[1], authorOdds);
                    assert.equal(render(payload, cross).split('\n')[0], authorBalance);
                    const result = payload.rawtext?.find(part => part.translate === keys[outer]);
                    assert.deepEqual(result, omitted === outer ? undefined : {
                        translate: keys[outer], with: { rawtext: [omitted === inner ?
                            { text: source[inner] } : { translate: keys[inner] }] },
                    });
                    assert.deepEqual(payload.rawtext?.find(part => part.translate === keys[settlement]),
                        omitted === settlement ? undefined : { translate: keys[settlement], with: [amount] });
                    assert.deepEqual(payload.rawtext?.find(part => part.translate === keys[odds]),
                        omitted === odds ? undefined : { translate: keys[odds], with: ['2'] });
                    assert.deepEqual(payload.rawtext?.find(part => part.translate === keys[balance]),
                        omitted === balance ? undefined : { translate: keys[balance], with: funds });
                }
            }
            feedback = [[paths[2], files.get(paths[2])]];
        }
    }

    // #467 An older bilingual history reused the winning line for a loss.
    // The mirror row can be missing or edited. Exercise the rendered amount too.
    for (const [bad, missing, edits] of [
        [[7, 9]], [[7]], [[9]], [[7], 6], [[9], 8],
        [[7], null, { 6: '§a§l入账 {0}', 9: '§7本轮扣除 %1$s' }],
        [[], null, { 7: '§a减少 {0}', 9: '§l扣掉 %1$s' }],
        [[], null, { 7: '损失 §4{0}§r', 9: '§7损失 %1$s' }],
    ]) {
        const copy = Object.assign([...translations], edits);
        for (const i of bad) copy[i] = translations[i - 1];
        let feedback = [[paths[2], lang(copy, missing)]];
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            const zh = NS.parseLang(files.get(paths[2]));
            for (const [author, win] of [['en', 6], ['es', 8]]) {
                for (const locale of [undefined, 'zh-CN']) for (const face of [0, 1]) {
                    const index = win + face, amount = face ? '$5' : '$10';
                    const fallback = bad.includes(index) || missing === index;
                    const raw = await replay(files, author, face, 0, false, 2, locale);
                    const expected = (fallback ? source : copy)[index].replace(/\{0\}|%1\$s/, amount);
                    assert.equal(render(raw, zh).split('\n').at(-1), expected,
                        `#467 ${author} ${locale} round ${round}, ${keys[index]}, bad=${bad}, missing=${missing}`);
                    assert.deepEqual(raw.rawtext?.find(p => p.translate === keys[index]),
                        fallback ? undefined : { translate: keys[index], with: [amount] });
                    if (bad.includes(index)) assert.equal(zh.get(keys[index]), copy[index].replace('{0}', '%1$s'));
                }
            }
            feedback = [paths[0], paths[2]].map(path => [path, files.get(path)]);
        }
    }
}

module.exports = { checkBtaCoinResult };
if (require.main === module) checkBtaCoinResult().then(() => console.log('BTA coin result: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
