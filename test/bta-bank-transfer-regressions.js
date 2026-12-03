const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaBankTransfer() {
    const bankPath = 'BP/scripts/bta/bank.js', dictionaryPath = 'BP/scripts/bta/i18n.js';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const [sentEn, receivedEn, sentEs, receivedEs] = [501, 502, 1423, 1424].map(n => 'script.i18n.str_' + n);
    const templates = [
        [sentEn, '§aSent {0} to {1}.', '§a已向 {1} 转账 {0}。'],
        [receivedEn, '§aYou received {0} from {1}.', '§a你收到了来自 %2$s 的 {0}。'],
        [sentEs, '§aEnviaste {0} a {1}.', '§a已向 %2$s 转账 {0}。'],
        [receivedEs, '§aRecibiste {0} de {1}.', '§a你收到了来自 {1} 的 %1$s。'],
    ];
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "bank.sent": "§aSent {0} to {1}.", "bank.received": "§aYou received {0} from {1}.", "eco.no_funds": "No funds", error: "Error" };
const ES = { "bank.sent": "§aEnviaste {0} a {1}.", "bank.received": "§aRecibiste {0} de {1}.", "eco.no_funds": "Sin fondos", error: "Error" };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, field, ...args) {
    return (getLang(p) === "es" ? ES[field] : EN[field]).replace(/\\{([01])\\}/g, (_, index) => args[index]);
}
`;
    const bank = `
import { ModalFormData } from "@minecraft/server-ui";
import { t } from "./i18n.js";
import { send, sound, fmt, withLock, valid } from "./core.js";
async function transferMenu(p) {
  const r = await showForm(p, new ModalFormData().title("Transfer"));
  if (!r || r.canceled) return;
  const [to, v] = r.formValues;
  await withLock(p, async () => {
    const res = transfer(p, to, v);
    if (res === "ok") { sound(p, "sando.coin"); send(p, t(p, "bank.sent", fmt(v), to.name)); send(to, t(to, "bank.received", fmt(v), p.name)); sound(to, "sando.coin"); }
    else send(p, t(p, res === "funds" ? "eco.no_funds" : "error"));
  });
}
export { transferMenu };
`;
    const section = '## ==== addon-i18n ====\n';
    const languageFile = rows => section + rows.map(([key, value]) => key + '=' + value).join('\n') + '\n';
    const enLang = languageFile(templates.map(([key, source]) => [key, source]));
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [dictionaryPath, dictionary], [bankPath, bank], [enPath, enLang],
    ]);
    const convert = async (feedback, source = original) => {
        const mem = new MemFS([...source, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const prefix = '§6[§cBTA§6]§r ';
    const sender = 'Deposit';
    const recipient = '§bWithdraw 100%';
    const replay = async (files, senderLocale = 'zh_CN', recipientLocale = 'zh_CN', outcome = 'ok', reversed = false) => {
        const events = [];
        const player = (name, lang, locale, id) => ({
            name, lang, id, clientSystemInfo: locale && { locale },
            sendMessage: payload => events.push(['chat', id, JSON.parse(JSON.stringify(payload))]),
        });
        const p = player(sender, reversed ? 'es' : 'en', senderLocale, 'from');
        const to = player(recipient, reversed ? 'en' : 'es', recipientLocale, 'to');
        const box = vm.createContext({
            __lfmcBtaTransferPrefix: prefix,
            ModalFormData: class { title() { return this; } },
            valid: value => value === p || value === to,
            fmt: n => '$' + n.toLocaleString('en-US'),
            send: (player, value) => player.sendMessage(prefix + value),
            sound: (player, file) => events.push(['sound', player.id, file]),
            showForm: async () => ({ formValues: [to, 1234], canceled: outcome === 'cancel' }),
            withLock: async (_, fn) => { if (outcome !== 'locked') await fn(); },
            transfer: (_, __, amount) => {
                if (outcome !== 'ok') return outcome;
                events.push(['history', 'from', amount], ['history', 'to', amount]);
                return 'ok';
            },
        });
        for (const [file, expose] of [
            [dictionaryPath, 'Object.assign(globalThis, { t, __lfmcBtaTransferLang: getLang });'],
            [bankPath, 'globalThis.transferMenu = transferMenu;'],
        ]) {
            const source = files.get(file);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration' &&
                (node.type !== 'ExportNamedDeclaration' || node.declaration))
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${expose}\n}`, box, { timeout: 1000 });
        }
        await box.transferMenu(p);
        return events;
    };
    const payload = (key, name) => ({ rawtext: [{ text: prefix },
        { translate: key, with: { rawtext: [{ text: '$1,234' }, { text: name }] } }] });
    const fresh = await convert([]);
    const untranslated = await replay(fresh);
    assert.deepEqual(untranslated.slice(3, 5), [
        ['chat', 'from', prefix + '§aSent $1,234 to ' + recipient + '.'],
        ['chat', 'to', prefix + '§aRecibiste $1,234 de ' + sender + '.'],
    ]);
    const zhRows = templates.map(([key,, text]) => [key, text]);
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, 'other.template={0} {1}\n' + languageFile(zhRows)]];
        if (bilingual) feedback.push([enPath, enLang]);
        for (let round = 0; round < 3; round++) {
            const files = await convert(feedback);
            const output = await replay(files);
            assert.deepEqual(output, [
                ...untranslated.slice(0, 3), ['chat', 'from', payload(sentEn, recipient)],
                ['chat', 'to', payload(receivedEs, sender)], untranslated.at(-1),
            ]);
            const reversed = await replay(files, 'en_US', null, 'ok', true);
            assert.deepEqual(reversed.slice(3, 5), [
                ['chat', 'from', prefix + '§aEnviaste $1,234 a ' + recipient + '.'],
                ['chat', 'to', payload(receivedEn, sender)],
            ]);
            assert.deepEqual(await replay(files, 'zh_CN', 'zh_CN', 'funds'), [['chat', 'from', prefix + 'No funds']]);
            assert.deepEqual(await replay(files, 'zh_CN', 'zh_CN', 'error'), [['chat', 'from', prefix + 'Error']]);
            assert.deepEqual(await replay(files, 'zh_CN', 'zh_CN', 'cancel'), []);
            assert.deepEqual(await replay(files, 'zh_CN', 'zh_CN', 'locked'), []);
            const table = NS.parseLang(files.get(zhPath));
            assert.equal(table.get('other.template'), '{0} {1}');
            assert.deepEqual([...table].filter(([key]) => templates.some(([k]) => k === key)),
                zhRows.map(([key, value]) => [key, value.replace('{0}', '%1$s').replace('{1}', '%2$s')]));
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
    const missing = await convert([[zhPath, languageFile(zhRows.filter(([key]) => key !== receivedEs))]]);
    assert.deepEqual((await replay(missing)).slice(3, 5), [
        ['chat', 'from', payload(sentEn, recipient)], untranslated[4],
    ]);
    const zhOnly = new Map(original);
    zhOnly.delete(enPath);
    let sparse = languageFile([
        ['script.i18n.str_127', '§a已与 {1} 交易 {0}。'],
        ...zhRows.filter(([key]) => key !== receivedEs),
    ]);
    for (let round = 0; round < 3; round++) {
        const files = await convert([[zhPath, sparse]], zhOnly);
        for (const [key, source] of templates) {
            assert.ok(files.get(dictionaryPath).includes(JSON.stringify([source, key])), key);
        }
        assert.deepEqual((await replay(files)).slice(3, 5), [
            ['chat', 'from', payload(sentEn, recipient)], untranslated[4],
        ]);
        const table = NS.parseLang(files.get(zhPath));
        assert.equal(table.get(sentEs), '§a已向 %2$s 转账 %1$s。');
        assert.equal(table.get(receivedEs), templates[3][1]);
        sparse = files.get(zhPath);
    }
}

module.exports = { checkBtaBankTransfer };

if (require.main === module) checkBtaBankTransfer().then(() => console.log('BTA bank transfer: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
