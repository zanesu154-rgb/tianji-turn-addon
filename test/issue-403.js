const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function cashOverflow(NS, MemFS, check) {
    const dir='BP/scripts/bta/', texts='RP/texts/';
    const manifest=(type,n,version=[2,7,0])=>JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'58140000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'58140000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const rows=[
        [327,'eco.change_bank','§eYour change ({0}) did not fit: deposited in your bank.'],
        [328,'eco.reward_bank','§eInventory full: {0} deposited in your bank.'],
        [1252,'eco.change_bank','§eTu cambio ({0}) no cabía: se depositó en tu banco.'],
        [1253,'eco.reward_bank','§eInventario lleno: {0} depositados en tu banco.'],
    ];
    const key=i=>'script.i18n.str_'+i;
    const pair=i=>JSON.stringify(Object.fromEntries(rows.slice(i,i+2).map(([,k,v])=>[k,v])));
    const dictionary='const EN = '+pair(0)+', ES = '+pair(2)+';\n'+
        'export function getLang(p) { return p.lang; }\n'+
        'export function t(p, k) { return (getLang(p) === "es" ? ES : EN)[k]; }';
    const core='export const PREFIX = "Bank ";\n'+
        'export function valid(p) { return p.active; }\n'+
        'export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }';
    const economy=`import { valid, send, fmt } from "./core.js";
import { t } from "./i18n.js";
export function takeCash(p, amount) {
  if (!valid(p)) return false;
  const change = p.have - amount;
  if (change > 0) {
    const lost = remainder(change);
    if (lost > 0) { setBank(p, bank(p) + lost); send(p, t(p, "eco.change_bank", fmt(lost))); }
  }
  return true;
}
export function giveCash(p, amount, { bankOverflow = true } = {}) {
  if (amount <= 0 || !valid(p)) return 0;
  const rest = remainder(amount);
  if (rest > 0 && bankOverflow) { setBank(p, bank(p) + rest); send(p, t(p, "eco.reward_bank", fmt(rest))); }
  return rest;
}`;
    const table=(source=false)=>'## ==== addon-i18n ==== 自动提取（源语言 en_US）\n'+
        rows.map(([i,,v])=>key(i)+'='+(source?v:'§e自定'+i+' {0}')+'\n').join('');
    async function compile({code=economy,lib=core,dict=dictionary,zh=table(),en=table(true),version,injectRuntime=true}={}) {
        const files=[[dir+'i18n.js',dict],[dir+'economy.js',code],[dir+'core.js',lib],
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],[texts+'zh_CN.lang',zh]];
        if(en) files.push([texts+'en_US.lang',en]);
        const fs=new MemFS(files);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        return {code:fs.files.get(dir+'economy.js'),zh:fs.files.get(texts+'zh_CN.lang')};
    }
    function play(out,i,{locale='zh-CN',rest,deposit=true,disconnect=false}={}) {
        const take=i===327 || i===1252, lang=i<1000?'en':'es';
        const log=[],amount=rest??(take?499:234);
        const p={lang,have:1000,clientSystemInfo:locale?{locale}:undefined,
            sendMessage(msg){if(disconnect)throw Error('offline');log.push(msg);}};
        const env={__lfmcChangeLang:q=>q.lang,__lfmcCashLang:q=>q.lang,
            __lfmcChangePrefix:'Bank ',__lfmcCashPrefix:'Bank ',valid:()=>true,
            bank:()=>8,setBank:(q,n)=>log.push(['bank',n]),fmt:n=>{log.push(['fmt',n]);return '$'+n;},
            t:(_,k,n)=>[k,n],send:(q,m)=>q.sendMessage(m),
            remainder:n=>{assert.equal(n,take?999:1234);return amount;}};
        const src=out.code.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const api=vm.runInNewContext(src+'\n({takeCash,giveCash})',env,{timeout:1000});
        if(take) assert.equal(api.takeCash(p,1),true);
        else assert.equal(api.giveCash(p,1234,{bankOverflow:deposit}),amount);
        if(!amount || !deposit){assert.deepEqual(log,[]);return;}
        assert.deepEqual(log.slice(0,2),[['bank',amount+8],['fmt',amount]]);
        assert.equal(log.length,disconnect?2:3);
        if(!disconnect)return JSON.parse(JSON.stringify(log[2]));
    }
    const amount=i=>i===327 || i===1252?'$499':'$234';
    const fallback=i=>[rows.find(([n])=>n===i)[1],amount(i)];
    const message=i=>({rawtext:[{text:'Bank '},{translate:key(i),with:{rawtext:[{text:amount(i)}]}}]});
    const first=await compile();
    for(const [i] of rows) {
        assert.deepEqual(play(first,i),message(i));
        assert.deepEqual(play(first,i,{locale:null}),message(i));
        assert.deepEqual(play(first,i,{locale:'es_ES'}),fallback(i));
        assert.equal(NS.parseLang(first.zh).get(key(i)),'§e自定'+i+' %1$s');
        play(first,i,{rest:0});play(first,i,{disconnect:true});
    }
    play(first,328,{deposit:false});
    check('#403 cash and change deposit the remainder before formatting it once',first.code.includes('__lfmcCashLang'));

    let count=0;
    for(const [gap] of rows){
        let zh=first.zh.split('\n').filter(line=>!line.startsWith(key(gap)+'=')).join('\n');
        for(let j=0;j<2;j++) {
            const out=await compile({zh,en:null});
            for(const [i] of rows)assert.deepEqual(play(out,i),i===gap?fallback(i):message(i));
            zh=out.zh;count++;
        }
    }
    check('#403 a missing notice cannot take another translation on reimport',count===8);
    let stale=0;
    for(const [i,j] of [[327,328],[328,327],[1252,1253],[1253,1252]]){
        // An older translation-only export filled this gap from the other notice.
        const original=rows.find(([n])=>n===j)[2];
        let zh=table().replace('§e自定'+i+' {0}',()=>original);
        for(let n=0;n<2;n++){
            const out=await compile({zh,en:null});
            assert.deepEqual(play(out,i),fallback(i));
            assert.deepEqual(play(out,j),message(j));
            zh=out.zh;stale++;
        }
    }
    check('#403 an original from the other deposit cannot be used as a translation',stale===8);
    const ast=NS.collectScriptInfo(dictionary).ast;
    const sites=NS.btaOverflowSites(NS.collectScriptInfo(economy).ast,economy,ast,core);
    const untranslated=NS.btaOverflowHistory(sites,ast,NS.parseLang(table(true)));
    const edited=NS.btaOverflowHistory(sites,ast,NS.parseLang(table(true).replace('Your change','用户找零')));
    check('#403 unedited source-only rows keep their normal placement',
        untranslated.length===0 && edited.length===1 && edited[0].map(row=>row[0]).join()===key(327)+','+key(328));

    let controls=0;
    for(const opts of [{en:table(true).replace('Your change','Other')},{dict:dictionary.replace('Your change','Other')},
        {zh:table().replace('{0}','%2$s')},{zh:table().replace('{0}','%1$s%1$s')},
        {zh:table()+key(327)+'=重复 {0}\n'}]){
        const out=await compile(opts);
        for(const [i] of rows)assert.deepEqual(play(out,i),i===327?fallback(i):message(i));
        controls++;
    }
    const blocked=[{version:[2,8,0]},{injectRuntime:false},{lib:core.replace('PREFIX + text','text')},
        {code:economy.replace('./core.js','./other.js')},{code:economy.replace('./i18n.js','./other.js')}];
    for(const opts of blocked){
        assert.doesNotMatch((await compile(opts)).code,/__lfmc(?:Cash|Change)Lang/);
        controls++;
    }
    for(const code of [economy.replace('fmt(rest)','fmt(amount)'),economy.replace(' + rest',' + amount'),
        economy.replace('const rest','const fmt = other; const rest'),economy.replace('bankOverflow = true','bankOverflow = false')]){
        const out=await compile({code});
        assert.doesNotMatch(out.code,/__lfmcCashLang/);
        assert.deepEqual(play(out,327),message(327));
        controls++;
    }
    check('#403 altered fields and callers fall back independently',controls===14);
};
