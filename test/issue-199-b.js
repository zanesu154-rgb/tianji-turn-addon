const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function menuAmounts(NS, MemFS, check) {
    const root = 'BP/scripts/casino/', lang = 'RP/texts/';
    const manifest = (type,i) => JSON.stringify({format_version:2,
        header:{version:[2,7,0],name:type,description:type,uuid:'dfcee750-6a52-4242-a6cd-c52a48c69c2'+i},modules:[{type}]});
    const keys = [251,283,298,299,701,731,744].map(i=>'script.lang.str_'+i);
    const en = ['DEAL ({0})','Play (blinds {0}/{1})','Call {0}','Fold','REPARTIR ({0})','Jugar (ciegas {0}/{1})','Igualar {0}'];
    const zh = ['甲发 {0}','甲档 %2$s/%1$s','甲跟 %1$s','甲弃','乙发 %1$s','乙档 {0}/{1}','乙跟 {0}'];
    const table = a => '## ==== addon-i18n ====\n'+a.map((v,i)=>v ? keys[i]+'='+v+'\n' : '').join('');
    const imports = `import {t,fmt,ICON} from '../core.js';
import {menu} from '../ui.js';
`;
    const cards = imports+`
export function playBlackjack(p,bet) { return menu(p,[[t(p, 'bj.deal', fmt(bet)), ICON.cards]]); }
export function playWar(p,bet) { return menu(p,[[t(p, 'war.deal', fmt(bet)), ICON.cards]]); }
export function outside(p,bet) { return t(p, 'war.deal', fmt(bet)); }`;
    const poker = imports+`
export function playPoker(p,st) {
  return menu(p,[[t(p, 'pk.play', fmt(st[0][0]), fmt(st[0][1])), ICON.cards],
    [t(p, 'pk.play', fmt(st[1][0]), fmt(st[1][1])), ICON.cards]]);
}
export function humanAct(p,toCall) {
  const btn = [];
  btn.push([t(p, 'pk.call', fmt(toCall)), ICON.bet]);
  btn.push([t(p, 'pk.fold'), ICON.exit]);
  return menu(p,btn);
}`;
    const dictionary = `const en={'bj.deal':'${en[0]}','war.deal':'${en[0]}','pk.play':'${en[1]}','pk.call':'${en[2]}','pk.fold':'Fold'};
const es={'bj.deal':'${en[4]}','war.deal':'${en[4]}','pk.play':'${en[5]}','pk.call':'${en[6]}'};
export const L={en,es};`;
    async function convert({texts=zh,orig=en,dict=dictionary,game=poker,feedback}={}) {
        const files = new MemFS([
            ['BP/manifest.json',manifest('data',1)], ['RP/manifest.json',manifest('resources',2)],
            [root+'lang.js',dict], [root+'games/cards.js',cards], [root+'games/poker.js',game],
            [lang+'en_US.lang',feedback?.get(lang+'en_US.lang') ?? (orig ? table(orig) : 'pack.name=Game\n')],
            [lang+'zh_CN.lang',feedback?.get(lang+'zh_CN.lang') ?? table(texts)],
        ]);
        const {ctx} = await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],fillMissing:true});
        return {ctx,files:files.files};
    }
    function execute({files},author,locale) {
        const amounts=[],calls=[];
        const box=vm.createContext({
            ICON:{cards:'cards',bet:'bet',exit:'exit'},
            fmt:n=>{amounts.push(n);return '$'+n;},
            menu:(_,buttons)=>buttons,
            t:(p,k,...v)=>{calls.push(k);return (box.L[p.lang]?.[k] ?? box.L.en[k]).replace(/\{(\d+)\}/g,(_,i)=>v[i]);},
        });
        for (const [file,names] of [['lang','L'],['games/cards','playBlackjack,playWar,outside'],['games/poker','playPoker,humanAct']]) {
            const js=files.get(root+file+'.js'),ast=acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            const code=ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>js.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+code+'\nObject.assign(globalThis,{'+names+'});\n}',box,{timeout:1000});
        }
        const p={lang:author,clientSystemInfo:{locale}};
        const rows=JSON.parse(JSON.stringify([...box.playBlackjack(p,20),...box.playWar(p,40),
            ...box.playPoker(p,[[5,10],[25,50]]),...box.humanAct(p,70)]));
        assert.equal(typeof box.outside(p,8),'string');
        assert.deepEqual(rows.map(r=>r[1]),['cards','cards','cards','cards','bet','exit']);
        assert.deepEqual(amounts,[20,40,5,10,25,50,70,8]);
        assert.deepEqual(calls,['bj.deal','war.deal','pk.play','pk.play','pk.call','pk.fold','war.deal']);
        return rows.map(r=>r[0]);
    }
    const full=await convert(),again=await convert({feedback:full.files});
    for (const [r,author,idx] of [[full,'en',0],[full,'es',4],[again,undefined,0],[again,'es',4]]) {
        const labels=execute(r,author),target=NS.parseLang(r.files.get(lang+'zh_CN.lang'));
        const ids=labels.map(x=>x.translate);
        const v=labels[2],text=target.get(v.translate)?.replace(/%(\d+)\$s/g,(_,i)=>v.with[i-1]);
        check('#199 shared deal, two stake options and call '+(author||'default')+(r===again?' refeed':''),
            ids.join() === [keys[idx],keys[idx],keys[idx+1],keys[idx+1],keys[idx+2],undefined].join() &&
            v.with.join()==='$5,$10' && labels[3].with.join()==='$25,$50' && labels[4].with.join()==='$70' &&
            text===(idx?'乙档 $5/$10':'甲档 $10/$5') && labels[5]==='Fold');
    }
    check('#199 incompatible client locale keeps the author label',execute(full,'es','en-US')[2]==='Jugar (ciegas $5/$10)');
    for (const i of [2,6]) {
        const r=await convert({texts:zh.map((s,j)=>i===j?'':s),orig:null});
        const slots=NS.parseLang(r.files.get(lang+'en_US.lang')),values=NS.parseLang(r.files.get(lang+'zh_CN.lang'));
        const old=keys[i],other=i===2?6:2;
        check('#315 partial Chinese-only menu history keeps call and fold separate '+i,
            slots.get(old)?.replace('%1$s','{0}')===en[i] && values.get(old)===slots.get(old) &&
            r.ctx.keyFiles.get(old)?.has(root+'lang.js') && execute(r,i===2?'en':'es')[4]===(i===2?'Call $70':'Igualar $70') &&
            execute(r,i===2?'es':'en')[4].translate===keys[other] && slots.get(keys[3])==='Fold' && values.get(keys[3])==='甲弃');
    }
    const conflict=await convert({texts:zh.map((s,i)=>i===2?'':s),orig:en.map((s,i)=>i===2?'Different':s)});
    const unpaired=await convert({dict:dictionary.replace("'war.deal':'DEAL ({0})'","'war.deal':'Other ({0})'")});
    const foreign=await convert({game:poker.replace('../ui.js','../other.js')});
    const invalid=await convert({texts:zh.map((s,i)=>i===1?'broken %1$s %1$s':s)});
    check('#199 foreign imports, conflicting sources, unpaired deal and invalid placeholders decline the route',
        !conflict.ctx.btaPinnedScriptKeys?.has(keys[2]) && execute(unpaired,'en')[0]==='DEAL ($20)' &&
        execute(foreign,'es')[4]==='Igualar $70' && execute(invalid,'en')[2]==='Play (blinds $5/$10)');
};
