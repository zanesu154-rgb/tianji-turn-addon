'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n', key=n=>'script.lang.str_'+n;
const header=(type,n,v)=>JSON.stringify({format_version:2,header:{name:type,description:type,
    version:[2,7,v],uuid:'d52b574a-ab82-4ebb-b83a-40232a2243d'+n},modules:[{type}]});
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return p.balance; }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;

// Two distinct author dictionaries and a prior bilingual export.
// The sample phrases below are synthetic.
const table=[
    ['music_off','Casino music: OFF','Música del casino: APAGADA','已打包 §e$50 礼券§r。'],
    ['music_on','Casino music: ON','Música del casino: ENCENDIDA','乐园声效：关'],
    ['game.slot_classic','Classic Slots','Tragamonedas Clásica','乐园声效：开'],
    ['st.by_game','§6Games:','§6Juegos:','§6比赛种类：'],
    ['top.title','Top winners','Mejores ganadores','§6比赛种类：'],
    ['top.body','§6Biggest wins in this world:','§6Los premios más grandes de este mundo:','荣誉榜'],
    ['top.empty','§7No big wins yet.','§7Aún no hay grandes premios.','§6最大得分：'],
    ['guide.title','Casino Guide','Guía del Casino','这是乐园中心。'],
    ['guide.body','Your casino menu.','Tu menú del casino.','比赛规则'],
    ['guide.games','Games and rules','Juegos y reglas','票券说明'],
    ['guide.economy','How money works','Cómo funciona el dinero','关闭声效'],
    ['guide.music_off','Turn music OFF','Apagar música','开启声效'],
    ['guide.music_on','Turn music ON','Encender música','语言 / Idioma'],
    ['guide.lang','Language / Idioma','Idioma / Language','请先选一场比赛。'],
    ['guide.games_body','Pick a game to read its rules.','Elige un juego para leer sus reglas.','§6礼券§r可打包 §e$50§r。\\n还有 $100。'],
    ['packed_50','Packed §e$50§r.','Paquete de §e$50§r.','已收到 §e$50§r。']
];
const id=(i,j)=>i===13&&j?'script.i18n.str_312':key(2101+100*j+i);
const words=[['Language','语言'],['Idioma','语言'],['Casino','乐园']];
const items=[
    ['sando.ui.btn.close','Close','关闭'],
    ['item.sando.casino_guide.name','Casino Guide','乐园手册'],
    ['entity.sando:slot_classic.name','Classic Slot Machine','复古机'],
    ['item.spawn_egg.entity.sando:slot_classic.name','Classic Slot Machine','复古机']
];
const pairs=[],source=new Map(),translation=new Map();
for (const j of [0,1]) for (const [i,r] of table.entries()) {
    const name=id(i,j);
    pairs.push([r[j+1],name]);
    source.set(name,r[j+1]);
    translation.set(name,r[3]);
}
words.forEach(([s,v],i)=>{
    source.set('script.i18n.str_'+(i+101),s);
    translation.set('script.i18n.str_'+(i+101),v);
});
const lines=(i,rows)=>items.map(r=>r[0]+'='+r[i]+'\n').join('')+mark+
    [...rows].map(([k,v])=>k+'='+v+'\n').join('');
const runtime='// ---- i18n runtime (auto-generated) ----\nconst bridge = {reg(){},T(s){return {text:s};}};\n// ---- end i18n runtime ----\n';
const lang=(j,baked)=>Object.fromEntries(table.map(r=>[r[0],r[baked?3:j+1]]));
const dict=(baked,reg=pairs)=>(baked ? runtime+'bridge.reg('+JSON.stringify(reg)+');\n':'')+'const en='+
    JSON.stringify(lang(0,baked))+',es='+JSON.stringify(lang(1,baked))+'; export const L={en,es};';

const core=`import { world } from '@minecraft/server';
export const PREFIX = '§6[§eLuckyCraft§6]§r ';
export function getLang(p) { return p.lang; }
export function t(p, key, ...args) { return (p.table[key] || key).replace('{0}', args[0]); }
function valid(p) { return !!p.ok; }
export function msg(p, key, ...args) { try { if (valid(p)) p.sendMessage(PREFIX + t(p, key, ...args)); } catch { } }`;
const bakedCore=runtime+core.replace('PREFIX + t(p, key, ...args)',
    '{ rawtext: [{ text: PREFIX }, bridge.T(t(p, key, ...args))] }');

const actor=String.raw`import { t, getLang, msg, info } from './core.js';
import { menu, balanceLine } from './ui.js';
import { ActionFormData } from '@minecraft/server-ui';
import { showTop } from './stats.js';
import { startMusic, stopMusic } from './life.js';
function exchangeMenu(p, v) {
    if (v && takeCash(p, v)) { giveValue(p, CHIPS, v); }
    if (v && takeChips(p, v)) { giveValue(p, CASH, v); }
}
function bankMenu(p, v) {
    setNum(p, 'sando:bank', now - v); giveValue(p, CHIPS, v);
    setNum(p, 'sando:bank', getNum(p, 'sando:bank') + v);
}
function vaultMenu(p, v) {
    setNum(p, 'sando:vault', now - v); giveValue(p, CHIPS, v);
    setNum(p, 'sando:vault', getNum(p, 'sando:vault') + v);
}
function pressMenu(p) { packCash(p); }
function packHeld(p) { if (it.amount < 50) { msg(p, 'need_50'); return; } }
function askAmount(p, v) { f.textField(Math.floor(Math.min(v, max) / step) * step); }
function npcInteract(p) { if (c === 0) return exchangeMenu(p, 'cashier'); }
async function gamesInfo(p) {
    const r = await new ActionFormData().title(t(p, 'guide.games')).body(t(p, 'guide.games_body')).show(p);
    if (r.selection >= GAMES.length) return;
}
async function chooseLanguage(p) {
    const r = await new ActionFormData().title({"rawtext":[{"translate":"script.i18n.str_312"}]}).show(p);
    p.setDynamicProperty('sando:lang', r.selection === 0 ? 'es' : 'en');
}
export async function guideMenu(p) {
    const music = p.getDynamicProperty('sando:music') !== false;
    const c = await menu(p, t(p, 'guide.title'), t(p, 'guide.body') + '\n\n' + balanceLine(p), [
        [t(p, 'guide.games'), 1], [t(p, 'stats'), 2], [t(p, 'top.title'), 3], [t(p, 'guide.economy'), 4],
        [t(p, music ? 'guide.music_off' : 'guide.music_on'), ICON.music], [t(p, 'guide.lang'), 6]
    ]);
    if (c === 0) await gamesInfo(p);
    if (c === 2) await showTop(p);
    if (c === 3) await info(p, t(p, 'guide.economy'), t(p, 'guide.economy_body'));
    if (c === 4) { p.setDynamicProperty('sando:music', !music); if (music) stopMusic(p); else startMusic(p); msg(p, music ? 'music_off' : 'music_on'); }
    if (c === 5) await chooseLanguage(p);
}
export function unrelated(p) { return t(p, 'guide.games'); }`;
const stats=[
    "import { ActionFormData } from '@minecraft/server-ui';",
    "import { t, fmt, show } from './core.js';",
    "export function record(p, game, bet, ret) { g.top.push({ n: p.name, v: ret - bet, g: game }); }",
    "export async function showTop(p) {",
    "  const g = gload();",
    "  const lines = [t(p, 'top.body')];",
    "  (g.top ?? []).forEach((e, i) => lines.push(`§e${i + 1}. §f${e.n} §a+${fmt(e.v)} §7(${t(p, 'game.' + e.g)})`));",
    "  if (!(g.top ?? []).length) lines.push(t(p, 'top.empty'));",
    "  await show(p, new ActionFormData().title(t(p, 'top.title')).body(lines.join('\\n')).button(t(p, 'back'), ICON.exit));",
    "}"
].join('\n');

async function convert(NS,MemFS,input={},opts={}) {
    const fs=new MemFS([
        ['BP/manifest.json',input.manifest||header('data',1,input.version||0)],['RP/manifest.json',header('resources',2,0)],
        ['BP/scripts/bta/i18n.js','export const data='+JSON.stringify([...words.map(row=>row[0]),table[13][2]])+';'],
        ['BP/scripts/other.js','export class Log { sendMessage(v) { this.text = v; } }'],
        [bp+'ui.js',ui],[bp+'core.js',input.core||(input.baked?bakedCore:core)],
        [bp+'lang.js',input.lang||dict(input.baked)],[bp+'npcs.js',input.actor||actor],
        ...(input.noStats?[]:[[bp+'stats.js',input.stats??stats]]),
        [rp+'en_US.lang',input.en||lines(1,source)],...(input.noChinese?[]:[[rp+'zh_CN.lang',input.zh||lines(2,translation)]]),
        ...(input.extra||[])
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const read=k=>fs.files.get(k);
    const scripts=['core','lang','npcs','ui','stats'].map(k=>read(bp+k+'.js'));
    for (const s of input.noStats?scripts.slice(0,4):scripts) acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
    return {scripts,en:read(rp+'en_US.lang'),zh:read(rp+'zh_CN.lang')};
}
function render(v,book) {
    if (typeof v==='string') return v;
    if (v?.text!=null) return v.text;
    if (v?.translate) return book.get(v.translate)??'?'+v.translate;
    return v?.rawtext?.map(q=>render(q,book)).join('');
}
function mount(result) {
    const messages=[],events=[],forms=[];
    class Player {
        getDynamicProperty(k){return this[k];}
        setDynamicProperty(k,v){this[k]=v;events.push([k,v]);}
        sendMessage(v){messages.push(v);}
    }
    const box=vm.createContext({
        __i18n_ChatPlayer:Player,ICON:{music:5,exit:7},GAMES:['one'],
        stopMusic:()=>events.push('off'),startMusic:()=>events.push('on'),
        show:(p,f)=>f.show(p),fmt:n=>'$'+n,gload:()=>box.journal,
        info:(p,title,body)=>forms.push({heading:title,content:body}),
        ActionFormData:class {
            constructor(){this.buttons=[];}
            title(v){this.heading=v;return this;}
            body(v){this.content=v;return this;}
            button(v,i){this.buttons.push([v,i]);return this;}
            show(p){forms.push(this);return p.sel.shift();}
        }
    });
    const symbols=['getLang,t,msg','L','guideMenu,unrelated','menu,balanceLine','showTop'];
    result.scripts.forEach((s,i)=>{
        const ast=acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
        const body=ast.body.map(n=>n.type==='ImportDeclaration'?'':s.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+symbols[i]+'});\n}',box,{timeout:1000});
    });
    box.__lfmcGuideLang=box.getLang;
    const p=new Player();
    p.balance='§a$125';p.ok=true;
    const run=async(...sel)=>{
        p.sel=sel;
        messages.length=events.length=forms.length=0;
        await box.guideMenu(p);
        return forms;
    };
    return {box,p,messages,events,run};
}

const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const prefix='§6[§eLuckyCraft§6]§r ';
module.exports=async(NS,MemFS,check)=>{
    const base=await convert(NS,MemFS);
    const baked=await convert(NS,MemFS,{baked:true});
    const replay=await convert(NS,MemFS,base);
    for (const [type,result] of [['new',base],['baked',baked],['again',replay]]) {
        const {box,p,events,messages,run}=mount(result);
        for (const [i,lang] of ['en','es'].entries()) for (const locale of ['zh_CN',undefined,'en_US']) {
            const zh=locale!=='en_US', local=zh||type==='baked';
            p.lang=lang;p.clientSystemInfo={locale};p.table=box.L[lang];
            const name='#491 '+type+' '+lang+' '+(locale||'no locale')+' ';
            const book=NS.parseLang(zh?result.zh:result.en), show=v=>render(v,book);
            const want=(row,s)=>local?s:table[row][i+1];
            p['sando:music']=undefined;
            for (const enable of [false,true]) {
                const g=(await run(4))[0];
                const tag=name+(enable?'start':'stop');
                const buttons=g.buttons.map(([v])=>show(v));
                check(tag+' controls',equal(buttons,[want(9,'比赛规则'),'stats',want(4,'荣誉榜'),want(10,'票券说明'),
                    enable?want(12,'开启声效'):want(11,'关闭声效'),want(13,'语言 / Idioma')]));
                check(tag+' feedback',equal(messages.map(show),[prefix+(enable?want(1,'乐园声效：开'):want(0,'乐园声效：关'))]));
                check(tag+' action',equal(events,[['sando:music',enable],enable?'on':'off'])&&
                    equal(g.buttons.map(([,n])=>n),[1,2,3,4,5,6]));
                if (!enable) check(name+' guide',show(g.heading)===want(7,'乐园手册')&&
                    show(g.content)===want(8,'这是乐园中心。')+'\n\n§a$125');
            }
            const games=(await run(0,{selection:1}))[1];
            check(name+' games',show(games.heading)===want(9,'比赛规则')&&show(games.content)===want(14,'请先选一场比赛。'));
            const cash=(await run(3))[1];
            check(name+' money',show(cash.heading)===want(10,'票券说明')&&cash.content==='guide.economy_body');
            box.journal={top:[]};
            const top=(await run(2))[1];
            const header=want(5,'§6最大得分：');
            check(name+' empty',show(top.heading)===want(4,'荣誉榜')&&show(top.content)===header+'\n'+table[6][i+1]);
            box.journal={top:[{n:'Casino Guide',v:9,g:'new'},{n:'§6Games:',v:7,g:'next'}]};
            const board=(await run(2))[1];
            check(name+' names/scores',show(board.heading)===want(4,'荣誉榜')&&show(board.content)===
                header+'\n§e1. §fCasino Guide §a+$9 §7(game.new)\n§e2. §f§6Games: §a+$7 §7(game.next)');
            const choose=(await run(5,{selection:i}))[1];
            check(name+' language',show(choose.heading)===(zh?'语言 / Idioma':table[13][2])&&
                equal(events,[['sando:lang',i?'en':'es']]));
            check(name+' unrelated',box.unrelated(p)===table[9][type==='baked'?3:i+1]);
        }
    }

    const has=r=>r.scripts.some(s=>s.includes('__lfmcCash')||s.includes('__lfmcGuide'));
    for (const [label,input,options] of [
        ['off',{},{injectRuntime:false}],['split',{},{splitNewlines:true}],
        ['selected fields',{},{scriptLangFields:'lang'}],['other version',{version:1}],
        ['no Chinese history',{noChinese:true},{targetLangs:['en_US','es_ES']}],
        ['unmarked',{zh:lines(2,translation).replace(mark,'')}],
        ['different route',{actor:actor.replace('c === 4','c === 2')}],
        ['other call',{actor:actor.replace('if (music) stopMusic(p)','if (!music) stopMusic(p)')}],
        ['wrong import',{actor:actor.replace("'./life.js'","'./misc.js'")}],
        ['unexpected target',{actor:actor.replace('p.setDynamicProperty(\'sando:lang\'','p.setDynamicProperty(\'sando:mode\'')}],
        ['other handler',{core:core.replace('if (valid(p))','if (p.ok)')}],
        ['no dictionary',{lang:dict(false).replace('export const L','const list')}]
    ]) {
        const r=await convert(NS,MemFS,input,options);
        check('#491 skip '+label,!has(r));
    }
    const retained=await convert(NS,MemFS,{},{targetLangs:['en_US','es_ES']});
    check('#491 retain existing Chinese even with other targets',has(retained)&&retained.zh.includes('乐园手册'));
    const otherPack=await convert(NS,MemFS,{extra:[
        ['Second/manifest.json',header('resources',9,0)],
        ['Second/texts/en_US.lang',id(11,0)+'=Other\n']
    ]});
    check('#491 unrelated resource pack',!has(otherPack));
    for (const baked of [false,true]) {
        const custom=new Map(translation);
        const phrase='自定按钮\t# 第一行',note='演出结束\t# 保留措辞';
        custom.set(id(11,0),phrase);
        custom.set(id(0,0),note);
        const r=await convert(NS,MemFS,{baked,zh:lines(2,custom)});
        const {p,box,run,messages}=mount(r);
        p.lang='en';p.table=box.L.en;
        const show=v=>render(v,NS.parseLang(r.zh));
        const g=(await run(4))[0];
        check('#491 save edits '+baked,r.zh.includes(phrase)&&r.zh.includes(note));
        check('#491 show edits '+baked,show(g.buttons[4][0])==='自定按钮'&&
            show(messages[0])===prefix+'演出结束');
        p.ok=false;
        await run(4);
        check('#491 invalid player '+baked,!messages.length);
    }

    {
        const label=table[11][3], k=id(11,0);
        const duplicate=async extra=>convert(NS,MemFS,{zh:lines(2,translation)+k+'='+extra+'\n'});
        const selected=r=>r.scripts[2].includes(JSON.stringify(['en','guide.music_off',table[11][1],'关闭声效',false,k]));
        check('#491 equal copies',selected(await duplicate(label)));
        check('#491 conflicting copies',!selected(await duplicate('已经休息')));
        check('#491 conflicting source',!selected(await convert(NS,MemFS,{en:lines(1,source)+k+'=Other\n'})));
        const other=await convert(NS,MemFS,{stats:stats.replace('top.empty','top.empty2')});
        check('#491 unrelated leaderboard',!other.scripts[4].includes('__lfmcGuideTop'));
        for (const [name,input] of [
            ['missing',{noStats:true}],['empty',{stats:''}],
            ['no strings',{stats:'export async function showTop(p) { return p.show(); }'}]
        ]) {
            const label='#491 preserve leaderboard '+name;
            try {
                const result=await convert(NS,MemFS,input);
                check(label,result.scripts[4]===input.stats);
            } catch (e) { check(label+' '+e.message,false); }
        }
        const out=await convert(NS,MemFS,{lang:dict(true,[...pairs,pairs[11]])});
        check('#491 ambiguous registration',!out.scripts[2].includes('["en","guide.music_off",'));
    }

    {
        const {box,p,run,messages,events}=mount(base);
        const book=NS.parseLang(base.zh), show=v=>render(v,book);
        Object.assign(p,{lang:'en',table:box.L.en});
        Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('unavailable');}});
        await run(4);
        box.msg(p,'packed_50');
        check('#491 pack/stop are separate',equal(messages.map(show),
            [prefix+'乐园声效：关',prefix+'已收到 §e$50§r。'])&&equal(events,[['sando:music',false],'off']));
        p.lang='fr';p.table={'music_on':'Something else'};
        await run(4);
        check('#491 unlisted author language',show(messages[0])===prefix+'Something else');
    }

    {
        const extra=[
            ['Second/manifest.json',header('resources',9,0)],
            ['Second/texts/en_US.lang',id(11,0)+'=Other\n']
        ];
        const m=JSON.parse(header('data',1,0));
        m.dependencies=[JSON.parse(header('resources',2,0)).header];
        const linked=await convert(NS,MemFS,{manifest:JSON.stringify(m),extra});
        const r=linked.scripts[2];
        check('#491 leave other pack key alone',!r.includes('["en","guide.music_off",')&&
            r.includes('["es","guide.music_off",'));
    }

    {
        const edited=new Map(translation);
        for (const j of [0,1]) for (const [i,s] of [[0,'乐园声效：关'],[1,'乐园声效：开'],[2,'旧机'],
            [4,'优胜榜'],[5,'§6最大得分：'],[6,'§7暂时没有记录。'],[7,'乐园手册'],[8,'欢迎来到乐园。'],[9,'比赛规则'],
            [10,'票券说明'],[11,'关闭声效'],[12,'开启声效'],[13,'语言 / Idioma'],[14,'请先选一场比赛。']])
            edited.set(id(i,j),s);
        check('#491 current translation',!has(await convert(NS,MemFS,{zh:lines(2,edited)})));
        for (const [i,j] of [[11,0],[12,1]]) {
            const change=new Map(translation);
            change.set(id(i,j),'');
            const r=await convert(NS,MemFS,{zh:lines(2,change)});
            const {box,p,run}=mount(r);
            p.lang=j?'es':'en';p.table=box.L[p.lang];p['sando:music']=i===11;
            const row=(await run(4))[0];
            check('#491 blank '+i,render(row.buttons[4][0],NS.parseLang(r.zh))===table[i][j+1]);
        }
    }

    // Replaying Chinese only drops the source column. The order below
    // matches the author roles, but the key numbers are deliberately sparse.
    const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
    const ast=parse(dict(false)), names=new Map(items.map(([k,,v])=>[k,v]));
    const price=table[14][3];
    check('#491 radio and guide fallback ownership', typeof NS.btaGuideFallback==='function');
    if (NS.btaGuideFallback) {
        const label='Language / Idioma', caption=key(521);
        const fields={'press.body':'Pack value $10.','mgr.pickup_on':'Permit pickup','guide.lang':label};
        const caller=parse('const en='+JSON.stringify(fields));
        const first=mark+key(71)+'=电台语言\n';
        const header=mark.trimEnd()+' 自动提取（源语言 en_US，待翻译）\n';
        const block=key(970)+'='+fields['press.body']+'\n'+key(54)+'=Permit pickup\n'+caption+'='+label+'\n';
        const text=first+header+block;
        const pick=(raw,a=caller)=>NS.btaGuideFallback(a,NS.parseLang(raw),raw,mark.trimEnd());
        check('#491 keep fallback next to other casino controls',equal(pick(text),[caption,label]));
        check('#491 fallback CRLF',equal(pick(text.replaceAll('\n','\r\n')),[caption,label]));
        check('#491 original section only',!pick(header+block));
        check('#491 foreign marker',!pick(first+mark+block));
        check('#491 repeated caption',!pick(text+key(44)+'='+label+'\n'));
        check('#491 caption note',!pick(text.trimEnd()+'\t# 留下\n'));
        check('#491 modified neighbor',!pick(text.replace('Permit','Deny')));
        check('#491 other owner',!pick(text,parse('const en='+JSON.stringify(fields).replace('guide.lang','radio.lang'))));
        check('#491 missing dictionary',!pick(text,parse('const en=null')));
    }

    function history() {
        const rows=new Map(), original=new Map(), edits=new Map();
        let seq=0;
        const put=(v,label)=>{
            const k=key(500+(seq++*37)%251);
            if (label) original.set(k,label);
            rows.set(k,v);
            return k;
        };
        const marks=[];
        for (const j of [0,1]) {
            put('筹码：150');put('持有50可换$50');
            for (const i of [0,1]) marks.push([put(table[i][3],table[i][j+1]),table[i][j+1]]);
            put(table[2][3]);put('复古机');put('其他');
            put('最高 §a'+(j?'%1$s':'{0}'));put(table[3][3]);
            for (const i of [4,5,6]) marks.push([put(table[i][3],table[i][j+1]),table[i][j+1]]);
            put('点此开始！');put('本轮 ({0})');
            put('欢迎|你好');put('请进|再见');put('乐园手册');
            for (let i=7;i<=14;i++) {
                if (j&&i===13) continue;
                marks.push([put(table[i][3],table[i][j+1]),table[i][j+1]]);
            }
            put(price);put('下一项');
        }
        return {rows,original,edits,marks};
    }
    check('#491 Chinese-only ownership',typeof NS.btaGuideNotes==='function');
    if (NS.btaGuideNotes) {
        const trace=({rows,edits},a=ast,n=names,s=null)=>NS.btaGuideNotes(a,rows,n,edits,s);
        check('#491 intact pairs',trace(history()).length===0);
        for (const [index,[k,label]] of history().marks.entries()) {
            const h=history();
            h.rows.set(k,'特别版');
            h.edits.set(k,{tail:'\t# 保留'});
            check('#491 edited '+label,equal(trace(h),[[k,label]]));
            const next=history();
            next.original.delete(k);
            check('#491 missing source '+index,equal(trace(next,ast,names,next.original),[[k,label]]));
            next.original.set(k,'Another');
            check('#491 conflicting source '+index,trace(next,ast,names,next.original).length===0);
        }
        const h=history(), [k,label]=h.marks[9];
        h.rows.set(k,'手写按钮');
        check('#491 plain edit',equal(trace(h),[[k,label]]));
        h.edits.set(k,{tail:'\t# 保留'});
        check('#491 incomplete table',!trace(h,parse(dict(false).replace('"guide.title"','"guide.intro"'))).length);
        check('#491 alternate owner',!trace(h,parse(dict(false).replace('{en,es}','{en,es:en}'))).length);
        check('#491 missing names',!trace(h,ast,new Map()).length);
        h.rows.set(key(917),'多余：150');
        h.rows.set(key(321),'持有50可换$50');
        check('#491 duplicate evidence',!trace(h).length);
    }

};
