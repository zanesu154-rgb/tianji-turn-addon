const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function snackRoutes(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', id = 'sando:sample', label = 'Merienda de prueba', key = 'item.' + id;
    const alias = '.lfmc_shop_name', block = 'tile.demo:stool.name';
    const manifest = (type, n, version = [2,7,0]) => JSON.stringify({ format_version: 2,
        header: { name: type, description: type, uuid: '32000000-1111-4111-8111-11111111111'+n, version },
        modules: [{ type, uuid: '32000000-2222-4222-8222-22222222222'+n, version: [1,0,0] }] });
    const dictionary = `
const opening = ["First menu", "Second menu"];
const SNACK_ES = {sample: "Merienda de prueba", other: "Otro aperitivo"};
export function getLang(p) { return p.locale; }
export function itemName(p, id) {
  if (getLang(p) === "es" && id.startsWith("sando:") && SNACK_ES[id.slice(6)]) return SNACK_ES[id.slice(6)];
  return id;
}
export function t(p,k) { return k; }`;
    const shops = `
import { itemName } from "./i18n.js";
export const SHOPS = { stock: { items: [["sando:sample", 11]] } };
export function openShop(p, kind) {
  const shop = SHOPS[kind], items = shop.items;
  const f = new ActionFormData().title("Sample store");
  for (const [id, price] of items) {
    const txt = \`\${itemName(p, id)}  -  \${fmt(price)}\`;
    if (id) f.button(txt, id);
    else f.button(txt);
  }
  return f;
}`;
    const bank = `
import { t, itemName } from "./i18n.js";
export async function deliveriesMenu(p) {
  const box = pending(p);
  const body = box.map(([id, n]) => \`§f\${itemName(p, id)} §7x\${n}\`).join("\\n");
  return new ActionFormData().title("Delivery").body(body).button(t(p, "inv.claim"));
}`;
    async function convert({ zh, version, source = label, pickup = bank, es } = {}) {
        const fs = new MemFS([
            ['BP/manifest.json',manifest('data',1,version)], ['RP/manifest.json',manifest('resources',2)],
            ['BP/items/food.json', JSON.stringify({ 'minecraft:item': { description: { identifier: id }, components: {} } })],
            ['BP/blocks/stool.json', JSON.stringify({ 'minecraft:block': { description: { identifier: 'demo:stool' },
                components: { 'minecraft:display_name': block } } })],
            [dir+'i18n.js',dictionary.replace(/\n/g,'\r\n')], [dir+'shops.js',shops], [dir+'bank.js',pickup],
            ['RP/texts/en_US.lang',key+'=Snack\n'+block+'=Furniture\n'],
            ['RP/texts/es_ES.lang', es ?? (source ? key+'='+source+'\n' : 'demo.marker=Ejemplo\n')],
        ]);
        if (zh) fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
        const code = name => fs.files.get(dir+name+'.js');
        const lang = name => fs.files.get('RP/texts/'+name+'.lang');
        const route = JSON.parse(code('shops').match(/const \w+_shopRows = (.+);/)[1])[0];
        return { bank:code('bank'), shop:code('shops'), es:lang('es_ES'), zh:lang('zh_CN'), route };
    }
    const fresh = await convert();
    const slot = 'script.i18n.str_2', authored = slot + alias;
    check('#390 no deliveries patch without history',!fresh.bank.includes('__lfmcSnack'));
    const zh = fresh.zh.replace('=First menu','=菜单').replace('=Second menu','=次菜单')
        .replace('=Snack','=小食').replace('=Furniture','=椅子').replace('='+label,'=椅子');
    const first = await convert({ zh });
    const second = await convert({ zh:first.zh });
    const itemOnly = [id, [[label,null]], key+alias, false];
    for (const result of [first,second]) {
        assert.deepEqual(result.route,itemOnly);
        const table = NS.parseLang(result.zh);
        assert.equal(table.get(authored),'椅子');
        assert.equal(table.get(key+alias),'小食');
    }
    check('#390 two imports preserve the block row but route the snack by ID',
        [first,second].every(r => r.bank.includes('__lfmcSnackNames')));
    async function replay(code, locale, name = label) {
        const context = {
            ActionFormData:class {
                title() { return this; }
                body(value) { this.value = value; return this; }
                button() { return this; }
            },
            t:(_,k) => k, __lfmcSnackLang:p => p.locale,
            pending:() => [[id,8],['demo:other',2]],
            itemName:(_,k) => k === id ? name : 'Delivery',
        };
        const show = vm.runInNewContext(code.replace(/^import .*$/gm,'').replace(/^export /gm,'')+
            '\ndeliveriesMenu;',context,{timeout:1000});
        const { value } = await show({locale});
        return JSON.parse(JSON.stringify(value));
    }
    const actual = await replay(second.bank,'es');
    assert.deepEqual(actual.rawtext.slice(0,4),[
        {text:'§f'}, {translate:key+alias,with:[label]}, {text:' §7x8'}, {text:'\n'},
    ]);
    check('#390 keep non-food rows flat and translated',actual.rawtext.every(n => !n.rawtext) &&
        actual.rawtext.some(n => n.translate === 'script.bank.title'));
    const unmodified = [];
    for (const [locale,name] of [['en',label], [null,label], ['es','An edited product']]) {
        unmodified.push(JSON.stringify(await replay(second.bank,locale,name)) === JSON.stringify(await replay(fresh.bank,locale,name)));
    }
    check('#390 language and exact source guards',unmodified.every(Boolean));
    const manual = await convert({zh:first.zh.replace(authored+'=椅子',authored+'=单独修改')});
    const other = await convert({zh:zh.replace(slot+'=椅子',slot+'=点心')});
    for (const r of [manual,other]) {
        assert.equal(r.route[1][0][1],authored);
        const row = (await replay(r.bank,'es')).rawtext[1];
        assert.deepEqual(row,{translate:authored,with:{rawtext:[{translate:key+alias,with:[label]}]}});
    }
    check('#390 preserve manual edits and valid script variants',NS.parseLang(manual.zh).get(authored) === '单独修改');
    const misaligned = await convert({zh:zh.replace(slot+'=椅子',slot+'=Otro aperitivo')});
    check('#390 ignore another snack in a missing slot',misaligned.route[1][0][1] === null);
    const missing = await convert({zh,source:null});
    const filled = await convert({zh:missing.zh,es:missing.es});
    check('#390 keep the original when an author locale is missing on reimport',
        [missing,filled].every(r => r.bank.includes('__lfmcSnack') && NS.parseLang(r.es).get(key+alias) === '%1$s'));
    for (const opts of [{version:[2,8,0]}, {source:'Otra cosa'}, {pickup:bank.replace('inv.claim','inv.another')}]) {
        const result = await convert({zh,...opts});
        assert.ok(!result.bank.includes('__lfmcSnack'));
    }
    const routes = [[id,[label,key+alias,null]]];
    for (const input of [first.bank, fresh.bank + fresh.bank, fresh.bank.replace('itemName }','itemName, renamed }')]) {
        assert.equal(NS.patchBtaSnackDeliveries(input,routes),input);
    }
    check('#390 reject unknown versions, changed menus and ambiguous delivery sites',
        NS.patchBtaSnackDeliveries(fresh.bank,[]) === fresh.bank);
};
