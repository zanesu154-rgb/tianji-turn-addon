const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function ballSelection(NS, MemFS, check) {
    const dir = 'BP/scripts/', zh = 'RP/texts/zh_CN.lang', en = 'RP/texts/en_US.lang';
    const manifest = type => JSON.stringify({format_version:2, header:{
        name:type, description:type, version:[2,7,0], uuid:'44220000-2222-4333-8444-00000000000'+(type==='data'?1:2)
    }, modules:[{type}]});
    const key = 'script.i18n.str_105', name = 'script.core.str';
    const table = {
        en:{ f_ball_sel:'§fSelected ball: §e{b}', f_ready:'Ready now' },
        es:{ f_ball_sel:'§fBalón seleccionado: §e{b}', f_ready:'Ya listo' }
    };
    const header = '## ==== addon-i18n ====\n';
    const rows = (choice, first, second) => header + name+'='+first+'\n'+name+'_1='+second+'\n'+
        (choice ? key+'='+choice+'\n' : '') + 'script.i18n.str_106=Ready now\n';
    const source = rows(table.en.f_ball_sel,'Luna azul','Blue Moon');
    const chinese = rows('§f当前选择 §e{b} §r','西语月球','蓝月亮');
    const scripts = {
        'ball/i18n.js':'export const L = '+JSON.stringify(table)+';',
        'ball/core.js':`import { t } from "./i18n.js";
export const BALL_TRAITS = { "sando:moon": { name: "Luna azul", nameEn: "Blue Moon" } };
export const BALL_TYPES = Object.keys(BALL_TRAITS);
export const S = { tick: 0, players: new Map() };
export function PS(player) {
  if (!S.players.has(player.id)) S.players.set(player.id, { bagIdx: 0 });
  return S.players.get(player.id);
}
export function flashT(player, key, params, ticks = 30) { flash(player, t(player, key, params), ticks); }
export function flash(player, text, ticks = 30) {
  const s = PS(player);
  s.msg = text;
  s.msgUntil = S.tick + ticks;
}
export function actionbar(p, t) { try { (globalThis.__btaBar ?? ((q, s) => q.onScreenDisplay.setActionBar(s)))(p, t); } catch {} }`,
        'ball/items.js':`import { flashT, BALL_TYPES, BALL_TRAITS, PS, IDS } from "./core.js";
const ballName = (type, lang) => (lang === "en" ? BALL_TRAITS[type].nameEn : BALL_TRAITS[type].name);
export function onItemUse(player, item) {
  const ps = PS(player), lang = player.lang;
  switch (item.typeId) {
    case IDS.BAG: {
      if (isSneaking(player)) {
        ps.bagIdx = (ps.bagIdx + 1) % BALL_TYPES.length;
        flashT(player, "f_ball_sel", { b: ballName(BALL_TYPES[ps.bagIdx], lang) }, 40);
      }
    }
  }
}`,
        'ball/player.js':`import { S, actionbar } from "./core.js";
function updateHud(player, ps, feet) {
  const lines = [];
  let l2 = "";
  if (ps.msgUntil > S.tick) l2 = ps.msg;
  if (l2) lines.push(l2);
  const text = lines.join("\\n");
  if (text || ps._lastHud) actionbar(player, text);
  ps._lastHud = text;
}`,
        'bta/i18n.js':`const EN = {"job.on_duty":"On duty: {0}", "job.taxi":"Taxi driver"};
const ES = {"job.on_duty":"De servicio: {0}", "job.taxi":"Taxista"};
export function getLang(p) { return p.lang; }
export function t(p, k) { return (getLang(p) === 'es' ? ES : EN)[k]; }`,
        'bta/jobs.js':`import { t } from "./i18n.js";
import { addProvider } from "./hud.js";
addProvider((p) => {
  const j = job(p);
  if (!j || active(p)) return undefined;
  return { text: "§b" + t(p, "job.on_duty", t(p, "job." + j)), prio: 1 };
});`,
        'bta/hud.js':`const external = new Map();
globalThis.__btaBar = (p, text) => {
  try {
    if (typeof text !== "string" || !CFG().hud) { p.onScreenDisplay.setActionBar(text); return; }
    external.set(p.id, { text, until: now() + 40 });
    renderBar(p);
  } catch { }
};
function barText(p) {
  const lines = [];
  const top = [{ text: p.other }];
  for (const r of top.slice(0, 2)) if (!lines.includes(r.text)) lines.push(r.text);
  const ex = external.get(p.id);
  if (ex && ex.until > now() && ex.text.trim()) lines.push(ex.text);
  return lines.join("\\n");
}
function renderBar(p) { p.onScreenDisplay.setActionBar(barText(p)); }`
    };
    async function convert(cn, us, edits = {}) {
        const mem = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            ...Object.entries({...scripts,...edits}).map(([f,s])=>[dir+f,s]),[zh,cn]]);
        if (us) mem.writeText(en,us);
        const {workbook} = await NS.runPipeline(mem,{fillMissing:true,targetLangs:['en_US','es_ES','zh_CN']});
        let joined = true, result, translations = 0;
        const box = vm.createContext({
            CFG:()=>({hud:joined}), now:()=>box.S.tick, IDS:{BAG:1}, isSneaking:()=>true,
            t:(p,k,v)=>{ translations++; return table[p.lang][k].replace('{b}',()=>v.b); }
        });
        for (const [file,expose] of [['ball/i18n.js',''],['ball/core.js','S,PS,flash,flashT,actionbar,BALL_TRAITS,BALL_TYPES'],
            ['ball/items.js','onItemUse'],['ball/player.js','updateHud'],['bta/hud.js','barText,renderBar']]) {
            const code = await mem.readText(dir+file);
            const ast = acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
            const body = ast.body.filter(n=>n.type!=='ImportDeclaration')
                .map(n=>code.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+expose+'});\n}',box,{timeout:1000});
        }
        const bar = box.__btaBar;
        function show(lang,locale,hud='off') {
            joined = hud === 'on';
            box.__btaBar = hud === 'absent' ? undefined : bar;
            const p = {id:lang,lang,other:'123',clientSystemInfo:{locale},
                onScreenDisplay:{setActionBar(v){ result = JSON.parse(JSON.stringify(v)); }}};
            const ps = box.PS(p);
            box.S.tick=7;
            translations=0;
            result=undefined;
            box.onItemUse(p,{typeId:1});
            box.updateHud(p,ps);
            assert.equal(translations,1);
            assert.equal(ps.msgUntil,47);
            assert.equal(ps._lastHud,ps.msg);
            if (joined) assert.equal(box.barText(p),'123\n'+ps.msg);
            const display = result;
            box.flash(p,ps.msg);
            box.__btaBar=undefined;
            box.updateHud(p,ps);
            assert.equal(result,ps.msg,'identical text from a plain flash');
            return display;
        }
        return {show,cn:await mem.readText(zh),us:await mem.readText(en),workbook};
    }
    const message = (id,label) => ({translate:id,with:{rawtext:[label]}});
    for (const both of [true,false]) {
        let cn=chinese, us=source;
        for (let i=0;i<3;i++) {
            const out=await convert(cn,both?us:null);
            for (const file of Object.values(out.workbook)) assert.ok(!file.includes('.lfmc_selection_'),'automatic fallback in workbook');
            cn=out.cn;
            us=out.us;
            for (const lang of ['en','es']) {
                const label={translate:name+(lang==='en'?'_1':'')};
                const node=message(key,label);
                const original=table[lang].f_ball_sel.replace('{b}',lang==='en'?'Blue Moon':'Luna azul');
                for (const hud of ['off','absent','on']) {
                    const expected=hud==='on'?[{text:'123'},{text:'\n'},node]:[node];
                    assert.deepEqual(out.show(lang,'zh-CN',hud),{rawtext:expected});
                }
                assert.equal(out.show(lang,'en_US'),original);
                const legacy=out.show(lang,undefined).rawtext[0];
                assert.deepEqual(legacy,message(legacy.translate,label));
                assert.equal(NS.parseLang(cn).get(legacy.translate),'§f当前选择 §e%1$s §r');
                assert.equal(NS.parseLang(us).get(legacy.translate),table[lang].f_ball_sel.replace('{b}','%1$s'));
            }
        }
        check('#422 背包切球的动作栏、组合 HUD、无 locale 及两轮回填 '+(both?'双语':'仅中文'),true);
    }
    const original = '§fSelected ball: §eBlue Moon';
    const items='ball/items.js', core='ball/core.js', player='ball/player.js', dictionary='ball/i18n.js';
    for (const [label,cn,edits,us] of [
        ['提示缺行',rows(null,'西语月球','蓝月亮')],
        ['重复译文',chinese+key+' = 另一行 {b}\n'],
        ['额外插槽',chinese.replace('{b}','{b} {extra}')],
        ['重复插槽',chinese.replace('{b}','{b} {b}')],
        ['转义的占位符',chinese.replace('{b}','%%1$s')],
        ['未知百分号',chinese.replace('{b}','{b} %s')],
        ['来源冲突',chinese,{},source.replace('Selected ball','Selected item')],
        ['重复原文',chinese,{},source+key+'='+table.en.f_ball_sel+'\n'],
        ['同文异字段',chinese,{[dictionary]:scripts[dictionary].replaceAll('f_ball_sel','other')}],
        ['其他状态表',chinese,{[core]:scripts[core].replaceAll('S.players','S.reserves').replace('players: new Map()', 'reserves: new Map()')}],
        ['不同词典',chinese,{[core]:scripts[core].replace('./i18n.js','./another.js')}],
        ['不同背包来源',chinese,{[items]:scripts[items].replace('./core.js','./another.js')}],
        ['注释中的背包调用',chinese,{[items]:scripts[items].replace('flashT(player,','/* flashT(player, "f_ball_sel", { b: ballName(BALL_TYPES[ps.bagIdx], lang) }, 40) */ flashT( player,')}],
        ['不同的显示函数',chinese,{[player]:scripts[player].replace('./core.js','./another.js')}]
    ]) {
        const out=await convert(cn,us||source,edits);
        assert.equal(out.show('en','zh_CN'),original,label);
        assert.ok(!out.cn.includes('.lfmc_selection_'),label);
    }
    check('#422 无法确认背包、词典、动作栏或唯一译文时保留原文',true);
    const moved=await convert(chinese.replace('§f当前选择 §e{b} §r','§e%1$s §f100%%'),source);
    assert.equal(NS.parseLang(moved.cn).get(key),'§e%1$s §f100%%');
    assert.deepEqual(moved.show('es','zh_CN'),{rawtext:[message(key,{translate:name})]});
    const alias=key+'.lfmc_selection_en';
    const manual=await convert(chinese+alias+'=独立译文\n',source);
    assert.equal(NS.parseLang(manual.cn).get(alias),'独立译文');
    assert.equal(manual.show('en',undefined),original);
    assert.deepEqual(manual.show('es','zh_CN'),{rawtext:[message(key,{translate:name})]});
    check('#422 保留手写别名、参数换位及转义百分号',true);
    for (const lang of ['en','es']) {
        const missing=name+(lang==='en'?'_1':'');
        const partial=chinese.split('\n').filter(x=>!x.startsWith(missing+'=')).join('\n');
        const out=await convert(partial,source);
        const labels=NS.parseLang(out.cn);
        const prompt=out.show(lang,'zh_CN').rawtext[0];
        assert.equal(prompt.translate,key);
        const arg=prompt.with.rawtext[0];
        assert.equal(arg.translate ? labels.get(arg.translate) : arg.text,lang==='en'?'Blue Moon':'Luna azul');
        const other=lang==='en'?'es':'en';
        const otherKey=name+(other==='en'?'_1':'');
        assert.deepEqual(out.show(other,'zh_CN'),{rawtext:[message(key,{translate:otherKey})]});
        assert.equal(labels.get(otherKey),other==='en'?'蓝月亮':'西语月球');
    }
    check('#422 英西球名各自回退，已译提示和另一侧球名不受影响',true);
};
