'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n', key=n=>'script.lang.str_'+n;
const header=(type,n,v)=>JSON.stringify({format_version:2,header:{name:type,description:type,
    version:[2,7,v],uuid:'d52b574a-ab82-4ebb-b83a-40232a2243d'+n},modules:[{type}]});
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return p.balance; }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(bridge.M(titleText)).body(bridge.M(body));
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;
const runtime='// ---- i18n runtime (auto-generated) ----\nconst bridge = {reg(){},M(s){return s;}};\n// ---- end i18n runtime ----\n';
const table=[
    ['you_win','§a§lYOU WIN {0}!','§a§l¡GANAS {0}!','§a§l得奖 {0}'],
    ['you_lose','§cYou lost {0}.','§cPerdiste {0}.','§a§l得奖 {0}'],
    ['returned','§eBet returned: {0}.','§eApuesta devuelta: {0}.','§e取回原额 {0}'],
    ['ld.over','Over 7 (x{0})','Más de 7 (x{0})','点数高于七 (x{0})'],
    ['ld.under','Under 7 (x{0})','Menos de 7 (x{0})','点数低于七 (x{0})'],
    ['ld.seven','Exactly 7 (x{0})','Exacto 7 (x{0})','点数正好七 (x{0})'],
    ['ld.doubles','Doubles (x{0})','Dobles (x{0})','两枚同点 (x{0})']
];
const keyAt=(i,j)=>key(2460+101*j+i*13);
const languages=['en','es'], pairs=[],strings=new Map(), original=new Map();
for (const j of [0,1]) for (const [i,row] of table.entries()) {
    const k=keyAt(i,j);
    strings.set(k,row[3]);original.set(k,row[j+1]);pairs.push([row[j+1],k]);
}
const lines=data=>mark+[...data].map(([k,v])=>k+'='+v+'\n').join('');
const bad=['§a§l得奖 {0}','§a§l得奖 {0}','§c损失 {0}',table[3][3],table[4][3],table[3][3],table[4][3]];
const make=(rows=pairs,get=(i,j)=>bad[i])=>{
    const group=j=>JSON.stringify(Object.fromEntries(table.map(([f],i)=>[f,get(i,j)])));
    return runtime+'bridge.reg('+JSON.stringify(rows)+');\nconst en='+group(0)+',es='+group(1)+';\nexport const L = { en, es };\n';
};
const core=runtime+'export function getLang(p) { return p.lang; }';
const dice=runtime+`import {t,fmt} from '../core.js';
const outcome = (p, ret, bet) => ret > bet ? t(p, 'you_win', fmt(ret)) : ret === bet ? t(p, 'returned', fmt(ret)) : t(p, 'you_lose', fmt(bet - ret));
export async function playLuckyDice(p, ent) {
    const D = ent.pay, x=ent.first, y=ent.second, sum=x+y;
    const labels = [t(p, 'ld.over', D.over), t(p, 'ld.under', D.under), t(p, 'ld.seven', D.seven), t(p, 'ld.doubles', D.doubles)];
    const wins = [sum > 7, sum < 7, sum === 7, x === y];
    const names = ['ld.over', 'ld.under', 'ld.seven', 'ld.doubles'];
    return [labels,wins,names,outcome(p,ent.ret,ent.bet)];
}`;
const convert=async(NS,MemFS,params={},opts={})=>{
    const entries=[
        ['BP/manifest.json',header('data',1,params.version||0)],['RP/manifest.json',header('resources',2,0)],
        [bp+'ui.js',params.ui||runtime+ui],[bp+'core.js',params.core||core],
        [bp+'lang.js',params.dictionary||make()],[bp+'games/dice.js',params.dice||dice],
        [rp+'en_US.lang',params.en||lines(original)],[rp+'zh_CN.lang',params.zh||lines(strings)]
    ];
    const fs=new MemFS([...entries,...params.extra||[]]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const dictionary=fs.files.get(bp+'lang.js');
    const ast=acorn.parse(dictionary,{sourceType:'module',ecmaVersion:'latest'});
    const start=ast.body.find(n=>n.type==='ExportNamedDeclaration').start;
    const values=vm.runInNewContext(dictionary.slice(0,start)+';({en,es})',{},{timeout:1000});
    return {dictionary,values,zh:fs.files.get(rp+'zh_CN.lang'),en:fs.files.get(rp+'en_US.lang'),
        dice:fs.files.get(bp+'games/dice.js'),core:fs.files.get(bp+'core.js'),ui:fs.files.get(bp+'ui.js'),
        extra:[...fs.files].filter(([k])=>!entries.some(([f])=>k===f))};
};

module.exports=async(NS,MemFS,check)=>{
    const base=await convert(NS,MemFS);
    const repeat=await convert(NS,MemFS,base);
    const back=await convert(NS,MemFS,{zh:base.zh,en:base.en});
    const test=(r,get,msg)=>{
        for (const [j,lang] of languages.entries()) for (const [i,[field]] of table.entries()) {
            const value=r.values[lang][field];
            check('#488 '+msg+' '+lang+' '+field,value===get(i,j),value);
        }
    };
    const clean=(i,j)=>i===1?table[i][j+1]:table[i][3];
    for (const [name,r] of [['base',base],['repeat',repeat],['back',back]]) {
        test(r,clean,name);
        check('#488 unchanged scripts '+name,r.dice===dice&&r.ui===runtime+ui&&r.core===core);
        check('#488 same registration '+name,r.dictionary.startsWith(runtime+'bridge.reg('+JSON.stringify(pairs)+');'));
    }
    check('#488 idempotent',repeat.dictionary===base.dictionary&&repeat.zh===base.zh&&repeat.en===base.en);

    test(await convert(NS,MemFS,{},{targetLangs:['en_US']}),clean,'existing ZH');
    const neg=[
        ['off',{injectRuntime:false}],
        ['disabled',{processScripts:false}],
        ['split',{splitNewlines:true}],
        ['script fields',{scriptLangFields:'description'}],
        ['version',{},{version:1}],
        ['other import',{},{dice:dice.replace('../core.js','../alt.js')}],
        ['other game',{},{dice:dice.replace('playLuckyDice','playGame')}],
        ['other outcome',{},{dice:dice.replace('ret > bet','ret >= bet')}],
        ['no language',{},{core:core.replace('getLang','language')}],
        ['no menu',{},{ui:runtime+ui.replace('menu(','dialog(')}],
        ['unknown EN',{},{en:lines(original).slice(mark.length)}],
        ['unknown ZH',{},{zh:lines(strings).slice(mark.length)}],
        ['no registrations',{},{dictionary:make([])}],
        ['ambiguous registry',{},{dictionary:make([...pairs,...pairs])}]
    ];
    for (const [name,options,input] of neg) {
        const unchanged=await convert(NS,MemFS,input,options);
        check('#488 skip '+name,unchanged.dictionary===(input?.dictionary||make()),unchanged.dictionary.slice(-90));
    }

    const own=(i,j)=>'店主 '+languages[j]+' '+i+' {0} 号';
    const targets=[1,2,5,6],custom=new Map(strings);
    for (let j=0;j<2;j++) for (const i of targets) custom.set(keyAt(i,j),own(i,j)+'\t# retained '+i);
    const marked=await convert(NS,MemFS,{zh:lines(custom)});
    test(marked,(i,j)=>targets.includes(i)?own(i,j):bad[i],'annotated');
    for (let j=0;j<2;j++) for (const i of targets) {
        const k=keyAt(i,j);
        check('#488 preserve '+k,marked.zh.includes(k+'='+custom.get(k)+'\n'));
    }
    const repeated=await convert(NS,MemFS,marked);
    check('#488 retained edits twice',repeated.dictionary===marked.dictionary&&repeated.zh===marked.zh);
    const oldGame=make(pairs,(i,j)=>table[i][j+1]);
    check('#488 original text',(await convert(NS,MemFS,{dictionary:oldGame})).dictionary===oldGame);
    const odd=make(pairs,(i,j)=>targets.includes(i)?own(i,j):bad[i]);
    check('#488 scripted custom',(await convert(NS,MemFS,{dictionary:odd})).dictionary===odd);
    const other=await convert(NS,MemFS,{dice:dice.replace('x === y','x !== y')});
    test(other,(i,j)=>i<3?clean(i,j):bad[i],'alternative rules');
    const absent=new Map(strings);
    for (const i of targets) absent.delete(keyAt(i,0));
    test(await convert(NS,MemFS,{zh:lines(absent)}),(i,j)=>!j&&targets.includes(i)?table[i][1]:clean(i,j),'missing');

    // A conflict in one field should not lend its translation to another.
    const guard=async(params,blocked,tag)=>{
        const out=await convert(NS,MemFS,params);
        test(out,(i,j)=>j===0&&blocked.includes(i)?bad[i]:clean(i,j),tag);
        return out;
    };
    const seven=keyAt(5,0),loss=keyAt(1,0),returned=keyAt(2,0);
    const wrong=(k,v='other')=>lines(new Map(original).set(k,v));
    const dup=(k,v)=>lines(strings)+k+'='+v+'\n';
    await guard({en:wrong(seven)},[5],'EN mismatch');
    await guard({en:wrong(loss)},[1,2],'loss owner');
    await guard({en:wrong(returned)},[2],'return owner');
    await guard({en:wrong(keyAt(0,0))},[1,2],'win owner');
    await guard({en:wrong(keyAt(4,0))},[5,6],'under owner');
    await guard({en:lines(original)+seven+'=other\n'},[5],'EN duplicate');
    await guard({zh:dup(seven,'other {0}')},[5],'ZH duplicate');
    await guard({zh:dup(loss,'another {0}')},[1,2],'loss duplicate');
    await guard({dictionary:make([...pairs,['Extra',seven]])},[5],'reused key');
    await guard({dictionary:make([...pairs,[table[5][1],key(5501)]])},[5],'ambiguous source');
    await guard({dictionary:make(pairs.filter(([,k])=>k!==returned))},[2],'not registered');
    await guard({dictionary:make(pairs.filter(([,k])=>k!==keyAt(3,0)))},[5,6],'missing over');
    const foreign='Other/texts/zh_CN.lang',shadow=seven+'=别处文本 {0}\n';
    const cross=await guard({extra:[['Other/manifest.json',header('resources',3,0)],[foreign,shadow]]},[5],'other pack');
    check('#488 other pack retained',cross.extra.find(([k])=>k===foreign)?.[1].startsWith(shadow));
    const one=(i,j)=>i===2&&!j?'§c我退回 {0}':bad[i];
    test(await convert(NS,MemFS,{dictionary:make(pairs,one)}),
        (i,j)=>i===2?one(i,j):clean(i,j),'different scripted refund');
    const red=lines(new Map(strings).set(returned,bad[2]+'\t# note'));
    await guard({zh:red},[2],'authored red refund');

    for (const invalid of ['invalid','{0}','{0} {0}','field {1}','%% {0}','one {0}\\nmore',
        'line~LINEBREAK~{0}','either|or {0}','other {0} {1}','{0} %2$s']) {
        const data=new Map(strings);
        for(const i of targets) data.set(keyAt(i,1),invalid);
        const checkRow=await convert(NS,MemFS,{zh:lines(data)});
        for(const i of targets) {
            const value=checkRow.values.es[table[i][0]];
            check('#488 invalid format '+i+' '+invalid,value===table[i][2],value);
        }
    }
    const repeatedPair=lines(new Map(strings).set(seven,bad[4]).set(keyAt(6,0),bad[3])
        .set(loss,'§e发还 {0}').set(returned,bad[0]));
    test(await convert(NS,MemFS,{zh:repeatedPair}),
        (i,j)=>!j&&targets.includes(i)?table[i][1]:clean(i,j),'ambiguous suggestions');
    const quoted=new Map(strings);
    const special='店员说 "七" {0} \\\\n';
    quoted.set(seven,special);
    quoted.set(loss,'§c少了 %1$s');
    quoted.set(returned,'§e退还 %1$s');
    quoted.set(keyAt(6,1),'§e两枚一致，倍率 {0} ！');
    const escaped=await convert(NS,MemFS,{zh:lines(quoted)});
    check('#488 escaped line refused',escaped.values.en['ld.seven']===table[5][1],escaped.values.en['ld.seven']);
    check('#488 valid amount',escaped.values.en.you_lose==='§c少了 {0}'&&escaped.values.en.returned==='§e退还 {0}');
    check('#488 custom pair',escaped.values.es['ld.doubles']===quoted.get(keyAt(6,1)));

    const noRow=new Map(original);
    noRow.delete(seven);
    const es=(data=original,locale='es_ES')=>[rp+locale+'.lang',lines(data)];
    const both=[es(),es(original,'es_MX')];
    await guard({en:lines(noRow),extra:both},[],'two source copies');
    await guard({en:lines(noRow),extra:both.slice(0,1)},[5],'one source copy');
    await guard({en:lines(noRow),extra:[both[0],es(new Map(original).set(seven,'Seven'),'es_MX')]},
        [5],'different source copies');
    const unmarked=both[1][1].slice(mark.length);
    await guard({en:lines(noRow),extra:[both[0],[both[1][0],seven+'='+original.get(seven)+'\n']]},
        [5],'unmarked source');
    test(await convert(NS,MemFS,{en:lines(noRow),extra:[both[0],[both[1][0],unmarked]]}),
        i=>bad[i],'author keys');
    await guard({en:wrong(seven),extra:both},[5],'unmatched EN still protected');
    await guard({zh:dup(loss,strings.get(loss))},[],'repeated stale loss');
    await guard({zh:dup(seven,strings.get(seven)).replace(/\n/g,'\r\n')},[],'repeated valid wager');
    await guard({zh:dup(seven,strings.get(seven)+'\t# new')},[5],'distinct comments');
    await guard({zh:dup(seven,'\t# prior')},[5],'empty duplicate');
    test(await convert(NS,MemFS,{en:lines(noRow)}),(i,j)=>!j&&i===5?bad[i]:clean(i,j),'no confirmation');
    const variant=make().slice(runtime.length);
    if (NS.patchBtaBakedResults) {
        const direct=(s,d=dice)=>NS.patchBtaBakedResults(s,d,k=>strings.get(k));
        for (const [name,text] of [
            ['no runtime',variant],['no export',make().replace('export const L','const L')],
            ['swapped export',make().replace('{ en, es }','{ en:es, es:en }')],
            ['broken',make()+'?'],['repeated registration',make()+'bridge.reg([]);']
        ]) check('#488 direct '+name,direct(text)===text);
        check('#488 invalid dice',direct(make(),dice+'?')===make());
        const source=make().replace(/\n/g,'\r\n'), patched=make(pairs,clean).replace(/\n/g,'\r\n');
        check('#488 exact file',direct(source)===patched);
        check('#488 exact second pass',direct(patched)===patched);
    }

    for (const [name,replacement] of [
        ['computed','const en={["ld.seven"]:"Unsupported",'],
        ['spread','const en={...{},'],
        ['accessor','const en={get hidden(){return 0},']
    ]) {
        const modified=make().replace('const en={',replacement);
        const out=await convert(NS,MemFS,{dictionary:modified});
        check('#488 unknown shape '+name,out.dictionary===modified);
    }
    const left=make().replace('"ld.seven":','"ld.seven":"seven","ld.seven":');
    await guard({dictionary:left},[5],'duplicate field');
    const shifted=new Map(strings);
    for(const i of targets) shifted.set(keyAt(i,0),'店主说 “第 '+i+' 个 "金额" {0}”\t# 引号');
    const out=await convert(NS,MemFS,{zh:lines(shifted)});
    test(out,(i,j)=>!j&&targets.includes(i)?shifted.get(keyAt(i,j)).split('\t')[0]:clean(i,j),'quoted');
    const hold=new Map(strings);
    hold.set(loss,'§c赔出 {0}').set(returned,'§e原数退回 {0}');
    const cycle=await convert(NS,MemFS,{zh:lines(hold)},{fillMissing:false});
    test(cycle,(i,j)=>!j&&[1,2].includes(i)?hold.get(keyAt(i,j)):clean(i,j),'unfilled');
    const round=await convert(NS,MemFS,cycle,{fillMissing:false});
    check('#488 no fill stable',round.dictionary===cycle.dictionary&&round.zh===cycle.zh&&round.en===cycle.en);
};
