'use strict';

const vm = require('node:vm');
const stats = 'BP/scripts/casino/stats.js';
const manifest = (type,minor) => JSON.stringify({format_version:2,header:{name:'Example',
    description:'Demo',version:[2,7,minor],uuid:'12005a51-d374-4e81-9c04-d74b8372910'+type.length},modules:[{type}]});
const runtime = '// ---- i18n runtime (auto-generated) ----\nconst bridge = { M:lookup, reg(){} };\n// ---- end i18n runtime ----\n';
const template = [
    "import { ActionFormData } from '@minecraft/server-ui';",
    "import { t, fmt, show } from './core.js';",
    'export function record(p, game, bet, ret) {',
    '  const g = gload();',
    '  g.top.push({ n: p.name, v: ret - bet, g: game });',
    '}',
    'export async function showTop(p) {',
    '  const g = gload();',
    "  const lines = [t(p, 'top.body')];",
    "  (g.top ?? []).forEach((e, i) => lines.push(`§e${i + 1}. §f${e.n} §a+${fmt(e.v)} §7(${t(p, 'game.' + e.g)})`));",
    "  if (!(g.top ?? []).length) lines.push(t(p, 'top.empty'));",
    "  await show(p, new ActionFormData().title(bridge.M(t(p, 'top.title'))).body(bridge.M(lines.join('\\n'))).button(bridge.M(t(p, 'back')), ICON.exit));",
    '}'
].join('\n');
const source = runtime+template;

const base='BP/scripts/casino/',locale='RP/texts/';
const ui=runtime+"import { ActionFormData } from '@minecraft/server-ui';\nexport function balanceLine(p) { return p.balance; }\nexport async function menu(p, titleText, body, buttons) {\n  const f = new ActionFormData().title(bridge.M(titleText)).body(bridge.M(body));\n  for (const [label, icon] of buttons) f.button(label, icon);\n  return f.show(p);\n}";
const core=runtime+"export function getLang(p) { return p.lang; }";
const game=runtime+"import { t } from '../core.js';\nimport { menu } from '../ui.js';\n"+
    "export function choose(p) { return menu(p,t(p,'game.slot_classic'),'',[]); }";
const mark="## ==== addon-i18n ====\n";
const keys=['script.lang.str_701','script.lang.str_83','script.lang.str_514'];
const phrases=['Classic Slots','Tragamonedas Clásica','Blackjack'];
const captions=['首局','店主改名','牌局'];
const table=(entries=phrases.map((s,i)=>[s,keys[i]]),words=phrases)=>
    runtime+'bridge.reg('+JSON.stringify(entries)+');\n'+
    ['en','es'].map((l,j)=>"const "+l+'='+JSON.stringify({
        'game.slot_classic':words[j],'game.blackjack':words[2],'other':words[0]
    })+';\n').join('')+'export const L={en,es};';
const sheet=values=>mark+values.map((v,i)=>v?keys[i]+'='+v+'\n':'').join('');
const english=sheet(phrases),chinese=sheet([captions[0],captions[1]+'\t# manager',captions[2]]);
const convert=async(NS,MemFS,input={},opts={})=>{
    const rows=[
        ['BP/manifest.json',manifest('data',input.version||0)],['RP/manifest.json',manifest('resources',0)],
        [stats,input.stats||source],[base+'lang.js',input.dict||table()],
        [base+'core.js',input.core||core],[base+'ui.js',input.ui||ui],
        [base+'games/slots.js',game],[base+'npcs.js',runtime+'export const foo=1;'],
        [locale+'en_US.lang',input.en||english],[locale+'zh_CN.lang',input.zh||chinese],
        ...input.extra||[]
    ];
    const fs=new MemFS(rows);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const read=k=>fs.files.get(k);
    return {stats:read(stats),dict:read(base+'lang.js'),en:read(locale+'en_US.lang'),zh:read(locale+'zh_CN.lang')};
};
// Recreate both output shapes of the runtime. A nickname can cause
// the mapper to tokenize the entire row, or leave it as one text node.
async function run(code,entries,lang='en',current=captions,render='auto') {
    const ast=acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
    const body=ast.body.map(n=>n.type==='ImportDeclaration'?'':code.slice(n.declaration?.start??n.start,n.end)).join('\n');
    const header='Scores', top={top:[]}, calls=[], shown=[];
    const words={slot_classic:phrases[lang==='en'?0:1],blackjack:phrases[2],unlisted:phrases[0]};
    const t=(p,id)=>id==='top.body'?header:id.startsWith('game.')?words[id.slice(5)]||'Other':id;
    const lookup=s=>{
        if (!s.includes('\n')||render==='string')return s;
        const rawtext=[];
        for (const [i,line] of s.split('\n').entries()) {
            if (i)rawtext.push({text:'\n'});
            if (line.includes('§fRed §a+') && render!=='plain') {
                const [a,b]=line.split('Red');
                rawtext.push({text:a},{translate:'red'});
                const k=phrases.findIndex(v=>b.endsWith('('+v+')'));
                if (k>=0 && render==='auto') {
                    rawtext.push({text:b.slice(0,-phrases[k].length-1)},{translate:keys[k]},{text:')'});
                } else rawtext.push({text:b});
            } else rawtext.push({text:line});
        }
        return {rawtext};
    };
    class ActionFormData {
        title(s){calls.push(['title',s]);return this;}
        button(s,icon){calls.push(['button',s,icon]);return this;}
        body(s){shown.push(s);return this;}
    }
    const box=vm.createContext({ICON:{exit:'exit'},ActionFormData,gload:()=>top,t,lookup,
        show:p=>calls.push(['show',p.name]),fmt:n=>'$'+n,__lfmcHeadingLang:()=>lang});
    vm.runInContext(body,box,{timeout:1000});
    for (const [i,[name,id]] of entries.entries())box.record({name},id,7,315-i);
    const data=JSON.stringify(top);
    await box.showTop({name:'Viewer'});
    const node=shown[0];
    const display=typeof node==='string'?node:node.rawtext.map(item=>item.text??
        (item.translate==='red'?'colour':current[keys.indexOf(item.translate)]||'?')).join('');
    return {display,data,stored:JSON.stringify(top),calls,node};
}
module.exports=async(NS,MemFS,check)=>{
    const active=await convert(NS,MemFS);
    const repeat=await convert(NS,MemFS,active);
    check('#508 no second mapping',active.stats===repeat.stats);
    check('#508 dictionary and notes',active.dict===table()&&active.zh.includes('店主改名\t# manager'));
    const names=['Aria73','Red','Jugador 7 % 台','Classic Slots','§e22. Name','Lead §7(Blackjack)'];
    for (const lang of ['en','es']) {
        const input=names.map(n=>[n,'slot_classic']);
        input.push(['Aria73','blackjack'],['Only','unlisted']);
        for (const mode of ['auto','name','plain'])for(const words of [captions,phrases]) {
            const first=words[lang==='en'?0:1];
            const name='#508 '+lang+' '+mode+' '+first;
            const res=await run(active.stats,input,lang,words,mode);
            const expected=['Scores',...input.map(([n,id],i)=>{
                const label=id==='unlisted'?phrases[0]:id==='blackjack'?words[2]:first;
                return '§e'+(i+1)+'. §f'+n+' §a+$'+(308-i)+' §7('+label+')';
            })].join('\n');
            check(name+' labels',res.display===expected,res.display);
            check(name+' data',res.data===res.stored&&JSON.parse(res.stored).top.every((e,i)=>
                e.n===input[i][0]&&e.g===input[i][1]&&e.v===308-i));
            check(name+' frame',JSON.stringify(res.calls)===JSON.stringify([
                ['title','top.title'],['button','back','exit'],['show','Viewer']
            ]));
        }
    }
    const empty=await run(active.stats,[]);
    check('#508 empty',empty.display==='Scores\ntop.empty'&&empty.data===empty.stored);
    const untouched=await run(active.stats,[['Aria73','slot_classic']],'en',captions,'string');
    check('#508 plain fallback',untouched.display==='Scores\n§e1. §fAria73 §a+$308 §7(Classic Slots)');
    const probe=async(tag,input,words,opts={})=>{
        const pack=await convert(NS,MemFS,input,opts);
        const refs=[];
        for (const lang of ['en','es']) {
            const out=await run(pack.stats,[['Aria73','slot_classic']],lang,captions,'plain');
            const label=out.display.split(' §7(').at(-1).slice(0,-1);
            refs.push(label);
        }
        check('#508 '+tag,refs.join('|')===words.join('|'),refs.join('|'));
        return pack;
    };
    const both=phrases.slice(0,2),enOnly=[captions[0],phrases[1]],esOnly=[phrases[0],captions[1]];
    const good=phrases.map((s,i)=>[s,keys[i]]);
    await probe('missing Chinese',{zh:sheet([null,captions[1],captions[2]])},esOnly);
    await probe('empty Chinese',{zh:chinese.replace(captions[0],'')},esOnly);
    await probe('other English',{en:english.replace(phrases[0],'Something else')},esOnly);
    await probe('duplicate',{zh:chinese+keys[1]+'=不同\n'},enOnly);
    await probe('same key',{dict:table([...good,['borrowed',keys[0]]])},esOnly);
    await probe('other registration',{dict:table([...good,[phrases[0],keys[2]]])},esOnly);
    await probe('unregistered',{dict:table(good.slice(1))},esOnly);
    await probe('different field',{dict:table(good,['Other',...phrases.slice(1)])},esOnly);
    await probe('same as author',{zh:sheet(phrases)},both);
    await probe('other dictionary',{dict:table().replace('L={en,es}','L={en,es:en}')},both);
    await probe('notes on source',{zh:chinese.replace(captions[0],captions[0]+'\t# verified')},captions.slice(0,2));
    const outside=[['Extra/manifest.json',manifest('resources',3).replace('12005a51','12005a52')],
        ['Extra/texts/zh_CN.lang',keys[0]+'=other\n']];
    await probe('unrelated resource also claims key',{extra:outside},esOnly);
    for (const [id,opts,input] of [
        ['no runtime',{injectRuntime:false}],['no scripts',{processScripts:false}],
        ['split',{splitNewlines:true}],['specific fields',{scriptLangFields:'label'}],
        ['other version',{},{version:1}],['no marker',{},{zh:chinese.replace(mark,'')}],
        ['other getter',{},{core:core.replace('getLang','testLang')}],
        ['other form',{},{ui:ui.replace('menu(','another(')}],
        ['other format',{},{stats:source.replace(' §7(',' §a(')}],
        ['other writer',{},{stats:source.replace('n: p.name','n: p.label')}]
    ]) {
        const result=await convert(NS,MemFS,input,opts);
        check('#508 skip '+id,!result.stats.includes('last.endsWith('));
    }
    const oldBoard=NS.patchBtaLeaderNames?.(source) || source;
    const translated=(dict,words={},heading,body=oldBoard)=>NS.patchBtaRankTitles?.(body,dict,
        (key,s)=>Object.hasOwn(words,key)?words[key]:new Map(keys.map((k,i)=>[k,captions[i]])).get(key),heading) ?? body;
    const waiting=translated(table());
    check('#508 parent exact call',waiting!==oldBoard && waiting===translated(table(),{},null,waiting));
    check('#508 keep owner script',waiting.includes('function __lfmcRankNames')&&waiting.slice(0,waiting.indexOf('function __lfmcRankNames'))===
        oldBoard.slice(0,oldBoard.indexOf('function __lfmcRankNames')));
    for (const [name,broken] of [
        ['helper',oldBoard.replace('out.push(...row);','out.push(...row.slice());')],
        ['other rank call',oldBoard.replace("lines.join('\\n')","lines.join(';')")],
        ['wrong table',oldBoard.replace('bridge.M(lines.join','another.M(lines.join')],
        ['other records',oldBoard.replace(', g.top)',', g.other)')],
        ['missing bridge',oldBoard.replace('const bridge =','const b =')]
    ]) check('#508 leave '+name,translated(table(),{},null,broken)===broken);
    const entity='entity.sando:slot_classic.name',egg='item.spawn_egg.'+entity;
    const alias={[entity]:'牌机',[egg]:'牌机'};
    const shared=phrases.slice(0,2).map(s=>[s,entity]);
    const aliasTest=async(id,rows,values,expected)=>{
        const code=translated(table(rows),values);
        for (const [j,lang] of ['en','es'].entries()){
            const r=await run(code,[['Aria73','slot_classic']],lang);
            const tokens=r.node.rawtext.filter(o=>o.translate).map(o=>o.translate);
            check('#508 resource '+id+' '+lang,JSON.stringify(tokens)===JSON.stringify(expected[j]));
        }
    };
    await aliasTest('paired',shared,alias,[[entity],[entity]]);
    await aliasTest('missing egg',shared,{[entity]:'牌机'},[[],[]]);
    await aliasTest('other egg',shared,{...alias,[egg]:'其他'},[[],[]]);
    await aliasTest('unrelated source',[...shared,['other',entity]],alias,[[],[]]);
    await aliasTest('one side',[shared[0]],alias,[[entity],[]]);
    await aliasTest('other machine',[[phrases[0],entity.replace('classic','video')]],alias,[[],[]]);
    for(const [id,raw]of [
        ['unused key','script.npcpoints.str_14'],['unscoped','script.lang.str'],
        ['other dictionary','script.i18n.str_9'],['other entity','entity.sando:npc_clerk.name']
    ]) await aliasTest(id,[[phrases[0],raw]],{[raw]:'牌机'},[[],[]]);
    for(const v of ['','\t','raw {0}','bad %1$s','a\\nb','a\nb','x~LINEBREAK~y'])
        await aliasTest('unsafe '+JSON.stringify(v),[good[0]],{[keys[0]]:v},[[],[]]);
    const altered=translated(table(),{},[['en','game.slot_classic',phrases[0],'改稿',false]]);
    const skip=await run(altered,[['Aria73','slot_classic']]);
    const keep=await run(altered,[['Aria73','slot_classic']],'es');
    check('#508 preserve alternate heading',skip.display.endsWith('(Classic Slots)')&&keep.display.endsWith('(店主改名)'));
    const malformed=await run(waiting,[[null,'slot_classic'],['Aria73','other'],['Name','unlisted']]);
    check('#508 ignore bad records',!malformed.node.rawtext.some(p=>p.translate));
    const fixed=await run(waiting,[['Aria73','slot_classic'],['Red','slot_classic'],['Red','blackjack']]);
    check('#508 one translation per line',JSON.stringify(fixed.node.rawtext.filter(o=>o.translate).map(o=>o.translate))===
        JSON.stringify([keys[0],keys[0],keys[2]]));
    // Reimport language files with the original scripts, using fresh
    // names on each side. Only the owner key may be present in rawtext.
    for (const [j,lang] of ['en','es'].entries()) {
        const peer=1-j;
        for (const remove of [false,true]) {
            const labels=['回填 A $&','B 组 (店主)','试用 21'];
            const sample=labels.map((v,i)=>remove&&i===j?null:v+'\t# keep '+i);
            let author=english,content=sheet(sample);
            for (let pass=0; pass<3; pass++) {
                const seen=await convert(NS,MemFS,{en:author,zh:content});
                const tag='#508 repeat '+lang+' '+remove+' '+pass;
                const status=async index=>{
                    const entry=await run(seen.stats,[['Red','slot_classic'],['R7','blackjack']],
                        index?'es':'en',labels,'name');
                    const label=remove&&index===j?phrases[j]:labels[index];
                    const owner=entry.node.rawtext.filter(p=>p.translate).map(p=>p.translate);
                    const expected=remove&&index===j?[keys[2]]:[keys[index],keys[2]];
                    check(tag+' key '+index,owner.join()===expected.join(),owner.join());
                    check(tag+' row '+index,entry.display===['Scores','§e1. §fRed §a+$308 §7('+label+')',
                        '§e2. §fR7 §a+$307 §7('+labels[2]+')'].join('\n'), entry.display);
                    check(tag+' store '+index,entry.data===entry.stored);
                };
                await status(j);
                await status(peer);
                check(tag+' note',sample.every((v,i)=>!v||seen.zh.includes(keys[i]+'='+v)));
                check(tag+' no source change',seen.dict===table()&&phrases.every((v,i)=>seen.en.includes(keys[i]+'='+v)));
                author=seen.en;
                content=seen.zh;
            }
        }
    }
    const doubled=await probe('identical duplicate',{zh:chinese+keys[0]+'='+captions[0]+'\n'},captions.slice(0,2));
    check('#508 duplicate does not create keys',doubled.dict===table()&&doubled.en===active.en);
    await probe('opposing duplicate',{zh:chinese+keys[0]+'=Something else\n'},esOnly);
    await probe('duplicate with annotation',{zh:chinese+keys[0]+'='+captions[0]+'\t# authored\n'},esOnly);
    await probe('conflicting source line',{en:english+keys[0]+'='+phrases[0]+'\n'},esOnly);
};
