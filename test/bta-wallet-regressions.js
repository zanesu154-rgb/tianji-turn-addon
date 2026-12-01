const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

const bills = [1000, 500, 100, 50].map(value => ({
    id: 'sando:bundle_' + value,
    value,
    amount: '$' + value.toLocaleString('en-US'),
}));
const names = Object.fromEntries(bills.map(({ id, amount }) => [id, [amount + ' bundle', 'Fajo de ' + amount]]));
const dictionary = `
const EN = {"wallet.break":"Break one {0}", "wallet.other":"Change note {0}"};
const ES = {"wallet.break":"Separar un {0}"};
const NAMES = ${JSON.stringify(names)};
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, ...args) {
    const text = (getLang(p) === "es" ? ES : EN)[key] ?? EN[key] ?? key;
    return args.length ? text.replace("{0}", () => args[0]) : text;
}
export function itemName(p, id) {
    return NAMES[id]?.[getLang(p) === "es" ? 1 : 0] ?? id;
}
`;
const bank = `
import { ActionFormData } from "@minecraft/server-ui";
import { DENOMS } from "./economy.js";
import { t, itemName } from "./i18n.js";
export async function walletMenu(p) {
    while (valid(p)) {
        const f = new ActionFormData().title("Wallet menu");
        const opts = ["pack"];
        f.button("Pack all");
        for (const d of DENOMS) if (d.v > 1) {
            f.button(t(p, "wallet.break", itemName(p, d.id)));
            opts.push(d.v);
        }
        opts.push("back");
        f.button("Go back");
        const { selection, canceled } = await showForm(p, f);
        if (!canceled) dispatch(opts[selection]);
    }
}
`;

async function checkBtaWallet() {
    const manifest = (type, n) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${n}`, version: [1, 0, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${n}`, version: [1, 0, 0] }],
    });
    const src = 'BP/scripts/bta/', enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const original = new Map([
        ['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
        [src + 'i18n.js', dictionary], [src + 'bank.js', bank],
    ]);
    const convert = async files => {
        const fs = new MemFS(files);
        await NS.runPipeline(fs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], injectRuntime: true });
        return fs.files;
    };

    const fresh = await convert(original);
    const enLang = NS.parseLang(fresh.get(enPath));
    const keyFor = text => {
        const match = [...enLang].find(([, value]) => value === text);
        assert.ok(match, text);
        return match[0];
    };
    const templates = [keyFor('Break one %1$s'), keyFor('Separar un %1$s')];
    const nameKeys = bills.map(({ amount }) => keyFor('Fajo de ' + amount));
    const aliases = nameKeys.map(key => key + '.lfmc_wallet_name');
    keyFor('Change note {0}');

    const capture = async (files, author, selection) => {
        const buttons = [], dispatches = [];
        class ActionFormData {
            title() { return this; }
            button(label) { buttons.push(label); }
        }
        const DENOMS = [...bills.map(({ id, value: v }) => ({ id, v })),
            { id: 'sando:untracked_cash', v: 2 }, { id: 'sando:sandollars', v: 1 }];
        let first = true;
        const context = vm.createContext({
            ActionFormData, DENOMS,
            valid: () => { const result = first; first = false; return result; },
            showForm: async () => ({ selection, canceled: selection == null }),
            dispatch: value => dispatches.push(value),
        });
        const run = (filename, setup) => {
            const code = files.get(src + filename);
            const ast = acorn.parse(code, { sourceType: 'module', ecmaVersion: 'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => code.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\n${setup}\n}`, context, { timeout: 1000 });
        };
        run('i18n.js', 'Object.assign(globalThis, { t, itemName, __i18n_walletLang: getLang });');
        run('bank.js', 'globalThis.walletMenu = walletMenu;');
        await context.walletMenu({ lang: author });
        return [JSON.parse(JSON.stringify(buttons)), dispatches];
    };

    const render = (value, locale) => {
        if (typeof value === 'string') return value;
        if (value.rawtext) return value.rawtext.map(node => render(node, locale)).join('');
        if (typeof value.text === 'string') return value.text;
        return locale.get(value.translate)?.replace(/%1\$s/g, () => render((value.with.rawtext ?? value.with)[0], locale))
            ?? value.translate;
    };
    for (const [author, expected] of [['en', 'Break one $1,000 bundle'], ['es', 'Separar un Fajo de $1,000'],
        [undefined, 'Break one $1,000 bundle']]) {
        const [buttons, dispatches] = await capture(fresh, author);
        assert.equal(render(buttons[1], NS.parseLang(fresh.get(zhPath))), expected);
        assert.deepEqual(dispatches, []);
    }

    const zh = [
        `${templates[0]}=拆开一张 {0}## note {0}`,
        `${templates[1]}=拆开一张 %1$s`,
        ...nameKeys.map((key, i) => `${key}=${bills[i].amount} 钞票捆`),
        // The inventory label belongs to a different display surface.
        'item.sando.bundle_1000.name=$1000 库存钞票捆',
    ].join('\n') + '\n';
    for (const bilingual of [true, false]) {
        let input = new Map(original).set(zhPath, zh);
        if (bilingual) input.set(enPath, fresh.get(enPath));
        for (let round = 0; round < 3; round++) {
            const output = await convert(input);
            const locale = NS.parseLang(output.get(zhPath));
            assert.match(output.get(zhPath), /拆开一张 %1\$s## note \{0\}/);
            assert.equal(locale.get(templates[1]), '拆开一张 %1$s');
            assert.deepEqual([...locale.keys()].filter(key => key.endsWith('.lfmc_wallet_name')), aliases);
            for (const key of aliases) assert.equal(output.get(zhPath).split('\n').filter(line => line.startsWith(key + '=')).length, 1);
            for (const [author, template] of [['en', templates[0]], ['es', templates[1]]]) {
                for (const [i, { value, amount }] of bills.entries()) {
                    const [buttons, dispatches] = await capture(output, author, i + 1);
                    assert.equal(buttons[i + 1].rawtext[0].translate, template);
                    assert.equal(buttons[i + 1].rawtext[0].with.rawtext[0].translate, aliases[i]);
                    assert.equal(render(buttons[i + 1], locale), '拆开一张 ' + amount + ' 钞票捆');
                    assert.equal(render(buttons[i + 1], NS.parseLang(output.get(enPath))),
                        author === 'es' ? 'Separar un Fajo de ' + amount : 'Break one ' + amount + ' bundle');
                    assert.match(render(buttons[5], locale), /sando:untracked_cash/);
                    assert.deepEqual(dispatches, [value]);
                }
            }
            input = new Map(original).set(zhPath, output.get(zhPath));
            if (bilingual) input.set(enPath, output.get(enPath));
        }
    }

    const collision = await convert(new Map(original).set(enPath, fresh.get(enPath))
        .set(zhPath, zh + `${aliases[0]}=独立译文\n`));
    const locale = NS.parseLang(collision.get(zhPath));
    const [buttons] = await capture(collision, 'en', 1);
    assert.equal(locale.get(aliases[0]), '独立译文');
    assert.equal(render(buttons[1], locale), '拆开一张 $1,000 bundle');
}
module.exports = { checkBtaWallet };

if (require.main === module) checkBtaWallet().then(() => console.log('BTA wallet: PASS')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
