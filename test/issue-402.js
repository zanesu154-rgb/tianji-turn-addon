const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function declaredDisplay(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', texts = 'RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'71393154-1234-4111-8123-11111111111'+n,version},
        modules:[{type,uuid:'71393154-9876-4111-8123-22222222222'+n,version:[1,0,0]}]});
    // Both items share their original labels, so they cannot own separate script translations.
    const names = `const NAMES = {"demo:left":["Same label","Igual"],"demo:right":["Same label","Igual"]};
export function itemName(p, id) { return NAMES[id][p.lang]; }`;
    const shop = `import { itemName } from "./i18n.js";
import { fmt } from "./core.js";
import { countItem } from "./inventory.js";
const SHOPS = {store:{items:[["demo:left",80,40],["demo:right",120,70],["demo:free",0,0]]}};
export function openShop(p, kind) {
    const s = SHOPS[kind], items = s.items, f = new ActionFormData();
    for (const [id, price] of items) {
        const txt = \`\${itemName(p, id)}  -  \${fmt(price)}\`;
        if (id) f.button(txt, id); else f.button(txt);
    }
    return sellMenu(p, kind, s);
}
async function sellMenu(p, kind, s) {
    const sellable = s.items.filter(([id, , back]) => back > 0 && countItem(p, id) > 0);
    const f = new ActionFormData();
    for (const [id, , back] of sellable) {
        const ic = id === "demo:left" ? "textures/demo/left" : null;
        const txt = \`\${itemName(p, id)}  +\${fmt(back)}\`;
        if (ic) f.button(txt, ic); else f.button(txt);
    }
    return f;
}`;
    const key = 'item.demo.left.name', alias = key + '.lfmc_shop_name';
    const input = key + '=甲\nitem.demo.right.name=乙\n';
    async function convert({version, field={value:key}, duplicate, zh=input,
        en='Same label', es='Igual', mx='Igual', override=false, injectRuntime=true}={}) {
        const item = (id, display) => JSON.stringify({'minecraft:item':{
            description:{identifier:'demo:'+id},components:{'minecraft:display_name':display}}});
        const table = (left,right) => key+'='+left+'\nitem.demo.right.name='+right+'\n';
        const files = [[dir+'shops.js',shop],[dir+'i18n.js',names],
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            ['BP/items/left.json',item('left',field)],['BP/items/right.json',item('right','item.demo.right.name')],
            [texts+'en_US.lang',table(en,'Same label')+(override?'item.demo:left=Native\n':'')],
            [texts+'es_ES.lang',table(es,'Igual')],[texts+'es_MX.lang',table(mx,'Igual')],
            [texts+'zh_CN.lang',zh+(override?'item.demo:left=原名\n':'')]];
        if (duplicate) files.push(['BP/items/extra.json',item('left',field)]);
        const fs = new MemFS(files);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        const lang = locale => fs.files.get(texts+locale+'.lang');
        return {script:fs.files.get(dir+'shops.js'),zh:lang('zh_CN'),value:(l,k=alias)=>NS.parseLang(lang(l)).get(k)};
    }
    async function play(out,lang) {
        const forms=[];
        class ActionFormData {
            constructor(){this.rows=[];forms.push(this.rows);}
            button(...args){this.rows.push(JSON.parse(JSON.stringify(args)));return this;}
        }
        const scope = {ActionFormData, countItem:()=>1, itemName:p=>p.lang?'Igual':'Same label', fmt:v=>'$'+v};
        const code=out.script.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const open=vm.runInNewContext(code+'\nopenShop',scope,{timeout:1000});
        await open({lang},'store');
        return {buy:forms[0],sell:forms[1]};
    }
    const first = await convert();
    const second = await convert({zh:first.zh.replace(alias+'=甲',alias+'=自定 72%% $1')});
    const third = await convert({zh:second.zh});
    let passed = 0;
    for (const out of [first,second,third]) {
        assert.equal(out.value('zh_CN'),out===first?'甲':'自定 72%% $1');
        assert.equal(out.value('zh_CN',key),'甲');
        for (const lang of [0,1]) {
            const {buy,sell}=await play(out,lang);
            for (const [i,field] of [alias,'item.demo.right.name.lfmc_shop_name'].entries()) {
                const name = {translate:field,with:[lang?'Igual':'Same label']};
                assert.deepEqual(buy[i][0].rawtext[0],name);
                assert.deepEqual(sell[i][0].rawtext[0],name);
                for (const locale of ['en_US','es_ES','es_MX']) assert.equal(out.value(locale,field),'%1$s');
            }
            passed++;
        }
    }
    check('#402 same-label items use their own display keys and keep manual edits',passed===6);
    const controls = [{field:null},{field:'item.demo.right.name'},{duplicate:true},{en:'Other'},
        {es:'Otro'},{mx:'Otro'},{version:[2,8,0]},{injectRuntime:false},
        {zh:'item.demo.right.name=乙\n'},{zh:input.replace('甲','Same label')},{zh:alias+'=原有键\n'+input}];
    let preserved = 0;
    for (const opts of controls) {
        const out = await convert(opts);
        const {buy,sell}=await play(out,1);
        assert.equal(buy[0][0],'Igual  -  $80');
        assert.equal(sell[0][0],'Igual  +$40');
        if (opts.zh?.startsWith(alias)) assert.equal(out.value('zh_CN'),'原有键');
        if (!opts.version && opts.injectRuntime!==false) assert.equal(out.value('zh_CN','item.demo.right.name.lfmc_shop_name'),'乙');
        preserved++;
    }
    check('#402 conflicting, missing or owned display keys retain the original name',preserved===11);
    const preferred = await convert({override:true});
    check('#402 existing item route takes precedence',
        (await play(preferred,0)).buy[0][0].rawtext[0].translate==='item.demo:left.lfmc_shop_name' &&
        preferred.value('zh_CN')===undefined);
};
