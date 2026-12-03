const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaBankAll() {
    const bankPath = 'BP/scripts/bta/bank.js', dictionaryPath = 'BP/scripts/bta/i18n.js';
    const casinoPath = 'BP/scripts/casino/lang.js', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const en = 'script.i18n.str_318', es = 'script.i18n.str_1243';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { all_amount: "All ({0})", amount: "Amount" };
const ES = { all_amount: "Todo ({0})", amount: "Cantidad" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, amount) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", () => amount); }
`;
    const casino = `
const en = { all_amount: 'All ({0})' };
const es = { all_amount: 'Todo ({0})' };
export const L = { en, es };
`;
    const bank = `
import { ModalFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
async function askAmount(p, title, max) {
  const presets = [10, 50, 100, 500, 1000].filter(v => v <= max);
  const f = new ModalFormData().title(title)
    .dropdown(t(p, "amount"), [t(p, "all_amount", fmt(max)), ...presets.map(fmt)], { defaultValueIndex: 0 });
  const r = await showForm(p, f);
  if (!r || r.canceled) return 0;
  const [index, typed] = r.formValues;
  return Math.min(max, Number(typed) || (index === 0 ? max : presets[index - 1]));
}
export { askAmount };
`;
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [dictionaryPath, dictionary], [casinoPath, casino], [bankPath, bank],
        [enPath, `## ==== addon-i18n ====\n${en}=All ({0})\n${es}=Todo ({0})\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const replay = async (files, lang, locale, response) => {
        const result = [];
        class ModalFormData {
            title() { return this; }
            dropdown(_, options, config) { result.push(JSON.parse(JSON.stringify([options, config]))); return this; }
        }
        const box = vm.createContext({
            ModalFormData,
            fmt: value => '$' + value.toLocaleString('en-US'),
            showForm: async () => response,
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaBankAmountLang: getLang });'],
            [bankPath, 'globalThis.askAmount = askAmount;'],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration' &&
                (node.type !== 'ExportNamedDeclaration' || node.declaration))
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        }
        const p = { lang, clientSystemInfo: locale && { locale } };
        const amount = await box.askAmount(p, 'Bank', 1234);
        return { amount, options: result[0][0], config: result[0][1] };
    };
    const fresh = await convert([]);
    assert.equal((await replay(fresh, 'es', 'zh_CN', { formValues: [0, ''] })).options[0], 'Todo ($1,234)');
    const historical = `## ==== addon-i18n ====\n${en}=全部 ({0})\n${es}=全部 %1$s\n`;
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, historical]];
        let keyOrder;
        for (let round = 0; round <= 2; round++) {
            const output = await convert(feedback);
            const table = NS.parseLang(output.get(zhPath));
            assert.equal(table.get(en), '全部 (%1$s)');
            assert.equal(table.get(es), '全部 %1$s');
            const order = [...table.keys()].filter(key => key === en || key === es);
            keyOrder ??= order;
            assert.deepEqual(order, keyOrder);
            assert.equal(output.get(casinoPath), fresh.get(casinoPath));
            const packed = await replay(output, 'en', 'zh-CN', { formValues: [0, ''] });
            assert.deepEqual(packed, {
                amount: 1234, config: { defaultValueIndex: 0 },
                options: [{ translate: en, with: ['$1,234'] }, '$10', '$50', '$100', '$500', '$1,000'],
            });
            assert.deepEqual((await replay(output, 'es', undefined, { formValues: [1, ''] })).options[0],
                { translate: es, with: ['$1,234'] });
            assert.equal((await replay(output, 'es', 'en_US', { formValues: [1, '234'] })).options[0], 'Todo ($1,234)');
            assert.equal((await replay(output, 'en', 'zh_CN', { canceled: true })).amount, 0);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, output.get(file)]);
        }
    }

    const wrongField = await convert([[zhPath, historical], [casinoPath, casino.replaceAll('all_amount', 'unrelated_amount')]]);
    assert.equal((await replay(wrongField, 'en', 'zh_CN', { formValues: [0, ''] })).options[0], 'All ($1,234)');
}

module.exports = { checkBtaBankAll };

if (require.main === module) checkBtaBankAll().then(() => console.log('BTA bank all: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
