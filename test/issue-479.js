'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const key=n=>'script.lang.str_'+n;
const mark='## ==== addon-i18n ====\n';
const manifest=(type,n,v=0)=>JSON.stringify({format_version:2,
    header:{name:'Rounds',description:type,version:[2,7,v],uuid:'96efa588-a992-4c9d-aec1-413167e9366'+n},
    modules:[{type}]});
const fields=['repeat','race','hint','in_progress','watching'];
const en=['REPEAT BETS ({0})','START RACE!','Choose all your bets on one screen and play.',
    '§eA round is running...','§eGood luck! Watch the game...'];
const es=['REPETIR APUESTAS ({0})','¡INICIAR CARRERA!','Elige todas tus apuestas en una sola pantalla y juega.',
    '§eHay una ronda en curso...','§e¡Suerte! Mira el juego...'];
const rule=['Buy up to 3 cards ({0} each). Balls are drawn automatically.',
    'First line (row, column or diagonal) wins.','Limit {1}.'];
const short='Compra cartones, las bolas salen solas, la primera línea gana.', bonus='Fewer balls = bigger prize.';
const saved=['可购三张卡，每张 {0}。','率先连线获胜。','最多 {1} 个球。'];
const clue='购卡后抽号，号码自动公布，最早连线可获胜。', extra='球越少奖励越丰厚。';
const wrong=[saved[0],saved[1],'在这里完成选择。',clue.slice(0,-1)+'，'+extra,clue];
const good=['再投（{0}）','开始比赛','在这里完成选择。','§e进行中','§e观看'];
const english=values=>Object.fromEntries(fields.map((v,i)=>['quick.'+v,values[i]]));
const table=(labels=es)=>'const en='+JSON.stringify({...english(en),'test.bonus':bonus,
    'test.rules':rule.join('\n')})+', es='+JSON.stringify({...english(labels),'test.short':short})+'; export const L={en,es};';
const map=(left,right,help,tail,other)=>new Map([
    ...[112,115,116,117,118].map((n,i)=>[key(n),left[i]]),[key(147),other],[key(148),help.join('\\n')],
    ...right.map((s,i)=>[key(577+i),s]),[key(584),tail]]);
const lines=m=>mark+[...m].map(([k,v])=>k+'='+v+'\n').join('');
const core='export function getLang(p) { return p.lang; }';
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  return f;
}`;
const imports=`import { t, fmt, ICON, bar, valid } from '../core.js';
import { menu } from '../ui.js';
import { ModalFormData } from '@minecraft/server-ui';
`;
const shared=imports+`
const waitText = (p) => t(p, 'quick.watching');
async function sharedLoop(p, ent, game, s, historyText, prev) {
    let last = t(p, 'quick.hint');
    const body = ['Balance', s.phase !== 'open' ? t(p, 'quick.in_progress') : '', historyText(p, s), '', last].join('\\n');
    const btn = [[t(p, 'quick.repeat', fmt(prev.total)), ICON.spin]];
    bar(p, waitText(p));
    return menu(p, t(p, 'game.' + game), body, btn);
}
export async function playHorses(p, ent) {
    const pp = p;
    const f = new ModalFormData().title(t(pp, 'game.horse_race'));
    f.submitButton(t(pp, 'quick.race'));
    return f;
}`;
const cards=imports+`export async function playBaccarat(p, ent) {
    const total=25;
    return menu(p, 'Cards', '', [[t(p, 'quick.repeat', fmt(total)), ICON.cards]]);
}`;
const dice=imports+`export async function playLuckyDice(p, ent) {
    const prev=[1,2], AMOUNTS=[0,10,50];
    return menu(p, 'Dice', '', [[t(p, 'quick.repeat', fmt(prev.reduce((a, i) => a + AMOUNTS[i], 0))), ICON.spin]]);
}`;
const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
async function convert(NS,MemFS,options={}) {
    const input=map(good,options.labels||wrong,saved,clue,extra);
    for(const n of options.omit||[]) input.delete(key(n));
    const fs=new MemFS([
        ['BP/manifest.json',manifest('data',1,options.v)],['RP/manifest.json',manifest('resources',2)],
        [bp+'lang.js',options.table||table()],[bp+'ui.js',options.ui||ui],[bp+'core.js',options.core||core],
        [bp+'games/shared.js',options.shared||shared],[bp+'games/cards.js',cards],[bp+'games/dice.js',dice],
        [rp+'en_US.lang',options.en||lines(map(en,es,rule,short,bonus))],
        [rp+'zh_CN.lang',options.zh||lines(input)],...options.more||[]
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],fillMissing:true,injectRuntime:true,...options.flags});
    const script=k=>fs.files.get(bp+k+'.js'), text=lang=>fs.files.get(rp+lang+'.lang');
    for (const f of ['games/shared','games/cards','games/dice','ui','lang','core']) parse(script(f));
    return {script,en:text('en_US'),zh:text('zh_CN'),chinese:NS.parseLang(text('zh_CN'))};
}
function harness(r) {
    const box=vm.createContext({
        t:(p,id,n)=>(box.L[p.lang][id]||id).replace('{0}',()=>n),fmt:n=>'$'+n.toLocaleString('en-US'),
        ICON:{spin:7,cards:9},valid:p=>p.valid,
        bar:(p,v)=>{p.bar=v;},
        ModalFormData:class {
            title(){return this;}
            submitButton(v){this.submit=v;return this;}
        },
        menu:(p,title,body,buttons,transform)=>({buttons,body:transform?transform(box.mapText(body)):body})
    });
    for(const [k,expose] of [['lang','L'],['core','getLang'],['games/shared','sharedLoop,playHorses,mapText:__i18n.M'],
        ['games/cards','playBaccarat'],['games/dice','playLuckyDice']]) {
        const s=r.script(k);
        const body=parse(s).body.map(n=>n.type==='ImportDeclaration'?
            n.specifiers.filter(x=>x.imported?.name==='getLang').map(x=>'const '+x.local.name+'=getLang;').join('\n'):
            s.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+expose+'});\n}',box,{timeout:1000});
    }
    return box;
}
function draw(x,table) {
    if(typeof x==='string')return x;
    if(x?.text!=null)return x.text;
    if(x?.translate) {
        const values=Array.isArray(x.with)?x.with:x.with?.rawtext || [];
        return (table.get(x.translate)||'?'+x.translate).replace(/%(\d+)\$s/g,(_,i)=>draw(values[i-1],table));
    }
    return x?.rawtext?.map(v=>draw(v,table)).join('');
}
async function display(r,box,p,amount) {
    const shared=await box.sharedLoop(p,null,'wheel',{phase:'running'},()=>'History',{total:amount});
    const race=await box.playHorses(p), cards=await box.playBaccarat(p), dice=await box.playLuckyDice(p);
    return {buttons:[shared,cards,dice].map(f=>f.buttons[0]),submit:race.submit,bar:p.bar,body:shared.body};
}
module.exports=async (NS,MemFS,check)=>{
    const original=await convert(NS,MemFS);
    const reloaded=await convert(NS,MemFS,{zh:original.zh,en:original.en});
    const manual=['再来一次 {0}','我来起跑','我来选','§e进行时','§e请看这里'];
    const edited=await convert(NS,MemFS,{labels:manual});
    const missing=await convert(NS,MemFS,{omit:[577,578]});
    for(const [title,r,expected] of [['first',original,es],['second',reloaded,es],['manual',edited,manual],['missing',missing,es]]) {
        const api=harness(r);
        for(const lang of ['en','es']) for(const locale of ['zh_CN','zh-CN',null,'en_US','throws']) {
            const p={lang,valid:true};
            if(locale==='throws') Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('not available');}});
            else if(locale) p.clientSystemInfo={locale};
            const raw=await display(r,api,p,1234);
            const local=locale!=='en_US', table=local?r.chinese:NS.parseLang(r.en);
            const want=local?(lang==='es'?expected:good):(lang==='es'?es:en);
            const tag='#479 '+title+' '+lang+' '+locale;
            check(tag+' amounts',raw.buttons.every(([v],i)=>
                draw(v,table)===want[0].replace('{0}',['$1,234','$25','$60'][i])));
            check(tag+' icons',raw.buttons.map(([v,icon])=>icon).join(',')==='7,9,7');
            check(tag+' submit',draw(raw.submit,table)===want[1]);
            const alert=typeof raw.bar==='string'?api.mapText(raw.bar):raw.bar;
            check(tag+' alert',draw(alert,table)===(r===missing && lang==='es' && local?es:want)[4]);
        }
    }
    check('#479 bingo rule not overwritten',original.chinese.get(key(148))===saved.join('\\n') &&
        original.chinese.get(key(577))===saved[0].replace('{0}','%1$s') &&
        original.chinese.get(key(578))===saved[1] && original.chinese.get(key(581))===clue);
    const tagged=r=>['shared','cards','dice'].filter(f=>r.script('games/'+f).includes('__lfmcQuick')).length;
    check('#479 includes both kinds of menu amount',tagged(original)===3);
    check('#479 manual untouched',tagged(edited)===0);
    for (const [name,opts] of [
        ['no runtime',{flags:{injectRuntime:false}}],['split',{flags:{splitNewlines:true}}],
        ['fields',{flags:{scriptLangFields:'label'}}],['unmarked',{zh:original.zh.replace(mark,'')}],
        ['different core',{core:'export const other=1;'}],['different menu',{ui:ui.replace('titleText, body','titleText, header')}]
    ]) check('#479 '+name,tagged(await convert(NS,MemFS,opts))===0);
    const {btaQuickPrompts:plans,patchBtaQuickPrompts:patch,patchBtaQuickHud:hud}=NS;
    check('#479 quick controls are available',!!(plans && patch && hud));
    if (!plans || !patch || !hud) return;
    const read=k=>original.chinese.get(k)?.replace(/\\n/g,'\n').replace('%1$s','{0}').replace('%2$s','{1}');
    const dict=original.script('lang'), all=()=>true;
    const actions=plans(dict,read,all);
    check('#479 separate bingo evidence',Object.keys(actions).sort().join(',')==='in_progress,race,repeat,watching');
    check('#479 helper rejects missing owner',!plans(dict,read,()=>false));
    check('#479 helper rejects different language map',!plans(dict.replace('{en,es}','{en}'),read,all));
    check('#479 helper rejects unrelated dictionary',!plans('const en={};',read,all)&&!plans(dict+'(',read,all));
    for(const [name,n] of [['repeat',577],['race',578],['in_progress',580],['watching',581]]) {
        const one=plans(dict,read,({key:k})=>k!==key(n));
        check('#479 '+name+' reject unowned',!one[name]&&Object.keys(one).length===3);
        const hand=plans(dict,k=>k===key(n)?'自选':read(k),all);
        check('#479 '+name+' manual is local',!hand[name]&&Object.keys(hand).length===3);
        const alias=dict.replace('.reg([[','.reg([["Other","'+key(n)+'"],[');
        check('#479 '+name+' reject second owner',!plans(alias,read,all)?.[name]);
    }
    const missingRule=plans(dict,k=>k===key(148)?undefined:read(k),all);
    check('#479 repeat and race need the full rule',!missingRule.repeat&&!missingRule.race&&missingRule.watching);
    check('#479 unrelated short rule',!plans(dict,k=>k===key(584)?'Other':read(k),all)?.watching);
    check('#479 long rule needs bonus',!plans(dict,k=>k===key(147)?undefined:read(k),all)?.in_progress);
    const baked=dict.replace(JSON.stringify(english(es)).slice(1,-1),JSON.stringify(english(wrong)).slice(1,-1));
    const savedActions=plans(baked,read,all);
    check('#479 previously converted prompt keeps its own source',
        savedActions.repeat[0]===wrong[0] && savedActions.watching[0]===wrong[4] && savedActions.race[1]===es[1]);
    const file='games/shared.js', apply=s=>patch(s,file,actions);
    for(const [name,s] of [
        ['foreign import',shared.replace('../core.js','./else.js')],
        ['wrong parameter',shared.replace('sharedLoop(p,','sharedLoop(other,')],
        ['shadow',shared.replace('let last =','const t=()=>""; let last =')],
        ['reserved name',shared+'\nconst __lfmcQuick=0;'],
        ['bad syntax',shared+'(']
    ]) check('#479 '+name,apply(s)===s);
    check('#479 another game',patch(shared,'other.js',actions)===shared);
    check('#479 idempotent',apply(original.script('games/shared'))===original.script('games/shared'));
    const offsite=shared.replace('bar(p, waitText(p))','bar(p, "Alert")');
    check('#479 only the queued watch site',!apply(offsite).includes('__lfmcQuickWatch'));
    const custom=shared.replace('ICON.spin','ICON.other');
    check('#479 do not touch another button',!apply(custom).includes('__lfmcQuickRepeat'));
    const body=shared.replace('body, btn);','body, btn, value => __lfmcMapBalance(value));')+
        '\nfunction __lfmcMapBalance(value) { return value; }';
    const hint=[es[2],es[2],key(581),key(579)], both={...actions,hint};
    const built=patch(body,file,both);
    const sandbox=vm.createContext({__lfmcQuickLang:p=>p.lang});
    const code=parse(built).body.filter(n=>n.type!=='ImportDeclaration').map(n=>built.slice(n.declaration?.start??n.start,n.end)).join('\n');
    vm.runInContext(code,sandbox,{timeout:1000});
    for (const [lang,locale,active] of [['es','zh_CN',true],['en','zh_CN',false],['es','en_US',false]]) {
        const p={lang,clientSystemInfo:{locale}}, line={translate:key(580)}, tail={translate:key(581)};
        const source=['Wallet',es[3],es[3],'',es[2]].join('\n');
        const raw={rawtext:[{text:'Wallet\n'},line,{text:'\n'},line,{text:'\n\n'},tail]};
        const out=sandbox.__lfmcQuickBody(p,source,es[2],raw).rawtext;
        check('#479 only status, not history '+lang+locale,out[3]===line &&
            (active?out[1].text===es[3]&&out[5].translate===key(579):out[1]===line&&out[5]===tail));
    }
    const otherHud='globalThis.__btaBar = (p, text) => { display(text); };';
    check('#479 preserve unverified HUD',hud(otherHud)===otherHud);
    // The history mapper can merge the empty separator before the hint.
    const previous={translate:key(581)}, caption={translate:key(581)};
    const folded={rawtext:[{text:'Balance\n\n'},previous,{text:'\n'},caption]};
    const payload=['Balance','','History','',es[2]].join('\n');
    const client={lang:'es',clientSystemInfo:{locale:'zh_CN'}};
    const restored=sandbox.__lfmcQuickBody(client,payload,es[2],folded);
    check('#479 merged separator preserves history and routes only the final hint',
        restored.rawtext[1]===previous&&restored.rawtext[3].translate===key(579));
    check('#479 no hint on a settled ticket',
        sandbox.__lfmcQuickBody(client,payload,'Result',folded)===folded);
    const useAmounts=allowed=>plans(dict,k=>k===key(577)?manual[0]:read(k),all,()=>{},allowed);
    const routes=useAmounts(all).amount;
    check('#479 legacy repeat has both owners',routes.en.key===key(112)&&routes.es.key===key(577));
    check('#479 legacy amount owned on each side',!useAmounts(k=>k!==key(577)).amount.es);
    check('#479 amount remains plain without permission',!useAmounts(()=>false).amount);
    check('#479 ambiguous old amount keeps its existing route',
        !plans(dict,read,all,()=>{},all).amount);
    for (const value of [es[0],'{0} {0}','{0} %1$s','{1}','{0}\nLine']) {
        const plan=plans(dict,k=>k===key(577)?value:read(k),all,()=>{},all);
        check('#479 preserve unsupported legacy caption '+value,!plan.amount.es);
    }
    const loss='§cYou lost {0}.';
    const losing=dict.replace('"quick.repeat":'+JSON.stringify(en[0]),s=>s+',"you_lose":'+JSON.stringify(loss));
    const lost=k=>k===key(577)?loss:read(k);
    const prior=n=>({112:en[0],562:'A=B=C\nD',563:'A=B=C',564:'D'})[n];
    check('#479 generated loss cannot label a repeated wager',
        plans(losing,lost,all,prior).repeat?.[1]===es[0]);
    check('#479 require corroborating history',!plans(losing,lost,all).repeat);
    check('#479 require original loss',!plans(dict,lost,all,prior).repeat);
    const aliasRules=['Compra hasta 3 cartones ({0} cada uno). Las bolas salen solas.',
        'La primera línea (fila, columna o diagonal) gana.','Máximo {1}.'];
    const split=dict.replace('.reg([[','.reg([['+JSON.stringify(aliasRules.join('\n'))+',"'+key(71)+'"],['+
        JSON.stringify(aliasRules[0])+',"'+key(72)+'"],[');
    const winnings='率先连线获胜，最多 {1} 个球。';
    const evidence=k=>new Map([[key(71),saved.join('\n')],[key(72),saved[0]],[key(573),saved[1]],
        [key(574),saved[2]],[key(578),winnings]]).get(k) ?? (k===key(148)?undefined:read(k));
    const secondary=plans(split,evidence,all);
    check('#479 duplicate rule witnesses',secondary.repeat?.[1]===es[0]&&secondary.race?.[1]===es[1]);
    check('#479 require the standalone offer',!plans(split,k=>k===key(72)?'Other':evidence(k),all).repeat);
    check('#479 require both parts of the prize',!plans(split,k=>k===key(574)?'Other':evidence(k),all).race);
    const displaySource=`const external=new Map();
const now=()=>tick;
globalThis.__btaBar = (p, text) => {
  if (p.disabled) {
    p.onScreenDisplay.setActionBar(__i18n.M(text));
    return;
  }
  external.set(p.id, { text, until: now() + 40 });
  renderBar(p);
};
function barText(p) {
  const lines = [];
  if (p.head) lines.push(p.head);
  const ex = external.get(p.id);
  if (ex && ex.until > now() && ex.text.trim()) lines.push(ex.text);
  return lines.join("\\n");
}
function renderBar(p) {
  p.onScreenDisplay.setActionBar(__i18n.M(barText(p)));
}`;
    const adapted=hud(displaySource);
    check('#479 legacy HUD can carry translated watch lines',adapted.includes('__lfmcQuickBar'));
    check('#479 legacy HUD idempotent',hud(adapted)===adapted);
    for (const token of ['barText(p) {','lines.push(ex.text);','now() + 40','renderBar(p);']) {
        const other=displaySource.replace(token,'/* changed */');
        check('#479 HUD contract '+token,hud(other)===other);
    }
    const screen=vm.createContext({tick:10,__i18n:{M:s=>'['+s+']'}});
    vm.runInContext(adapted,screen,{timeout:1000});
    const queued=screen.__btaBar[Symbol.for('lfmc.bta.quick.watching')];
    const watch={rawtext:[{text:es[4]}]};
    const player=id=>{
        const p={id,head:'Timer',onScreenDisplay:{setActionBar:v=>{p.written=v;}}};
        return p;
    };
    const a=player('A'),b=player('B');
    queued(a,'Watch',watch);
    check('#479 original queue is readable',screen.barText(a)==='Timer\nWatch');
    check('#479 draw localized tail only',draw(a.written)==='[Timer]\n'+es[4]);
    screen.__btaBar(b,'Other');
    check('#479 per-player HUD',b.written==='[Timer\nOther]');
    screen.tick=49;
    a.head='';
    screen.renderBar(a);
    check('#479 retained during normal lifetime',a.written===watch);
    screen.tick=50;
    screen.renderBar(a);
    check('#479 original 40 tick expiry',a.written==='[]');
    a.disabled=true;
    queued(a,'Watch',watch);
    check('#479 disabled HUD still receives the immediate line',a.written===watch);
    a.disabled=false;
    queued(a,'Watch',watch);
    screen.__btaBar(a,'New');
    check('#479 plain replacement clears previous watch line',a.written==='[New]');
};
