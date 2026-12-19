const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function receipts(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', texts = 'RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'45340000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'45340000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const lines = [
        ['en','shop.bought',368,'§aBought {0}x {1} for {2}.'],
        ['en','shop.sold',369,'§aSold {0}x {1} for {2}.'],
        ['es','shop.bought',1293,'§aCompraste {0}x {1} por {2}.'],
        ['es','shop.sold',1294,'§aVendiste {0}x {1} por {2}.'],
    ];
    const key = i => 'script.i18n.str_'+i;
    const entries = code => JSON.stringify(Object.fromEntries(lines.filter(([l])=>l===code).map(([,k,,s])=>[k,s])));
    const dictionary = `const EN = ${entries('en')}, ES = ${entries('es')};
const NAMES = {"sando:juice":["Test drink","Bebida"]};
export function getLang(p) { return p.lang; }
export function t(p,k) { return (getLang(p) === "es" ? ES : EN)[k]; }
export function itemName(p,id) { return NAMES[id][getLang(p)==="es"?1:0]; }`;
    const core = `export const PREFIX = "Shop: ";
export function valid(p) { return p.isValid; }
export function fmt(n) { return "$"+n; }
export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }`;
    const shop = `import { t, itemName } from "./i18n.js";
import { valid, send, fmt } from "./core.js";
const SHOPS = {stand:{items:[["sando:juice",12,7]]}};
export function openShop(p, kind) {
  const items = SHOPS[kind].items, f = new ActionFormData();
  for (const [id, price] of items) {
    const txt = \`\${itemName(p, id)}  -  \${fmt(price)}\`;
    if (id) f.button(txt,id);
    else f.button(txt);
  }
  return f;
}
async function doBuy(p, id, qty, price, method, kind) {
  send(p, t(p, "shop.bought", qty, itemName(p, id), fmt(price * qty)));
}
async function sellMenu(p, kind, s) {
  const [id,,back] = s;
  send(p, t(p, "shop.sold", 1, itemName(p, id), fmt(back)));
}`;
    const marker = '## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const table = (word,translate) => 'item.sando:juice='+word+'\n'+marker+
        lines.map(([,,i,s])=>key(i)+'='+(translate?'§a收据'+i+' {2} / {0} / {1}':s)).join('\n')+'\n';
    const baseZh = table('果汁',true), baseEn = table('Test drink',false);
    const convert = async ({zh=baseZh,en=baseEn,es='item.sando:juice=Bebida\n',code=shop,dict=dictionary,lib=core,version}={}) => {
        const disk = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            ['BP/items/juice.json',JSON.stringify({'minecraft:item':{description:{identifier:'sando:juice'},components:{}}})],
            [dir+'i18n.js',dict],[dir+'core.js',lib],[dir+'shops.js',code],
            [texts+'en_US.lang',en],[texts+'zh_CN.lang',zh],[texts+'es_ES.lang',es]]);
        await NS.runPipeline(disk,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
        const read = name => disk.files.get(name);
        return {code:read(dir+'shops.js'),dict:read(dir+'i18n.js'),zh:read(texts+'zh_CN.lang'),en:read(texts+'en_US.lang'),es:read(texts+'es_ES.lang')};
    };
    async function play(out,lang='en',locale='zh-CN',valid=true,id='sando:juice') {
        const sent=[],calls=[];
        const p={lang,isValid:valid,clientSystemInfo:locale?{locale}:undefined,sendMessage:m=>sent.push(m)};
        const scope = {__lfmcReceiptLang:q=>q.lang,__lfmcReceiptPrefix:'Shop: ',valid:q=>q.isValid,
            send:(q,text)=>{if(q.isValid)sent.push(text);},
            t:(_,k,...args)=>[k,...args],itemName:(_,k)=>{calls.push(k);return lang==='es'?'Bebida':'Test drink';},
            fmt:n=>{calls.push(n);return '$'+n;}};
        const source=out.code.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const [buy,sell]=vm.runInNewContext(source+'\n[doBuy,sellMenu]',scope,{timeout:1000});
        await buy(p,id,3,12,'cash','stand');
        await sell(p,'stand',[id,12,7]);
        assert.deepEqual(calls,[id,36,id,7]);
        return JSON.parse(JSON.stringify(sent));
    }
    const first=await convert();
    const second=await convert({zh:first.zh,en:first.en,es:first.es});
    const third=await convert({zh:second.zh,en:second.en,es:second.es});
    for (const out of [first,second,third]) {
        const zh=NS.parseLang(out.zh);
        for (const [lang,,i,src] of lines) {
            assert.ok(out.dict.includes(JSON.stringify([src,key(i)])),key(i));
            assert.equal(zh.get(key(i)),'§a收据'+i+' %3$s / %1$s / %2$s');
        }
        for (const lang of ['en','es']) for (const locale of ['zh-CN',null]) {
            const sent=await play(out,lang,locale);
            for (const [j,entry] of sent.entries()) {
                const row=entry.rawtext[1],params=row.with.rawtext;
                assert.deepEqual(entry.rawtext[0],{text:'Shop: '});
                assert.equal(row.translate,key((lang==='en'?368:1293)+j));
                assert.deepEqual([params[0],params[2]],[{text:j?'1':'3'},{text:j?'$7':'$36'}]);
                assert.equal(params.length,3);
                assert.equal(params[1].translate,'item.sando:juice.lfmc_shop_name');
            }
            assert.equal(sent.length,2);
        }
    }
    check('#391 reimports keep the same numbered receipts, prefix and item IDs',first.zh===third.zh);
    check('#391 invalid players stay silent',!(await play(first,'es',null,false)).length);
    const orig=await play(first,'es','en_US');
    assert.deepEqual(orig,[['shop.bought',3,'Bebida','$36'],['shop.sold',1,'Bebida','$7']]);
    check('#391 untranslated locale keeps the original calls',!(await play(first,'en','de_DE'))[0].rawtext);
    const unknown=await play(first,'es','zh_CN',true,'demo:other');
    check('#391 unknown item never borrows a same-text route',unknown[0].rawtext[1].with.rawtext[1].text==='Bebida');
    const cases=[
        [baseZh.replace(/^script\.i18n\.str_368=.*\n/m,''),0,'en'],
        [baseZh.replace(/^script\.i18n\.str_1294=.*\n/m,''),1,'es'],
        [baseZh.replace('收据368 {2} / {0} / {1}','收据368 {1} / {1} / {2}'),0,'en'],
        [baseZh.replace('收据1293','收据1293 {3}'),0,'es'],
        [baseZh.replace('收据369','收据369 %s'),1,'en'],
        [baseZh+key(1294)+'=§a重复 {0} {1} {2}\n',1,'es'],
    ];
    let verified=0;
    for (const [zh,index,lang] of cases) {
        const out=await convert({zh}), rows=await play(out,lang);
        const other=await play(out,lang==='es'?'en':'es');
        assert.equal(rows[index][0],index?'shop.sold':'shop.bought');
        assert.ok(rows[1-index].rawtext);
        assert.ok(other.every(r=>r.rawtext));
        verified++;
    }
    check('#391 gaps, duplicate keys and malformed receipts fall back independently',verified===6);
    let neighbors=0;
    for (const [lang,field,i] of lines) {
        const index=Number(field==='shop.sold'), en='item.sando:juice=Test drink\n';
        let zh=baseZh.split('\n').filter(line=>!line.startsWith(key(i)+'=')).join('\n');
        for (let pass=0;pass<2;pass++) {
            const out=await convert({zh,en}), sent=await play(out,lang);
            assert.equal(sent[index][0],field);
            assert.equal(sent[1-index].rawtext[1].translate,key(i+1-2*index));
            neighbors++;
            zh=out.zh;
        }
    }
    check('#391 a missing translation-only receipt cannot displace its neighbor on reimport',neighbors===8);
    const swapped=await convert({zh:baseZh.replace('§a收据368 {2} / {0} / {1}',lines[1][3])});
    check('#391 a foreign sale source cannot serve as a purchase translation',
        (await play(swapped))[0][0]==='shop.bought');
    const modified=await convert({en:baseEn.replace('§aSold','§aBad source')});
    const english=await play(modified);
    check('#391 conflicting source does not override a valid independent purchase',
        english[0].rawtext && english[1][0]==='shop.sold' && !!(await play(modified,'es'))[1].rawtext);
    for (const opts of [{version:[2,8,0]},{lib:core.replace('PREFIX + text','text')},
        {code:shop.replace('import { valid, send, fmt }','import { valid, send as renamed, fmt }')},
        {zh:baseEn}]) {
        const out=await convert(opts);
        assert.ok(!out.code.includes('__lfmcReceipt'));
    }
    const altered=await convert({code:shop.replace('fmt(price * qty)','fmt(price)')});
    const dup=await convert({code:shop.replace('async function sellMenu',
        'function extra() { send(p, t(p, "shop.sold", 1, itemName(p, id), fmt(back))); }\nasync function sellMenu')});
    check('#391 require the verified version, dispatch, author and unique send',
        !altered.code.includes(key(368)) && altered.code.includes(key(369)) &&
        dup.code.includes(key(368)) && !dup.code.includes(key(369)));
};
