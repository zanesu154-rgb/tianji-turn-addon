const assert = require('node:assert/strict');

module.exports = async function catalogHistory(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', root = 'RP/texts/', marker = '## ==== addon-i18n ====';
    const parse = s => acorn.parse(s,{ecmaVersion:'latest',sourceType:'module'});
    const one = 'item.sando:m79', two = 'tile.bta:office_chair.name', other = 'item.sando:sample';
    const dictionary = `
const NAMES = {
    "sando:m79":["Sample device","Dispositivo"],
    "bta:office_chair":["Sample chair","Asiento"],
    "demo:unused":["Reserved label","Ejemplo"],
    "demo:bench":["Sample bench","Banco"]
};
const SNACK_ES = {sample:"Postre único"};
export function itemName(p,id) { return NAMES[id]?.[p.lang] || SNACK_ES[id.slice(6)]; }`;
    const shops = `
import { itemName } from "./i18n.js";
const SHOPS = { store:{ items:[["sando:m79",11],["bta:office_chair",12],["sando:sample",13],["demo:bench",14]] } };
export function openShop(p,kind) {
    const items = SHOPS[kind].items, f = new ActionFormData();
    for (const [id,price] of items) {
        const txt = \`\${itemName(p,id)}  -  \${fmt(price)}\`;
        if (id) f.button(txt,id);
        else f.button(txt);
    }
    return f;
}`;
    const english = one+'=Sample device\n'+two+'=Sample chair\nitem.demo:unused=Reserved label\n';
    const spanish = one+'=Dispositivo\n'+two+'=Asiento\n'+other+'=Postre único\n';
    const chinese = one+'=装置\n'+two+'=椅子\n'+other+'=甜点\n'+marker+' BTA shop display names\r\n'+
        one+'.lfmc_shop_name=手工\t# LFMC shop manual\r\n'+two+'.lfmc_shop_name=椅子\t# LFMC shop auto=椅子\r\n';
    function aliases({src=dictionary,menu=shops,en=english,es=spanish,zh=chinese,path=dir,history=''}={}) {
        const tables = new Map([['en_US',{raw:en}],['es_ES',{raw:es}],['zh_CN',{raw:zh}]]);
        return new Map(Array.from(NS.btaCatalogAliases(parse(src),path+'i18n.js',parse(menu),tables,
            NS.parseLang(history),marker),([n,k]) => [n.value,k]));
    }
    const good = aliases({en:english+'item.demo:wrong=Sample bench\n'});
    assert.deepEqual([...good],[['Sample device',one],['Dispositivo',one],['Sample chair',two],['Asiento',two],['Postre único',other]]);
    check('#394 only exact item and block IDs in the shop can reuse author keys',
        !good.has('Sample bench') && !good.has('Reserved label'));
    check('#394 ignore ambiguous, edited and generated aliases',[
        {es:spanish+other+'.name=Postre único\n'}, {src:dictionary.replace('único','nuevo')},
        {es:marker+'\n'+spanish}
    ].every(opts=>!aliases(opts).has('Postre único')));
    check('#394 keep complete histories, partial gaps and bilingual imports independent',
        [2129,2157,2199].every(i=>!aliases({history:'script.i18n.str_'+i+'=译文'}).size) &&
        !aliases({en:english+marker}).size);
    check('#394 require the previous export and both catalog anchors',[
        {zh:chinese.replace('manual','unrelated')},{zh:''},{path:'BP/scripts/other/'},
        {menu:shops.replace('office_chair','office_table')},{menu:shops.replace('f.button(txt,id)','f.button(id)')},
        {src:dictionary.replace('m79','m80')}
    ].every(opts=>!aliases(opts).size));
    const bilingual = english+other+'=Dessert\n'+marker+'\n',missing = spanish.replace(other+'=Postre único\n','');
    const exported = chinese+other+'.lfmc_shop_name=甜点\t# LFMC shop auto=甜点\n';
    check('#394 missing Spanish food row reuses its ID only with a verified catalog and existing shop caption',
        aliases({en:bilingual,es:missing,zh:exported}).get('Postre único') === other &&
        !aliases({en:bilingual,es:missing}).has('Postre único') &&
        !aliases({en:bilingual,es:missing+other+'=Cambio\n',zh:exported}).has('Postre único') &&
        !aliases({en:english+marker,es:missing,zh:exported}).has('Postre único'));
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'30640000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'30640000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    async function convert(zh,splitNewlines=false,version,src=dictionary,en=english,es=spanish) {
        const disk = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [dir+'i18n.js',src], [dir+'shops.js',shops],
            [root+'en_US.lang',en],[root+'es_ES.lang',es],[root+'zh_CN.lang',zh]]);
        await NS.runPipeline(disk,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true,splitNewlines});
        const output = disk.files.get(dir+'i18n.js');
        const rows = new Map(JSON.parse('['+output.match(/__i18n\.reg\((.*)\);/)[1]+']')[0]);
        const outputLang = l => disk.files.get(root+l+'.lang');
        return {rows,zh:outputLang('zh_CN'),en:outputLang('en_US'),es:outputLang('es_ES')};
    }
    for (const split of [false,true]) {
        const {rows,zh} = await convert(chinese,split);
        const values = NS.parseLang(zh);
        const second = await convert(zh,split);
        assert.deepEqual(second.rows,rows);
        assert.equal(NS.parseLang(second.zh).get(one+'.lfmc_shop_name'),'手工');
        check('#394 translation-only catalog allocation, split='+split,
            rows.get('Dispositivo') === one && rows.get('Asiento') === two && rows.get('Postre único') === other &&
            values.get(other) === '甜点' && values.get(one+'.lfmc_shop_name') === '手工');
    }
    const prior = await convert(exported,false,undefined,dictionary,bilingual,missing);
    const again = await convert(prior.zh,false,undefined,dictionary,prior.en,prior.es);
    check('#394 repeated language gaps keep the food out of empty directory slots',
        [prior,again].every(result => result.rows.get('Postre único') === other && NS.parseLang(result.zh).get(other) === '甜点'));
    const changed = await convert(chinese,false,[2,8,0]);
    const duplicate = await convert(chinese,false,undefined,dictionary.replace('Banco','Postre único'));
    check('#394 no override on another version or shared label',
        changed.rows.get('Postre único') !== other && duplicate.rows.get('Postre único') !== other);
};
