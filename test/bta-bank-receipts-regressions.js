const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaBankReceipts() {
    const bankPath = 'BP/scripts/bta/bank.js', dictionaryPath = 'BP/scripts/bta/i18n.js';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const templates = [
        ['script.i18n.str_499', '§aDeposited {0}.', '§a已存入 {0}。'],
        ['script.i18n.str_500', '§aWithdrew {0}.', '§a已取出 %1$s。'],
        ['script.i18n.str_1421', '§aDepositaste {0}.', '§a已存入 %1$s。'],
        ['script.i18n.str_1422', '§aRetiraste {0}.', '§a已取出 {0}。'],
    ];
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "bank.deposited_bta": "§aDeposited {0}.", "bank.withdrew_bta": "§aWithdrew {0}.", "eco.no_funds": "No funds", "inv.full": "Inventory full" };
const ES = { "bank.deposited_bta": "§aDepositaste {0}.", "bank.withdrew_bta": "§aRetiraste {0}.", "eco.no_funds": "Sin fondos", "inv.full": "Inventario lleno" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, field, value) { return (getLang(p) === "es" ? ES[field] : EN[field]).replace("{0}", () => value); }
`;
    const bank = `
import { ActionFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
import { send, sound, fmt, withLock, valid } from "./core.js";
export async function bankMenu(p) {
  const r = await showForm(p, new ActionFormData().title("Bank menu"));
  if (!r || r.canceled) return;
  const v = r.amount;
  if (r.selection === 0) await withLock(p, async () => {
    if (bankDeposit(p, v)) { sound(p, "sando.coin"); send(p, t(p, "bank.deposited_bta", fmt(v))); } else send(p, t(p, "eco.no_funds"));
  });
  if (r.selection === 1) await withLock(p, async () => {
    const res = bankWithdraw(p, v);
    if (res === "ok") { sound(p, "sando.coin"); send(p, t(p, "bank.withdrew_bta", fmt(v))); } else send(p, t(p, res === "full" ? "inv.full" : "eco.no_funds"));
  });
}
`;
    const enLang = '## ==== addon-i18n ====\n' + templates.map(([key, source]) => key + '=' + source).join('\n') + '\n';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [dictionaryPath, dictionary], [bankPath, bank], [enPath, enLang],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const prefix = '§6[§cBTA§6]§r ';
    const replay = async (files, lang, locale, selection, outcome = 'ok') => {
        const events = [];
        const p = { lang, clientSystemInfo: locale && { locale },
            sendMessage: payload => events.push(['chat', JSON.parse(JSON.stringify(payload))]) };
        const box = vm.createContext({
            __lfmcBtaBankReceiptPrefix: prefix,
            ActionFormData: class { title() { return this; } },
            valid: player => player === p,
            fmt: n => '$' + n.toLocaleString('en-US'),
            send: (player, value) => player.sendMessage(prefix + value),
            sound: (_, sound) => events.push(['sound', sound]),
            showForm: async () => ({ selection, amount: 1234, canceled: selection == null }),
            withLock: async (_, fn) => { if (outcome !== 'locked') await fn(); },
            bankDeposit: (_, value) => {
                if (outcome !== 'ok') return false;
                events.push(['deposit', value], ['history', value]);
                return true;
            },
            bankWithdraw: (_, value) => {
                if (outcome !== 'ok') return outcome;
                events.push(['withdraw', value], ['refund', 234], ['history', 1000]);
                return 'ok';
            },
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaBankReceiptLang: getLang });'],
            [bankPath, 'globalThis.bankMenu = bankMenu;'],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        }
        await box.bankMenu(p);
        return events;
    };
    const localized = key => ['chat', { rawtext: [{ text: prefix }, { translate: key, with: ['$1,234'] }] }];
    const fresh = await convert([]);
    assert.equal((await replay(fresh, 'es', 'zh_CN', 0)).at(-1)[1], prefix + '§aDepositaste $1,234.');
    const zhLang = 'other.template=序号 {0}\n## ==== addon-i18n ====\n' +
        templates.map(([key,, text]) => key + '=' + text).join('\n') + '\n';
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, zhLang]];
        if (bilingual) feedback.push([enPath, enLang]);
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            for (const [lang, deposit, withdraw] of [
                ['en', templates[0][0], templates[1][0]], ['es', templates[2][0], templates[3][0]],
            ]) {
                assert.deepEqual(await replay(files, lang, 'zh_CN', 0),
                    [['deposit', 1234], ['history', 1234], ['sound', 'sando.coin'], localized(deposit)]);
                assert.deepEqual(await replay(files, lang, undefined, 1),
                    [['withdraw', 1234], ['refund', 234], ['history', 1000], ['sound', 'sando.coin'], localized(withdraw)]);
            }
            assert.equal((await replay(files, 'es', 'en_US', 1)).at(-1)[1], prefix + '§aRetiraste $1,234.');
            assert.deepEqual(await replay(files, 'en', 'zh_CN', 1, 'full'), [['chat', prefix + 'Inventory full']]);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', 0, 'funds'), [['chat', prefix + 'No funds']]);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', 1, 'funds'), [['chat', prefix + 'No funds']]);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', 0, 'locked'), []);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', undefined), []);
            const keys = new Set(templates.map(([key]) => key));
            const table = NS.parseLang(files.get(zhPath));
            assert.equal(table.get('other.template'), '序号 {0}');
            assert.deepEqual([...table].filter(([key]) => keys.has(key)),
                templates.map(([key,, text]) => [key, text.replace('{0}', '%1$s')]));
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
}

module.exports = { checkBtaBankReceipts };

if (require.main === module) checkBtaBankReceipts().then(() => console.log('BTA bank receipts: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
