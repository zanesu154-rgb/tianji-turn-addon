const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function menuBalances(NS, MemFS, check) {
    const dir = 'BP/scripts/casino/', prefix = 'RP/texts/';
    const manifest = (type, id) => JSON.stringify({
        format_version: 2,
        header: {name: type, description: type, version:[2,7,0], uuid:'9a837634-4011-4432-95dd-b8198f9872d'+id},
        modules: [{type}],
    });
    const keys = ['script.lang.str_161','script.lang.str_620'];
    const source = ['Chips: §a{0}§r   Cash: §2{1}§r','Fichas: §a{0}§r   Efectivo: §2{1}§r'];
    const target = ['英 §a%1$s§r §2%2$s§r','西 §2%2$s§r §a%1$s§r'];
    const lang = list => '## ==== addon-i18n ====\n'+keys.map((k,i) => list[i] ? k+'='+list[i]+'\n' : '').join('');
    const ui = `import { ActionFormData } from '@minecraft/server-ui';
export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [label, icon] of buttons) f.button(label, icon);
  return f.show(p);
}`;
    const main = `import { menu, balanceLine } from '../ui.js';
export async function playCraps(p, ent) {
  const body = [balanceLine(p), '', p.note].join('\\n');
  const btn = [['A','one'], ['B','two']];
  const c = await menu(p, t(p, 'game.craps'), body, btn);
  return c;
}
export async function playLuckyDice(p, ent) {
  const last = p.note;
  const c = await menu(p, t(p, 'game.lucky_dice'), balanceLine(p) + '\\n\\n' + last, [['A','one'], ['B','two']]);
  return c;
}
export async function unrelated(p) {
  const last = p.note;
  const c = await menu(p, t(p, 'game.craps'), balanceLine(p) + '\\n\\n' + last, []);
  return c;
}`;
    const npc = `import { menu, balanceLine } from './ui.js';
export async function bankMenu(p) {
  const c = await menu(p, t(p, 'bank.title'), t(p, 'bank.body') + '\\n' + balanceLine(p), []);
  return c;
}`;
    async function convert(values, helper = ui, game = main) {
        const fs = new MemFS([
            ['BP/manifest.json',manifest('data',1)], ['RP/manifest.json',manifest('resources',2)],
            [dir+'lang.js',`const en={balance:'${source[0]}'}, es={balance:'${source[1]}'}; export const L={en,es};`],
            [dir+'ui.js',helper], [dir+'games/dice.js',game], [dir+'npcs.js',npc],
            [prefix+'en_US.lang',lang(source)], [prefix+'zh_CN.lang',lang(values)],
        ]);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],fillMissing:true});
        return fs.files;
    }
    const plain = (m,tbl) => typeof m === 'string' ? m : m.rawtext ? m.rawtext.map(x=>plain(x,tbl)).join('')
        : m.text ?? tbl.get(m.translate).replace(/%(\d+)\$s/g,(_,i)=>m.with[i-1]);
    async function run(files, language, locale) {
        const reads = [], views = [];
        class ActionFormData {
            title() { return this; }
            body(value) { this.value = value; this.icons = []; return this; }
            button(label, icon) { this.icons.push(icon); return this; }
            show() { views.push(JSON.parse(JSON.stringify([this.value,this.icons]))); return 1; }
        }
        const box = vm.createContext({ActionFormData,fmt:x=>'$'+x,
            chips:()=>{ reads.push('chips');return 121; },cash:()=>{ reads.push('cash');return 5000; },
            t:(p,k,...args)=>(box.L[p.lang === 'es' ? 'es' : 'en'][k] ?? k).replace(/\{(\d+)\}/g,(_,i)=>args[i]),
        });
        for (const [file,exports] of [['lang','L'],['ui','menu,balanceLine'],['games/dice','playCraps,playLuckyDice,unrelated'],['npcs','bankMenu']]) {
            const js = files.get(dir+file+'.js');
            const ast=acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            const body = ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>js.slice(n.declaration?.start ?? n.start,n.end)).join('\n');
            vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+exports+'})}',box,{timeout:1500});
        }
        const i = language === 'es' ? 1 : 0;
        const original = source[i].replace('{0}','$121').replace('{1}','$5000');
        const p = {lang: language, note:original, clientSystemInfo:{locale}};
        for (const name of ['playCraps','playLuckyDice','bankMenu','unrelated']) assert.equal(await box[name](p),1);
        assert.deepEqual(reads,Array(4).fill(['chips','cash']).flat());
        assert.deepEqual(views.map(([,icons])=>icons),[['one','two'],['one','two'],[],[]]);
        const tbl = NS.parseLang(files.get(prefix+'zh_CN.lang'));
        const values = views.map(([v])=>plain(v,tbl));
        const refs = views.map(([v])=>(v.rawtext || []).filter(x=>keys.includes(x.translate)));
        return {values,refs,original};
    }
    for (const missing of [-1,0,1]) {
        const fs = await convert(target.map((s,i)=>i===missing?'':s));
        for (const author of ['en','es']) {
            const i = author==='es'?1:0, ok = missing!==i;
            const {values,refs,original}=await run(fs,author);
            const label = ok ? (i?'西 §2$5000§r §a$121§r':'英 §a$121§r §2$5000§r') : original;
            const tail = '\n\n'+original;
            check('#199 balance menu '+author+' missing '+missing+' keeps two amounts, separate player text and unrelated calls',
                values.join('|')===[label+tail,label+tail,'bank.body\n'+label,original+tail].join('|') &&
                refs.every((r,j)=>ok && j<3 ? r.length===1 && r[0].translate===keys[i] && r[0].with.join()==='$121,$5000' : !r.length));
        }
    }
    const full=await convert(target);
    const other=await run(full,'es','en-US'), zh=await run(full,undefined,'ZH-CN');
    check('#199 route selection respects locale and the default author',other.refs.every(r=>!r.length) &&
        zh.refs[0][0]?.translate===keys[0]);
    const bad=await convert(['broken %1$s§r','bad %2$s %2$s§r']);
    const unknown=await convert(target,ui.replace('fmt(cash(p))','fmt(100)'));
    const foreign=await convert(target,ui,main.replace('../ui.js','../other.js'));
    check('#199 invalid placeholders, changed balance helper and unrelated imports decline adaptation',
        [bad,unknown,foreign].every(f=>!f.get(dir+'games/dice.js').includes('__lfmcMapBalance')));
};
