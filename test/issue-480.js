'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n', key=n=>'script.lang.str_'+n;
const languages=['en','es'], names=['stats','rules','paytable'];
const src=[['My stats','Rules','Paytable'],['Mis estadísticas','Reglas','Tabla de premios']];
const ok=[['成绩甲','规则甲','派奖甲'],['成绩乙','规则乙','派奖乙']];
const head='Prizes x1 x2 x5 x10 x20.', end='The selected colour pays.';
const star='Star = no prize.', players='Many players can join.';
const spin='Blue x4, red x1, A = 1, B = 2.', daily='One free spin per day.';
const wrong=[head+' Choose. '+end,star+' '+players,spin+'\\n'+daily];
const extras=[wrong[0]+'\\n'+wrong[1],spin,daily,head,end,star,' '+players];
const ids=[94,95,96,560,561,562,232,684,195,196,197,198,199,200,201];
const access=['back','casino.rebuild','casino.rebuild_warn'];
const buttons=[['Back','REBUILD / UPDATE CASINO','Rebuilds the casino in the same place. Everything inside is replaced.'],
    ['Volver','RECONSTRUIR / ACTUALIZAR CASINO','Reconstruye el casino en el mismo lugar. Todo lo de adentro se reemplaza.']];
const symbols=['Cherry','Cereza'];
const words=languages.map((lang,i)=>Object.fromEntries([...names,...access,'sym.cherry'].map((n,j)=>
    [n,[...src[i],...buttons[i],symbols[i]][j]])));
const dictionary='const en='+JSON.stringify(words[0])+',es='+JSON.stringify(words[1])+'; export const L={en,es};';
const lines=values=>mark+values.map((v,i)=>v==null?'':key(ids[i])+'='+v+'\n').join('');
const original=lines([...src.flat(),...symbols,...extras.map((_,i)=>'Evidence '+i)]);
const header=(type,n,v)=>JSON.stringify({format_version:2,header:{name:type,description:type,
    version:[2,7,v],uuid:'d52b574a-ab82-4ebb-b83a-40232a2243d'+n},modules:[{type}]});
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;
const core=`import { ActionFormData } from '@minecraft/server-ui';
export function getLang(p) { return p.lang; }
export async function info(p, titleText, body) {
  const f = new ActionFormData().title(titleText).body(body).button(t(p, 'ok'), 'icon');
  await show(p, f);
}`;
const imports=`import { t, ICON, info } from '../core.js';
import { menu } from '../ui.js';
import { showStats } from '../stats.js';
`;
const blackjack=imports+`
export async function playBlackjack(p) {
    const btn = [[t(p, 'rules'), ICON.info], [t(p, 'stats'), ICON.stats]];
    const c = await menu(p, 'Round', '', btn);
    if (c === 0) await info(p, t(p, 'rules'), 'Rules body');
    if (c === 1) showStats(p);
}
export function custom(p) { return t(p, 'rules'); }`;
const slots=imports+`
export async function playSlot(p, cfg) {
    const c = await menu(p, 'Round', '', [[t(p, 'paytable'), ICON.info], [t(p, 'stats'), ICON.stats]]);
    if (c === 0) await paytable(p, 'classic', cfg);
    if (c === 1) showStats(p);
}
async function paytable(p, kind, cfg) {
  const L = [];
  if (kind === 'classic') {
    SYMBOLS[cfg.set].forEach((s, i) => {
      if (cfg.jackpotSym === i) L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = §6\${t(p, 'slot.mega')} (\${fmt(jackpot(cfg.seed))})\`);
      else L.push(\`§e\${symName(p, cfg.set, i)} x3§r  = x\${cfg.pay3[i]}\`);
    });
  }
  await info(p, t(p, 'paytable'), L.join('\\n'));
}`;
const npc=imports.replaceAll('../','./')+`
export async function guideMenu(p) {
    const c = await menu(p, 'Guide', '', [[t(p, 'stats'), ICON.stats]]);
    if (c === 0) showStats(p);
}`;
const parse=script=>acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
async function convert(NS,MemFS,rows,o={}) {
    const zh=o.zh||lines([...rows,'樱甲','樱乙',...extras]);
    const fs=new MemFS([
        ['BP/manifest.json',header('data',1,o.version||0)],['RP/manifest.json',header('resources',2,0)],
        [bp+'ui.js',ui],[bp+'npcs.js',npc],[bp+'lang.js',o.dict||dictionary],[bp+'core.js',o.core||core],
        [bp+'games/cards.js',o.script||blackjack],[bp+'games/slots.js',slots],
        [rp+'en_US.lang',o.en||original],[rp+'zh_CN.lang',zh]
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...o.flags});
    const get=n=>fs.files.get(bp+n+'.js');
    const scripts=['lang','core','ui','games/cards','games/slots','npcs'].map(get);
    scripts.forEach(parse);
    return {scripts,en:fs.files.get(rp+'en_US.lang'),zh:fs.files.get(rp+'zh_CN.lang')};
}
function render(v,table) {
    if (typeof v==='string') return v;
    if (v?.text!=null) return v.text;
    if (v?.translate) return table.get(v.translate)||'?'+v.translate;
    return v?.rawtext?.map(q=>render(q,table)).join('');
}
function mount(r) {
    const out=[],box=vm.createContext({
        t:(p,k)=>box.L[p.lang][k]||k,ICON:{info:'i',stats:'s'},
        showStats:p=>out.push('stats '+p.lang),show:(_,form)=>out.push(form),
        SYMBOLS:{base:['cherry']},symName:p=>symbols[+(p.lang==='es')],
        ActionFormData:class {
            constructor(){this.keys=[];}
            title(x){this.caption=x;return this;}
            body(x){this.content=x;return this;}
            button(v,k){this.keys.push([v,k]);return this;}
            show(p){out.push(this);return p.answer;}
        }
    });
    const exports=['L','getLang,info','menu','playBlackjack,custom','playSlot','guideMenu'];
    r.scripts.forEach((src,i)=>{
        const body=parse(src).body.map(n=>n.type==='ImportDeclaration'?n.specifiers
            .filter(s=>s.imported?.name==='getLang').map(s=>'const '+s.local.name+'=getLang;').join('\n'):
            src.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+exports[i]+'});\n}',box,{timeout:1000});
    });
    return {out,box};
}
module.exports=async(NS,MemFS,check)=>{
    const normal=ok.flat(), manual=['个人统计','规则备注','派奖说明'];
    for (const side of [0,1]) {
        const labels=normal.slice();
        labels.splice(3*side,3,...wrong);
        const first=await convert(NS,MemFS,labels);
        const second=await convert(NS,MemFS,labels,{zh:first.zh,en:first.en});
        const hand=normal.slice();
        hand.splice(3*side,3,...manual.map(s=>s+'\t# note'));
        const edited=await convert(NS,MemFS,hand);
        for (const [mode,r]of [['first',first],['returned',second],['manual',edited]]) {
            const {out,box}=mount(r);
            const saved=NS.parseLang(r.zh);
            const base='#480 '+side+' '+mode+' ';
            check(base+'retain input',names.every((_,i)=>saved.get(key(ids[3*side+i]))===
                (mode==='manual'?manual:wrong)[i]));
            if (mode==='manual')check(base+'comments',manual.every(s=>r.zh.includes(s+'\t# note')));
            for(const [index,lang] of languages.entries())for(const locale of ['zh_CN','zh-CN',null,'en_US','throws']) {
                const local=locale!=='en_US',table=local?saved:NS.parseLang(r.en);
                const expected=!local?src[index]:side!==index?ok[index]:mode==='manual'?manual:src[index];
                const p={lang,answer:0};
                if(locale==='throws')Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('no locale');}});
                else if(locale)p.clientSystemInfo={locale};
                const tag=base+lang+' '+locale+' ';
                await box.playBlackjack(p);
                await box.playSlot(p,{set:'base',pay3:[12]});
                await box.guideMenu(p);
                const [game,rule,menu,help,npcMenu,call]=out.splice(0);
                const show=v=>render(v,table);
                check(tag+'rules',show(rule.caption)===expected[1]&&show(game.keys[0][0])===expected[1]);
                check(tag+'paytable',show(help.caption)===expected[2]&&show(menu.keys[0][0])===expected[2]);
                check(tag+'statistics',[game.keys[1],menu.keys[1],npcMenu.keys[0]].every(([s,k])=>
                    k==='s'&&show(s)===expected[0])&&call==='stats '+lang);
                check(tag+'dialog and original values',show(rule.content)==='Rules body'&&
                    game.keys[0][1]===menu.keys[0][1]&&menu.keys[0][1]==='i'&&box.custom(p)===src[index][1]);
                check(tag+'symbol stays localized with amount',
                    show(help.content)==='§e'+(local?['樱甲','樱乙'][index]:symbols[index])+' x3§r  = x12');
            }
        }
    }

    const labels=[...ok[0],...wrong], zh=lines([...labels,'樱甲','樱乙',...extras]);
    const tagged=(r,i)=>r.scripts[i].includes('function __lfmcHelp(');
    for(const [name,opts] of [
        ['off',{flags:{injectRuntime:false}}],['split',{flags:{splitNewlines:true}}],
        ['custom fields',{flags:{scriptLangFields:'chosen'}}],['unmarked',{zh:zh.slice(mark.length)}],
        ['language binding',{core:core.replace('getLang(p)','getLang(who)')}],
        ['dictionary binding',{dict:dictionary.replace('L={en,es}','L={en}')}],
        ['version',{version:1}]
    ]) {
        const r=await convert(NS,MemFS,labels,opts);
        check('#480 ignore '+name,[3,4,5].every(i=>!tagged(r,i)));
    }
    const {patchBtaHelp:patch,btaGuideConflicts:conflict}=NS;
    check('#480 controls loaded',typeof patch==='function');
    if(!patch)return;
    const routes=names.map((field,i)=>[field,'es',src[1][i],src[1][i],['zh_cn']]);
    const clean=s=>patch(s,'cards',routes);
    const once=clean(blackjack);
    check('#480 idempotent',once.includes('__lfmcHelp(')&&clean(once)===once);
    check('#480 unchanged return',once.includes("function custom(p) { return t(p, 'rules'); }"));
    for (const [name,input] of [
        ['parse',blackjack+'('],['collision',blackjack+'const __lfmcHelpX=1;'],
        ['core',blackjack.replace('../core.js','./user.js')],['menu',blackjack.replace('../ui.js','./other.js')],
        ['player',blackjack.replace('playBlackjack(p)','playBlackjack(q)')],
        ['shadow',blackjack.replace('const btn','const t=String; const btn')],
        ['unknown site',blackjack.replace('playBlackjack','playElsewhere')]
    ])check('#480 reject '+name,clean(input)===input);
    for(const [name,s] of [
        ['no title',blackjack.replace("info(p, t(p, 'rules')","info(p, t(p, 'other')")],
        ['different icon',blackjack.replace('ICON.info','ICON.other')],
        ['second title',blackjack.replace('if (c === 1)',"await info(p, t(p, 'rules'), 'More'); if (c === 1)")],
        ['free text',blackjack.replace('ICON.info','"info"')]
    ])check('#480 require button and matching title '+name,!clean(s).includes('__lfmcHelp(p, "rules"'));
    check('#480 require stats route',!clean(blackjack.replace('showStats(p);','custom(p);')).includes('__lfmcHelp(p, "stats"'));
    check('#480 restrict to casino files',patch(blackjack,'other',routes)===blackjack);
    const evidence=new Map(extras.map((s,i)=>[key(195+i),s]));
    evidence.set(key(562),wrong[2]);
    for(const [i,s]of wrong.entries()){
        const same=conflict(evidence);
        check('#480 detect rule and field '+i,same(names[i],s));
        for(const [j,n]of names.entries())if(i!==j)
            check('#480 keep other field '+i+' '+j,!same(n,s));
        check('#480 keep unrelated label '+i,!same(names[i],ok[0][i]));
    }
    evidence.delete(key(195));
    evidence.set(key(320),head+' More plays. '+end+'\\n'+star+' Others can join.');
    const recovered=conflict(evidence);
    check('#480 separate rules',recovered('stats',wrong[0])&&recovered('rules',wrong[1]));
    check('#480 similar ending without the first sentence',!recovered('rules','Other = Test. '+players));
    check('#480 unrelated multipliers',!recovered('stats','x1 x2 x5 x10 x20 '+end));
    const only=new Map([[key(100),wrong[2]]]);
    check('#480 paytable needs separate evidence',!conflict(only)('paytable',wrong[2]));

    const bank=NS.btaCasinoControlHistory;
    const controls=parse("import { t, fmt } from './core.js';"+
        "export const AMOUNTS = [0, 5]; export function amountLabels(p) {"+
        "return AMOUNTS.map(v => v ? fmt(v) : t(p, 'none')); }");
    const history=new Map(), dict=words.map((table,i)=>({...table,none:i?'-- sin apuesta --':'-- no bet --',
        'fw.legend':i?'§7Color = premio:':'§7Colour = prize:'}));
    const ast=parse('const en='+JSON.stringify(dict[0])+', es='+JSON.stringify(dict[1])+'; export const L={en,es};');
    for(const start of [94,560])
        [...ok[0],'空位','重建','说明','甲行','乙行','§7颜色 = 收益','§7图例'].forEach((s,i)=>history.set(key(start+i),s));
    history.set(key(559),'返回');
    const lost=(nums,older=false,adjust=null)=>{
        const h=new Map(history);
        if(older){
            h.set(key(560),wrong[0]);h.set(key(561),wrong[1]);
            h.set(key(562),wrong[2]);h.set(key(563),spin);h.set(key(564),daily);
        }
        for(const n of nums)h.delete(key(n));
        if(adjust)adjust(h);
        return bank(ast,controls,h);
    };
    check('#480 complete history',!lost([]));
    for(const missing of [[94],[95],[94,95,96],[560,562],[561,562],[560,561,562]]) {
        const side=+(missing[0]>=560),start=side?560:94,tag='#480 missing '+missing.join(',')+' ';
        const result=lost(missing), retained=new Map(result?.fields);
        check(tag+'match both controls',[0,1].every(i=>retained.get(key(start+i))===src[side][i]));
        check(tag+'require all paired entries',result?.evidence.length===10&&
            !lost(missing,false,h=>h.set(key(567),'changed')));
        check(tag+'preserve a different translation',!lost(missing,false,h=>h.set(key(102),'§7Value = other')));
        if(!side){
            const old=lost(missing,true), saved=new Map(old?.fields);
            check(tag+'older layout',[0,1].every(i=>saved.get(key(start+i))===src[side][i])&&
                ![560,561,562,563,564].some(n=>saved.has(key(n))));
            check(tag+'older requires complete rule',!lost(missing,true,h=>h.set(key(564),'different')));
        }
    }

    const help=NS.btaReturnedHelp;
    const match=(field,lang,n,source)=>({field,lang,key:key(n),source,literal:source});
    const empty=(lang,n)=>({source:lang==='es'?'-- sin apuesta --':'-- no bet --',key:key(n)});
    for(const [pay,zero,rebuild]of [[562,563,564],[563,564,562]]){
        const a=[match('paytable','es',pay,src[1][2]),match('casino.rebuild','es',rebuild,buttons[1][1]),
            match('casino.rebuild','en',98,buttons[0][1])];
        const h=new Map(history);
        h.set(key(562),buttons[1][1]);
        const run=(actions=a,zeroKey=zero)=>help(actions,[empty('en',97),empty('es',zeroKey)],k=>h.get(k));
        const got=run(),tag='#480 returned '+pay+' ';
        check(tag+'payout caption',got.get(key(pay))===src[1][2]);
        check(tag+'zero control',got.get(key(zero))===(pay===563?'-- sin apuesta --':undefined));
        check(tag+'wrong amount',!run(a,zero+1).size);
        check(tag+'other owner',!run(a.slice(0,-1)).size);
        check(tag+'translated literal',!run([{...a[0],literal:'Manual'},...a.slice(1)]).size);
        h.set(key(563),'Different');
        check(tag+'manual edit',!run().size);
    }
    const alias=new Map([['item.sando:glock','物品甲'],[key(93),'物品甲'],[key(94),'个人成绩'],
        [key(96),'Rules'],[key(102),'§7图例 = 甲'],[key(562),wrong[2]],[key(563),spin],[key(564),daily]]);
    const roles=[93,96,94].map((n,i)=>match(names[i],'en',n,src[0][i]));
    const returned=(word='成绩',actions=roles)=>help(actions,[],k=>alias.get(k),word);
    check('#480 displaced item',returned().get(key(93))===src[0][0]);
    check('#480 second displaced caption',returned().get(key(94))===src[0][2]);
    check('#480 other word',!returned('记录').has(key(94)));
    check('#480 require rules',!returned('成绩',[roles[0],roles[2]]).size);
    for(const [k,v] of [[key(94),'手改表格'],[key(96),'Another'],[key(563),daily],[key(102),'Other'],
        ['item.sando:glock','物品乙']]){
        const original=alias.get(k);
        alias.set(k,v);
        check('#480 leave unsupported caption '+k,!returned().has(key(94)));
        alias.set(k,original);
    }
    const paths=NS.btaMenuAliases, items=['thompson','glock'].map(s=>'item.sando:'+s);
    const table=new Map(items.map((k,i)=>[k,'别名'+i])),author=new Set(items);
    const itemSource='const STR={en:{"w.thompson":"Thompson","w.glock":"Glock"},'+
        'es:{"w.thompson":"Thompson","w.glock":"Glock"}};';
    check('#480 menu aliases',paths(parse(itemSource),table,author)?.get('Glock')===items[1]);
    check('#480 changed alias',!paths(parse(itemSource.replace('Glock','Custom')),table,author));
    check('#480 require two item owners',!paths(parse(itemSource),table,new Set([items[0]])));
    check('#480 absent item',!paths(parse(itemSource),new Map(),author));
    const colors=dict.map((d,i)=>({...d,'col.green':i?'Verde':'Green','col.purple':i?'Morado':'Purple'}));
    const colored='const en='+JSON.stringify(colors[0])+', es='+JSON.stringify(colors[1])+'; export const L={en,es};';
    const prior=new Map(history);
    [wrong[0],wrong[1],wrong[2],spin,daily].forEach((v,i)=>prior.set(key(560+i),v));
    for(const n of [104,570])prior.set(key(n),'甲色');
    for(const n of [105,571])prior.set(key(n),'乙色');
    const oldResult=(s=colored)=>bank(parse(s),controls,prior);
    check('#480 language pair and older rule',oldResult()?.displaced.get(key(571))==='Reglas');
    check('#480 missing aliases only',oldResult()?.aliases&&!oldResult().fields.length);
    check('#480 other dictionary',!oldResult(colored.replace('Morado','Other'))?.displaced.size);
    prior.set(key(92),'new');
    check('#480 alias slot already taken',!oldResult()?.aliases);
    prior.set(key(571),'手改');
    check('#480 manual rule',!oldResult()?.displaced.size);
};
