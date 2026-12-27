'use strict';

const vm = require('node:vm');
const dir = 'BP/scripts/casino/', rp = 'RP/texts/';
const manifest = (type, i, patch=0) => JSON.stringify({
    format_version:2, header:{ name:type, description:type, version:[2,7,patch],
        uuid:'acfeade0-bbba-4456-bbbb-0123456789b'+i }, modules:[{type}]
});
const marker='## ==== addon-i18n ====\n';
const fields=['back','casino.rebuild','casino.rebuild_warn'];
const ids=[22,36,37,42,53,54,61,70,81,82,83,84].map(n=>'script.lang.str_'+n);
const source=['Back','REBUILD / UPDATE CASINO','Rebuilds the casino in the same place. Everything inside is replaced.',
    'Volver','RECONSTRUIR / ACTUALIZAR CASINO','Reconstruye el casino en el mismo lugar. Todo lo de adentro se reemplaza.',
    'Tabla de premios','Wheel rules','Reglas','Azul','§7Color = premio:','Wheel detail'];
const valid=['返回甲','重建甲','警告甲','返回乙','重建乙','警告乙'];
const back='Other people can place bets.', title='Free daily spin in Minecraft.';
const warning='Pick a horse (x3 = 3 times the bet).', rest='Other players can join the race.';
const rules='Star = blank. '+back;
const wrong=[back,title,warning+'\\n'+rest];
const details=['Blue x4, red x1, A = 1, B = 2.\\n'+title,'Red x1, blue x2, orange x10.\\n'+rules,
    rules,warning,rest,'Blue x4, red x1, A = 1, B = 2.'];
const lang=rows=>marker+rows.map((s,i)=>s==null?'':ids[i]+'='+s+'\n').join('');
const object=(words,from)=>JSON.stringify(Object.fromEntries(
    [...fields,...(from?['paytable','color.notes','rules','col.blue','fw.legend','wheel.note']:[])]
    .map((key,i)=>[key,words[from+i]])));
const dict=words=>'const en = '+object(words,0)+', es = '+object(words,3)+'; export const L = {en,es};';
const ui=`import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;
const npc=`import { t, getLang, ICON } from './core.js';
import { menu } from './ui.js';
import { casinoInfo, rebuildCasino } from './builder.js';
export async function casinoMenu(p) {
  const info_ = casinoInfo();
  if (info_) {
    const canBuild = p.allowed;
    const btn = [['One', ICON.spin], ['Two', ICON.cards], ['Three', ICON.star]];
    if (canBuild) btn.push([t(p, 'casino.rebuild'), ICON.vault]);
    btn.push([t(p, 'back'), ICON.exit]);
    const c = await menu(p, t(p, 'guide.casino'), t(p, 'casino.travel'), btn);
    if (c >= 0 && c <= 2) teleportToCasino(p, c);
    else if (c === 3 && canBuild) {
      const ok = await menu(p, t(p, 'casino.rebuild'), t(p, 'casino.rebuild_warn'), [[t(p, 'casino.rebuild'), ICON.vault], [t(p, 'back'), ICON.exit]]);
      if (ok === 0) rebuildCasino(p);
    }
    return;
  }
  const c = await menu(p, t(p, 'guide.casino'), t(p, 'casino.build_warn'), [[t(p, 'casino.build'), ICON.spin], [t(p, 'back'), ICON.exit]]);
}
export function unrelated(p) { return t(p, 'back'); }`;
module.exports=async (NS,MemFS,check)=>{
    async function convert(rows, opts={}) {
        const inputs=opts.saved || [lang(source),lang(rows.concat(details))];
        const entries=[
            ['BP/manifest.json',manifest('data',1,opts.patch)], ['RP/manifest.json',manifest('resources',2)],
            [dir+'lang.js',opts.dict||dict(source)], [dir+'ui.js',ui], [dir+'npcs.js',opts.npc||npc],
            [rp+'en_US.lang',inputs[0]], [rp+'zh_CN.lang',inputs[1]]
        ];
        if (opts.extra) entries.push([rp+'fr_FR.lang',lang(valid.concat(details))]);
        const fs=new MemFS(entries);
        const targets=['en_US','zh_CN',...(opts.extra?['fr_FR']:[])];
        await NS.runPipeline(fs,{targetLangs:targets,injectRuntime:!opts.off});
        const get=k=>fs.files.get(dir+k+'.js');
        const saved=targets.map(k=>fs.files.get(rp+k+'.lang'));
        return {dict:get('lang'),ui:get('ui'),npc:get('npcs'),saved,zh:NS.parseLang(saved[1])};
    }
    async function open(r,lang,locale,seq=[3,0],allowed=true) {
        const forms=[],events=[],sel=seq.slice();
        const box=vm.createContext({
            t:(p,k)=>box.L[p.lang||'en'][k]??k, getLang:p=>p.lang||'en',
            casinoInfo:()=>true, rebuildCasino:()=>events.push('rebuild'),
            teleportToCasino:(_,i)=>events.push('floor'+i),ICON:{vault:'vault',exit:'exit'},
            ActionFormData:class {
                constructor(){this.btn=[];}
                title(v){this.caption=v;return this;}
                body(v){this.note=v;return this;}
                button(...a){this.btn.push(a);return this;}
                show(){forms.push(this);return sel.shift();}
            }
        });
        for (const [script,name]of [[r.dict,'L'],[r.ui,'menu'],[r.npc,'casinoMenu']]) {
            const nodes=acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'}).body;
            const code=nodes.filter(n=>n.type!=='ImportDeclaration').map(n=>script.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+code+'\nglobalThis.'+name+'='+name+';\n}',box,{timeout:1000});
        }
        await box.casinoMenu({lang,clientSystemInfo:{locale},allowed});
        const [f,g]=forms;
        const controls=g?[f.btn[3][0],g.caption,g.btn[0][0],g.note,f.btn[4][0],g.btn[1][0]]:[];
        return {events,forms,controls};
    }
    function displays(out,side,override) {
        return out.controls.length===6 && out.controls.every((v,i)=>{
            const offset=[1,1,1,2,0,0][i],n=3*side+offset;
            return override.includes(offset)?(v?.text??v)===source[n]:v?.rawtext?.[0]?.translate===ids[n];
        });
    }
    for (let side of [0,1]) {
        const bad=side?'es':'en', values=valid.slice();
        values.splice(3*side,3,...wrong);
        let saved;
        for (let round=0;round<=2;round++) {
            const r=await convert(values,{saved}), label='#471 '+bad+' round '+round+' ';
            const test=await open(r,bad,'zh-CN');
            check(label+'show safe actions at the point of confirmation',
                displays(test,side,[0,1,2]) && displays(await open(r,bad,undefined),side,[0,1,2]));
            check(label+'retain the other author and unaffected locale',
                displays(await open(r,side?undefined:'es','zh_CN'),1-side,[]) && displays(await open(r,bad,'en_US'),side,[]));
            check(label+'preserve edited rows, icons and selection',
                values.every((v,i)=>r.zh.get(ids[i])===v) && test.events.join()==='rebuild' &&
                test.forms[0].btn[3][1]==='vault' && test.forms[1].btn[1][1]==='exit');
            saved=r.saved;
        }
    }
    const bad=valid.slice(0,3).concat(wrong);
    const r=await convert(bad,{extra:true});
    check('#471 preserve a second target language',displays(await open(r,'es','fr_FR'),1,[]) &&
        displays(await open(r,'es','ZH_cn'),1,[0,1,2]));
    for (let [i,values]of [0,1,2].map(i=>[i,bad.map((v,j)=>j===3+i?valid[j]:v)])) {
        const part=await convert(values);
        check('#471 preserve manual control '+i,displays(await open(part,'es',undefined),1,[0,1,2].filter(n=>n!==i)));
    }
    const [cancel,deny,travel]=await Promise.all([[3,-1],[3,0],[2]].map((seq,i)=>open(r,'es',undefined,seq,i!==1)));
    check('#471 cancel and permission checks remain effective',!cancel.events.length && !deny.events.length &&
        cancel.forms.length===2 && deny.forms.length===1 && deny.forms[0].btn.length===4 && travel.events.join()==='floor2');
    check('#471 unrelated expression untouched',r.npc.includes("function unrelated(p) { return t(p, 'back'); }"));
    // An already translated script can still retain the original registration.
    const bakedWords=valid.slice(0,3).concat(wrong,details).map(s=>s.replaceAll('\\n','\n'));
    const bakedSource=r.dict.replace(dict(source),dict(bakedWords));
    const baked=await convert(bad,{dict:bakedSource,saved:r.saved});
    const showBaked=await open(baked,'es','en_US');
    check('#471 recover the original actions if the script itself contains the bad lines',
        bakedSource!==r.dict && displays(showBaked,1,[0,1,2]) && showBaked.events.join()==='rebuild');
    check('#471 preserve the other side of a previously translated script',
        (await open(baked,'en','zh_CN')).controls.every((v,i)=>v===valid[[1,1,1,2,0,0][i]]));
    const ok=await convert(valid);
    check('#471 valid controls keep their own keys',displays(await open(ok,'en','zh_CN'),0,[]) && displays(await open(ok,'es','zh_CN'),1,[]));
    for (const [id,options] of Object.entries({
        patch:{patch:1},off:{off:true},alternate:{npc:npc.replace('./ui.js','./other.js')},
        unrelated:{npc:npc.replace('function casinoMenu','function other')},
        otherAction:{npc:npc.replace('rebuildCasino(p)','selectGame(p)')},
        otherSlot:{dict:dict(source).replaceAll('"casino.rebuild":','"other":')},
        unrelatedBinding:{dict:dict(source).replace('L = {en,es}', 'L = {en:es,es:en}')},
        renamedAction:{npc:npc.replace('function casinoMenu(p)', 'function casinoMenu(p, t)')},
        otherBuilder:{npc:npc.replace('./builder.js','./other.js')},
        otherCore:{npc:npc.replace('./core.js','./other.js')},
        changedForm:{npc:npc.replace("btn.push([t(p, 'back'),", "btn.push([t(p, 'close'),")},
        unmarked:{saved:[lang(source).slice(marker.length),lang(bad.concat(details)).slice(marker.length)]}
    })){
        const v=await convert(bad,options);
        check('#471 skip unverified form '+id,!v.npc.includes('__lfmcCasinoAction'));
    }
};
