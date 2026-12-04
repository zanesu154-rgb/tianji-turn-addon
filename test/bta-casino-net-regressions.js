const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaCasinoNet() {
    const scripts = 'BP/scripts/casino/';
    const [enPath, esPath, zhPath] = ['en_US', 'es_ES', 'zh_CN'].map(locale => `RP/texts/${locale}.lang`);
    const en = 'script.lang.str_218', es = 'script.lang.str_671';
    const mark = '## ==== addon-i18n ====\n', english = 'Net result: {0}', spanish = 'Resultado: {0}';
    const rows = [
        ['played', 212, 665, 'Games played: §e{0}', 'Partidas: §e{0}', '游玩局数：§e{0}'],
        ['wins', 213, 666, 'Wins: §a{0}', 'Victorias: §a{0}', '胜场：§a{0}'],
        ['losses', 214, 667, 'Losses: §c{0}', 'Derrotas: §c{0}', '负场：§c{0}'],
        ['pushes', 215, 668, 'Pushes: §7{0}', 'Empates: §7{0}', '平局：§7{0}'],
        ['wagered', 216, 669, 'Total bet: §e{0}', 'Total apostado: §e{0}', '累计下注：§e{0}', true],
        ['returned', 217, 670, 'Total paid to you: §e{0}', 'Total cobrado: §e{0}', '累计派彩：§e{0}', true],
        ['best', 219, 672, 'Best win: §a{0}', 'Mejor premio: §a{0}', '单局最高奖金：§a{0}', true],
    ];
    const keyOf = id => 'script.lang.str_' + id;
    const fieldSource = rows.flatMap(([, a, b, enText, esText]) => [[keyOf(a),enText],[keyOf(b),esText]]);
    const authorRows = rows => rows.map(([key, value]) => key + '=' + value + '\n').join('');
    const authorLang = mark + authorRows([...fieldSource, [en,english], [es,spanish]]);
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `00112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `10112233-4455-4677-8899-0123456789${id}`, version: [2, 7, 0] }],
        dependencies: type === 'data' ? [{ module_name: '@minecraft/server-ui', version: '2.0.0' }] : [],
    });
    const source = new Map([
        ['BP/manifest.json', manifest('data', '01')], ['RP/manifest.json', manifest('resources', '02')],
        [scripts+'lang.js', `
const en = ${JSON.stringify(Object.fromEntries([...rows.map(([f,,,text]) => ['st.'+f,text]),
    ['st.net',english],['st.title','Personal statistics'],['st.by_game','§6Games:'],['back','Go back']]))};
const es = ${JSON.stringify(Object.fromEntries([...rows.map(([f,,,,text]) => ['st.'+f,text]),
    ['st.net',spanish],['st.title','Estadísticas personales'],['st.by_game','§6Juegos:'],['back','Volver']]))};
export const L = { en, es };
`],
        [scripts+'stats.js', `
import { ActionFormData } from '@minecraft/server-ui';
export async function showStats(p) {
  const s = load(p);
  const net = (s.returned ?? 0) - (s.wagered ?? 0);
  const lines = [
    t(p, 'st.played', s.played ?? 0), t(p, 'st.wins', s.wins ?? 0), t(p, 'st.losses', s.losses ?? 0), t(p, 'st.pushes', s.pushes ?? 0),
    t(p, 'st.wagered', fmt(s.wagered ?? 0)), t(p, 'st.returned', fmt(s.returned ?? 0)),
    t(p, 'st.net', (net >= 0 ? '§a+' : '§c-') + fmt(Math.abs(net)) + '§r'), t(p, 'st.best', fmt(s.best ?? 0)), '',
    t(p, 'st.by_game'),
  ];
  const f = new ActionFormData().title(t(p, 'st.title')).body(lines.join('\\n')).button(t(p, 'back'), ICON.exit);
  await show(p, f);
}
`],
        [enPath, authorLang], [esPath, authorLang],
    ]);
    async function convert(feedback, sourceFiles = source) {
        const mem = new MemFS([...sourceFiles, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'es_ES', 'zh_CN'], fillMissing: true });
        return mem.files;
    }
    const render = (message, table) => {
        if (typeof message === 'string') return message;
        if (message.rawtext) return message.rawtext.map(part => render(part, table)).join('');
        return message.text ?? table.get(message.translate).replace('%1$s', () => message.with?.[0] ?? '');
    };
    async function stats(files, author, locale, record) {
        class ActionFormData {
            title(value) { this.heading = value; return this; }
            body(value) { this.content = value; return this; }
            button(value, icon) { this.back = [value,icon]; return this; }
        }
        const getLang = p => p.author === 'es' ? 'es' : 'en';
        const box = vm.createContext({ ActionFormData, __lfmcBtaStatsLang: getLang, ICON: { exit: 'back-icon' },
            load: () => record ?? {}, fmt: n => '$' + n.toLocaleString('en-US'),
            t: (p, key, amount) => box.L[getLang(p)][key].replace('{0}', amount),
            show: (_p, form) => { box.form = JSON.parse(JSON.stringify(form)); },
        });
        for (const [file, expose] of [['lang.js', 'L'], ['stats.js', 'showStats']]) {
            const content = files.get(scripts + file);
            const ast = acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });
            const statements = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext(`{\n${statements}\nglobalThis.${expose} = ${expose};\n}`, box, {timeout:1000});
        }
        await box.showStats({ author, clientSystemInfo: { platformType: 'Desktop', memoryTier: 2, ...(locale ? {locale} : {}) } });
        assert.equal(box.form.back[1], 'back-icon');
        return box.form;
    }
    const amounts = rows.filter(([, , , , , , currency]) => currency);
    const originalScripts = new Map([...source].filter(([path]) => !path.endsWith('.lang')));
    const partialChinese = mark + authorRows(amounts.flatMap(([, a, b, , , translated]) =>
        [[keyOf(a), translated], [keyOf(b), translated]]).filter(([key]) => key !== keyOf(217)));
    const partial = await convert([[zhPath, partialChinese]], originalScripts);
    const dictionary = partial.get(scripts + 'lang.js');
    for (const [, a, b, enSource, esSource] of amounts) {
        assert.ok(dictionary.includes(JSON.stringify([enSource, keyOf(a)])), enSource);
        assert.ok(dictionary.includes(JSON.stringify([esSource, keyOf(b)])), esSource);
    }

    const fresh = await convert([]);
    for (const [bilingual, omitted] of [[true,null], [false,null], [false,en], [false,es], [false,keyOf(213)], [false,keyOf(667)], [false,keyOf(217)], [false,keyOf(672)]]) {
        const translations = rows.flatMap(([,a,b,,,text]) => [[keyOf(a),text],[keyOf(b),text]]);
        const zh = mark + authorRows([...translations,[en,'净盈亏：{0}'],[es,'净盈亏：%1$s']].filter(([key]) => key !== omitted));
        const paths = bilingual ? [enPath,esPath,zhPath] : [zhPath];
        let feedback = [[zhPath,zh]];
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const [enTable, esTable, zhTable] = [enPath,esPath,zhPath].map(file => NS.parseLang(files.get(file)));
            for (const [key, author, client, pattern] of [[en,undefined,esTable,english],[es,'es',enTable,spanish]]) {
                for (const [entry, amount] of [
                    [{returned:3500,wagered:1000,best:2900,played:8,wins:3,losses:4,pushes:1},'§a+$2,500§r'], [{wagered:1200},'§c-$1,200§r'], [undefined,'§a+$0§r'],
                ]) {
                    const form = await stats(files, author, undefined, entry);
                    const baseline = await stats(fresh, author, undefined, entry);
                    const previous = pattern.replace('{0}', amount);
                    const original = render(baseline.content, client);
                    assert.ok(original.includes(previous));
                    assert.deepEqual(form.back, baseline.back);
                    assert.deepEqual(form.heading, baseline.heading);
                    assert.equal(render(form.content, client), original);
                    assert.deepEqual((await stats(files, author, 'en_US', entry)).content, baseline.content);
                    let expected = original;
                    for (const [field, a, b, enSource, esSource, zhSource, currency] of rows) {
                        const fieldKey = keyOf(author === 'es' ? b : a);
                        const value = entry?.[field] ?? 0;
                        const amount = currency ? '$' + value.toLocaleString('en-US') : String(value);
                        const part = form.content.rawtext.find(part => part.translate === fieldKey);
                        if (omitted === fieldKey) assert.equal(part, undefined);
                        else {
                            assert.deepEqual(part, {translate:fieldKey, with:[amount]});
                            expected = expected.replace((author === 'es' ? esSource : enSource).replace('{0}', amount),
                                zhSource.replace('{0}', amount));
                        }
                    }
                    const netPart = form.content.rawtext.find(part => part.translate === key);
                    if (key === omitted) assert.equal(netPart, undefined);
                    else {
                        assert.deepEqual(netPart, { translate:key, with:[amount] });
                        expected = expected.replace(previous, '净盈亏：'+amount);
                    }
                    assert.equal(render(form.content, zhTable), expected);
                }
            }
            feedback = paths.map(path => [path,files.get(path)]);
        }
    }
}
module.exports = { checkBtaCasinoNet };
if (require.main === module) checkBtaCasinoNet().then(() => console.log('BTA casino net: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
