'use strict';

const vm = require('node:vm');

// Synthetic 2.7.0 fixture. Spaced format anchors reproduce the drift in
// the old Chinese-only table, without including a third-party world.
const base = 'BP/scripts/casino/', texts = 'RP/texts/', mark = '## ==== addon-i18n ====\n';
const manifest = (type,v=0,uuid=type==='data'?'2155':'2156') => JSON.stringify({
    format_version:2, header:{ name:type, description:type, version:[2,7,v],
        uuid:uuid+'ace0-dddd-4222-bbbb-0123456789ab' }, modules:[{type}]
});
const key = n => 'script.lang.str' + (n ? '_'+n : '');
const labels = [['Blue','Green','Purple','Orange','Gold'],['Azul','Verde','Morado','Naranja','Dorado']];
const colors = ['blue','green','purple','orange','gold'];
const rows = new Map([[103,'蓝色'],[104,'绿色'],[105,'紫色'],[106,'橙色'],[107,'金色'],
    [108,'§a阅读说明：{0}'],[235,'§b第一页 {1}'],[377,'§e第二页 {2}'],[552,'§9其他游戏 {3}'],
    [569,'下注六匹赛马之一。'],[570,'绿色'],[571,'紫色'],[572,'另一条长说明文本。'],[573,'§a活动规则 {5}']]);
const indices = Array.from({length:574},(_,n) => n);
const old = mark + indices.map(n => key(n)+'='+(rows.get(n) || 'Stable helper '+n)+'\n').join('');
const names = list => Object.fromEntries([...list.map((v,i) => ['col.'+colors[i],v]),['color.green',list[1]]]);
const en = {
    ...Object.fromEntries(indices.filter(n => !rows.has(n)).map(n => ['stable'+n,'Stable helper '+n])),
    ...names(labels[0]), help:'§aRead instructions: {0}', more:'§bFirst page {1}', next:'§eSecond page {2}',
    last:'§9Another game {3}', intro:'Play horse racing', guide:'Purchase three bingo cards',
    book:'Drawn numbers', more2:'Other features', anchor:'§aEvent rules {5}'
};
const fields = 'const en='+JSON.stringify(en)+'; const es='+JSON.stringify(names(labels[1]))+'; export const L={en,es};';
const game = `import { t } from '../core.js';
import { ModalFormData } from '@minecraft/server-ui';
import { CFG } from '../config.js';
export async function playFortune(p, ent) {
  const W = CFG.wheel;
  await sharedLoop(p, ent, 'fortune_wheel', pp => 'Entry', pp => 'History',
    async (pp, prev) => {
      const v = W.choices.map((_, i) => i === 0 ? 2 : 0);
      const f = new ModalFormData().title(t(pp, 'game.fortune_wheel'));
      W.choices.forEach((c, i) => f.dropdown(\`\${COLC[W.colors[c]]}■ \${t(pp, 'col.' + W.colors[c])} §r= §ex\${c}§r\`, amountLabels(pp), { defaultValueIndex: v[i] ?? 0 }));
      return show(pp, f);
    });
}`;

async function display(result, lang) {
    const choices = [1,2,5,10,20], calls = [];
    const wheel = { choices, colors: Object.fromEntries(choices.map((v,i) => [v, colors[i]])) };
    const box = {
        CFG: { wheel }, COLC: { blue:'§9', green:'§a', purple:'§5', orange:'§6', gold:'§e' }, lang,
        ModalFormData: class {
            title() { return this; }
            dropdown(...args) { calls.push(args); return this; }
        },
        sharedLoop: (p,ent,id,start,past,draw) => draw(p),
        amountLabels: () => ['1','5'], show: () => {}
    };
    const code = '{\n' + result.dic.replace('export const L', 'const L') + '\nglobalThis.dict=L; }\n' +
        '\nfunction t(p,id) { return dict[p.lang][id] || id; }\n' +
        result.shared.replace(/^import .*$/gm, '').replace('export async', 'async');
    await vm.runInNewContext(code + '\nplayFortune({lang}, {});', box, {
        timeout: 1500, contextCodeGeneration: { strings:false, wasm:false }
    });
    return calls.map(([label,values,options]) => {
        const parts = label.rawtext[0].with.rawtext;
        const id = parts[1].rawtext[0].translate;
        return [id,result.b.get(id),parts[0].text,parts[2].text,values.join(','),options.defaultValueIndex];
    });
}

module.exports = async (NS,MemFS,check) => {
    async function run({caller=game,dict=fields,zh=old,opts={},more=[],version=0}={}) {
        const mem = new MemFS([['BP/manifest.json',manifest('data',version)],['RP/manifest.json',manifest('resources')],
            [base+'lang.js',dict],[base+'games/shared.js',caller],[texts+'zh_CN.lang',zh],...more]);
        const {ctx} = await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...opts});
        const dic = await mem.readText(base+'lang.js'), shared = await mem.readText(base+'games/shared.js');
        const cn = await mem.readText(texts+'zh_CN.lang'), en = await mem.readText(texts+'en_US.lang');
        const a = NS.parseLang(en), b = NS.parseLang(cn);
        const value = s => b.get(ctx.dedupe.get('script\0'+s));
        return {en,cn,dic,shared,a,b,value};
    }
    const replace = (text,n,value) => text.replace(key(n)+'='+NS.parseLang(text).get(key(n))+'\n',
        () => value ? key(n)+'='+value+'\n' : '');
    const control = await run({version:1}), first = await run();
    const expected = replace(replace(control.cn,575,'绿色'),576,'紫色');
    check('#463 only two Spanish fallbacks change, including the case with occupied historical keys',
        first.a.get(key(570)) === en.guide && first.a.get(key(571)) === en.book &&
        first.cn === expected && first.en === control.en && first.dic === control.dic && first.shared === control.shared);
    for (const [lang,values] of [['en',['蓝色','绿色','紫色','橙色','金色']],['es',['Azul','绿色','紫色','Naranja','Dorado']]]) {
        const actual = await display(first,lang);
        check('#463 live '+lang+' dropdowns keep their IDs, styles, multipliers, choices and defaults',
            actual.length === 5 && actual.every(([id,value,style,mult,opts,def],i) =>
                id === key((lang === 'en' ? 103 : 574)+i) && value === values[i] && style === ['§9','§a','§5','§6','§e'][i] &&
                mult === ['1','2','5','10','20'][i] && opts === '1,5' && def === (i ? 0 : 2)));
    }
    for (const [name,start,green,purple] of [['old fallback',control.cn,'绿色','紫色'],
        ['manual edit',replace(control.cn,575,'冬青'),'冬青','紫色'],['two matching edits',replace(replace(old,104,'草绿'),570,'草绿'),'草绿','紫色']]) {
        let zh = start, same = true, result;
        for (let i=0;i<3;i++) {
            result = await run({zh});
            same &&= result.value('Verde') === green && result.value('Morado') === purple;
            zh = result.cn;
        }
        const pair = await run({zh,more:[[texts+'en_US.lang',result.en]]});
        check('#463 '+name+' survives three imports and a bilingual return',
            same && pair.value('Verde') === green && pair.value('Morado') === purple);
    }
    // With a gap of over 200 slots the late labels need their own anchors.
    const sparse = expected.replace(/script\.lang\.str_(57[4-8])=/g,(_,n) => key(+n+471)+'=');
    for (const label of ['绿色','冬青','§2绿叶§r']) {
        let zh = replace(sparse,1046,label), stable = true;
        for (let i=0;i<3;i++) {
            const next = await run({zh});
            stable &&= next.a.get(key(1046)) === 'Verde' && next.a.get(key(1047)) === 'Morado' &&
                next.b.get(key(1046)) === label && next.b.get(key(1047)) === '紫色';
            zh = next.cn;
        }
        check('#463 a sparse return keeps both IDs and '+label,stable);
    }
    const withBounds = fields.replace('"col.blue":"Azul"','"fw.legend":"§7Color = premio:","col.blue":"Azul"')
        .replace('"col.gold":"Dorado"','"col.gold":"Dorado","col.black":"Negro"');
    const edited = replace(replace(sparse,1046,'冬青'),1048,'橘色')+
        key(1044)+'=§7Color = premio:\n'+key(1050)+'=Negro\n';
    const replay = await run({zh:edited,dict:withBounds});
    check('#463 an edited neighbour keeps its own next available key',
        replay.a.get(key(1046)) === 'Verde' && replay.b.get(key(1046)) === '冬青' &&
        replay.a.get(key(1047)) === 'Morado' && replay.b.get(key(1047)) === '紫色' &&
        replay.a.get(key(576)) === 'Naranja');
    const ambiguous = replace(edited,1044,'Other field');
    const sameAsControl = async options => {
        const a = await run(options), b = await run({...options,version:1});
        return a.en === b.en && a.cn === b.cn && a.dic === b.dic && a.shared === b.shared;
    };
    check('#463 missing boundary and edited neighbour cannot identify the late slots',
        await sameAsControl({zh:ambiguous,dict:withBounds}));
    check('#463 unrelated consumers prevent reuse of edited sparse keys',
        await sameAsControl({zh:sparse,more:[[base+'other.js','const copy=["Verde","Morado"];']]}));
    check('#463 never promote a duplicate sparse target to verified history',
        await sameAsControl({zh:sparse+key(1046)+'=其他名称\n'+key(1047)+'=其他名称\n'}));
    const missing = await run({zh:replace(old,570)});
    check('#463 a missing green entry does not suppress the verified purple entry',
        missing.value('Verde') === 'Verde' && missing.value('Morado') === '紫色');
    for (const [name,options] of [
        ['fresh',{zh:''}],['unmarked',{zh:old.slice(mark.length)}],['wrong BP version',{version:1}],
        ['authored',{zh:key(570)+'=绿色\n'+replace(old,570)}],['missing counterpart',{zh:replace(old,104)}],
        ['conflict',{zh:replace(old,570,'红色')}],['duplicate donor',{zh:old+key(104)+'=绿色\n'}],
        ['duplicate history',{zh:old+key(570)+'=绿色\n'}],['duplicate target',{zh:control.cn+key(575)+'=Verde\n'}],
        ['format',{zh:replace(replace(old,104,'绿%1$s'),570,'绿%1$s')}],
        ['wrong colour',{zh:replace(replace(old,104,'粉色'),570,'粉色')}],
        ['other pack',{more:[['Other/manifest.json',manifest('resources',0,'8811')],['Other/texts/zh_CN.lang',mark+key(570)+'=绿色\n']]}],
        ['other owner',{more:[[base+'other.js','const caption="Verde";']]}],
        ['different source',{more:[[texts+'en_US.lang',mark+key(570)+'=Other\n']]}],
        ['missing field',{dict:fields.replace('"col.green":"Verde"','"col.lime":"Verde"')}],
        ['duplicate literal',{dict:fields.replace('"col.green":"Verde"','"extra":"Verde","col.green":"Verde"')}],
        ['wrong import',{caller:game.replace('../core.js','../other.js')}],
        ['different game',{caller:game.replace('playFortune','playOther')}],
        ['shadowed import',{caller:game.replace('const v =','const t = (p,k) => k; const v =')}],
        ['altered table',{dict:fields.replace('L={en,es}','L={en,es,...custom}')}],
        ['wrong config',{caller:game.replace('../config.js','../other.js')}],
        ['different form',{caller:game.replace('new ModalFormData()', 'new Other()')}],
        ['unary argument',{caller:game.replace("'col.' + W.colors[c]",'+W.colors[c]')}],
        ['different field',{caller:game.replace("'col.' + W.colors","'art.' + W.colors")}],
        ['custom fields',{opts:{scriptLangFields:'name,title'}}],
        ['no injection',{opts:{injectRuntime:false}}],['line splitting',{opts:{splitNewlines:true}}]
    ]) {
        const result = await run(options);
        check('#463 skip '+name,result.value('Verde') === 'Verde');
    }
};
