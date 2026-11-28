const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkBtaShopNames() {
    const names = `
const NAMES = {
    'fixture:known': ['Stock item', 'Artículo en venta'],
    'fixture:other': ['Shared item', 'Otro artículo'],
    'fixture:third': ['Shared item', 'Tercer artículo'],
};
export function itemName(player, id) { return NAMES[id]?.[player.locale] ?? id; }
`;
    const shops = `
import { itemName } from './i18n.js';
export const SHOPS = { stock: { items: [['fixture:known', 80], ['fixture:other', 90], ['fixture:third', 99]] } };
export function openShop(player, kind) {
    const shop = SHOPS[kind], items = shop.items;
    const f = new ActionFormData().title('Shop');
    for (const [id, price] of items) {
        const ic = id === 'fixture:known' ? 'textures/items/fixture' : '';
        const txt = \`\${itemName(player, id)}  -  \${fmt(price)}\`;
        if (ic) f.button(txt, ic);
        else f.button(txt);
    }
    return f;
}
`;
    const ctx = new NS.ExtractContext();
    const nameScript = NS.processScript(names, 'BP/scripts/bta/i18n.js', ctx);
    const shopScript = NS.processScript(shops, 'BP/scripts/bta/shops.js', ctx);
    assert.deepEqual(shopScript.shopIds, ['fixture:known', 'fixture:other', 'fixture:third']);
    const keyFor = (id, label) => nameScript.shopNames.find(name => name.id === id && name.label === label)?.key;
    const en = keyFor('fixture:known', 'Stock item');
    const es = keyFor('fixture:known', 'Artículo en venta');
    assert.ok(en && es && en !== es);
    assert.equal(ctx.entries.get(en).value, 'Stock item');
    assert.equal(ctx.entries.get(es).value, 'Artículo en venta');
    assert.equal(keyFor('fixture:other', 'Shared item'), null);
    assert.equal(keyFor('fixture:third', 'Shared item'), null);

    class ActionFormData {
        buttons = [];
        title() { return this; }
        button(...args) { this.buttons.push(args); return this; }
    }
    const sandbox = vm.createContext({ ActionFormData, fmt: price => '§a$' + price + '§r' });
    const evaluate = (script, result) => {
        const { content } = script;
        const tree = acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
        const body = tree.body.filter(n => n.type !== 'ImportDeclaration')
            .map(n => content.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
        return vm.runInContext('{' + body + '\n' + result + '}', sandbox, { timeout: 1000 });
    };
    evaluate(nameScript, 'globalThis.itemName = itemName;');
    const itemKey = 'item.fixture:fallback.lfmc_shop_name';
    const routes = JSON.stringify([
        ['fixture:known', [['Stock item', en], ['Artículo en venta', es]], null, false],
        ['fixture:fallback', [['First name', en], ['Null name', null], ['Empty name', '']], itemKey, false],
    ]);
    const linked = shopScript.content.replace('/* LFMC shop routes */ []', () => routes);
    const { openShop, adapt } = evaluate({ content: linked }, '({ openShop, adapt: __i18n_shopButton });');
    const plain = value => JSON.parse(JSON.stringify(value));
    for (const [locale, key, value] of [[0, en, 'Stock item'], [1, es, 'Artículo en venta']]) {
        const [button, shared] = plain(openShop({ locale }, 'stock').buttons);
        assert.deepEqual(button, [{ rawtext: [{ translate: key, with: [value] }, { text: '  -  §a$80§r' }] }, 'textures/items/fixture']);
        assert.deepEqual(shared, [locale === 0 ? 'Shared item  -  §a$90§r' : 'Otro artículo  -  §a$90§r']);
    }
    const suffix = '  -  §a$1§r';
    const fallback = name => ({ translate: itemKey, with: [name] });
    for (const name of ['Null name', 'Empty name']) {
        assert.deepEqual(plain(adapt('fixture:fallback', name, suffix)), {
            rawtext: [fallback(name), { text: suffix }],
        });
    }
    assert.deepEqual(plain(adapt('fixture:fallback', 'First name', suffix)), {
        rawtext: [{ translate: en, with: { rawtext: [fallback('First name')] } }, { text: suffix }],
    });
    assert.equal(adapt('fixture:unknown', 'Stock item', suffix), 'Stock item' + suffix);
}

module.exports = { checkBtaShopNames };
