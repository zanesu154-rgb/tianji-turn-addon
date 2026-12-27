'use strict';

const vm = require('node:vm');

const folder = 'BP/scripts/casino/', texts = 'RP/texts/';
const marker = '## ==== addon-i18n ====\n';
const en = '-- no bet --', es = '-- sin apuesta --';
const source = [en, es], normal = ['-- 先看看 --', '-- 这次跳过 --'];
const rule = 'Gold x4, Green x1, Star = repeat, Cross = stop.';
const keys = ['script.lang.str_97', 'script.lang.str_563'];
const lang = (pair, mark = true) => (mark ? marker : '') + pair.map((s,i) =>
    s == null ? '' : keys[i]+'='+s+'\n').join('');
const manifest = (type, id, v=0) => JSON.stringify({
    format_version: 2, header: { name:type, description:type, version:[2,7,v],
        uuid:'acfeade0-dddd-4222-bbbb-0123456789a'+id }, modules:[{type}]
});
const ui = `import { t, fmt } from './core.js';
export const AMOUNTS = [0, 5, 10];
export function amountLabels(p) { return AMOUNTS.map(v => (v ? fmt(v) : t(p, 'none'))); }`;
const imports = `import { ModalFormData } from '@minecraft/server-ui';
import { t } from '../core.js';
import { amountLabels } from '../ui.js';
`;
const games = {
    shared: `const R_GROUPS = [['group',['red','black']]];
export function playRoulette(pp) {
  const f = new ModalFormData().title(t(pp, 'game.roulette'));
  R_GROUPS.forEach(([key, types]) => {
    f.dropdown(t(pp, key), [t(pp, 'none'), ...types.map(k => t(pp, 'rl.t.' + k))], { defaultValueIndex: 0 });
    f.dropdown(t(pp, 'amount'), amountLabels(pp), { defaultValueIndex: 1 });
  });
  return f;
}`,
    dice: `export function amountsForm(p) {
  const f = new ModalFormData();
  f.dropdown(t(p, 'amount'), amountLabels(p), { defaultValueIndex: 1 });
  return f;
}`,
    cards: `export function playBaccarat(p) {
  const f = new ModalFormData().title(t(p, 'game.baccarat'))
    .dropdown(t(p, 'bac.f_player'), amountLabels(p), { defaultValueIndex: 1 });
  return f;
}`
};

module.exports = async (NS, MemFS, check) => {
    async function convert(pair, { version, helper=ui, name='none', mark=true, previous, duplicate=false,
        extra, rename, options={}, balance=false }={}) {
        const histories = previous || [lang(source,mark), lang(pair,mark)+(duplicate?keys[1]+'='+rule+'\n':'')];
        const files = [
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [folder+'lang.js', `const en = { ${name}: '${en}' }, es = { ${name}: '${es}' };
export const L = { en, es };`], [folder+'ui.js', helper],
            [texts+'en_US.lang', histories[0]], [texts+'zh_CN.lang', histories[1]]
        ];
        for (const [id, code] of Object.entries(games)) {
            const script = imports + code;
            files.push([folder+'games/'+id+'.js',rename ? rename(script) : script]);
        }
        if (balance) {
            const mapped = new Map(files);
            const enLine='Chips: §a{0}§r   Cash: §2{1}§r', esLine='Fichas: §a{0}§r   Efectivo: §2{1}§r';
            files.push([folder+'lang.js',mapped.get(folder+'lang.js').replace('en = {',"en = { balance:'"+enLine+"',")
                .replace('es = {',"es = { balance:'"+esLine+"',")]);
            files.push([folder+'ui.js',helper+`
import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`]);
            files.push([folder+'games/dice.js',mapped.get(folder+'games/dice.js')+`
import { menu, balanceLine } from '../ui.js';
export async function playCraps(p, ent) {
  const body = [balanceLine(p), '', p.note].join('\\n');
  const c = await menu(p, t(p, 'game.craps'), body, []);
  return c;
}`]);
            files.push([texts+'en_US.lang',histories[0]+'script.lang.str_161='+enLine+'\nscript.lang.str_620='+esLine+'\n']);
            files.push([texts+'zh_CN.lang',histories[1]+'script.lang.str_161=英 §a%1$s§r §2%2$s§r\nscript.lang.str_620=西 §2%2$s§r §a%1$s§r\n']);
        }
        if (extra) files.push([texts+'fr_FR.lang',lang(extra)]);
        const mem = new MemFS(files);
        await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN',...(extra?['fr_FR']:[])], ...options});
        const get = path => mem.files.get(folder+path);
        const saved = ['en_US','zh_CN'].map(s=>mem.files.get(texts+s+'.lang'));
        const code = Object.keys(games).map(id=>get('games/'+id+'.js'));
        return { dict:get('lang.js'), helper:get('ui.js'), code, saved, zh:NS.parseLang(saved[1]) };
    }
    function display(result, side, locale) {
        const rows=[], calls=[];
        const box = vm.createContext({
            fmt:v=>'$'+v,
            t:(p,k)=>{ calls.push(k); return box.L[p.lang][k] || k; },
            ModalFormData: class {
                title(){ return this; }
                dropdown(_,values,settings){ rows.push([values,settings.defaultValueIndex]); return this; }
            }
        });
        for (const [i,code] of [result.dict,result.helper,...result.code].entries()) {
            const ast=acorn.parse(code,{sourceType:'module',ecmaVersion:'latest'});
            const body=ast.body.filter(n=>n.type!=='ImportDeclaration')
                .map(n=>code.slice(n.declaration?.start??n.start,n.end)).join('\n');
            const name=['L','amountLabels','playRoulette','amountsForm','playBaccarat'][i];
            vm.runInContext('{\n'+body+'\nglobalThis.'+name+'='+name+';\n}',box,{timeout:1000});
        }
        const p={lang:side?'es':'en',clientSystemInfo:{locale}};
        box.playRoulette(p);
        box.amountsForm(p);
        box.playBaccarat(p);
        return { rows, calls };
    }
    const shows = (data,side,locale,literal) => {
        const {rows,calls}=display(data,side,locale);
        return rows.length===4 && calls.filter(s=>s==='none').length===4 && rows.every(([[label,...rest],idx],i)=>
            (literal ? label===source[side] : label?.rawtext?.[0]?.translate===keys[side]) &&
            idx===(i?1:0) && rest.join('/')===(i?'$5/$10':'rl.t.red/rl.t.black'));
    };
    for (const bad of [0,1]) {
        const values=[...normal];
        values[bad]=rule;
        let previous;
        for (let round=0;round<=2;round++){
            const result=await convert(values,{previous});
            const desc='#469 '+(bad?'es':'en')+' round '+round+' ';
            check(desc+'preserve source and editable history',keys.every((k,i)=>
                NS.parseLang(result.saved[0]).get(k)===source[i] && result.zh.get(k)===values[i]));
            check(desc+'skip the rule in the zero option only for the affected locale',
                shows(result,bad,'zh-CN',true) && shows(result,bad,undefined,true));
            check(desc+'keep the other author and other locales',
                shows(result,1-bad,undefined,false) && shows(result,bad,'en_US',false));
            previous=result.saved;
        }
    }
    const combined=await convert([normal[0],rule],{balance:true});
    check('#469 apply balance and zero-option displays to the same game script',
        combined.code[1].includes('__lfmcMapBalance') && shows(combined,1,'zh_CN',true));
    const mixed=await convert([normal[0],rule],{extra:['Aucun pari','Passer']});
    check('#469 valid French label remains active beside an unsafe Chinese one',
        shows(mixed,1,'fr_FR',false) && shows(mixed,1,'ZH_cn',true));
    const safe=await convert(['先旁观 x4','-- 保留 x1 --']);
    check('#469 keep manual labels with just one multiplier',
        shows(safe,0,'zh_CN',false) && shows(safe,1,undefined,false));
    const preserved=await convert(['-- x1 = x4 = --','x1, x4 = try again']);
    check('#469 retain a deliberate label and a single equation',
        shows(preserved,0,'zh_CN',false) && shows(preserved,1,'zh_CN',false));
    for (const [id,args] of Object.entries({
        version:{version:1}, unmarked:{mark:false}, duplicate:{duplicate:true},
        otherField:{name:'other'}, helper:{helper:ui.replace("'none'","'other'")},
        otherImport:{rename:s=>s.replace('../ui.js','../another.js')},
        helperImport:{helper:ui.replace('./core.js','./other.js')},
        gameImport:{rename:s=>s.replace('../core.js','../other.js')},
        otherZero:{helper:ui.replace('[0,','[1,')},
        otherFormat:{helper:ui.replace('fmt(v)','t(p, v)')},
        otherForm:{rename:s=>s.replace('new ModalFormData()', 'new SomeOtherForm()')},
        otherGame:{rename:s=>s.replace(/function \w+\(/,'function anotherGame(')},
        localHelper:{rename:s=>s.replace('const f =','const amountLabels = p => [p]; const f =')},
        localTranslation:{rename:s=>s.replace('const f =','const t = () => 0; const f =')},
        localModal:{rename:s=>s.replace('const f =','const ModalFormData = Other; const f =')},
        runtimeOff:{options:{injectRuntime:false}}
    })) {
        const r=await convert([normal[0],rule],args);
        check('#469 leave an unverified option alone '+id,r.code.every(s=>!s.includes('__lfmcBetOptions')));
    }
};
