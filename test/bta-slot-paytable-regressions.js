const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaSlotPaytable() {
    const prefix = 'BP/scripts/casino/';
    const langPaths = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const keys = [232, 684, 243, 245, 106, 572].map(id => 'script.lang.str_' + id);
    const source = ['Cherry', 'Cereza', 'Creeper', 'Enderman', 'Orange', 'Naranja'];
    const translations = ['樱桃', '樱桃', '苦力怕', '末影人', '橙色', '橙色'];
    const otherSymbols = [
        ['lemon', 233, 685, 'Lemon', 'Limón', '柠檬'],
        ['bell', 234, 686, 'Bell', 'Campana', '铃铛'],
        ['diamond', 235, 687, 'Diamond', 'Diamante', '钻石'],
        ['star', 236, 688, 'Star', 'Estrella', '星星'],
        ['crown', 237, 689, 'Crown', 'Corona', '皇冠'],
        ['plum', 238, 690, 'Plum', 'Ciruela', '李子'],
        ['grape', 239, 691, 'Grape', 'Uva', '葡萄'],
        ['melon', 240, 692, 'Melon', 'Sandía', '西瓜'],
        ['strawberry', 241, 693, 'Strawberry', 'Fresa', '草莓'],
        ['zombie', 242, 694, 'Zombie', 'Zombi', '僵尸'],
        ['pig', 244, 695, 'Pig', 'Cerdo', '猪'],
        ['skeleton', 246, 696, 'Skeleton', 'Esqueleto', '骷髅'],
        ['cow', 247, 697, 'Cow', 'Vaca', '牛'],
        ['chicken', 248, 698, 'Chicken', 'Gallina', '鸡'],
        ['villager', 249, 699, 'Villager', 'Aldeano', '村民'],
    ];
    function otherLabels(index) {
        return Object.fromEntries(otherSymbols.map(row => ['sym.' + row[0], row[index]]));
    }
    for (const [, en, es, english, spanish, translated] of otherSymbols) {
        keys.push('script.lang.str_' + en, 'script.lang.str_' + es);
        source.push(english, spanish);
        translations.push(translated, translated);
    }
    const marker = '## ==== addon-i18n ====\n';
    const lang = (values, omitted) => marker + keys.map((key, i) => key === omitted ? '' : `${key}=${values[i]}\n`).join('');
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const original = [
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [prefix + 'lang.js', `
const en = {'sym.cherry': 'Cherry', 'sym.creeper': 'Creeper', 'sym.enderman': 'Enderman', 'col.orange': 'Orange', 'sym.orange': 'Orange', ${JSON.stringify(otherLabels(3)).slice(1,-1)}};
const es = {'sym.cherry': 'Cereza', 'sym.creeper': 'Creeper', 'sym.enderman': 'Enderman', 'col.orange': 'Naranja', 'sym.orange': 'Naranja', ${JSON.stringify(otherLabels(4)).slice(1,-1)}};
export const L = {en, es};
`],
        [prefix + 'core.js', `
import { ActionFormData } from '@minecraft/server-ui';
export async function info(p, titleText, body) {
  const f = new ActionFormData().title(titleText).body(body).button(t(p, 'ok'), 'textures/sando_ui/exit');
  await show(p, f);
}
`],
        [prefix + 'games/slots.js', `
import { info } from '../core.js';
export function exitNotice(player) { player.sendMessage('The slot machine is closed.'); }
function symName(p, set, i) { return t(p, 'sym.' + SYMBOLS[set][i]); }
async function paytable(p, kind, cfg) {
  const L = [];
  if (kind === 'video') {
    L.push('VIDEO');
  } else {
    L.push(t(p, 'slot.rules3'));
    SYMBOLS[cfg.set].forEach((s, i) => {
      if (cfg.jackpotSym === i) L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = §6\${t(p, 'slot.mega')} (\${fmt(jackpot(cfg.seed))})\`);
      else L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = x\${cfg.pay3[i]}\`);
    });
    L.push('BONUS');
  }
  await info(p, t(p, 'paytable'), L.join('\\n'));
}
`],
        [langPaths[0], lang(source)], [langPaths[1], lang(source)],
    ];
    async function convert(feedback, files = original) {
        const mem = new MemFS([...files, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return mem.files;
    }
    async function form(files, author, locale, kind = 'classic') {
        class ActionFormData {
            title(value) { this.heading = value; return this; }
            body(value) { this.content = value; return this; }
            button(...args) { this.back = args; return this; }
        }
        const rows = {
            paytable: 'Paytable', 'slot.rules3': 'Three equal symbols', 'slot.mega': 'MEGA JACKPOT', ok: 'OK',
        };
        const box = vm.createContext({
            ActionFormData, SYMBOLS: { mixed: ['cherry', 'orange', 'creeper', 'enderman'] },
            __lfmcBtaPaytableLang: p => p.author === 'es' ? 'es' : 'en',
            t: (p, key) => box.L[p.author === 'es' ? 'es' : 'en'][key] ?? rows[key],
            fmt: value => '$' + value.toLocaleString('en-US'), jackpot: () => 12345,
            show: (_p, value) => { box.form = JSON.parse(JSON.stringify(value)); },
        });
        for (const [file, expose] of [['lang.js', 'L'], ['core.js', 'info'], ['games/slots.js', 'paytable']]) {
            const content = files.get(prefix + file);
            const ast = acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });
            const statements = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${statements}\nglobalThis.${expose} = ${expose};\n}`, box, { timeout: 1000 });
        }
        await box.paytable({ author, clientSystemInfo: { platformType: 'Desktop', ...locale && { locale } } },
            kind, { set: 'mixed', pay3: [12, 18, 20, 35], jackpotSym: 3 });
        return box.form;
    }
    const render = (part, table) => typeof part === 'string' ? part : part.text ??
        (part.rawtext ? part.rawtext.map(node => render(node, table)).join('') : table.get(part.translate));
    const sourceOnly = original.filter(([path]) => !path.endsWith('.lang'));
    const partial = await convert([[langPaths[2], lang(translations, keys[0])]], sourceOnly);
    const partialDictionary = partial.get(prefix + 'lang.js');
    for (const [value, key] of [['Cherry', keys[0]], ['Lemon', 'script.lang.str_233'], ['Creeper', keys[2]]]) {
        assert.ok(partialDictionary.includes(JSON.stringify([value, key])), value);
    }
    const fresh = await convert([]);
    for (const [bilingual, missing] of [[true, null], [false, null], [false, keys[0]], [false, keys[1]]]) {
        let feedback = [[langPaths[2], lang(translations, missing)]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const zh = NS.parseLang(files.get(langPaths[2]));
            for (const [author, index, crossIndex] of [['en', 0, 1], ['es', 1, 0]]) {
                const previous = await form(fresh, author);
                const actual = await form(files, author);
                const crossTable = NS.parseLang(files.get(langPaths[crossIndex]));
                assert.deepEqual(actual.back, previous.back);
                assert.deepEqual(actual.heading, previous.heading);
                const originalText = render(previous.content, crossTable);
                assert.equal(render(actual.content, crossTable), originalText);
                const expected = originalText.replace('Creeper', '苦力怕').replace('Enderman', '末影人')
                    .replace(source[index], keys[index] === missing ? source[index] : '樱桃');
                assert.equal(render(actual.content, zh), expected);
                assert.ok(actual.content.rawtext.some(part => part.text === `§e${source[4 + index]} x3§r  = x18`));
                assert.deepEqual(await form(files, author, undefined, 'video'), await form(fresh, author, undefined, 'video'));
            }
            feedback = (bilingual ? langPaths : [langPaths[2]]).map(path => [path, files.get(path)]);
        }
    }
}
module.exports = { checkBtaSlotPaytable };
if (require.main === module) checkBtaSlotPaytable().then(() => console.log('BTA slot paytable: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
