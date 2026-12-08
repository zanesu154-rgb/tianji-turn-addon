const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaCoinResult() {
    const scripts = 'BP/scripts/casino/';
    const paths = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const keys = [381, 382, 383, 825, 826, 827].map(id => 'script.lang.str_' + id);
    const source = ['Heads ($)', 'Tails (Star)', 'Result: §e{0}', 'Cara ($)', 'Cruz (Estrella)', 'Resultado: §e{0}'];
    const translations = ['正面 ($)', '反面 (星星)', '结果：§e{0}', '正面 ($)', '反面 (星星)', '结果：§e%1$s'];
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
const en = {'cf.heads': '${source[0]}', 'cf.tails': '${source[1]}', 'cf.result': '${source[2]}'};
const es = {'cf.heads': '${source[3]}', 'cf.tails': '${source[4]}', 'cf.result': '${source[5]}'};
export const L = { en, es };
`],
        [scripts + 'ui.js', `
import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [text, icon] of buttons) f.button(text, icon);
  return f.show(p);
}
`],
        [scripts + 'games/dice.js', `
import { menu } from '../ui.js';
export async function playCoin(p, ent) {
  let last = t(p, 'cf.ready');
  let bet = 5;
  while (true) {
    const c = await menu(p, t(p, 'game.coin_flip'), balanceLine(p) + '\\n\\n' + last, [
      [t(p, 'cf.heads'), ICON.coin], [t(p, 'cf.tails'), ICON.star], [t(p, 'exit'), ICON.exit]]);
    if (c === 0 || c === 1) {
      if (!payBet(p, bet)) continue;
      const res = p.rolls.shift();
      const ret = res === c ? bet * 2 : 0;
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
    async function replay(files, author, face, selection) {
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
        const box = vm.createContext({
            ActionFormData, ICON: { coin: 'coin', star: 'star', exit: 'exit' }, __lfmcBtaCoinLang: getLang,
            t: (p, key, arg) => (box.L[getLang(p)][key] ?? key).replace('{0}', arg),
            balanceLine: () => '§a$10§r', outcome: (_p, ret) => '§a' + ret,
            payBet: (_p, bet) => { amounts.push(bet); return bet === 5; },
        });
        for (const [file, expose] of [['lang.js', 'L'], ['ui.js', 'menu'], ['games/dice.js', 'playCoin']]) {
            const text = files.get(scripts + file);
            const ast = acorn.parse(text, { sourceType: 'module', ecmaVersion: 'latest' });
            const code = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => text.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${code}\nglobalThis.${expose} = ${expose};\n}`, box, { timeout: 1000 });
        }
        await box.playCoin({ author, rolls: [face], clientSystemInfo: { platformType: 'Desktop', memoryTier: 2 } }, {});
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
            (_, n) => render(message.with.rawtext[n - 1], table));
    };
    const fresh = await convert([]);
    assert.equal((await replay(fresh, 'en', 1, 0)).split('\n').at(-2), 'Result: §eTails (Star)');
    for (const omitted of [null, 2, 5, 0, 4]) {
        let feedback = [[paths[2], lang(translations, omitted)]];
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            const zh = NS.parseLang(files.get(paths[2]));
            for (const [author, offset, client] of [['en', 0, 1], ['es', 3, 0]]) {
                const cross = NS.parseLang(files.get(paths[client]));
                for (const face of [0, 1]) for (const selection of [0, 1]) {
                    const payload = await replay(files, author, face, selection);
                    const outer = offset + 2, inner = offset + face;
                    const authorLine = source[outer].replace('{0}', source[inner]);
                    const expected = omitted === outer ? authorLine :
                        '结果：§e' + (omitted === inner ? source[inner] : translations[inner]);
                    assert.equal(render(payload, zh), ['§a$10§r', '', expected, '§a' + (selection === face ? 10 : 0)].join('\n'));
                    assert.equal(render(payload, cross).split('\n').at(-2), authorLine);
                    const result = payload.rawtext?.find(part => part.translate === keys[outer]);
                    assert.deepEqual(result, omitted === outer ? undefined : {
                        translate: keys[outer], with: { rawtext: [omitted === inner ?
                            { text: source[inner] } : { translate: keys[inner] }] },
                    });
                }
            }
            feedback = [[paths[2], files.get(paths[2])]];
        }
    }
}

module.exports = { checkBtaCoinResult };
if (require.main === module) checkBtaCoinResult().then(() => console.log('BTA coin result: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
