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


const table=[
    ['ex.body','1 sandollar = 1 chip value.','1 sandollar = 1 de valor en fichas.','券牌兑现'],
    ['ex.buy','Buy chips','Comprar fichas','把现款压成封'],
    ['ex.sell','Cash out chips','Cambiar fichas a sandollars','将券牌换取圆币'],
    ['ex.pack','Pack my cash into bundles','Armar fajos con mi efectivo','把我的现款压成整封'],
    ['ex.bought','You bought §a{0}§r in chips.','Compraste §a{0}§r en fichas.','现款 ({0}) 已压好。'],
    ['ex.sold','You got §2{0}§r in sandollars.','Recibiste §2{0}§r en sandollars.','换取 §2{0}§r 圆币。'],
    ['ex.packed','Your cash ({0}) is now packed in bundles.','Tu efectivo ({0}) ahora está en fajos.','储蓄所：§2{0}'],
    ['bank.title','Casino Bank','Banco del Casino','存放圆币'],
    ['bank.deposit','Deposit sandollars','Depositar sandollars','存放圆币'],
    ['bank.withdraw','Withdraw sandollars','Retirar sandollars','提取圆币'],
    ['bank.deposited','Deposited §2{0}§r.','Depositaste §2{0}§r.','已存放 §2{0}§r。'],
    ['bank.withdrew','Withdrew §2{0}§r.','Retiraste §2{0}§r.','小库：§a{0}'],
    ['press.title','Money Press','Prensa de Fajos','我能帮您吗？'],
    ['press.body','Packs all your sandollars into the biggest bundles ($50, $100, $500, $1000).','Convierte todos tus sandollars en los fajos más grandes ($50, $100, $500, $1000).','换取券牌'],
    ['pickup_busy','Someone is using this machine.','Alguien está usando esta máquina.','场主不许拿走机台。'],
    ['pickup_locked','Picking up machines is disabled by the casino admin.','El admin del casino desactivó recoger máquinas.','这个位置有人了。'],
    ['custom_amount','Or type an amount','O escribe una cantidad','有人在用机台。'],
    ['custom_hint','example: 150','ejemplo: 150','请输入数额'],
    ['need_50','Hold at least 50 sandollars to make a $50 bundle.','Sostén al menos 50 sandollars para hacer un fajo de $50.','如 150'],
    ['packed_50','You made a §e$50 bundle§r.','Hiciste un §efajo de $50§r.','满 50 个制成 $50 一封'],
    ['vault.title','Chip Vault','Bóveda de Fichas','存放券牌'],
    ['vault.body','Vault: §a{0}','Bóveda: §a{0}','小库：§a{0}'],
    ['vault.deposit','Save chips','Guardar fichas','已办完'],
    ['vault.withdraw','Take chips','Sacar fichas','票券机'],
    ['vault.done','Done.','Listo.','整封面值 $50 $100 $500 $1000'],
    ['cashier.body','How can I help you?','¿En qué te ayudo?','欢迎光临星城'],
    ['cashier.exchange','Exchange chips','Cambiar fichas','阅读星城指南'],
    ['npc.customer','Guest','Cliente','购入券牌'],
    ['npc.guard','Guard','Guardia','访客'],
    ['music_off','Casino music: OFF','Música del casino: APAGADA','收到 §e$50 整封§r'],
    ['rec.body','Welcome to LuckyCraft: Jackpot Empire!','¡Bienvenido a LuckyCraft: Jackpot Empire!','欢迎光临星城'],
    ['rec.guide','Get a Casino Guide','Recibir Guía del Casino','领取星城指南']
];
const hints=[
    ['§aDone.','§a已办完'],['§aHecho.','§a已办完'],['Casino','游乐场'],
    ['Bank','储蓄所'],['Banco','储蓄所'],['Casino chips','游乐场券牌'],['Fichas del casino','游乐场券牌'],
    ['Cash','现款'],['Efectivo','现款'],['Buy','购入'],['Comprar','购入']
];
const items=[
    ['tile.sando:money_press.name','Money Press','票券机'],
    ['item.sando.sandollars.name','Sandollars','圆币'],['item.sando:sandollars.name','Sandollars','圆币'],
    ['item.sando.chip_5.name','Casino Chip $5','游乐场券牌 $5'],
    ['item.sando.chip_10.name','Casino Chip $10','游乐场券牌 $10'],
    ['item.sando.bundle_50.name','$50 Sandollar Bundle','$50 圆币封']
];
const id=(i,j)=>key(1301+100*j+i);
const pairs=[],source=new Map(),translation=new Map();
for (const j of [0,1]) for (const [i,row] of table.entries()) {
    const name=id(i,j);
    pairs.push([row[j+1],name]);
    source.set(name,row[j+1]);
    translation.set(name,row[3]);
}
hints.forEach(([original,localized],i)=>{
    source.set('script.i18n.str_'+(i+81),original);
    translation.set('script.i18n.str_'+(i+81),localized);
});
const lang=(j,baked=false)=>Object.fromEntries(table.map(r=>[r[0],r[baked?3:j+1]]));
const dict=baked=>'const en='+JSON.stringify(lang(0,baked))+',es='+JSON.stringify(lang(1,baked))+
    '; export const L={en,es};';
const lines=(i,rows)=>items.map(r=>r[0]+'='+r[i]+'\n').join('')+mark+
    [...rows].map(([k,v])=>k+'='+v+'\n').join('');
const actor=String.raw`import { t, getLang, msg } from './core.js';
import { menu, balanceLine } from './ui.js';
import { ModalFormData } from '@minecraft/server-ui';
const cash=() => 800, chips=() => 450, getNum=() => 720;
async function askAmount(p, titleText, max, step = 5) {
    const f = new ModalFormData().title(titleText).textField(t(p, 'custom_amount'), t(p, 'custom_hint'), { defaultValue: '' });
    const v = await f.show(p);
    return Math.floor(Math.min(v, max) / step) * step;
}
export async function exchangeMenu(p) {
    const c = await menu(p, 'Counter', t(p, 'ex.body') + '\n\n' + balanceLine(p),
      [[t(p, 'ex.buy'), 1], [t(p, 'ex.sell'), 2], [t(p, 'ex.pack'), 3]]);
    if (c === 0) {
        const v = await askAmount(p, t(p, 'ex.buy'), cash(p));
        if (v && takeCash(p, v)) { giveValue(p, CHIPS, v); msg(p, 'ex.bought', '$'+v); }
    } else if (c === 1) {
        const v = await askAmount(p, t(p, 'ex.sell'), chips(p));
        if (v && takeChips(p, v)) { giveValue(p, CASH, v); }
    } else if (c === 2) msg(p, 'ex.packed', packCash(p));
}
export async function bankMenu(p) {
    const c = await menu(p, t(p, 'bank.title'), balanceLine(p),
      [[t(p, 'bank.deposit'), 1], [t(p, 'bank.withdraw'), 2], [t(p, 'ex.buy'), 3]]);
    const now = getNum(p);
    if (c === 0) {
        const v = await askAmount(p, t(p, 'bank.deposit'), cash(p), 1);
        setNum(p, 'sando:bank', getNum(p, 'sando:bank') + v);
    } else if (c === 2) {
        const v = await askAmount(p, t(p, 'ex.buy'), now);
        setNum(p, 'sando:bank', now - v); giveValue(p, CHIPS, v);
    }
}
export async function vaultMenu(p) {
    const c = await menu(p, t(p, 'vault.title'), balanceLine(p), [[t(p, 'vault.deposit'), 1], [t(p, 'vault.withdraw'), 2]]);
    const now = getNum(p);
    if (c === 0) {
        const v = await askAmount(p, t(p, 'vault.deposit'), chips(p));
        setNum(p, 'sando:vault', getNum(p, 'sando:vault') + v);
    } else if (c === 1) {
        const v = await askAmount(p, t(p, 'vault.withdraw'), now);
        setNum(p, 'sando:vault', now - v); giveValue(p, CHIPS, v);
    }
    msg(p, 'vault.done');
}
export async function pressMenu(p) {
    const c = await menu(p, t(p, 'press.title'), t(p, 'press.body') + '\n\n' + balanceLine(p), [[t(p, 'ex.pack'), 1]]);
    if (c === 0) msg(p, 'ex.packed', packCash(p));
}
export function packHeld(p, it) {
    if (it.amount < 50) { msg(p, 'need_50'); return; }
    msg(p, 'packed_50');
}
export async function npcInteract(p) {
    const c = await menu(p, 'Desk', t(p, 'cashier.body') + '\n\n' + balanceLine(p),
        [[t(p, 'cashier.exchange'), 1], [t(p, 'bank.title'), 2], [t(p, 'vault.title'), 3]]);
    if (c === 0) return exchangeMenu(p, 'cashier');
    return 'unchanged';
}
export function outside(p) { return 'extra '+t(p, 'ex.buy'); }`;
const core=`import { world } from '@minecraft/server';
export const PREFIX = '§6[§eLuckyCraft§6]§r ';
export function getLang(p) { return p.lang; }
export function t(p, key, ...args) { return (p.table[key] || key).replace('{0}', args[0]); }
function valid(p) { return !!p.ok; }
export function msg(p, key, ...args) { try { if (valid(p)) p.sendMessage(PREFIX + t(p, key, ...args)); } catch { } }`;
const runtime='// ---- i18n runtime (auto-generated) ----\nconst bridge = {reg(){},T(s){return {text:s};}};\n';
const bakedCore=runtime+core.replace('PREFIX + t(p, key, ...args)',
    '{ rawtext: [{ text: PREFIX }, bridge.T(t(p, key, ...args))] }');

const convert=async(NS,MemFS,opts={},input={})=>{
    const fs=new MemFS([
        ['BP/manifest.json',header('data',1,input.version||0)],['RP/manifest.json',header('resources',2,0)],
        ['BP/scripts/bta/i18n.js','export const data='+JSON.stringify(hints.map(row=>row[0]))+';'],
        ['BP/scripts/other.js','export class Log { sendMessage(v) { this.text = v; } }'],
        [bp+'ui.js',ui],[bp+'core.js',input.core||core],[bp+'lang.js',input.lang||dict(false)],
        [bp+'npcs.js',input.npc||actor],[rp+'en_US.lang',input.en||lines(1,source)],[rp+'zh_CN.lang',input.zh||lines(2,translation)]
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    const read=k=>fs.files.get(k);
    const scripts=['core','lang','npcs','ui'].map(k=>read(bp+k+'.js'));
    scripts.forEach(s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'}));
    return {scripts,en:read(rp+'en_US.lang'),zh:read(rp+'zh_CN.lang')};
};


function render(v,table) {
    if (typeof v==='string') return v;
    if (v?.text!=null) return v.text;
    if (v?.translate) return table.get(v.translate)||'?'+v.translate;
    return v?.rawtext?.map(q=>render(q,table)).join('');
}
function mount(result) {
    const events=[],out=[],messages=[],forms=[];
    class Player { sendMessage(v){ messages.push(v); } }
    const p=new Player();
    const box=vm.createContext({
        __i18n_ChatPlayer:Player,
        CHIPS:'chips',CASH:'cash',
        takeCash:(p,v)=>!!events.push(['pay',v]),takeChips:(p,v)=>!!events.push(['remove',v]),
        giveValue:(p,c,v)=>events.push(['give',c,v]),setNum:(p,k,v)=>events.push([k,v]),
        packCash:()=>{events.push(['pack']);return '$150';},
        ActionFormData:class {
            title(v){this.caption=v;return this;}
            body(v){this.info=v;return this;}
            button(t,i){out.push([t,i]);return this;}
            show(x){forms.push([this.caption,this.info]);return x.sel.shift();}
        },
        ModalFormData:class {
            title(v){this.caption=v;return this;}
            textField(k,v){forms.push([this.caption,k,v]);return this;}
            show(x){return x.amount;}
        }
    });
    const exports=['getLang,t,msg','L','exchangeMenu,bankMenu,vaultMenu,pressMenu,packHeld,npcInteract,outside,'+
        'mapCash:typeof __lfmcCashMap==="function"?__lfmcCashMap:null','menu,balanceLine'];
    result.scripts.forEach((script,i)=>{
        const ast=acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
        const body=ast.body.map(n=>n.type==='ImportDeclaration'?'':script.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+exports[i]+'});\n}',box,{timeout:1000});
    });
    const reset=()=>{events.length=out.length=forms.length=messages.length=0;};
    return {box,p,forms,events,messages,out,reset};
}
module.exports=async(NS,MemFS,check)=>{
    const base=await convert(NS,MemFS);
    check('#486 controls',base.scripts[2].includes('__lfmcCashChoice('));
    check('#486 feedback',base.scripts[0].includes('__lfmcCashNotice('));
    const edited=new Map(translation);
    const custom='定制购入\t# 店主保留',customTitle='本店保管处\t# 不要替换';
    edited.set(id(1,0),custom);
    edited.set(id(20,1),customTitle);
    const again=await convert(NS,MemFS,{},base);
    const hand=await convert(NS,MemFS,{},{zh:lines(2,edited)});
    const shifted=new Map(translation);
    for (const j of [0,1]) {
        for (const [i,from] of [[0,1],[1,2],[2,3],[3,4],[27,0],[28,27]])
            shifted.set(id(i,j),table[from][3]);
    }
    const reverse=await convert(NS,MemFS,{},{zh:lines(2,shifted)});
    for (const [test,r] of [['base',base],['return',again],['shift',reverse],['edited',hand]]) {
        const {box,p,events,out,forms,messages,reset}=mount(r);
        if (test==='edited') check('#486 keep notes',r.zh.includes(custom)&&r.zh.includes(customTitle));
        for (const [j,lang] of ['en','es'].entries()) for (const locale of ['zh_CN','zh-CN',undefined,'throws','en_US']) {
            const tag=['#486',test,lang,locale].join(' '),local=locale!=='en_US';
            const text=NS.parseLang(local?r.zh:r.en);
            const show=v=>render(v,text);
            const at=i=>table[i][j+1],choose=(i,value)=>local?value:at(i);
            const purchase=choose(1,test==='edited'&&j===0?'定制购入':'购入券牌');
            const deposit=choose(8,'存放圆币'),cashOut=choose(2,'将券牌换取圆币');
            const pack=choose(3,'把我的现款压成整封');
            const vault=choose(20,test==='edited'&&j===1?'本店保管处':'券牌小库');
            const bank=choose(7,'游乐场储蓄所');
            const save=choose(22,'存放券牌'),take=choose(23,'提取券牌');
            const verify=(step,actual,wanted)=>check(tag+' '+step,JSON.stringify(actual)===JSON.stringify(wanted),JSON.stringify(actual));
            Object.assign(p,{ok:true,lang,table:box.L[lang],balance:'N=15',amount:157});
            Object.defineProperty(p,'clientSystemInfo',{configurable:true,get(){
                if (locale==='throws') throw Error('no client');
                return {locale};
            }});
            const cases=[
                ['exchangeMenu',0,purchase,[['pay',155],['give','chips',155]]],
                ['exchangeMenu',1,cashOut,[['remove',155],['give','cash',155]]],
                ['bankMenu',0,deposit,[['sando:bank',877]]],
                ['bankMenu',2,purchase,[['sando:bank',565],['give','chips',155]]],
                ['vaultMenu',0,save,[['sando:vault',875]]],
                ['vaultMenu',1,take,[['sando:vault',565],['give','chips',155]]]
            ];
            const controls={
                exchangeMenu:[purchase,cashOut,pack],
                bankMenu:[deposit,choose(9,'提取圆币'),purchase],
                vaultMenu:[save,take]
            };
            for (const [fn,i,title,trace] of cases) {
                reset();
                p.sel=[i];
                await box[fn](p);
                const caption=fn==='bankMenu'?bank:fn==='vaultMenu'?vault:'Counter';
                const actual=[out.map(([v,k])=>[show(v),k]),show(forms[0][0]),forms[1].map(show),events];
                const prompt=[title,choose(16,'请输入数额'),choose(17,'如 150')];
                verify(fn+i,actual,[controls[fn].map((v,k)=>[v,k+1]),caption,prompt,trace]);
                if (fn==='vaultMenu')
                    verify('notice '+i,messages.map(show),['§6[§eLuckyCraft§6]§r '+choose(24,'已办完')]);
            }
            reset();
            p.sel=[0,0];
            await box.npcInteract(p);
            verify('cashier',[out.map(r=>show(r[0])),events],[[choose(26,'换取券牌'),bank,vault,purchase,cashOut,pack],
                [['pay',155],['give','chips',155]]]);
            reset();
            p.sel=[-1];
            await box.exchangeMenu(p);
            verify('cancel',[events,messages,forms.length],[[],[],1]);
            reset();
            p.sel=[0];
            await box.pressMenu(p);
            verify('press',[out.map(r=>show(r[0])),events],[[pack],[['pack']]]);
            reset();
            box.packHeld(p,{amount:49});
            box.packHeld(p,{amount:50});
            verify('held',messages.map(m=>show(m).slice(21)),[choose(18,table[19][3]),choose(19,table[29][3])]);
            verify('other',box.outside(p),'extra '+at(1));
        }
    }

    const originals=new Map(items.map(r=>[r[0],r[1]])),names=new Map(items.map(r=>[r[0],r[2]]));
    const words=new Map(hints),read=(k,v)=>(source.get(k)||originals.get(k))===v?translation.get(k)||names.get(k):undefined;
    const reg=(rows,baked=false)=>runtime+'bridge.reg('+JSON.stringify(rows)+');\n'+dict(baked);
    const price=NS.btaCashLabels?.(reg(pairs,true),read,s=>words.get(s));
    check('#486 baked labels',price?.messages.length>0);
    const patched=NS.patchBtaCash?.(actor,bakedCore,price);
    check('#486 baked patch',!!patched);
    if (patched) {
        const {box,p,messages,reset}=mount({scripts:[patched.core,dict(true),patched.script,ui]});
        for (const [j,lg] of ['en','es'].entries()) for (const locale of ['zh_CN','en_US']) {
            Object.assign(p,{ok:true,lang:lg,table:box.L[lg],clientSystemInfo:{locale}});
            const total='$155',tag='#486 baked '+lg+' '+locale;
            const send=(i,args,expected)=>{
                reset();
                box.msg(p,table[i][0],...args);
                const out=messages.map(v=>render(v,new Map()));
                check(tag+' '+i,JSON.stringify(out)===JSON.stringify(['§6[§eLuckyCraft§6]§r '+expected]),out);
            };
            send(4,[total],table[4][j+1].replace('{0}',total));
            send(6,[total],table[4][3].replace('{0}',total));
            send(11,[total],table[11][j+1].replace('{0}',total));
            send(10,[total],table[10][3].replace('{0}',total));
            send(6,["$&"],table[4][3].replace('{0}',()=>"$&"));
            send(18,[],table[19][3]);
            send(19,[],table[29][3]);
            send(24,[],hints[0][1].slice(2));
            send(24,['extra'],table[24][3]);
            send(6,[],table[6][3].replace('{0}','undefined'));
            reset();
            p.ok=false;
            box.msg(p,'ex.bought',total);
            check(tag+' invalid',!messages.length);
        }
        check('#486 patch once',!NS.patchBtaCash(patched.script,patched.core,price));
        const wrapped=bakedCore.replace('p.sendMessage(', 'p.sendMessage(__lfmcPickupNotice(p, key, args, ')
            .replace('] });','] }));')+'\nfunction __lfmcPickupNotice(p,key,args,v){return key==="pickup_busy"?"unrelated":v;}';
        const joint=NS.patchBtaCash(actor,wrapped,price);
        check('#486 pickup wrapper',!!joint);
        if (joint) {
            const q=mount({scripts:[joint.core,dict(true),joint.script,ui]});
            Object.assign(q.p,{ok:true,lang:'en',table:q.box.L.en});
            q.box.msg(q.p,'pickup_busy');
            q.box.msg(q.p,'vault.done');
            check('#486 independent notices',q.messages.length===2&&q.messages[0]==='unrelated'&&
                render(q.messages[1],new Map())==='§6[§eLuckyCraft§6]§r 已办完');
        }
    }
    {
        const {box,p,events,messages}=mount(base);
        const fake={lang:'en',ok:true,table:box.L.en,sendMessage:v=>messages.push(v)};
        box.msg(fake,'vault.done');
        check('#486 non player',messages.length===1&&messages[0]==='§6[§eLuckyCraft§6]§r Done.',JSON.stringify(messages));
        Object.assign(p,fake,{amount:3,sel:[0]});
        messages.length=0;
        await box.exchangeMenu(p);
        check('#486 below minimum',!events.length&&!messages.length);
        box.takeCash=()=>false;
        p.amount=157;
        p.sel=[0];
        await box.exchangeMenu(p);
        check('#486 no funds',!events.length&&!messages.length);
    }

    for (const [name,opts,input] of [
        ['split',{splitNewlines:true}],['runtime off',{injectRuntime:false}],
        ['fields',{scriptLangFields:'lang'}],['other release',{},{version:1}],
        ['no marker',{},{zh:lines(2,translation).replace(mark,'')}],
        ['unrecognized action',{},{npc:actor.replace('giveValue(p, CHIPS, v)','giveValue(p, CASH, v)')}],
        ['different handler',{},{core:core.replace('if (valid(p))','if (p.ok)')}],
        ['other import',{},{npc:actor.replace('./core.js','./other.js')}]
    ]) {
        const r=await convert(NS,MemFS,opts,input);
        check('#486 skip '+name,r.scripts.every(s=>!s.includes('__lfmcCash')));
    }
    const present=new Map(translation);
    for (const j of [0,1]) {
        for (const i of [1,7,16,20,26]) present.set(id(i,j),'店主新词 '+i);
    }
    const clean=await convert(NS,MemFS,{},{zh:lines(2,present)});
    const field=(list,name)=>list?.options.some(row=>row[1]===name);
    const offered=NS.btaCashLabels?.(reg(pairs),read,s=>words.get(s));
    check('#486 localized field',field(offered,'ex.buy'));
    if (offered) {
        const {box,p,out}=mount(clean);
        Object.assign(p,{lang:'en',table:box.L.en,sel:[-1]});
        await box.exchangeMenu(p);
        check('#486 custom text',render(out[0][0],NS.parseLang(clean.zh))==='店主新词 1');
        check('#486 ambiguous registration',!field(NS.btaCashLabels(reg([...pairs,pairs[1],pairs[table.length+1]]),
            read,s=>words.get(s)),'ex.buy'));
        check('#486 missing prefix',!NS.patchBtaCash(actor,bakedCore.replace('LuckyCraft','Arcade'),offered));
        check('#486 no language',!NS.patchBtaCash(actor.replace('getLang, ',''),bakedCore,offered));
        check('#486 alias outside',!NS.btaCashLabels(reg(pairs).replace('export const L','const L'),read,s=>words.get(s)));
        check('#486 clean',!NS.btaCashLabels(reg(pairs),k=>source.get(k)||originals.get(k),s=>s));
        check('#486 body mapper',base.scripts[2].includes("__lfmcCashMap(p,'ex.body'"));
    }

    if (!NS.btaCashDrafts || !NS.btaCashLabels) return;
    {
        // Two independent author sequences in an old Chinese-only file.
        const history=new Map(),list=[],stranded=[];
        for (const j of [0,1]) {
            const ref=n=>key(820+j*81+n);
            for (const [i,n,value] of [[14,1],[16,3],[17,4,'比方 150'],[18,5,table[19][3]],
                [19,6,table[29][3]],[26,8],[30,9],[31,12]]) {
                list.push([table[i][j+1],ref(n)]);
                if (value) history.set(ref(n),value);
            }
            stranded.push(ref(2),ref(10),ref(11));
        }
        const saved=(rows,h=history)=>NS.btaCashDrafts(reg(rows),h).join('|');
        check('#486 neighboring notes',saved(list)===stranded.join('|'),saved(list));
        const others=stranded.slice(3).join('|');
        check('#486 duplicate anchor',saved([...list,list[4]])===others);
        check('#486 conflicting owner',saved([...list,['New owner',list[3][1]]])===others);
        check('#486 different hint',saved(list,new Map(history).set(list[2][1],'in use'))===others);
        check('#486 unmarked dictionary',!NS.btaCashDrafts(dict(false),history).length);
    }
    {
        const tile=items[0][0],bundle=table[3][1],machine=table[12][1];
        const title=id(12,0),other=id(3,0);
        const rows=pairs.filter(([v])=>![bundle,machine,table[12][2]].includes(v));
        rows.push([machine,tile],[table[12][2],tile],[bundle,title],['Doubles (x{0})',other]);
        const fetch=(k,s)=>k===title&&s===machine?'换取券牌':k===other&&s===bundle?table[4][3]:read(k,s);
        const alias=(r=rows,notes=new Map(),same=true)=>NS.btaCashLabels(reg(r),fetch,s=>words.get(s),notes,
            (k,v)=>same&&k===title&&v===machine)?.options.find(([lg,k])=>lg==='en'&&k==='ex.pack');
        check('#486 old press action',alias()?.[3]===table[3][3]&&alias()[6]===true);
        check('#486 localized press elsewhere',alias(rows,new Map(),false)?.[6]===false);
        check('#486 protect note',!alias(rows,new Map([[title,{tail:'# kept'}]])));
        check('#486 shared press',!alias([...rows,['Other block',tile]]));
        check('#486 unresolved action',!alias(rows.slice(0,-1)));
        const question=(list=rows,extra=new Map(),note=new Map())=>NS.btaCashLabels(reg(list),
            (k,s)=>extra.has(k)?extra.get(k):k===title&&s===machine?table[12][3]:fetch(k,s),
            s=>words.get(s),note,()=>true)?.options.find(([lg,k])=>lg==='en'&&k==='ex.pack');
        check('#486 misplaced question',question()?.[3]===table[3][3]&&question()?.[6]===true);
        check('#486 no matching welcome',!question(rows,new Map([[id(25,1),'Other']])));
        check('#486 no press evidence',!question(rows,new Map([[id(13,0),'Other']])));
        check('#486 no placeholder in alias',!question(rows,new Map([[title,'{0}？']])));
        check('#486 protect annotated question',!question(rows,new Map(),new Map([[title,{tail:'# note'}]])));
        check('#486 no ambiguous action',!question([...rows,[bundle,key(7000)]]));
    }

    {
        const receipt=[[8,1],[9,2],[10,3],[20,5],[21,6],[22,7]].map(([i,n])=>[table[i][1],key(n+6050)]);
        const h=new Map([[key(6053),table[10][3]],[key(6056),table[21][3]]]);
        const held=(rows,hist=h)=>NS.btaCashDrafts(reg(rows),hist);
        check('#486 bank receipt note',held(receipt).join()==key(6054));
        check('#486 no account evidence',!held(receipt,new Map()).length);
        check('#486 duplicate bank registration',!held([...receipt,receipt[1]]).length);
        check('#486 missing bank anchor',!held(receipt.slice(1)).length);
    }
    {
        const start=key(6054),history=new Map([[key(6053),table[10][3]],[key(6056),table[21][3]],
            [start,'取款稿 {0}']]);
        const source=new Map([[8,1],[9,2],[10,3],[20,5],[21,6],[11,300]].map(([i,n])=>[key(6050+n),table[i][1]]));
        const gaps=(rows=source,h=history,good=()=>true)=>NS.btaReturnedCash?.(rows,h,good).join();
        check('#486 separate draft before preview',gaps()===start);
        check('#486 missing actual receipt',gaps(new Map([...source].slice(0,-1)))==='');
        check('#486 another owner',gaps(new Map(source).set(start,'Unrelated'))==='');
        check('#486 more than one receipt',gaps(new Map(source).set(key(25),table[11][1]))==='');
        check('#486 different receipt order',gaps(new Map(source).set(key(6053),table[9][1]))==='');
        check('#486 no draft',gaps(source,new Map([...history].slice(0,-1)))==='');
        check('#486 nonunique anchor',gaps(source,history,k=>k!==key(6053))==='');
    }
    {
        const amount=id(0,0),label=table[1][3];
        const prepared=new Map(translation).set(amount,label);
        const repeated=async value=>convert(NS,MemFS,{},{zh:lines(2,prepared)+amount+'='+value+'\n'});
        const contains=r=>r.scripts[2].includes('["en","ex.body","1 sandollar = 1 chip value."');
        const duplicate=await repeated(label), conflict=await repeated('别的说明');
        check('#486 identical exchange rate copies',contains(duplicate));
        check('#486 conflicting exchange rate copies',!contains(conflict));
        check('#486 keep both lines',conflict.zh.includes(amount+'=别的说明')&&conflict.zh.includes(amount+'='+label));
    }

    {
        // Simulate a marked current history. The two blocks can start
        // anywhere, and a missing label can occur in either or both.
        const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
        const pane=parse(`import { t, fmt } from './core.js';
export const AMOUNTS = [0,5];
export function amountLabels(p) { return AMOUNTS.map(n=>n?fmt(n):t(p,'none')); }`);
        const fields=[...table.slice(0,8),['bank.body','Bank: §2{0}','Banco: §2{0}'],
            ...table.slice(8,12),...table.slice(20,25),...table.slice(12,14)];
        const entries=j=>Object.fromEntries([...fields,['none','-- no bet --','-- sin apuesta --']].map(r=>[r[0],r[1+j]]));
        const data='const en='+JSON.stringify(entries(0))+',es='+JSON.stringify(entries(1))+';export const L={en,es};';
        const dictionary=parse(data);
        const positions=(index,lg)=>key([712,2345][lg]+index);
        const z=['1 圆币 = 1 券','购券','卖券','压封','购入 §a{0}','收到 §2{0}','已压封 ({0})',
            '储蓄所','存款 §2{0}','存款','取款','存入 §2{0}','取出 §2{0}','寄存处','存量 §a{0}',
            '存券','取券','办妥','压封机','规格 $50 $100 $500 $1000'];
        const saved=new Map([0,1].flatMap(j=>z.map((s,i)=>[positions(i,j),s])));
        const trace=(h,d=dictionary,f=pane)=>NS.btaCashHistory(d,f,h);
        check('#486 modern complete',!trace(saved));
        const skip=(i,j)=>{const h=new Map(saved);h.delete(positions(i,j));return h;};
        for (const segment of [[1,2,3],[9,10],[11,12],[15,16,17]]) for (const field of segment) {
            const both=new Map(saved),all=[];
            for (const j of [0,1]) {
                const missing=skip(field,j),slot=positions(field,j);
                const expect=segment.map(k=>[positions(k,j),fields[k][1+j]]);
                both.delete(slot);
                all.push(...expect);
                const record=trace(missing);
                check('#486 align missing '+slot,JSON.stringify(record?.fields)===JSON.stringify(expect));
                check('#486 evidence '+slot,record?.evidence.length===40&&record.evidence.includes(slot));
                missing.set(slot,fields[field][1+j]);
                check('#486 keep source '+slot,JSON.stringify(trace(missing)?.fields)===JSON.stringify(expect));
                missing.set(slot,'手写条目');
                check('#486 leave custom '+slot,!trace(missing));
            }
            check('#486 both missing '+field,JSON.stringify(trace(both)?.fields)===JSON.stringify(all));
        }
        const h=skip(2,0);
        check('#486 reordered dictionary',!trace(h,parse(data.replace('"ex.sell"','"x.sell"'))));
        check('#486 different tables',!trace(h,parse(data.replace('{en,es}','{es,en:es}'))));
        check('#486 other UI',!trace(h,dictionary,parse(ui)));
        check('#486 other values',!trace(new Map(h).set(positions(4,0),'不含金额')));
        check('#486 another rate',!trace(new Map(h).set(key(999),'1 x = 1 y')));
        check('#486 more than one gap',!trace(h.set(positions(16,1),'')));
    }

    {
        const {box,p}=mount(base);
        const icon={text:'\n\n'},balance={translate:'balance',with:['@8']};
        for (const [j,lg] of ['en','es'].entries()) {
            Object.assign(p,{lang:lg,table:box.L[lg],clientSystemInfo:{locale:'zh_CN'}});
            const intro=table[0][1+j];
            const a=box.mapCash(p,'ex.body');
            const name='#486 balance '+lg;
            check(name+' plain',a(intro+'\n\nN=15')===intro+'\n\nN=15');
            check(name+' embedded',a('x'+intro+'\n\nN=15')==='x'+intro+'\n\nN=15');
            let calls=0;
            const b=box.mapCash(p,'press.body',v=>{calls++;return v;});
            const first=table[13][1+j],caption=table[24][3];
            const raw={rawtext:[{translate:id(13,j)},icon,balance]};
            const other={rawtext:[{translate:id(12,j)},icon,balance]};
            check(name+' body',b(first+'\n\nN=15')===caption+'\n\nN=15');
            const view=b(raw);
            check(name+' kept fragments',view?.rawtext[0].text===caption&&view.rawtext[1]===icon&&
                view.rawtext[2]===balance&&raw.rawtext[0].translate===id(13,j));
            check(name+' unrelated body',b(other)===other);
            p.clientSystemInfo.locale='en_US';
            check(name+' non-Chinese',b(raw)===raw&&calls===4);
        }
    }
};
