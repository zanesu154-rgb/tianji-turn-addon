const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function sellButtons(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', texts = 'RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'71393154-1234-4111-8123-11111111111'+n,version},
        modules:[{type,uuid:'71393154-9876-4111-8123-22222222222'+n,version:[1,0,0]}]});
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
    async function convert({code=shop,version,zh='item.demo:left=甲\nitem.demo:right=乙\n',injectRuntime=true}={}) {
        const files = [[dir+'shops.js',code],[dir+'i18n.js',names],
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [texts+'en_US.lang','item.demo:left=Left\nitem.demo:right=Right\n'],[texts+'zh_CN.lang',zh]];
        for (const id of ['left','right']) files.push(['BP/items/'+id+'.json',
            JSON.stringify({'minecraft:item':{description:{identifier:'demo:'+id},components:{}}})]);
        const fs = new MemFS(files);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        return {script:fs.files.get(dir+'shops.js'),zh:fs.files.get(texts+'zh_CN.lang')};
    }
    async function play(out,lang,missing) {
        const forms=[],calls=[];
        class ActionFormData {
            constructor(){this.rows=[];forms.push(this.rows);}
            button(...args){this.rows.push(JSON.parse(JSON.stringify(args)));return this;}
        }
        const scope = {ActionFormData, countItem:(_,id)=>id===missing?0:1,
            itemName:(p,id)=>{calls.push(id);return p.lang?'Igual':'Same label';},fmt:v=>{calls.push(v);return '$'+v;}};
        const code=out.script.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const open=vm.runInNewContext(code+'\nopenShop',scope,{timeout:1000});
        await open({lang},'store');
        return {buy:forms[0],sell:forms[1],calls};
    }
    const first=await convert();
    const second=await convert({zh:first.zh.replace('lfmc_shop_name=甲','lfmc_shop_name=自定 75%% $1')});
    const third=await convert({zh:second.zh});
    let verified=0;
    for (const out of [first,second,third]) for (const locale of [0,1]) {
        const {buy,sell,calls}=await play(out,locale);
        assert.equal(buy.length,3);
        assert.equal(sell.length,2);
        for (const [i,id,price] of [[0,'left',40],[1,'right',70]]) {
            assert.deepEqual(sell[i][0].rawtext[0],buy[i][0].rawtext[0]);
            assert.equal(sell[i][0].rawtext[0].translate,'item.demo:'+id+'.lfmc_shop_name');
            assert.deepEqual(sell[i][0].rawtext[1],{text:'  +$'+price});
        }
        assert.deepEqual(sell[0].slice(1),['textures/demo/left']);
        assert.equal(sell[1].length,1);
        assert.deepEqual(calls,['demo:left',80,'demo:right',120,'demo:free',0,'demo:left',40,'demo:right',70]);
        assert.deepEqual((await play(out,locale,'demo:left')).sell,[sell[1]]);
        verified++;
    }
    check('#397 sell rows keep same-ID names, both icon branches, amounts and filtering',verified===6);
    check('#397 manual sale label survives a second import',
        NS.parseLang(third.zh).get('item.demo:left.lfmc_shop_name')==='自定 75%% $1');
    const controls=[{version:[2,8,0]},{injectRuntime:false},
        {code:shop.replace('s.items.filter','s.items.slice().filter')},
        {code:shop.replace('fmt(back)','fmt(back+1)')},
        {code:shop.replace('if (ic)','void txt; if (ic)')},
        {code:shop.replace('of sellable','of sellable.slice()')}];
    let preserved=0;
    for(const opts of controls){
        const out=await convert(opts);
        const {sell}=await play(out,0);
        assert.equal(sell[0][0],opts.code?.includes('back+1')?'Same label  +$41':'Same label  +$40');
        preserved++;
    }
    check('#397 unverified menus keep the original button and price',preserved===6);

    const stock = {
        'sando:cocktail':['Cocktail','Cóctel'],
        'sando:energy_drink':['Energy drink','Bebida energética'],
        'sando:combat_knife':['Combat knife','Cuchillo de combate'],
        'sando:rifle_m4a1':['M4A1 rifle','Rifle M4A1'],
    };
    const list=Object.keys(stock).map(id=>[id,80,30]);
    const code=shop.replace(/\[\["demo:left".*?\]\]/,JSON.stringify(list));
    const dictionary='const NAMES = '+JSON.stringify(stock)+';\nexport function itemName(p,id) { return NAMES[id][p.lang]; }';
    const fields=Object.values(stock).flat().map((label,i)=>['script.i18n.str_'+(2112+i),label]);
    const entries=label=>NS.collectScriptInfo(label).ast;
    const input=new Map(fields.slice(0,4));
    const plan=(dict,source)=>NS.btaProductHistory(entries(dict),dir+'i18n.js',entries(code),input,source);
    assert.deepEqual(JSON.parse(JSON.stringify(plan(dictionary))),fields);
    assert.equal(plan(dictionary.replace('sando:combat_knife','demo:other')).length,0);
    assert.equal(plan(dictionary,new Map([[fields[0][0],'Different item']])).length,0);
    let passes=0;
    for(const gap of [[2],[3],[4,5],[6],[7]]) {
        let zh='## ==== addon-i18n ==== 自动提取（源语言 en_US）\n'+fields
            .map(([key],i)=>gap.includes(i)?'':key+'=自定'+i+'\n').join('');
        for(let round=0;round<2;round++) {
            const files=[[dir+'shops.js',code],[dir+'i18n.js',dictionary],[texts+'zh_CN.lang',zh],
                ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)]];
            const fs=new MemFS(files);
            await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
            zh=fs.files.get(texts+'zh_CN.lang');
            const parsed=NS.parseLang(zh);
            for (const [i,[key,label]] of fields.entries()) {
                assert.ok(fs.files.get(dir+'i18n.js').includes(JSON.stringify([label,key])),label+' '+key);
                assert.equal(parsed.get(key),gap.includes(i)?label:'自定'+i);
            }
            passes++;
        }
    }
    check('#397 translation-only gaps cannot move drink captions to equipment across reimports',passes===10);
};
