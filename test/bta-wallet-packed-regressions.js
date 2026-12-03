const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaWalletPacked() {
    const root = 'BP/scripts/bta/';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const enKey = 'script.i18n.str_508', esKey = 'script.i18n.str_1430';
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "wallet.packed": "§aPacked {0}.", "wallet.broken": "§aDone." };
const ES = { "wallet.packed": "§aAgrupaste {0}.", "wallet.broken": "§aHecho." };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", () => value); }
`;
    const wallet = `
import { t } from "./i18n.js";
import { valid, fmt, send, sound, withLock } from "./core.js";
import { ActionFormData } from "@minecraft/server-ui";
export async function walletMenu(p) {
  const { selection, canceled } = await showForm(p, new ActionFormData().title("Wallet menu"));
  if (canceled) return;
  const o = ["pack", 100, "back"][selection];
  if (o === "back") return homeMenu(p);
  await withLock(p, async () => {
    if (o === "pack") { const v = packAll(p); sound(p, "sando.coin"); send(p, t(p, "wallet.packed", fmt(v))); }
    else { breakBill(p, o); send(p, t(p, "wallet.broken")); }
  });
}
`;
    const historicalEnglish = `## ==== addon-i18n ====\n${enKey}=§aPacked {0}.\n${esKey}=§aAgrupaste {0}.\n`;
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [root + 'bank.js', wallet], [root + 'i18n.js', dictionary], [enPath, historicalEnglish],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };

    const prefix = '§6[§cBTA§6]§r ';
    const replay = async (files, lang, locale, selection, amount, overflow = false) => {
        const events = [];
        const p = { lang, sendMessage: payload => events.push(['chat', JSON.parse(JSON.stringify(payload))]) };
        if (locale) p.clientSystemInfo = { locale };
        const context = vm.createContext({
            __lfmcBtaPackedPrefix: prefix,
            ActionFormData: class { title() { return this; } },
            valid: player => player === p,
            fmt: value => '$' + value.toLocaleString('en-US'),
            send: (player, value) => player.sendMessage(prefix + value),
            sound: (_, sound) => events.push(['sound', sound]),
            showForm: async () => ({ selection, canceled: selection == null }),
            homeMenu: () => events.push(['home']),
            withLock: async (_, fn) => {
                events.push(['lock']);
                await fn();
                events.push(['unlock']);
            },
            packAll: () => {
                events.push(['pack']);
                if (overflow) events.push(['credit', 234], ['overflow notice']);
                return amount;
            },
            breakBill: (_, value) => events.push(['break', value]),
        });
        for (const [name, tail] of [
            ['i18n.js', 'Object.assign(globalThis, { t, __lfmcBtaPackedLang: getLang });'],
            ['bank.js', 'globalThis.walletMenu = walletMenu;'],
        ]) {
            const source = files.get(root + name);
            const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => source.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${tail}\n}`, context, { timeout: 1000 });
        }
        await context.walletMenu(p);
        return events;
    };
    const packed = (key, amount) => ({ rawtext: [{ text: prefix }, { translate: key, with: [amount] }] });
    const normal = payload => [['lock'], ['pack'], ['sound', 'sando.coin'], ['chat', payload], ['unlock']];
    const fresh = await convert([]);
    assert.deepEqual(await replay(fresh, undefined, 'zh_CN', 0, 500), normal(prefix + '§aPacked $500.'));

    const historical = `other.template=序号 {0}\n## ==== addon-i18n ====\n${enKey}=§a已打包 {0}。\n${esKey}=§a已打包 %1$s。\n`;
    for (const bilingual of [true, false]) {
        let feedback = [[zhPath, historical]];
        if (bilingual) feedback.push([enPath, historicalEnglish]);
        let first;
        for (let round = 0; round <= 2; round++) {
            const files = await convert(feedback);
            const lang = NS.parseLang(files.get(zhPath));
            assert.deepEqual([lang.get(enKey), lang.get(esKey), lang.get('other.template')],
                ['§a已打包 %1$s。', '§a已打包 %1$s。', '序号 {0}']);
            first ??= [...lang].filter(([key]) => key === enKey || key === esKey);
            assert.deepEqual([...lang].filter(([key]) => key === enKey || key === esKey), first);
            assert.deepEqual(await replay(files, 'en', 'zh-CN', 0, 1234, true), [
                ['lock'], ['pack'], ['credit', 234], ['overflow notice'], ['sound', 'sando.coin'],
                ['chat', packed(enKey, '$1,234')], ['unlock'],
            ]);
            assert.deepEqual(await replay(files, 'es', undefined, 0, 0), normal(packed(esKey, '$0')));
            assert.deepEqual(await replay(files, 'es', 'en_US', 0, 500), normal(prefix + '§aAgrupaste $500.'));
            assert.deepEqual(await replay(files, 'es', 'zh_CN', 1, 0),
                [['lock'], ['break', 100], ['chat', prefix + '§aHecho.'], ['unlock']]);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', 2, 0), [['home']]);
            assert.deepEqual(await replay(files, 'en', 'zh_CN', undefined, 0), []);
            feedback = (bilingual ? [enPath, zhPath] : [zhPath]).map(file => [file, files.get(file)]);
        }
    }
}

module.exports = { checkBtaWalletPacked };

if (require.main === module) checkBtaWalletPacked().then(() => console.log('BTA wallet packed: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
