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
    const bonusKeys = ['script.lang.str_229', 'script.lang.str_681'];
    const bonusSources = ['§e{0}§r anywhere: 2 = x{1}, 1 = x{2}', '§e{0}§r en cualquier lugar: 2 = x{1}, 1 = x{2}'];
    const bonusTranslations = ['一图案 x%3$s，二图案 x%2$s，目标 §e%1$s§r', '任意 §e{0}§r：2 个 x{1}，1 个 x{2}'];
    const bonusLang = (values, missing) => bonusKeys.map((key, i) =>
        key === missing ? '' : `${key}=${values[i]}\n`).join('');
    const wildKeys = ['script.lang.str_231', 'script.lang.str_683'];
    const wildSources = ['Match 3, 4 or 5 symbols from the left. §e{0}§r is WILD.',
        'Junta 3, 4 o 5 símbolos desde la izquierda. §e{0}§r es COMODÍN.'];
    const wildTranslations = ['从左起匹配 3、4 或 5 个图案。§e{0}§r 为百搭图案。',
        '从左起匹配 3、4 或 5 个图案。§e%1$s§r 为百搭图案。'];
    const wildLang = (values, missing) => wildKeys.map((key, i) =>
        key === missing ? '' : `${key}=${values[i]}\n`).join('');
    const jackpotKeys = ['script.lang.str_230', 'script.lang.str_682'];
    const jackpotSources = ['{0}% of every bet goes to the Mega Jackpot. 3 crowns win it all!',
        'El {0}% de cada apuesta va al Mega Jackpot. ¡3 coronas se lo llevan todo!'];
    const jackpotText = '每次下注的 {0}% 将注入超级头奖池。凑齐 3 顶皇冠即可独揽全部奖池！';
    const escapedJackpot = jackpotText.replace('{0}%', '%1$s%%');
    const jackpotLang = (values, missing) => jackpotKeys.map((key, i) =>
        key === missing ? '' : `${key}=${values[i]}\n`).join('');
    const megaKey = 'script.lang.str_226';
    const megaSource = 'MEGA JACKPOT';
    const megaLang = value => `${megaKey}=${value}\n`;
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
const en = {'slot.mega': '${megaSource}', 'slot.jackpot_rules': '${jackpotSources[0]}', 'slot.video_rules': '${wildSources[0]}', 'slot.bonus': '${bonusSources[0]}', 'sym.cherry': 'Cherry', 'sym.creeper': 'Creeper', 'sym.enderman': 'Enderman', 'col.orange': 'Orange', 'sym.orange': 'Orange', ${JSON.stringify(otherLabels(3)).slice(1,-1)}};
const es = {'slot.mega': '${megaSource}', 'slot.jackpot_rules': '${jackpotSources[1]}', 'slot.video_rules': '${wildSources[1]}', 'slot.bonus': '${bonusSources[1]}', 'sym.cherry': 'Cereza', 'sym.creeper': 'Creeper', 'sym.enderman': 'Enderman', 'col.orange': 'Naranja', 'sym.orange': 'Naranja', ${JSON.stringify(otherLabels(4)).slice(1,-1)}};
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
    L.push(t(p, 'slot.video_rules', symName(p, cfg.set, cfg.wild)));
    L.push('VIDEO');
  } else {
    L.push(t(p, 'slot.rules3'));
    SYMBOLS[cfg.set].forEach((s, i) => {
      if (cfg.jackpotSym === i) L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = §6\${t(p, 'slot.mega')} (\${fmt(jackpot(cfg.seed))})\`);
      else L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = x\${cfg.pay3[i]}\`);
    });
    L.push(t(p, 'slot.bonus', symName(p, cfg.set, cfg.bonusSym), cfg.bonus2, cfg.bonus1));
    if (kind === 'jackpot') L.push(t(p, 'slot.jackpot_rules', Math.round(cfg.contrib * 100)));
  }
  await info(p, t(p, 'paytable'), L.join('\\n'));
}
`],
        [langPaths[0], lang(source) + bonusLang(bonusSources) + wildLang(wildSources) + jackpotLang(jackpotSources) + megaLang(megaSource)],
        [langPaths[1], lang(source) + bonusLang(bonusSources) + wildLang(wildSources) + jackpotLang(jackpotSources) + megaLang(megaSource)],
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
            ActionFormData, SYMBOLS: {
                mixed: ['cherry', 'orange', 'creeper', 'enderman'],
                jackpot: ['cherry', 'orange', 'creeper', 'crown'],
                video: ['cherry', 'star'],
            },
            __lfmcBtaPaytableLang: p => p.author === 'es' ? 'es' : 'en',
            t: (p, key, ...args) => (box.L[p.author === 'es' ? 'es' : 'en'][key] ?? rows[key])
                .replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match),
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
            kind, { set: kind === 'video' || kind === 'jackpot' ? kind : 'mixed', wild: 1, pay3: [12, 18, 20, 35], jackpotSym: 3, bonusSym: 0, bonus2: 6, bonus1: 1, contrib: 0.10 });
        return box.form;
    }
    function render(part, table) {
        if (typeof part === 'string') return part;
        if (part.text !== undefined) return part.text;
        if (part.rawtext) return part.rawtext.map(node => render(node, table)).join('');
        return table.get(part.translate).replace(/%(\d+)\$s|%%/g, (match, index) =>
            match === '%%' ? '%' : part.with?.rawtext ? render(part.with.rawtext[Number(index) - 1], table) : match);
    }
    const sourceOnly = original.filter(([path]) => !path.endsWith('.lang'));
    const partial = await convert([[langPaths[2], lang(translations, keys[0])]], sourceOnly);
    const partialDictionary = partial.get(prefix + 'lang.js');
    for (const [value, key] of [['Cherry', keys[0]], ['Lemon', 'script.lang.str_233'], ['Creeper', keys[2]]]) {
        assert.ok(partialDictionary.includes(JSON.stringify([value, key])), value);
    }
    for (const missing of bonusKeys) {
        const partialBonus = await convert([[langPaths[2], lang(translations) + bonusLang(bonusTranslations, missing)]], sourceOnly);
        const dictionary = partialBonus.get(prefix + 'lang.js');
        bonusKeys.forEach((key, i) => assert.ok(dictionary.includes(JSON.stringify([bonusSources[i], key])), key));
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
    for (const missing of [null, bonusKeys[0], bonusKeys[1], keys[0], keys[1]]) {
        let backfill = [[langPaths[2], lang(translations, missing) + bonusLang(bonusTranslations, missing)]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(backfill);
            const zh = NS.parseLang(files.get(langPaths[2]));
            for (const [i, author] of ['en', 'es'].entries()) {
                const actual = await form(files, author);
                const rendered = render(actual.content, zh).split('\n').at(-1);
                const raw = actual.content.rawtext.find(part => part.translate === bonusKeys[i]);
                const fallback = bonusSources[i].replace('{0}', source[i]).replace('{1}', '6').replace('{2}', '1');
                if (missing === bonusKeys[i]) {
                    assert.equal(raw, undefined);
                    assert.equal(rendered, fallback);
                    continue;
                }
                const label = missing === keys[i] ? { text: source[i] } : { translate: keys[i] };
                assert.deepEqual(raw.with.rawtext, [label, { text: '6' }, { text: '1' }]);
                const displayed = missing === keys[i] ? source[i] : '樱桃';
                assert.equal(rendered, i === 0 ? `一图案 x1，二图案 x6，目标 §e${displayed}§r` :
                    `任意 §e${displayed}§r：2 个 x6，1 个 x1`);
                const otherClient = NS.parseLang(files.get(langPaths[1 - i]));
                assert.equal(render(actual.content, otherClient).split('\n').at(-1), fallback);
            }
            backfill = [[langPaths[2], files.get(langPaths[2])]];
        }
    }
    const reordered = await convert([[langPaths[2], lang(translations) + bonusLang(bonusTranslations)]], sourceOnly);
    const reorderedBody = (await form(reordered, 'en')).content;
    const reorderedNote = reorderedBody.rawtext.find(part => part.translate === bonusKeys[0]);
    assert.deepEqual(reorderedNote.with.rawtext.slice(1), [{ text: '6' }, { text: '1' }]);
    assert.ok(render(reorderedNote, NS.parseLang(reordered.get(langPaths[2]))).startsWith('一图案 x1，二图案 x6，目标 §e'));
    const incomplete = await convert([[langPaths[2], lang(translations) +
        bonusLang(['只显示 %1$s 和 %2$s', bonusTranslations[1]])]]);
    assert.ok(!(await form(incomplete, 'en')).content.rawtext.some(part => part.translate === bonusKeys[0]));
    assert.ok((await form(incomplete, 'es')).content.rawtext.some(part => part.translate === bonusKeys[1]));
    const starKeys = ['script.lang.str_236', 'script.lang.str_688'];
    for (const missing of [null, ...wildKeys, ...starKeys]) {
        const historical = lang(translations, missing) + wildLang(wildTranslations, missing);
        if (wildKeys.includes(missing)) {
            const partial = await convert([[langPaths[2], historical]], sourceOnly);
            const dictionary = partial.get(prefix + 'lang.js');
            wildKeys.forEach((key, i) => assert.ok(dictionary.includes(JSON.stringify([wildSources[i], key])), key));
        }
        let backfill = [[langPaths[2], historical]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(backfill);
            const zh = NS.parseLang(files.get(langPaths[2]));
            for (const [i, author] of ['en', 'es'].entries()) {
                const actual = await form(files, author, undefined, 'video');
                const original = await form(fresh, author, undefined, 'video');
                const cross = NS.parseLang(files.get(langPaths[1 - i]));
                assert.equal(render(actual.content, cross), render(original.content, cross));
                assert.deepEqual(actual.back, original.back);
                if (missing === wildKeys[i]) {
                    assert.deepEqual(actual.content, original.content);
                    continue;
                }
                const label = missing === starKeys[i] ? { text: i === 0 ? 'Star' : 'Estrella' } : { translate: starKeys[i] };
                assert.deepEqual(actual.content.rawtext[0], { translate: wildKeys[i], with: { rawtext: [label] } });
                assert.equal(render(actual.content, zh).split('\n')[0],
                    `从左起匹配 3、4 或 5 个图案。§e${label.text ?? '星星'}§r 为百搭图案。`);
            }
            backfill = [[langPaths[2], files.get(langPaths[2])]];
        }
    }
    for (const missing of [null, ...jackpotKeys]) {
        const historical = lang(translations) + jackpotLang([jackpotText, escapedJackpot], missing);
        if (missing) {
            const partial = await convert([[langPaths[2], historical]], sourceOnly);
            const dict = partial.get(prefix + 'lang.js');
            jackpotKeys.forEach((key, i) => assert.ok(dict.includes(JSON.stringify([jackpotSources[i], key])), key));
        }
        let backfill = [[langPaths[2], historical]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(backfill);
            const zh = NS.parseLang(files.get(langPaths[2]));
            for (const [i, author] of ['en', 'es'].entries()) {
                const actual = await form(files, author, undefined, 'jackpot');
                const original = await form(fresh, author, undefined, 'jackpot');
                const cross = NS.parseLang(files.get(langPaths[1 - i]));
                assert.equal(render(actual.content, cross), render(original.content, cross));
                assert.deepEqual(actual.back, original.back);
                const displayed = render(actual.content, zh).split('\n').at(-1);
                if (missing === jackpotKeys[i]) {
                    assert.equal(displayed, jackpotSources[i].replace('{0}', '10'));
                    continue;
                }
                assert.deepEqual(actual.content.rawtext.at(-1), {
                    translate: jackpotKeys[i], with: { rawtext: [{ text: '10' }] },
                });
                assert.equal(zh.get(jackpotKeys[i]), escapedJackpot);
                assert.equal(displayed, jackpotText.replace('{0}', '10'));
            }
            backfill = [[langPaths[2], files.get(langPaths[2])]];
        }
    }
    const crownKeys = ['script.lang.str_237', 'script.lang.str_689'];
    const withoutMega = lang(translations) + jackpotLang([jackpotText, escapedJackpot]);
    const partialMega = await convert([[langPaths[2], withoutMega]], sourceOnly);
    const dictionary = partialMega.get(prefix + 'lang.js');
    assert.ok(dictionary.includes(JSON.stringify([megaSource, megaKey])));
    for (const [bilingual, missing] of [[true, null], [false, null], [false, megaKey], ...crownKeys.map(key => [false, key])]) {
        const zhHistory = lang(translations, missing) + jackpotLang([jackpotText, escapedJackpot]) +
            (missing === megaKey ? '' : megaLang('超级头奖'));
        let backfill = [[langPaths[2], zhHistory]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(backfill);
            const table = NS.parseLang(files.get(langPaths[2]));
            for (const [i, author] of ['en', 'es'].entries()) {
                const actual = await form(files, author, undefined, 'jackpot');
                const original = await form(fresh, author, undefined, 'jackpot');
                const cross = NS.parseLang(files.get(langPaths[1 - i]));
                assert.equal(render(actual.content, cross), render(original.content, cross));
                assert.deepEqual(actual.back, original.back);
                const crown = missing === crownKeys[i] ? (i === 0 ? 'Crown' : 'Corona') : '皇冠';
                const mega = missing === megaKey ? megaSource : '超级头奖';
                assert.ok(render(actual.content, table).includes(`§e${crown} x3§r  = §6${mega} ($12,345)`));
                const parts = actual.content.rawtext;
                assert.equal(parts.some(part => part.translate === megaKey), missing !== megaKey);
                assert.equal(parts.some(part => part.translate === crownKeys[i]), missing !== crownKeys[i]);
            }
            backfill = (bilingual ? langPaths : [langPaths[2]]).map(key => [key, files.get(key)]);
        }
    }
}
module.exports = { checkBtaSlotPaytable };
if (require.main === module) checkBtaSlotPaytable().then(() => console.log('BTA slot paytable: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
