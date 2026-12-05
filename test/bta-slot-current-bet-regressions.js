const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaSlotCurrentBet() {
    const prefix = 'BP/scripts/casino/';
    const paths = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const keys = [169, 629, 161, 620, 171, 631].map(id => 'script.lang.str_' + id);
    const sources = ['Bet: §e{0}', 'Apuesta: §e{0}',
        'Chips: §a{0}§r   Cash: §2{1}§r', 'Fichas: §a{0}§r   Efectivo: §2{1}§r',
        '§a§lYOU WIN {0}!', '§a§l¡GANAS {0}!'];
    const marker = '## ==== addon-i18n ====\n';
    const lang = (values, missing) => marker + keys.map((key, i) =>
        i === missing || values[i] == null ? '' : `${key}=${values[i]}\n`).join('');
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}` }],
    });
    const original = [
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [prefix + 'lang.js', `
const en = {'bet.current': '${sources[0]}', balance: '${sources[2]}', you_win: '${sources[4]}', exit: 'Finish the game'};
const es = {'bet.current': '${sources[1]}', balance: '${sources[3]}', you_win: '${sources[5]}', exit: 'Salir del juego'};
export const L = { en, es };
`],
        [prefix + 'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [txt, ic] of buttons) f.button(txt, ic);
  return f.show(p);
}
`],
        [prefix + 'games/slots.js', `
import { menu } from '../ui.js';
export async function playSlot(p, ent) {
  const kind = ent.kind, cfg = ent;
  let bet = ent.bet;
  let last = t(p, 'slot.ready');
  while (true) {
      let body = balanceLine(p) + '\\n' + t(p, 'bet.current', fmt(bet)) + '\\n';
      if (kind === 'jackpot') body += '§6MEGA JACKPOT: §e$12,345\\n';
      body += '\\n' + last;
      const c = await menu(p, t(p, 'game.slot_' + kind), body, [
        [t(p, 'exit'), ICON.exit]]);
      if (c === 0) last = await spin(p, ent, kind, cfg, bet);
      else if (c === 1) bet += 5;
      else break;
  }
}
async function spin(p, ent, kind, cfg, bet) {
  const win = p.payouts.shift();
  if (win == null) return t(p, 'slot.ready');
  const line = '§lA§r §7|§r §lB§r §7|§r §lC§r';
  if (win > 0) {
    return line + '\\n\\n' + t(p, 'you_win', fmt(win));
  }
  return line + '\\n\\n' + t(p, 'no_win');
}
`],
        [paths[0], lang(sources)], [paths[1], lang(sources)],
    ];
    async function convert(feedback) {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return mem.files;
    }

    async function body(files, author, locale, choices = [], payouts = []) {
        const forms = [];
        class ActionFormData {
            title() { return this; }
            body(payload) { this.payload = payload; return this; }
            button(_, icon) { assert.equal(icon, 'exit-icon'); return this; }
            show() {
                forms.push(JSON.parse(JSON.stringify(this.payload)));
                return choices.shift() ?? -1;
            }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const chips = () => 1000, cash = () => 200;
        const box = vm.createContext({
            ActionFormData, ICON: { exit: 'exit-icon' }, __lfmcBtaSlotBetLang: getLang,
            t: (p, key, ...values) => (box.L[getLang(p)][key] || key).replace(/\{(\d+)\}/g, (_, i) => values[i]),
            fmt: n => '$' + n.toLocaleString('en-US'), chips, cash,
            __lfmcSlotChips: chips, __lfmcSlotCash: cash,
        });
        for (const [file, name] of [['lang.js', 'L'], ['ui.js', 'menu'], ['games/slots.js', 'playSlot']]) {
            const script = files.get(prefix + file);
            const ast = acorn.parse(script, { sourceType: 'module', ecmaVersion: 'latest' });
            const code = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => script.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${code}\nglobalThis.${name} = ${name};\n${file === 'ui.js' ? 'globalThis.balanceLine = balanceLine;' : ''}\n}`, box, { timeout: 1000 });
        }
        await box.playSlot({
            author, payouts, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...locale && { locale } },
        }, { kind: 'jackpot', bet: 1250 });
        const payload = forms[0];
        const render = (client, index = 0) => {
            const payload = forms[index];
            const table = NS.parseLang(files.get(paths[client]) || '');
            return typeof payload === 'string' ? payload : payload.rawtext.map(part =>
                part.text ?? table.get(part.translate).replace(/%(\d+)\$s/g, (_, i) => part.with?.[i - 1] ?? '')).join('');
        };
        return { payload, render, forms };
    }

    const fresh = await convert([]);
    for (const [i, author] of [undefined, 'es'].entries()) {
        assert.equal((await body(fresh, author)).render(2).split('\n')[1], sources[i].replace('{0}', '$1,250'));
    }
    const originalLang = lang(sources);
    const zh = '下注：§e%1$s';
    for (const [bilingual, missing] of [[true, null], [false, null], [false, 0], [false, 1]]) {
        let feedback = [[paths[2], lang([zh.replace('%1$s', '{0}'), zh], missing)]];
        if (bilingual) feedback.push([paths[0], originalLang], [paths[1], originalLang]);
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            for (const [i, author] of [undefined, 'es'].entries()) {
                const originalLine = sources[i].replace('{0}', '$1,250');
                const { payload, render } = await body(files, author);
                const expected = i === missing ? originalLine : zh.replace('%1$s', '$1,250');
                const unchanged = (await body(files, author, 'en_US')).render(2).split('\n');
                assert.equal(unchanged[1], originalLine);
                unchanged[1] = expected;
                assert.equal(render(2), unchanged.join('\n'), JSON.stringify({ bilingual, missing, round, author, payload }));
                assert.equal(render(1 - i).split('\n')[1], originalLine);
                assert.equal((await body(files, author, 'en_US')).render(0).split('\n')[1], originalLine);
                const route = typeof payload === 'string' ? undefined : payload.rawtext.find(part => part.translate === keys[i]);
                assert.deepEqual(route, i === missing ? undefined : { translate: keys[i], with: ['$1,250'] });
            }
            feedback = (bilingual ? paths : [paths[2]]).map(path => [path, files.get(path)]);
        }
    }
    const balance = '筹码：§a%1$s§r   现金：§2%2$s§r';
    const amounts = ['$1,000', '$200'];
    const fillBalance = pattern => pattern.replace(/%(\d+)\$s/g, (_, i) => amounts[i - 1])
        .replace(/\{(\d+)\}/g, (_, i) => amounts[i]);
    for (const missing of [null, 0, 1, 2, 3]) {
        let feedback = [[paths[2], lang([zh, zh, balance.replace('%1$s', '{0}').replace('%2$s', '{1}'), balance], missing)]];
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            for (const [i, author] of [undefined, 'es'].entries()) {
                const { payload, render } = await body(files, author);
                const first = missing === i + 2 ? fillBalance(sources[i + 2]) : fillBalance(balance);
                const second = (missing === i ? sources[i] : zh).replace(/\{0\}|%1\$s/, '$1,250');
                const authorBody = (await body(files, author, 'en_US')).render(2).split('\n');
                assert.equal(render(2), [first, second, ...authorBody.slice(2)].join('\n'));
                assert.equal(render(1 - i).split('\n')[0], fillBalance(sources[i + 2]));
                if (missing !== i + 2) {
                    assert.deepEqual(payload.rawtext.slice(0, 2),
                        [{ translate: keys[i + 2], with: amounts }, { text: '\n' }]);
                }
            }
            feedback = [[paths[2], files.get(paths[2])]];
        }
    }
    const win = '§a§l你赢得了 %1$s！';
    for (const missing of [null, 4, 5]) {
        let feedback = [[paths[2], lang([zh, zh, balance, balance, win.replace('%1$s', '{0}'), win], missing)]];
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            for (const [i, author] of [undefined, 'es'].entries()) {
                const { forms, render } = await body(files, author, undefined, [0, 1, 0, 0, 0], [12345, 0, 12345]);
                const key = keys[i + 4];
                const original = sources[i + 4].replace('{0}', '$12,345');
                const expected = missing === i + 4 ? original : win.replace('%1$s', '$12,345');
                for (const index of [1, 2, 4]) {
                    const rows = render(2, index).split('\n');
                    assert.equal(rows.at(-1), expected);
                    assert.match(rows.at(-3), /A.*B.*C/);
                    assert.equal(rows.at(-2), '');
                    assert.equal(render(1 - i, index).split('\n').at(-1), original);
                    const route = forms[index].rawtext?.find(part => part.translate === key);
                    assert.deepEqual(route, missing === i + 4 ? undefined : { translate: key, with: ['$12,345'] });
                }
                for (const [index, result] of [[0, 'slot.ready'], [3, 'no_win'], [5, 'slot.ready']]) {
                    assert.equal(render(2, index).split('\n').at(-1), result);
                    assert.ok(!forms[index].rawtext?.some(part => part.translate === key));
                }
            }
            feedback = [[paths[2], files.get(paths[2])]];
        }
    }
}

module.exports = { checkBtaSlotCurrentBet };
if (require.main === module) checkBtaSlotCurrentBet().then(() => console.log('BTA slot current bet: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
