'use strict';

const path = 'BP/scripts/casino/', text = 'RP/texts/';
const manifest = (type, i, v=0) => JSON.stringify({
    format_version:2, header:{ name:type, description:type, version:[2,7,v],
        uuid:'ae6eab12-7642-42d7-8708-efb2ce2532d'+i }, modules:[{type}]
});
const mark = '## ==== addon-i18n ====\n';
const key = n => 'script.lang.str_'+n;
const fields = ['stats','rules','paytable','none','casino.rebuild','casino.rebuild_warn'];
const english = ['My stats','Rules','Paytable','-- no bet --','REBUILD / UPDATE CASINO',
    'Rebuilds the casino in the same place. Everything inside is replaced.'];
const spanish = ['Mis estadísticas','Reglas','Tabla de premios','-- sin apuesta --','RECONSTRUIR / ACTUALIZAR CASINO',
    'Reconstruye el casino en el mismo lugar. Todo lo de adentro se reemplaza.'];
const labels = ['本局统计','规则','赔率表','-- 未下注 --','重建 / 更新赌场','在原地按新布局重新建造赌场，包括大厅、楼梯、桌子、机器、装饰品和周边的工作人员。赌场内部所有内容都将被换掉。',
    '在原地按新布局重新建造赌场，包括大厅、楼梯、桌子、机器、装饰品和周边的工作人员。','赌场内部所有内容都将被换掉。','§7颜色 = 收益：'];
const parts = (v, lang) => v.concat(v[5].split(/(?<=\.) /),lang==='en'?'§7Colour = prize:':'§7Color = premio:');
const author = new Map([[559,'Volver']]), saved = new Map([[559,'返回']]);
for (const [lang, start, keywords] of [['en',94,english],['es',560,spanish]]) {
    parts(keywords,lang).forEach((s,i) => {
        author.set(start+i,s);
        saved.set(start+i,labels[i]);
    });
}
const dict = (language, from) => Object.fromEntries(
    fields.concat('fw.legend').map((k,i) => [k,language[i]||author.get(from+8)]));
// Keep the two bands in a single history as in a populated dictionary.
const en = {...dict(english,94),first:'§cRead page 250',second:'§eRead page 410'}, es = {back:'Volver',...dict(spanish,560)};
saved.set(250,'§c阅读第 250 页'); saved.set(410,'§e阅读第 410 页');
const ui = `import { t, fmt } from './core.js';
export const AMOUNTS = [0, 5];
export function amountLabels(p) { return AMOUNTS.map(v => v ? fmt(v) : t(p, 'none')); }`;
const lang = rows => mark+[...rows].sort(([a],[b])=>a-b)
    .map(([n,s]) => key(n)+'='+s+'\n').join('');
const script = 'const en = '+JSON.stringify(en)+', es = '+JSON.stringify(es)+'; export const L = {en,es};';

const npc = `import { t, ICON } from './core.js';
import { menu } from './ui.js';
import { rebuildCasino } from './builder.js';
export async function casinoMenu(p) {
    const canBuild = p.admin, btn = [];
    if (!p.open) return menu(p, 'Start', '', [[t(p, 'back'), ICON.exit]]);
    if (canBuild) btn.push([t(p, 'casino.rebuild'), ICON.vault]);
    btn.push([t(p, 'back'), ICON.exit]);
    const c = await menu(p, 'Guide', '', btn);
    if (c < 0) return;
    else if (c === 3 && canBuild) {
        const ok = await menu(p, t(p, 'casino.rebuild'), t(p, 'casino.rebuild_warn'), [[t(p, 'casino.rebuild'), ICON.vault], [t(p, 'back'), ICON.exit]]);
        if (ok === 0) rebuildCasino(p);
    }
}`;
const dice = `import { ModalFormData } from '@minecraft/server-ui';
import { t } from '../core.js';
import { amountLabels } from '../ui.js';
export function amountsForm(p) {
    const f = new ModalFormData();
    f.dropdown(t(p, 'amount'), amountLabels(p), { defaultValueIndex: 1 });
    return f;
}`;

module.exports=async (NS,MemFS,check)=>{
    async function convert(omit,opt={}) {
        const zh=new Map(opt.map || saved);
        for (const n of omit) zh.delete(n);
        const codeIn=opt.actions ? script.replace('const en = {','const en = {back:"Back",') : script;
        const files=[
            ['BP/manifest.json',manifest('data',1, opt.v)], ['RP/manifest.json',manifest('resources',2)],
            [path+'lang.js',opt.code || codeIn], [path+'ui.js',opt.ui || ui],
            [text+'zh_CN.lang',opt.saved || lang(zh)]
        ];
        if (opt.actions) {
            files.push([path+'npcs.js',npc],[path+'games/dice.js',dice]);
        }
        if (opt.bi) files.push([text+'en_US.lang',lang(author)]);
        if (opt.fr) files.push([text+'fr_FR.lang',lang(opt.fr)]);
        const fs=new MemFS(files);
        const result=await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opt.options});
        const data=f=>fs.files.get(text+f+'.lang');
        const code=fs.files.get(path+'lang.js');
        const regs=new Map([...code.matchAll(/\["([^"]*)","(script\.lang\.str(?:_\d+)?)"\]/g)].map(m=>[m[1],m[2]]));
        return {code,regs,book:result.workbook['strings.csv'],source:data('en_US'),
            npc:fs.files.get(path+'npcs.js'),dice:fs.files.get(path+'games/dice.js'),
            output:data('zh_CN'),zh:NS.parseLang(data('zh_CN')),eng:NS.parseLang(data('en_US'))};
    }
    const intact=(r,n,val)=>r.regs.get(author.get(n))===key(n) && r.eng.get(key(n))===author.get(n) && r.zh.get(key(n))===val;
    const complete=await convert([]);
    check('#473 full Chinese history keeps both sides', [...author.keys()].every(n=>intact(complete,n,saved.get(n))));
    for (const gap of [[563],[98],[564],[97],[98,99],[559],[562,564],[559,564,565]]) {
        let output;
        for (let round=0;round<3;round++) {
            const r=await convert(gap,{saved:output});
            const label='#473 missing '+gap.join('/')+' round '+round;
            check(label+' original for gaps',gap.every(n=>intact(r,n,author.get(n))));
            check(label+' keep other translations', [...author.keys()].every(n=>gap.includes(n)||intact(r,n,saved.get(n))));
            output=r.output;
        }
    }
    for (const [missing,changed] of [[563,564],[98,97],[564,563],[97,98]]) {
        const map=new Map(saved).set(changed,'用户自定 '+changed);
        const r=await convert([missing],{map});
        check('#473 keep manual '+changed, intact(r,changed,map.get(changed)) && intact(r,missing,author.get(missing)));
    }
    const edited = new Map(saved).set(565,'请确认会替换原来的物品').set(564,'重新建设');
    edited.delete(563);
    const custom = lang(edited).replace('=重新建设','=重新建设\t# note').replaceAll('\n','\r\n');
    const output = await convert([],{saved:custom});
    check('#473 preserve edited title, warning and comment', intact(output,563,author.get(563)) &&
        intact(output,564,edited.get(564)) && intact(output,565,edited.get(565)) &&
        output.output.includes('=重新建设\t# note'));
    const blank=await convert([],{map:new Map(saved).set(563,'')});
    check('#473 explicit blank stays with its own key',blank.zh.get(key(563))==='' &&
        blank.regs.get(author.get(563))===key(563));
    const old=new Map(saved);
    for (let n=559;n<=568;n++) old.set(n,'Earlier rules '+n);
    old.set(563,'Gold x4, blue x2, A = 4, B = 2.');
    old.set(562,old.get(563)+'\\n'+old.get(564));
    for (const gap of [[98],[98,99]]) {
        const r=await convert(gap,{map:old});
        check('#473 earlier English '+gap.join('/'),intact(r,97,old.get(97)) && gap.every(n=>intact(r,n,author.get(n))));
    }
    // The first import may already have been made in an earlier version.
    for (const [bad,from,good] of [[98,97,97],[563,564,564],[559,563,563]]) {
        const prior=new Map(saved).set(bad,author.get(from)).set(good,'手改 '+good);
        const r=await convert([],{map:prior,actions:true});
        const tag='#473 retained fallback '+bad;
        check(tag+' same stored value and manual neighbour',intact(r,bad,author.get(from)) && intact(r,good,prior.get(good)));
        const title=bad===98?'casino.rebuild':'back';
        check(tag+' local display only',bad===563 ?
            r.dice.includes('__lfmcBetOptions(p, amountLabels(p))') && r.dice.includes('[["-- sin apuesta --",["zh_cn"]]]') &&
                !r.npc.includes('__lfmcCasinoAction') :
            r.npc.includes('__lfmcCasinoAction(p, \''+title+'\')') &&
                r.npc.includes(JSON.stringify([title,author.get(bad),author.get(bad),['zh_cn']])) &&
                !r.dice.includes('__lfmcBetOptions'));
        const retained=await convert([],{saved:r.output,actions:true});
        check(tag+' consecutive conversion',intact(retained,bad,author.get(from)) &&
            intact(retained,good,prior.get(good)) && retained.npc===r.npc && retained.dice===r.dice);
        const edited=await convert([],{map:new Map(prior).set(bad,author.get(from)+'!'),actions:true});
        check(tag+' similar user edit is distinct',!edited.npc.includes('__lfmcCasinoAction') && !edited.dice.includes('__lfmcBetOptions'));
    }
    const displaced=new Map(saved).set(98,english[3]).set(563,spanish[4]);
    const mixed=await convert([],{map:displaced,actions:true});
    check('#473 separate consumer guards for simultaneous conflicts',mixed.npc.includes('__lfmcCasinoAction') &&
        mixed.dice.includes('__lfmcBetOptions') && intact(mixed,98,english[3]) && intact(mixed,563,spanish[4]));
    for (const [name,options] of Object.entries({
        unmarked:{saved:lang(displaced).slice(mark.length)},
        duplicate:{saved:lang(displaced)+key(98)+'='+english[3]+'\n'},
        foreign:{fr:new Map([[98,'Rebâtir']])},
        otherVersion:{v:1},
        alternate:{ui:ui.replace('./core.js','./other.js')}
    })) {
        const other=await convert([],{map:displaced,actions:true,...options});
        check('#473 no displaced route on '+name,!other.npc.includes('__lfmcCasinoAction') && !other.dice.includes('__lfmcBetOptions'));
    }
    // A genuine fallback on its own key is not a missing translation.
    // Keep the existing export order and workbook attribution.
    for (const list of [[97],[564],[97,98,99],[563,564,565]]) {
        const map=new Map(saved);
        for (const n of list) map.set(n,author.get(n));
        const r=await convert([],{map}), original=await convert([],{map,v:1});
        check('#473 no reordering for '+list,r.source===original.source && r.book===original.book &&
            r.code===original.code && r.output===original.output);
    }
    // Compare against the unmodified alignment path on a different pack version.
    const partial=new Map(saved);
    partial.delete(563);
    const unmarked=lang(partial).slice(mark.length);
    for (const [name,opts] of Object.entries({
        unmarked:{saved:unmarked},
        duplicate:{saved:lang(partial)+key(564)+'=手写动作\n'},
        conflicting:{map:new Map(partial).set(568,'Elsewhere')},
        anotherLanguage:{fr:new Map([[564,'Reconstruire']])},
        alternate:{ui:ui.replace('./core.js','./other.js')},
        otherDefault:{ui:ui.replace('[0, 5]','[1, 5]')},
        mismatch:{code:script.replace('REBUILD / UPDATE CASINO','Build a hotel')},
        differentOwner:{code:script.replace('{en,es}', '{en:es,es:en}')},
        changedSlot:{code:script.replace('"casino.rebuild":','"other":')},
        bilingual:{bi:true}, split:{options:{splitNewlines:true}},
        fields:{options:{scriptLangFields:'other'}},off:{options:{injectRuntime:false}}
    })) {
        const a=await convert([563],opts), b=await convert([563],{...opts,v:1});
        check('#473 leave '+name+' alone',a.code===b.code && a.output===b.output);
    }
};
