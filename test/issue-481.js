'use strict';

const vm = require('node:vm');
const bp='BP/scripts/casino/', rp='RP/texts/';
const mark='## ==== addon-i18n ====\n', key=n=>'script.lang.str_'+n;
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

const roles=['manager','receptionist','cashier','exchange','waiter','guard','gambler','customer'];
const fields=[['Manager','Gerente'],['Receptionist','Recepcionista'],['Cashier','Cajera'],
    ['Exchange Dealer','Dealer de Cambio'],['Waiter','Mesero'],['Guard','Guardia'],['Gambler','Apostador'],['Guest','Cliente']];
const entities=['Casino Manager','Receptionist','Casino Cashier','Exchange Dealer','Waiter','Security Guard','Gambler','Casino Guest'];
const labels=['会馆经理','接待甲','会馆收银','换筹乙','侍者','门卫','牌友','会馆客人'];
const terms=['会馆','购入','会馆圆片'];
const saved=[['门卫','经理'],['换筹乙','接待甲'],['收银','客人'],['客人','收银'],
    ['侍者','侍者'],['客人','客人'],['1 币 = 1 点','牌友'],['购入圆片','客人']];
const id=(i,j)=>key(1200+i*7+j*307);
const entity=i=>'entity.sando:npc_'+roles[i]+'.name';
const make=lang=>Object.fromEntries(roles.map((k,i)=>['npc.'+k,fields[i][lang]]));
const dict='const en='+JSON.stringify(make(0))+',es='+JSON.stringify(make(1))+'; export const L={en,es};';
const lines=(records,title)=>mark+records.map(([k,v])=>k+'='+v+'\n').join('')+(title||'');
const english=roles.flatMap((n,i)=>[
    [id(i,0),fields[i][0]],[id(i,1),fields[i][1]],[entity(i),entities[i]],['item.spawn_egg.'+entity(i),entities[i]]
]);
const chinese=roles.flatMap((n,i)=>[
    [id(i,0),saved[i][0]],[id(i,1),saved[i][1]],[entity(i),labels[i]],['item.spawn_egg.'+entity(i),labels[i]]
]);
for(const [i,value] of ['Casino','Buy','Casino chips'].entries()){
    const k='script.i18n.str_'+(50+i);
    english.push([k,value]);
    chinese.push([k,terms[i]]);
}
const npc=`import {t,getLang} from './core.js';
import {menu} from './ui.js';
import {pick} from './mathlib.js';
export async function exchangeMenu(p, who = 'exchange') {
    return menu(p, t(p, 'npc.' + who), '', []);
}
function say(p, ent, key) {p.sendMessage('A test line for our participants.');}
export async function npcInteract(p, ent) {
    const id = ent.typeId;
    if (id === 'sando:npc_manager') return menu(p, t(p, 'npc.manager'), '', []);
    if (id === 'sando:npc_receptionist') return menu(p, t(p, 'npc.receptionist'), '', []);
    if (id === 'sando:npc_exchange') return exchangeMenu(p, 'exchange');
    if (id === 'sando:npc_cashier') {
        const c = await menu(p, t(p, 'npc.cashier'), '', []);
        if (c === 0) return exchangeMenu(p, 'cashier');
    }
    if (id === 'sando:npc_waiter') return menu(p, t(p, 'npc.waiter'), '', []);
}
export function other(p) { return t(p, 'npc.manager'); }`;
const parse=script=>acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
async function convert(NS,MemFS,o={}) {
    const fs=new MemFS([
        ['BP/manifest.json',header('data',1,o.version||0)],['RP/manifest.json',header('resources',2,0)],
        ['BP/scripts/bta/i18n.js',`export const dict=['Casino','Buy','Casino chips'];`],
        [bp+'ui.js',ui],[bp+'npcs.js',o.npc||npc],[bp+'lang.js',o.dict||dict],[bp+'core.js',o.core||core],
        ...(o.es ? [[rp+'es_ES.lang',o.es],[rp+'es_MX.lang',o.es]] : []),
        [rp+'en_US.lang',o.en||lines(english)],[rp+'zh_CN.lang',o.zh||lines(chinese)]
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...o.flags});
    const scripts=['lang','core','ui','npcs'].map(n=>fs.files.get(bp+n+'.js'));
    scripts.forEach(parse);
    return {scripts,es:fs.files.get(rp+'es_ES.lang'),mx:fs.files.get(rp+'es_MX.lang'),en:fs.files.get(rp+'en_US.lang'),zh:fs.files.get(rp+'zh_CN.lang')};
}
function render(v,table) {
    if (typeof v==='string') return v;
    if (v?.text!=null) return v.text;
    if (v?.translate) return table.get(v.translate)||'?'+v.translate;
    return v?.rawtext?.map(q=>render(q,table)).join('');
}

function mount(r) {
    const out=[],box=vm.createContext({
        t:(p,k)=>box.L[p.lang][k]||k, pick:arr=>arr[0],
        ActionFormData:class {
            title(x){this.caption=x;return this;}
            body(){return this;}
            show(p){out.push(this.caption);return p.answer;}
        }
    });
    const exports=['L','getLang,info','menu','exchangeMenu,npcInteract,other'];
    r.scripts.forEach((src,i)=>{
        const body=parse(src).body.map(n=>n.type==='ImportDeclaration'?'':
            src.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+exports[i]+'});\n}',box,{timeout:1000});
    });
    return {out,box};
}
module.exports=async(NS,MemFS,check)=>{
    const normal=await convert(NS,MemFS);
    const history=await convert(NS,MemFS,{zh:normal.zh,en:normal.en});
    const note='外派主管\t# 编辑保留';
    const hand=await convert(NS,MemFS,{zh:lines(chinese).replace(id(0,0)+'=门卫',id(0,0)+'='+note)});
    for (const [mode,r] of [['new',normal],['return',history],['edited',hand]]) {
        const {box,out}=mount(r);
        const zh=NS.parseLang(r.zh);
        check('#481 '+mode+' keep original and notes',mode==='edited'?r.zh.includes(note):zh.get(id(0,0))==='门卫');
        for (const lang of ['en','es']) for (const locale of ['zh_CN','zh-CN',undefined,'throws','en_US']) {
            const p={lang,answer:0}, j=+(lang==='es');
            if (locale==='throws') Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('missing');}});
            else if (locale) p.clientSystemInfo={locale};
            const local=locale!=='en_US', table=local?zh:NS.parseLang(r.en);
            const left='#481 '+mode+' '+lang+' '+locale+' ';
            for (const [i,name] of roles.slice(0,5).entries()) {
                out.length=0;
                await box.npcInteract(p,{typeId:'sando:npc_'+name});
                const title=local?(i===0?j?'经理':mode==='edited'?'外派主管':labels[0]:
                    i===2&&!j?'收银':labels[i]):fields[i][j];
                const visible=out.map(t=>render(t,table));
                check(left+name,visible.length===(i===2?2:1)&&visible.every(s=>s===title),[visible,title]);
            }
            check(left+'other caller',box.other(p)===fields[0][j]);
        }
    }
    const edits=lines(chinese).replace(id(3,0)+'=客人',id(3,0)+'=预约换筹\t# 特设名');
    const linked=async(z,e)=>convert(NS,MemFS,{zh:z,en:e});
    const native=(s,i)=>{
        const rows=s.split('\n'),top=rows.filter(a=>a.startsWith(entity(i)+'=')||a.startsWith('item.spawn_egg.'+entity(i)+'='));
        return [...top,...rows.filter(a=>!top.includes(a))].join('\n');
    };
    const rewrite=await linked(native(edits,3),native(lines(english),3));
    const returned=await linked(rewrite.zh,rewrite.en);
    for (const [pass,r] of [[1,rewrite],[2,returned]]) {
        const data=NS.parseLang(r.zh);
        check('#481 separate entity and note '+pass,data.get(entity(3))===labels[3]&&data.get(id(3,0))==='预约换筹'&&
            r.zh.includes('预约换筹\t# 特设名'));
        const {box,out}=mount(r);
        await box.npcInteract({lang:'en'},{typeId:'sando:npc_exchange'});
        check('#481 prefer edited dealer '+pass,out.length===1&&render(out[0],data)==='预约换筹',out);
    }
    // The English and Spanish names in the script are normally registered
    // to the same entity. A manual Chinese edit must not replace that binding.
    const esName=entity(3)+'='+fields[3][1]+'\n';
    const englishName=native(lines(english),3);
    let bilingual={en:englishName,es:esName,zh:native(edits.replace(id(3,1)+'=收银',id(3,1)+'=换筹柜台\t# 另一位'),3)};
    for (let i=0;i<2;i++) {
        const r=await convert(NS,MemFS,bilingual);
        bilingual=r;
        const {box,out}=mount(r);
        for (const [j,lang] of ['en','es'].entries()) {
            const link=JSON.stringify([fields[3][j],entity(3)]);
            check('#481 no extra Spanish rows '+i+lang,[r.es,r.mx].every(s=>!NS.parseLang(s).has(id(3,j))));
            check('#481 registered entity '+i+lang,r.scripts[0].includes(link));
            for (const [locale,table,title] of [
                ['zh_CN',r.zh,j?'换筹柜台':'预约换筹'],['en_US',r.en,fields[3][0]],
                ['es_ES',r.es,fields[3][1]],['es_MX',r.mx,fields[3][1]]
            ]) {
                out.length=0;
                await box.npcInteract({lang,clientSystemInfo:{locale}},{typeId:'sando:npc_exchange'});
                check('#481 dealer '+locale+i+lang,out.length===1&&render(out[0],NS.parseLang(table))===title,[out,title]);
            }
        }
    }
    // A bilingual file regenerated from a Chinese-only import can also
    // have a stray guest or cashier label under the dealer registration.
    for (const other of ['客人','收银','购入圆片']) {
        const z=lines(chinese).replace(id(3,0)+'=客人',id(3,0)+'='+other);
        let record={zh:native(z,3),en:englishName};
        for (let order=0;order<3;order++) {
            record=await linked(record.zh,record.en);
            const {box,out}=mount(record),data=NS.parseLang(record.zh);
            await box.npcInteract({lang:'en'},{typeId:'sando:npc_exchange'});
            check('#481 reimport dealer '+other+order,out.length===1&&render(out[0],data)===labels[3],out);
            check('#481 no stale alias '+other+order,!data.has(id(3,0)));
        }
    }
    const altered=fn=>lines(chinese).replace(id(0,0)+'=门卫\n',fn(id(0,0)));
    for (const [mode,o] of [
        ['no runtime',{flags:{injectRuntime:false}}],
        ['split',{flags:{splitNewlines:true}}],['fields',{flags:{scriptLangFields:'custom'}}],
        ['version',{version:1}],['no marker',{zh:lines(chinese).slice(mark.length)}],
        ['unpaired',{core:core.replace('getLang(p)','getLang(who)')}],
        ['unbound',{dict:dict.replace('L={en,es}','L={es}')}],
        ['different call',{npc:npc.replace("from './ui.js'", "from './copy.js'")}],
        ['missing',{zh:altered(()=> '')}],
        ['duplicate',{zh:altered(k=>(k+'=门卫\n').repeat(2))}],
        ['other source',{en:lines(english).replace(id(0,0)+'=Manager',id(0,0)+'=Other')}],
        ['different witness',{zh:lines(chinese).replace('item.spawn_egg.'+entity(5)+'=门卫',
            'item.spawn_egg.'+entity(5)+'=新名称')}]
    ]) {
        const value=await convert(NS,MemFS,o);
        check('#481 keep '+mode,!value.scripts[3].includes('__lfmcNPC(p, "manager",'));
    }
    const people=NS.btaCasinoPeople,patch=NS.patchBtaCasinoPeople,point=NS.patchBtaPeoplePoints;
    check('#481 mapped callers',!!people&&!!patch&&!!point);
    if(!people||!patch||!point)return;
    const single={captions:[['en','manager','Manager',{translate:entity(0)}]],dialogue:[]};
    const once=patch(npc,single);
    check('#481 one edit',once.includes('__lfmcNPC(p, "manager",')&&patch(once,single)===once);
    check('#481 unaffected branch',once.includes("menu(p, t(p, 'npc.cashier')")&&once.includes("other(p) { return t(p, 'npc.manager'); }"));
    for (const [tag,s] of [
        ['invalid',npc+'('],['collision',npc+'const __lfmcNPC=1;'],
        ['shadow',npc.replace('const id','const t=Number; const id')],
        ['label',npc.replace("'npc.manager'","'npc.guest'")],
        ['dealer',npc.replace("who = 'exchange'","who = 'test'")],
        ['role',npc.replace('sando:npc_manager','sando:npc_test')],
        ['core',npc.replace('./core.js','./custom.js')],
        ['other picker',npc.replace('./mathlib.js','./math.js')],
        ['twice',npc.replace('    const id = ent.typeId;',`    const id = ent.typeId;
    if (id === 'sando:npc_manager') return menu(p, t(p, 'npc.manager'), 'second', []);`)]
    ])check('#481 guard '+tag,patch(s,single)===s);
    const start='// ---- i18n runtime (auto-generated) ----\nconst local = {reg(){},T(s){return {text:s};}};\n';
    const origin=[['Cash for chips?','Welcome!','Something to drink?','Everything is under','I feel lucky','What a nice place!'],
        ['¿Efectivo por fichas?','¡Bienvenido!','¿Algo de tomar?','Todo está bajo','¡Hoy me siento','¡Qué lugar tan bonito!']];
    const actors=['exchange','receptionist','waiter','guard','gambler','customer'];
    const sentence=s=>'say.'+(s==='receptionist'?'reception':s);
    const guide='说明书',book='item.sando.casino_guide.name';
    const joined=(s,i)=>Array.from({length:i<3?3:4},(_,j)=>s+j).join('|');
    const correct=actors.map((s,i)=>joined('话术'+i+'-',i));
    const spin='§b活动奖励 1 份！';
    const pairs=[],translation=new Map(chinese),keys=[],tables=[];
    for (let j=0;j<2;j++) {
        const data=make(j);
        for (const [i,s] of roles.entries()) {
            const label=s==='exchange'?spin:saved[i][j];
            data['npc.'+s]=label;
            if (s==='exchange') translation.set(id(i,j),label);
            pairs.push([fields[i][j],id(i,j)]);
        }
        pairs.push([j?'§b¡Ganaste un giro GRATIS!':'§bYou won a FREE spin!',key(987+j)]);
        const lines=[j?'Guardado.':'Saved.',...origin[j].map(joined),j?'Guía del Casino':'Casino Guide'];
        const empty=[...correct,guide];
        keys.push([]);
        for (const [i,v] of lines.entries()) {
            const k=key(2000+j*90+i*3);
            keys[j].push(k);
            pairs.push([v,k]);
            if (i<empty.length) {
                translation.set(k,empty[i]);
                data[i?sentence(actors[i-1]):'mgr.done']=empty[i];
            }
        }
        tables.push(data);
    }
    translation.set(book,guide);
    const source=(rows=pairs,data=tables)=>start+'local.reg('+JSON.stringify(rows)+');\n'+
        'const en='+JSON.stringify(data[0])+',es='+JSON.stringify(data[1])+'; export const L={en,es};';
    const word=s=>terms[['Casino','Buy','Casino chips'].indexOf(s)];
    const detect=(map=translation,script=source())=>people(script,k=>map.get(k),word);
    const witness=detect();
    check('#481 full bilingual speech evidence',witness?.dialogue.length===12);
    const send=`function say(p, ent, key) {
    const name = t(p, 'npc.' + ent.typeId.split(':')[1].replace('npc_', ''));
    const lines = t(p, key).split('|');
    p.sendMessage({ rawtext: [{ text: \`§e\` }, local.T(name), { text: \`§r: \` }, local.T(pick(lines))] });
}`;
    const statements=actors.map(s=>"    if (id === 'sando:npc_"+s+"') say(p, ent, '"+sentence(s)+"');").join('\n');
    const call=start+npc.replace(/function say[^\n]+/,send).replace('const id = ent.typeId;',
        'const id = ent.typeId;\n'+statements);
    for (const mode of ['old','edit','fallback','entity']) {
        const updated=new Map(translation);
        const fixture=tables.map(t=>({...t}));
        if(mode==='entity'){
            updated.set(id(7,1),'来客');
            fixture[1]['npc.customer']='来客';
        } else if(mode!=='old') {
            updated.set(id(1,0),mode==='edit'?'登记台':'Receptionist');
            updated.set(keys[0][2],mode==='edit'?'自填对话':pairs.find(v=>v[1]===keys[0][2])[0]);
        }
        const code=patch(call,detect(updated,source(pairs,fixture)));
        parse(code);
        check('#481 '+mode+' chat idempotent',code.includes('function __lfmcNPCSpeech')&&patch(code,witness)===code);
        const events=[],speaker={getLang:p=>p.lang,t:(p,k)=>fixture[+(p.lang==='es')][k],pick:arr=>arr[speaker.pos],
            menu:(p,title)=>events.push(render(title,new Map()))};
        vm.runInNewContext(code.replace(/^import .*$/gm,'').replaceAll('export ',''),speaker,{timeout:1000});
        for (const [j,lang] of ['en','es'].entries()) for (const [i,s] of actors.entries()) {
            const expected=['换筹乙','接待甲','侍者','门卫','牌友',mode==='entity'?(j?'来客':'会馆客人'):'客人'][i];
            const edit=i===1&&!j&&['edit','fallback'].includes(mode),name=edit?updated.get(id(1,0)):expected;
            const lines=(edit?updated.get(keys[0][2]):correct[i]).split('|');
            for (const [index,line] of lines.entries()) {
                speaker.pos=index;
                events.length=0;
                const p={lang,sendMessage:m=>events.push(render(m,new Map()))};
                await speaker.npcInteract(p,{typeId:'sando:npc_'+s});
                const want=['§e'+name+'§r: '+line];
                if(i<3)want.push(name);
                check('#481 '+mode+' '+lang+' '+s+' '+index,JSON.stringify(events)===JSON.stringify(want),events);
            }
        }
    }
    const broken=new Map(translation);
    broken.set(book,'另一份指南');
    check('#481 require the guide',!detect(broken).dialogue.length);
    check('#481 reject gaps',!detect(translation,source(pairs.filter(p=>p[1]!==keys[0][2]))).dialogue.length);
    check('#481 reject duplicate',!detect(translation,source([...pairs,pairs.find(p=>p[1]===keys[1][5])])).dialogue.length);
    check('#481 different speaker',patch(call.replace("'say.guard'","'say.other'"),witness)===call.replace("'say.guard'","'say.other'"));
    check('#481 user chat wrapper',!patch(call.replace('local.T(name)','other(name)'),witness).includes('__lfmcNPCSpeech'));
    const places=[
        ['sando:npc_manager','Manager','Gerente'],['sando:npc_receptionist','Receptionist','Recepcionista'],
        ['sando:npc_customer','Customer','Cliente'],['sando:npc_gambler','Gambler','Apostador']
    ];
    const slots=[id(0,0),id(1,0),'script.i18n.str_777',id(6,0)];
    const pointTable=[...places.map((row,i)=>[row[1],slots[i]]),['Cliente','script.i18n.str_1977']];
    const site=start+`local.reg(${JSON.stringify(pointTable)});
import { ActionFormData } from '@minecraft/server-ui';
const CASINO=${JSON.stringify(places)}, SHOP_KINDS=[['equipment','Equipment','Equipo']];
async function editMenu(p,b) {
    const type=b;
    if (type === 'merchant' || type === 'gang' || type === 'casino') {
        const opts=type === "merchant" ? SHOP_KINDS.map((x)=>[x[0],T(x[1],x[2])]) :
            type==="gang" ? [] : CASINO.map((x)=>[x[0],T(x[1],x[2])]);
        const sf=new ActionFormData();
        for (const o of opts) sf.button(local.M(o[1]));
        return opts.map(o=>o[0]);
    }
}`;
    const taxi=new Map([['Customer','乘员'],['Cliente','乘员'],['Pick up the passenger and drive them.','送乘员到达'],
        ['Recoge al pasajero y llévalo.','送乘员到达']]);
    const lookup=(q,k)=>k?q==='Customer'?slots[2]:'script.i18n.str_1977':taxi.get(q)||word(q);
    const pointRoles=people(source(),k=>translation.get(k),lookup).points;
    check('#481 point bindings',pointRoles.length===5);
    const changed=point(site,pointRoles);
    parse(changed);
    check('#481 point once',changed!==site&&point(changed,pointRoles)===changed);
    const buttons=[],system={T:(a,b)=>system.es?b:a,ActionFormData:class {button(v){buttons.push(v);}}};
    vm.runInNewContext(changed.replace(/^import .*$/gm,'')+'\nlocal.M=s=>s;',system,{timeout:1000});
    for (let es of [false,true]) for(let locale of ['zh_CN','zh-CN',undefined,'en_US','es_MX','throws']) {
        const p={},local=locale!=='en_US'&&locale!=='es_MX';
        if(locale==='throws')Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('missing');}});
        else p.clientSystemInfo={locale};
        system.es=es;
        const prefix='#481 points '+es+' '+locale+' ';
        const values=await system.editMenu(p,'casino');
        check(prefix+'IDs',values.join()===places.map(x=>x[0]).join());
        const expected=places.map((row,i)=>local&&(!es||i===2)?labels[[0,1,7,6][i]]:row[es?2:1]);
        check(prefix+'titles',buttons.length===4&&buttons.splice(0).every((v,i)=>render(v,translation)===expected[i]));
        await system.editMenu(p,'merchant');
        check(prefix+'equipment',buttons.splice(0).join()===(es?'Equipo':'Equipment'));
    }
    for (const [tag,s]of [
        ['table',site.replace('CASINO.map','other.map')],
        ['order',site.replaceAll('T(x[1],x[2])','T(x[2],x[1])')],
        ['other display',site.replace('local.M(o[1])','local.T(o[1])')],
        ['invalid',site+'('],['collision',site+'const __lfmcChoice=1;'],
        ['id',site.replaceAll('sando:npc_','custom:npc_')],['registration',site.replace('local.reg','local.read')]
    ])check('#481 point guard '+tag,point(s,pointRoles)===s);
    taxi.set('Pick up the passenger and drive them.','仅管理员');
    check('#481 require mission evidence',people(source(),k=>translation.get(k),lookup).points.length===3);
    for (const [tag,value,n]of [
        ['paired',dict,4],['wrong dealer',dict.replace('Dealer de Cambio','Other'),2],
        ['other actor',dict.replace('"Gambler"','"Absent"'),3],
        ['modified description',dict.replace('"Receptionist"','"New"'),3],
        ['empty','const en={},es={};',0]
    ])check('#481 script/actor pair '+tag,NS.btaPeopleAliases(parse(value)).length===n);
};
