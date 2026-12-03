const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaBankHistory() {
    const bankPath = 'BP/scripts/bta/bank.js', dictionaryPath = 'BP/scripts/bta/i18n.js';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const dep = 'script.i18n.str_494', earned = 'script.i18n.str_515', esIn = 'script.i18n.str_1436';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "hist.dep": "Deposit", "bank.deposit": "Deposit", "hist.earn": "Earned",
    "hist.in": "In", "bank.history": "History", "hist.empty": "No movements yet.", ok: "OK" };
const ES = { "hist.in": "Entrada", "hist.empty": "Sin movimientos aún." };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, field) { return (getLang(p) === "es" ? ES[field] : EN[field]) ?? EN[field] ?? field; }
`;
    const bank = `
import { ActionFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
async function historyMenu(p) {
  const h = pget(p, "hist", []);
  const lines = h.slice(0, 20).map(([day, kind, amt, note]) => \`§7D\${day} §f\${t(p, "hist." + kind)} §e\${fmt(amt)} §8\${note}\`);
  await showForm(p, new ActionFormData().title(t(p, "bank.history")).body(lines.join("\\n") || t(p, "hist.empty")).button(t(p, "ok")));
}
export async function depositMenu(p) {
  await showForm(p, new ActionFormData().button(t(p, "bank.deposit")));
}
export { historyMenu };
`;
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [dictionaryPath, dictionary], [bankPath, bank],
        [enPath, `## ==== addon-i18n ====\n${dep}=Deposit\n${earned}=Earned\n${esIn}=Entrada\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const replay = async (files, lang, locale, rows) => {
        const forms = [];
        const frozen = Object.freeze(rows.map(row => Object.freeze([...row])));
        class ActionFormData {
            title(value) { this.heading = value; return this; }
            body(value) { this.content = value; return this; }
            button(value) { this.buttonLabel = value; return this; }
        }
        const box = vm.createContext({
            ActionFormData,
            fmt: n => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US'),
            pget: (_, field) => { assert.equal(field, 'hist'); return frozen; },
            showForm: async (_, form) => forms.push(JSON.parse(JSON.stringify(form))),
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaHistoryLang: getLang });'],
            [bankPath, 'Object.assign(globalThis, { historyMenu, depositMenu });'],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration' &&
                (node.type !== 'ExportNamedDeclaration' || node.declaration))
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        }
        const player = { lang, clientSystemInfo: locale && { locale } };
        await box.historyMenu(player);
        await box.depositMenu(player);
        return forms;
    };
    const rows = [[7, 'dep', -1234, '§bDeposit'], [6, 'in', 75, 'Entry'], [5, 'custom', 10, 'Note']];
    const fresh = await convert([]);
    const [freshForm] = await replay(fresh, 'en', 'zh_CN', rows);
    assert.match(freshForm.content, /§7D7 §fDeposit §e-\$1,234 §8§bDeposit/);
    const translated = `## ==== addon-i18n ====\n${dep}=存款\n${esIn}=收入\n`;
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, translated]];
        for (let round = 0; round < 3; round++) {
            const output = await convert(feedback);
            const [form, buttons] = await replay(output, 'en', 'zh-CN', rows);
            assert.deepEqual(form.content, { rawtext: [
                { text: '§7D7 §f' }, { translate: dep }, { text: ' §e-$1,234 §8§bDeposit' }, { text: '\n' },
                { text: '§7D6 §fIn §e$75 §8Entry' }, { text: '\n' }, { text: '§7D5 §fhist.custom §e$10 §8Note' },
            ] });
            assert.deepEqual(buttons.buttonLabel, { rawtext: [{ translate: dep }] });
            const [missing] = await replay(output, 'en', 'zh_CN', [[1, 'earn', 3, 'Earned']]);
            assert.equal(missing.content, '§7D1 §fEarned §e$3 §8Earned');
            const [fallback] = await replay(output, 'en', 'en_US', rows);
            assert.equal(fallback.content, freshForm.content);
            const [spanish] = await replay(output, 'es', undefined, rows);
            assert.equal(spanish.content.rawtext.find(part => part.translate)?.translate, esIn);
            const [limit] = await replay(output, 'en', 'zh_CN', Array.from({ length: 22 }, (_, i) => [i, 'dep', i, '']));
            assert.equal(limit.content.rawtext.filter(part => part.translate === dep).length, 20);
            const [empty] = await replay(output, 'en', 'zh_CN', []);
            assert.deepEqual(empty, (await replay(fresh, 'en', 'zh_CN', []))[0]);
            const table = NS.parseLang(output.get(zhPath));
            assert.deepEqual([...table].filter(([key]) => key === dep || key === esIn), [[dep, '存款'], [esIn, '收入']]);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, output.get(file)]);
        }
    }
}

module.exports = { checkBtaBankHistory };

if (require.main === module) checkBtaBankHistory().then(() => console.log('BTA bank history: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
