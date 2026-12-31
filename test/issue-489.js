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
const core=runtime+'export function getLang(p) { return p.lang; }';
const table=[
    ['music_on','Casino music: ON','Música del casino: ENCENDIDA',null,null,'本店背景音乐关'],
    ['game.slot_classic','Classic Slots','Tragamonedas Clásica','slot_classic','Classic Slot Machine','星号机台'],
    ['game.slot_video','5-Reel Slots','Tragamonedas 5 Rodillos','slot_video','5-Reel Video Slot','五轮机台'],
    ['game.slot_fruit','Fruit Slots','Tragamonedas de Frutas','slot_fruit','Fruit Slot Machine','果子机台'],
    ['game.slot_jackpot','Mega Jackpot Slots','Tragamonedas Mega Jackpot','slot_jackpot','Mega Jackpot Slot','最高奖机台'],
    ['game.slot_mob','Mob Slots','Tragamonedas de Mobs','slot_mob','Mob Slot Machine','怪物机台'],
    ['game.blackjack','Blackjack','Blackjack','table_blackjack','Blackjack Table','廿一点桌'],
    ['game.roulette','American Roulette','Ruleta Americana','table_roulette','American Roulette','环盘'],
    ['game.poker',"Texas Hold'em","Texas Hold'em",'table_poker',"Texas Hold'em Table",'星牌桌'],
    ['game.baccarat','Baccarat','Baccarat','table_baccarat','Baccarat Table','百家台'],
    ['game.craps','Craps','Craps','table_craps','Craps Table','双骰桌']
];
const previous=i=>i===1?'本店背景音乐开':i===7?'廿一点':table[Math.max(0,i-1)][5];
const code=(i,j)=>key(913+i*39+(table[i][1]===table[i][2]?0:j*167));
const pairs=[],en=new Map(),zh=new Map(),items=[];
for (const [i,[field,a,b,alias,source,label]] of table.entries()) {
    for (const j of [0,1]) {
        const k=code(i,j);
        if (en.has(k)) continue;
        pairs.push([j?b:a,k]);
        en.set(k,j?b:a);
        zh.set(k,previous(i));
    }
    if (alias) for (const prefix of ['','item.spawn_egg.'])
        items.push([prefix+'entity.sando:'+alias+'.name',source,label]);
}
const lines=(lang,data,assets=items)=>assets.map(row=>row[0]+'='+row[lang]+'\n').join('')+
    mark+[...data].map(([k,v])=>k+'='+v+'\n').join('');
const dict=(baked=true,rows=pairs,get=previous)=>{
    const block=j=>JSON.stringify(Object.fromEntries(table.map(([id],i)=>[id,baked?get(i,j):table[i][1+j]])));
    return runtime+'bridge.reg('+JSON.stringify(rows)+');\nconst en='+block(0)+',es='+block(1)+
        ';\nexport const L={en,es};';
};
const imports=runtime+"import { t } from '../core.js';\nimport { menu } from '../ui.js';\n";
const games={
    slots:imports+`export function open(p, kind) {
    return menu(p,t(p,'game.slot_'+kind), t(p,'game.slot_fruit'), [[t(p,'game.slot_mob'), 'chip']]);
}`,
    cards:imports+`export function open(p) {
    return menu(p,t(p,'game.blackjack'), 'other', []);
}`,
    poker:imports+`export function open(p) {
    return sheet.title(bridge.M(t(p,'game.poker')));
}`,
    shared:imports+`export function open(p, game) {
    return menu(p, t(p,'game.'+game), t(p,'game.roulette'), []);
}`,
    dice:imports+`export function open(p) {
    return amountsForm(p, 'keep', t(p,'game.craps'));
}`
};
const convert=async(NS,MemFS,input={},opts={})=>{
    const scripts=input.games||games;
    const entries=[
        ['BP/manifest.json',header('data',1,input.version||0)],['RP/manifest.json',header('resources',2,0)],
        [bp+'ui.js',input.ui||runtime+ui],[bp+'core.js',input.core||core],[bp+'lang.js',input.lang||dict()],
        [bp+'npcs.js',input.people||runtime+'export const unchanged=1;'],
        [bp+'stats.js',input.stats||runtime+'export const untouched=1;'],
        ...Object.entries(scripts).map(([k,v])=>[bp+'games/'+k+'.js',v]),
        [rp+'en_US.lang',input.en||lines(1,en)],[rp+'zh_CN.lang',input.zh||lines(2,zh)]
    ];
    const fs=new MemFS([...entries,...input.extra||[]]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const read=k=>fs.files.get(k),output={};
    for (const key of Object.keys(scripts)) {
        const source=read(bp+'games/'+key+'.js');
        acorn.parse(source,{sourceType:'module',ecmaVersion:'latest'});
        output[key]=source;
    }
    return {games:output,lang:read(bp+'lang.js'),core:read(bp+'core.js'),ui:read(bp+'ui.js'),
        people:read(bp+'npcs.js'),stats:read(bp+'stats.js'),
        en:read(rp+'en_US.lang'),zh:read(rp+'zh_CN.lang')};
};
function bind(script) {
    const ast=acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
    const body=ast.body.map(n=>n.type==='ImportDeclaration'?'':script.slice(n.declaration?.start??n.start,n.end)).join('\n');
    const calls=[];
    const box=vm.createContext({
        t:(p,k)=>{calls.push(k);return p.labels[k]||k;},
        __lfmcHeadingLang:p=>p.lang,
        amountsForm:(p,id,title)=>[title,id],
        menu:(p,title,body,buttons)=>[title,body,buttons],
        sheet:{title:s=>[s]}
    });
    vm.runInContext(body,box,{timeout:1000});
    return {open:box.open,info:box.gamesInfo,stats:box.showStats,top:box.showTop,other:box.other,calls};
}
module.exports=async(NS,MemFS,check)=>{
    const base=await convert(NS,MemFS);
    check('#489 registered menu',Object.values(base.games).every(s=>s.includes('function __lfmcHeading(')));
    check('#489 slots call',base.games.slots.includes("menu(p,__lfmcHeading(p,'game.slot_'+kind), t(p,'game.slot_fruit'),"));
    check('#489 plain modules',base.lang===dict()&&base.core===core&&base.ui===runtime+ui);
    const again=await convert(NS,MemFS,base);
    const back=await convert(NS,MemFS,{zh:base.zh,en:base.en});
    check('#489 idempotent',JSON.stringify(base)===JSON.stringify(again));
    check('#489 reimport',JSON.stringify(base)===JSON.stringify(back));
    const live=await convert(NS,MemFS,{lang:dict(false)});
    const other=new Map(zh).set(code(6,0),'新牌局\\n橙\t# preserve').set(code(3,0),'樱桃工坊\t# keep');
    const hand=await convert(NS,MemFS,{zh:lines(2,other)});
    check('#489 preserve annotation',hand.zh.includes('樱桃工坊\t# keep')&&hand.zh.includes('橙\t# preserve'));
    const actions=[
        ['slots',1,'classic'],['slots',2,'video'],['slots',3,'fruit'],['slots',4,'jackpot'],['slots',5,'mob'],
        ['cards',6],['shared',7,'roulette'],['poker',8],['dice',10]
    ];
    for (const [label,result] of [['baked',base],['hand',hand],['source',live]]) {
        const views=Object.fromEntries(Object.entries(result.games).map(([k,v])=>[k,bind(v)]));
        for (const [j,lang] of ['en','es'].entries()) for (const locale of ['zh_CN','zh-CN','en_US',undefined,'throws']) {
            const source=label==='source',local=!source||locale!=='en_US';
            const labels=Object.fromEntries(table.map(([k],i)=>[k,source?table[i][1+j]:previous(i)]));
            const p={lang,labels,get clientSystemInfo(){
                if (locale==='throws') throw Error('no client info');
                return {locale};
            }};
            const tag=['#489',label,lang,locale].join(' ');
            for (const [file,i,kind] of actions) {
                const {open,calls}=views[file];
                calls.length=0;
                const output=open(p,kind);
                const name=label==='hand'&&i===3&&!j?'樱桃工坊':table[i][5];
                const value=local?{text:name}:table[i][1+j];
                const expected=file==='slots'?[value,labels['game.slot_fruit'],[[labels['game.slot_mob'],'chip']]]:
                    file==='shared'?[value,labels['game.roulette'],[]]:
                    file==='cards'?[value,'other',[]]:file==='dice'?[value,'keep']:[value];
                const before=[table[i][0],...file==='slots'?['game.slot_fruit','game.slot_mob']:
                    file==='shared'?['game.roulette']:[]];
                check(tag+' '+i,JSON.stringify(expected)===JSON.stringify(output)&&calls.join()===before.join(),
                    JSON.stringify(output)+' / '+calls.join());
            }
            const old=p.labels['game.slot_fruit'];
            p.labels['game.slot_fruit']='another';
            check(tag+' changed title',views.slots.open(p,'fruit')[0]==='another');
            p.labels['game.slot_fruit']=old;
            check(tag+' other game',views.shared.open(p,'blackjack')[0]===labels['game.blackjack']);
        }
    }
    for (const [tag,options,inputs] of [
        ['runtime off',{injectRuntime:false}],['off',{processScripts:false}],
        ['split',{splitNewlines:true}],['fields',{scriptLangFields:'notes'}],
        ['different version',{},{version:1}],['no marker',{},{zh:lines(2,zh).replace(mark,'')}],
        ['other UI',{},{ui:runtime+ui.replace('menu(','other(')}],
        ['no getLang',{},{core:core.replace('getLang','peek')}],
        ['no language pair',{},{lang:dict().replace('L={en,es}','L={en,es:en}')}],
        ['already aligned',{},{lang:dict(true,pairs,i=>table[i][5])}],
        ['unknown shapes',{},{lang:dict().replace('const en={','const en={...{},')}],
        ['custom menu',{},{games:{cards:games.cards.replace('../ui.js','../own.js')}}],
        ['other translator',{},{games:{shared:games.shared.replace('../core.js','../other.js')}}],
        ['not title',{},{games:{cards:games.cards.replace("menu(p,t(p,'game.blackjack'), 'other'","menu(p,'other', t(p,'game.blackjack')")}}],
        ['other module',{},{games:{dice:games.cards}}],
        ['insufficient evidence',{},{lang:dict(true,pairs,i=>i===2||i===6?previous(i):table[i][5])}]
    ]) {
        const result=await convert(NS,MemFS,inputs,options);
        check('#489 ignore '+tag,Object.values(result.games).every(s=>!s.includes('__lfmcHeading')));
    }
    const title=async(inputs,expected,tag)=>{
        const result=await convert(NS,MemFS,inputs);
        const {open}=bind(result.games.cards);
        const p={lang:'en',labels:{'game.blackjack':previous(6)}};
        const v=open(p)[0];
        check('#489 '+tag,JSON.stringify(v)===JSON.stringify(expected),JSON.stringify(v));
        return result;
    };
    const keep=previous(6),value={text:table[6][5]},k=code(6,0);
    const copy=(data,word)=>lines(2,new Map(data).set(k,word));
    const asset='entity.sando:table_blackjack.name';
    const egg='item.spawn_egg.'+asset;
    const foreign='Other/texts/zh_CN.lang';
    await title({zh:copy(zh,'VIP 牌桌\t# keep')},{text:'VIP 牌桌'},'recognize saved name');
    await title({zh:copy(zh,'A {0} B')},value,'do not interpolate');
    await title({zh:copy(zh,table[5][5]+'\t# keep')},value,'retain displaced saved data');
    await title({zh:lines(2,zh)+k+'=其他\n'},keep,'conflict');
    await title({en:lines(1,new Map(en).set(k,'different'))},keep,'unknown owner');
    await title({lang:dict(true,[...pairs,['second',k]])},keep,'shared key');
    await title({lang:dict(true,[...pairs,[table[6][1],key(3)]])},keep,'source conflict');
    await title({zh:lines(2,zh).replace(egg+'=廿一点桌',egg+'=其他')},keep,'egg mismatch');
    await title({zh:lines(2,zh).replace(egg+'=廿一点桌\n','')},keep,'no egg');
    const otherPack=word=>[['Other/manifest.json',header('resources',3,0)],[foreign,word+'=旧店铺\n']];
    await title({extra:otherPack(egg)},keep,'other egg owner');
    await title({extra:otherPack(k)},keep,'other title owner');
    await title({extra:otherPack('unrelated')},value,'unrelated pack');
    await title({extra:otherPack(mark+'unrelated')},keep,'two marked resource packs without a link');
    const edit=await convert(NS,MemFS,{lang:dict(false),zh:copy(zh,keep+'\t# unchanged')});
    check('#489 annotated localized',edit.zh.includes(keep+'\t# unchanged')&&!edit.games.cards.includes('__lfmcHeading'));
    // The same names are used on rule pages, in personal stats and inside
    // a formatted leaderboard. Only the last two require a simple string.
    const localImports=runtime+"import { t } from './core.js';\n";
    const panels={
        people:localImports+`export function gamesInfo(p,g) { return t(p, 'game.' + g); }
export function other(p,g) { return t(p, 'game.' + g); }`,
        stats:localImports+`export function showStats(p,g) { return '§7- '+t(p, 'game.' + g)+': 42'; }
export function showTop(p,e) { return e.name + ' ('+t(p, 'game.' + e.g)+')'; }
export function other(p,g) { return t(p, 'game.' + g); }`
    };
    for (const baked of [true,false]) {
        const group=await convert(NS,MemFS,{...panels,lang:dict(baked)});
        const {info,other}=bind(group.people), scores=bind(group.stats);
        const rerun=await convert(NS,MemFS,group);
        check('#489 board idempotent '+baked,group.people===rerun.people&&group.stats===rerun.stats);
        for (const [j,lang] of ['en','es'].entries()) for (const locale of ['zh_CN','en_US',undefined]) {
            const labels=Object.fromEntries(table.map(([name],i)=>[name,baked?previous(i):table[i][1+j]]));
            const p={lang,labels,clientSystemInfo:{locale}};
            for (const i of [1,6,7,8,9]) {
                const raw=labels[table[i][0]],g=table[i][0].slice(5);
                const local=baked||locale!=='en_US',name=local?table[i][5]:raw;
                const tag=['#489 views',baked,lang,locale,i].join(' ');
                const nameplate='A %1 '+raw;
                check(tag+' info',JSON.stringify(info(p,g))===JSON.stringify(local?{text:name}:name));
                check(tag+' stats',scores.stats(p,g)==='§7- '+name+': 42');
                check(tag+' top',scores.top(p,{name:nameplate,g})===nameplate+' ('+name+')');
                check(tag+' outside',scores.other(p,g)===raw&&other(p,g)===raw);
            }
            check('#489 unknown '+baked+lang+locale,info(p,'new')==='game.new');
        }
    }
    // Older exports can omit alias rows. Both language blocks need
    // independent anchors, including when only Chinese was imported.
    const all=table.slice(1).concat([
        ['game.war','Casino War','Casino War','table_war','Casino War Table','对战'],
        ['game.bingo','Bingo','Bingo','bingo_machine','Bingo Machine','数牌'],
        ['game.fortune_wheel','Wheel of Fortune','Rueda de la Fortuna','fortune_wheel','Wheel of Fortune','幸运转盘'],
        ['game.horse_race','Horse Races','Carreras de Caballos','horse_race','Horse Races','跑马'],
        ['game.lucky_wheel','Lucky Wheel','Rueda de la Suerte','lucky_wheel','Lucky Wheel','小转盘'],
        ['game.coin_flip','Coin Flip','Cara o Cruz','coin_flip','Coin Flip','掷币'],
        ['game.lucky_dice','Lucky Dice','Dados de la Suerte','lucky_dice','Lucky Dice','骰子']
    ]);
    const sourceFor=(lang,rows)=>JSON.stringify(Object.fromEntries(rows.map(r=>[r[0],r[lang]])));
    const toggles=[
        ['music_off','Casino music: OFF','Música del casino: APAGADA'],
        ['music_on',table[0][1],table[0][2]]
    ];
    const pair=(rows,switches=toggles)=>'const en='+sourceFor(1,[...switches,...rows])+', es='+sourceFor(2,[...switches,...rows])+';\nexport const L={en,es};';
    const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
    const rawNames=new Map(), refs=new Map(), previousText=new Map(), labels=new Map();
    for (const r of all) {
        const name='entity.sando:'+r[3]+'.name';
        for (const k of [name,'item.spawn_egg.'+name]) {
            rawNames.set(k,r[4]);
            labels.set(k,r[5]);
        }
    }
    for (const [j,n] of [3110,9821].entries()) {
        const rows=j?all.filter(r=>r[1]!==r[2]):all;
        previousText.set(key(n),'兑换 §e$50§r'+j).set(key(n+1),'背景音乐：关');
        for (const [i,r] of rows.entries()) {
            const k=key(n+i+2);
            refs.set(k,r[1+j]);
            previousText.set(k,i?rows[i-1][5]:'背景音乐：开');
        }
        previousText.set(key(n+2+rows.length),'进度 §e{0}');
    }
    const roulette=key(3118),fruit=key(9825);
    previousText.set(roulette,'旅店名字').set(fruit,'莓果店');
    const expected=[[roulette,'American Roulette'],[fruit,'Tragamonedas de Frutas']];
    const checkNotes=(msg,input,names,source,seen,rows=all,notes=new Map())=>{
        const result=NS.btaTitleNotes?.(parse(pair(rows)),source,input,notes,names)?.fields;
        check('#489 history '+msg,JSON.stringify(result)===JSON.stringify(seen),JSON.stringify(result));
    };
    checkNotes('bilingual',previousText,labels,refs,expected);
    checkNotes('Chinese only',previousText,labels,null,expected);
    const withGap=new Map(previousText);
    withGap.delete(key(3115));
    checkNotes('gap',withGap,labels,null,expected);
    checkNotes('source conflict',previousText,labels,new Map(refs).set(fruit,'other'),expected.slice(0,1));
    const flag=key(3117);
    checkNotes('note',previousText,labels,refs,[[flag,'Blackjack'],...expected],all,new Map([[flag,{tail:' # text'}]]));
    checkNotes('no match',previousText,new Map(),refs,undefined);
    checkNotes('switch conflict',new Map(previousText).set(key(9822),'other'),labels,null,undefined);
    checkNotes('missing stop',new Map(previousText).set(key(3129),'end'),labels,null,undefined);
    checkNotes('shifted stop',new Map(previousText).set(key(3127),'§e{0}'),labels,null,undefined);
    checkNotes('different dictionary',previousText,labels,null,undefined,all.slice().reverse());
    const noReceipt=new Map(previousText);
    noReceipt.delete(key(9821));
    checkNotes('unmatched receipt',noReceipt,labels,null,undefined);
    for (const [tag,switches] of [
        ['absent',[]],['reversed',toggles.slice().reverse()],['replaced',[toggles[0],['music_on','Unknown',table[0][2]]]],
        ['only English',[toggles[0],['music_on',table[0][1],'']]],['missing OFF',toggles.slice(1)]
    ]) {
        check('#489 switches '+tag,!NS.btaTitleNotes?.(parse(pair(all,switches)),null,previousText,new Map(),labels));
    }
    const edits=new Map(previousText).set(key(3112),'第一个').set(key(9823),'第二个');
    const evidence=NS.btaTitleNotes?.(parse(pair(all)),null,edits,new Map(),labels);
    const notices=[[all[0][1],table[0][1]],[all[0][2],table[0][2]]];
    check('#489 two edited titles',JSON.stringify(evidence?.fields)===JSON.stringify([
        [key(3112),all[0][1]],expected[0],[key(9823),all[0][2]],expected[1]
    ]));
    check('#489 isolated music notices',JSON.stringify(evidence?.notices)===JSON.stringify(notices));
    const assets=Array.from(rawNames,([k,src])=>[k,src,labels.get(k)]);
    const auth=lines(1,new Map(),assets);
    const source=pair([...all,['status','Check §e{0}','Vista §e{0}']],
        [['packed_50','Voucher §e$50§r','Bono §e$50§r'],...toggles]);
    const chosen=[[key(3112),all[0][1]],[key(9823),all[0][2]],...expected];
    const input=new Map(edits);
    input.set(roulette,edits.get(roulette)+'\t# store');
    const extra=[['BP/scripts/bod/sando/lang.js','const sample=0;']];
    for (const bilingual of [false,true]) {
        const enInput=bilingual?lines(1,refs,assets):auth.replace(mark,'');
        const result=await convert(NS,MemFS,{
            ...panels,core:core.slice(runtime.length),lang:source,extra,en:enInput,zh:lines(2,input,assets)
        });
        const read=s=>new Map(s.split('\n').filter(l=>l.includes('=')).map(l=>l.split('=')));
        const actual=read(result.zh), english=read(result.en), views=bind(result.stats);
        for (const [k,name] of chosen) {
            check('#489 language owner '+bilingual+k,english.get(k)===name&&actual.get(k)===input.get(k));
            const pos=refs.get(k),target=all.find(r=>r.slice(1,3).includes(pos));
            const p={lang:target[1]===pos?'en':'es',labels:{[target[0]]:pos}};
            const who='Player 7';
            check('#489 display '+bilingual+k,views.top(p,{name:who,g:target[0].slice(5)})===who+' ('+edits.get(k)+')');
        }
        for (const [,notice] of notices) {
            const owners=[...english].filter(([,v])=>v===notice);
            check('#489 isolate switch '+bilingual+notice,owners.length===1&&actual.get(owners[0][0])===notice);
        }
    }
    // If a reimport lost part of the old block, require evidence other
    // than the spelling of one switch or two unrelated machine labels.
    const verifyPartial=(message,entries,history,expected)=>{
        const data=new Map([...labels,...[...table].flatMap(([id],i)=>
            [0,1].map(j=>[code(i,j),table[i][5]])),...entries]);
        const changed=NS.btaGameTitles?.(dict(false),k=>data.get(k),new Map(),history)||[];
        const value=changed.map(([lang,key,,text])=>[lang,key,text]);
        check('#489 partial '+message,JSON.stringify(value)===JSON.stringify(expected),JSON.stringify(value));
    };
    const one=code(1,0),three=code(3,0),off='背景音乐：关',on='背景音乐：开';
    const second=[[code(2,0),table[1][5]],[three,table[2][5]]];
    const request=(i,j=0)=>[j?'es':'en',table[i][0],table[i][5]];
    const oldMode={mode:off,fields:new Map()};
    verifyPartial('two unrelated',second,undefined,[]);
    verifyPartial('two and switch',[[code(0,0),table[1][5]],...second],undefined,[request(2),request(3)]);
    verifyPartial('matching switches',[[one,off],[code(2,0),on],[three,table[2][5]]],
        oldMode,[request(1),request(2),request(3)]);
    verifyPartial('other dictionary',[[one,table[2][5]],[code(0,1),on],[code(2,0),on],[three,table[2][5]]],
        oldMode,[request(1),request(2),request(3)]);
    verifyPartial('similar label',[[one,table[2][5]],[code(2,0),on],[three,table[2][5]]],oldMode,[]);
    verifyPartial('one saved edit',[[one,'石榴摊']],{mode:off,fields:new Map([[one,table[1][1]]])},
        [['en',table[1][0],'石榴摊']]);
    verifyPartial('wrong source',[[one,'石榴摊']],{mode:off,fields:new Map([[one,table[1][2]]])},[]);
    // Only a verified first-game edit can displace a duplicate label
    // onto its own unannotated switch. Keep the languages independent.
    for (const j of [0,1]) {
        const other=1-j;
        const first=code(1,j),notice=code(0,j);
        const hand='掌柜机台 '+j;
        const records=new Map([...labels,...zh,[first,hand],[notice,table[1][5]]]);
        const receipt={mode:off,fields:new Map([[first,table[1][j+1]]]),notices:new Map(notices)};
        const checkSwitch=(tag,rows,prior,notes,expected=[])=>{
            const result=[];
            NS.btaGameTitles?.(dict(false),k=>rows.get(k),notes,prior,(...v)=>result.push(v));
            check('#489 recover switch '+j+tag,JSON.stringify(result)===JSON.stringify(expected));
        };
        checkSwitch('matched',records,receipt,new Map(),[[notice,table[1][5],table[0][j+1]]]);
        checkSwitch('unrelated',new Map(records).set(notice,'旧开关'),receipt,new Map());
        checkSwitch('no evidence',records,undefined,new Map());
        checkSwitch('other source',records,{...receipt,fields:new Map([[first,table[1][other+1]]])},new Map());
        checkSwitch('annotation',records,receipt,new Map([[notice,{tail:' # keep'}]]));
        checkSwitch('no pair',new Map(records).set('item.spawn_egg.entity.sando:slot_classic.name','other'),receipt,new Map());
        checkSwitch('no source',records,{...receipt,notices:new Map()},new Map());
        const restored=new Map(previousText).set(key(j?9824:3113),table[0][j+1]);
        checkNotes('returned switch '+j,restored,labels,null,expected);
    }
};
