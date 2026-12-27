const vm = require('node:vm');

module.exports = async function sharedMenu(NS, MemFS, check) {
    const scripts = 'BP/scripts/casino/', texts = 'RP/texts/', mark = '## ==== addon-i18n ====\n';
    const key = i => 'script.lang.str_' + i;
    const rows = [
        ['fw.result', 130, 593, 'The wheel stopped on §6{0}', 'La rueda paró en §6{0}', '转盘 §6{0}'],
        ['rl.result', 331, 777, 'Roulette: §e{0} {1}', 'Ruleta: §e{0} {1}', '号码 §e{0} {1}'],
        ['hr.result', 132, 595, 'Winner: §6{0}. {1}', 'Ganador: §6{0}. {1}', '冠军 §6{0} / {1}'],
        ['bg.end_win', 360, 807, 'Bingo! Winner: §6{0}§r in {1} balls. Your prize: §a{2}', '¡Bingo! Ganador: §6{0}§r en {1} bolas. Tu premio: §a{2}', '宾果 §6{0}§r / {1} / §a{2}'],
        ['bg.end_none', 363, 810, 'Bingo ended after {1} balls with no line.', 'El bingo terminó tras {1} bolas sin línea.', '共 {1} 球无人连线'],
        ['bg.card_n', 357, 804, '§6Card {0}', '§6Cartón {0}', '§6卡 {0}'],
        ['rl.history', 323, 769, 'Last numbers: {0}', 'Últimos números: {0}', '近号 {0}'],
        ['fw.history', 332, 779, 'Last results: {0}', 'Últimos resultados: {0}', '近轮 {0}'],
        ['hr.history', 339, 786, 'Last winners: {0}', 'Últimos ganadores: {0}', '近马 {0}'],
        ['bg.last', 349, 796, 'Last balls: {0}', 'Últimas bolas: {0}', '近球 {0}'],
        ['you_win', 171, 631, '§a§lYOU WIN {0}!', '§a§l¡GANAS {0}!', '§a§l赢 {0}'],
        ['you_lose', 172, 632, '§cYou lost {0}.', '§cPerdiste {0}.', '§c输 {0}'],
    ];
    const lang = ['en','es'].map((id,i) => Object.fromEntries(rows.map(r => [r[0],r[3+i]])));
    const dict = 'const en='+JSON.stringify(lang[0])+'; const es='+JSON.stringify(lang[1])+'; export const L={en,es};';
    const files = (ts,skip) => mark + rows.flatMap(r => [0,1].flatMap(i => r[1+i] === skip ? [] :
        [key(r[1+i])+'='+(ts ? (i ? '西' : '英')+r[5] : r[3+i])+'\n'])).join('');
    const manifest = (type,n,v) => JSON.stringify({format_version:2,header:{
        name:type,description:'Shared',version:[2,7,v],uuid:'12345678-abcd-4123-9234-56781234567'+n
    },modules:[{type}]});
    const ui = `import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  for (const [word,icon] of buttons) f.button(word,icon);
  return f.show(p);
}`;
    const games = `import { t } from '../core.js';
import { menu, balanceLine } from '../ui.js';
export const HORSE_NAMES = ['Comet', 'Night Wind'];
export function note(p) { p.sendMessage('A card table'); }
async function sharedLoop(p, ent, game, rulesKey, historyText, form, placeBets) {
  const s = ent;
  let last = t(p, 'quick.hint');
  for (let i = 0; i < 2; i++) {
    const body = [balanceLine(p), s.phase !== 'open' ? t(p, 'quick.in_progress') : '', historyText(p, s), '', last].join('\\n');
    const btn = [['Again', 'x'], ['Back', 'y']];
    const c = await menu(p, t(p, 'game.' + game), body, btn);
    if (c < 0) break;
    const res = await waitResult(s, p.id);
    last = res ?? t(p, 'quick.hint');
  }
}
export async function playFortune(p, ent) {
  await sharedLoop(p, ent, 'fortune_wheel', null, (pp,s) => 'Legend\\nOdds\\n' + t(pp, 'fw.history', s.hist));
}
export async function playRoulette(p, ent) {
  await sharedLoop(p, ent, 'roulette', null, (pp,s) => t(pp, 'rl.history', s.hist));
}
export async function playHorses(p, ent) {
  await sharedLoop(p, ent, 'horse_race', null, (pp,s) => t(pp, 'hr.history', s.hist));
}
export async function playBingo(p, ent) {
  await sharedLoop(p, ent, 'bingo', null, (pp,s) => t(pp, 'bg.last', s.hist));
}
function spinFortune(p,pid,texts) {
  texts.set(pid, t(p, 'fw.result', 'x2 (Green)') + '\\n\\n' + t(p, 'you_win', '$1,250'));
}
function spinRoulette(p,pid,texts) {
  texts.set(pid, t(p, 'rl.result', '00', 'Green') + '\\n§a» 00\\n\\n' + t(p, 'you_lose', '$50'));
}
function race(p,pid,texts) {
  texts.set(pid, t(p, 'hr.result', 2, HORSE_NAMES[1]) + '\\n\\n' + t(p, 'you_win', '$20'));
}
function runBingo(p,pid,texts) {
  const winners = p.ok ? [p] : [];
  texts.set(pid, t(p, winners.length ? 'bg.end_win' : 'bg.end_none', p.name, 30, '$20') +
    '\\n\\n' + [1,2].map(n => t(p, 'bg.card_n', n) + '\\nBINGO\\n1\\n2\\n3\\n4\\n5').join('\\n\\n'));
}`;
    async function convert({zh=files(true), en=files(false), script=games, source=dict, version=0, options={}}={}) {
        const fs = new MemFS([
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2,version)],
            [scripts+'lang.js',source],[scripts+'ui.js',ui],[scripts+'games/shared.js',script],
            [texts+'zh_CN.lang',zh],...(en ? [[texts+'en_US.lang',en]] : [])
        ]);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],fillMissing:true,...options});
        const get = file => fs.files.get(scripts+file);
        const output = locale => fs.files.get(texts+locale+'.lang');
        const enUS = output('en_US'), zhCN = output('zh_CN');
        function setup() {
            const views = [];
            class ActionFormData {
                icons = [];
                title(v) { this.titleText = v; return this; }
                body(v) { this.value = v; return this; }
                button(t,icon) { this.icons.push(icon); return this; }
                show() { views.push(this); return views.length % 2 ? 0 : -1; }
            }
            const box = vm.createContext({ActionFormData,balanceLine:()=>'Balance $990',
                t:(p,k,...vals)=>(box.L[p.author || 'en'][k] ?? k).replace(/\{(\d+)\}/g,(_,i)=>vals[i]),
                waitResult:(s,pid)=>{
                    const texts = new Map();
                    box[s.fn](s.p,pid,texts);
                    return texts.get(pid);
                }});
            for (const [file,expose] of [['lang.js','L'],['ui.js','menu'],
                ['games/shared.js','playFortune,playRoulette,playHorses,playBingo,spinFortune,spinRoulette,race,runBingo']]) {
                const src = get(file), ast = acorn.parse(src,{ecmaVersion:'latest',sourceType:'module'});
                const body = ast.body.filter(n=>n.type !== 'ImportDeclaration')
                    .map(n=>src.slice(n.declaration?.start ?? n.start,n.end)).join('\n');
                vm.runInContext('(()=>{'+body+'\nObject.assign(globalThis,{'+expose+'});})();',box);
            }
            const mappedWagers = body => {
                const lines = body.replace(/\n/g,' ').split(/(1st dozen \(1-12\)|Column 2)/);
                return {rawtext:lines.map((text,i) => i%2 ? {translate:key(i===1 ? 315 : 319)} : {text})};
            };
            const menu = box.menu;
            box.menu = (p,title,body,buttons,transform) => menu(p,title,body,buttons,
                p.compact === 'wagers' && transform ? () => transform(mappedWagers(body)) :
                !p.compact || !transform ? transform : () => transform(p.compact === 'flat' ?
                    body.replace(/\n/g,' ') : body.replace(/\n\n/g,'\n')));
            return async (game,author,locale='zh_CN',ok=true,name='Comet',compact=false) => {
                const fn = ['spinFortune','spinRoulette','race','runBingo'][game], p = {id:'player',author,ok,name,compact};
                if (locale === 'throw') Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('unavailable');}});
                else if (locale) p.clientSystemInfo = {locale};
                const hist = ['§ax2','§a00','Night Wind','B-1 I-19'][game];
                await box[['playFortune','playRoulette','playHorses','playBingo'][game]](p,{phase:'open',fn,hist,p});
                return JSON.parse(JSON.stringify(views.splice(0)));
            };
        }
        return {run:setup(), en:enUS,zh:zhCN,dict:get('lang.js'),raw:get('games/shared.js')};
    }
    const norm = s => s.replace(/\{([012])\}/g,(_,n)=>'%'+(+n+1)+'$s');
    function slots(x,id) {
        const nodes = x?.value?.rawtext || [];
        return nodes.filter(n=>n.translate === key(id)).map(n=>n.with?.rawtext || n.with);
    }
    function arg(a) {
        if (typeof a === 'string') return a;
        return a?.text ?? a?.rawtext?.map(arg).join('') ?? a?.translate;
    }
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    const has = (form,id,values) => same(slots(form,id).map(list=>list.map(arg)),[values]);
    const result = await convert(), zh = NS.parseLang(result.zh), en = NS.parseLang(result.en);
    const cases = [
        [130,332,['x2 (Green)'],'§ax2',171,'$1,250'], [331,323,['00','Green'],'§a00',172,'$50'],
        [132,339,['2','Night Wind'],'Night Wind',171,'$20'], [360,349,['Comet','30','$20'],'B-1 I-19',357]
    ];
    check('#465 only the display keys are numbered, including the unused first argument of the no-line message',
        rows.every(r=>[0,1].every(i=>en.get(key(r[1+i])) === norm(r[3+i]) &&
            zh.get(key(r[1+i])) === norm((i ? '西' : '英')+r[5]) && result.dict.includes(r[3+i]))));
    for (const [i,author] of ['en','es'].entries()) {
        const id = n => rows.find(r=>r[1] === n)[1+i];
        for (const [game,[head,history,values,historyValue,pay,amount]] of cases.entries()) {
            const [first,last] = await result.run(game,author);
            const note = '#465 '+author+' '+game+' ';
            check(note+'history updates in place, empty row and button icons survive',
                [first,last].every(form=>has(form,id(history),[historyValue]) && same(form.icons,['x','y'])) &&
                !slots(first,id(head)).length && JSON.stringify(first.value).includes('quick.hint'));
            check(note+'headline keeps data in separate slots',has(last,id(head),values));
            check(note+'settlement and repeated card headings',game===3
                ? same(slots(last,id(pay)).map(a=>a.map(arg)),[['1'],['2']])
                : has(last,id(pay),[amount]) && (game!==1 || JSON.stringify(last.value).includes('00')));
        }
        const [,none] = await result.run(3,author,null,false);
        check('#465 '+author+' no winner uses ball count, not name',has(none,id(363),['','30']) && !slots(none,id(360)).length);
        const [,named] = await result.run(3,author,'zh-CN',true,'Comet / $9 §r in 2 balls.');
        const name = slots(named,id(360))[0]?.[0];
        check('#465 '+author+' matching names and punctuation stay literal',
            arg(name)==='Comet / $9 §r in 2 balls.' && !name?.translate);
        for (const locale of ['en_US','es_ES','fr_FR',null,'throw']) {
            const [,form] = await result.run(1,author,locale);
            check('#465 '+author+' locale '+locale,locale && locale!=='throw' ?
                !slots(form,id(331)).length && JSON.stringify(form.value).includes(i?'Ruleta:':'Roulette:') :
                has(form,id(331),['00','Green']));
        }
    }
    check('#465 default author route',has((await result.run(0))[1],130,['x2 (Green)']));
    const [brief,summary] = await result.run(0,'es','zh_CN',true,'Comet',true);
    check('#465 compacted blank lines keep history and settlement separate',
        has(brief,779,['§ax2']) && has(summary,779,['§ax2']) && has(summary,593,['x2 (Green)']) &&
        has(summary,631,['$1,250']) && JSON.stringify(brief.value).includes('quick.hint'));
    const [,flat] = await result.run(1,'en','zh_CN',true,'Comet','flat');
    check('#465 a single merged text segment recovers author lines and literal wager detail',
        has(flat,323,['§a00']) && has(flat,331,['00','Green']) && has(flat,172,['$50']) &&
        flat.value.rawtext.filter(part=>part.text==='\n').length === 7 &&
        flat.value.rawtext.some(part=>part.text==='§a» 00'));
    const details = '§c× §r1st dozen (1-12) §e$1,000\n§a» §rColumn 2 §e$50\n§a» §rNumber 00 §e$10';
    const wagers = await convert({script:games.replace('§a» 00',details.replace(/\n/g,'\\n'))});
    const [,bill] = await wagers.run(1,'en','zh_CN',true,'Comet','wagers');
    const restored = bill.value.rawtext?.map(part=>part.text ?? '['+part.translate+']').join('');
    check('#465 keep earlier wager translations across folded boundaries',
        restored?.includes('§c× §r['+key(315)+'] §e$1,000\n§a» §r['+key(319)+'] §e$50\n§a» §rNumber 00 §e$10'));
    check('#465 preserve the result and final loss around a multi-bet ticket',
        has(bill,331,['00','Green']) && has(bill,172,['$50']) && restored.split('\n').length === 10);
    const custom = await convert({zh:files(true).replace(mark,'## manual\n')});
    check('#465 unmarked translations never activate a new consumer',
        !custom.raw.includes('__lfmcRoundBody') && !slots((await custom.run(1,'es'))[1],777).length);
    for (const skipped of [130,593,360,807]) {
        const game = skipped===130 || skipped===593 ? 0 : 3;
        const c = await convert({zh:files(true,skipped)});
        const ex = game ? [360,807] : [130,593];
        const pair = [await c.run(game,'en'),await c.run(game,'es')];
        check('#465 missing '+skipped+' stays independent',ex.every((k,i)=>
            slots(pair[i][1],k).length===(k===skipped ? 0 : 1)));
    }
    const original = files(true);
    for (const [tag,options] of [
        ['duplicate',{zh:original+key(130)+'=副本 §6{0}\n'}],
        ['different owner',{en:files(false).replace('The wheel stopped on','Different heading')}],
        ['extra argument',{zh:original.replace('英转盘 §6{0}','英转盘 §6{0}{1}')}],
        ['missing style',{zh:original.replace('英转盘 §6{0}','英转盘 {0}')}],
        ['line break',{zh:original.replace('英转盘 §6{0}','英转盘\\n§6{0}')}],
        ['invalid braces',{zh:original.replace('英转盘 §6{0}','英转盘 §6{{0}}')}],
        ['dictionary drift',{source:dict.replace('The wheel stopped on','Stopped at')}],
        ['different field',{script:games.replace("'fw.result'","'fw.changed'")}],
        ['another menu',{script:games.replace("'../ui.js'","'../elsewhere.js'")}],
        ['other dictionary',{source:dict.replace('{en,es}','{en:es,es:en}')}],
        ['different arguments',{script:games.replace("menu(p, t(p, 'game.' + game), body, btn)","menu(p, t(p, 'game.' + game), body, btn.slice())")}],
        ['different version',{version:1}],['split',{options:{splitNewlines:true}}],
        ['custom fields',{options:{scriptLangFields:'focus'}}],['runtime disabled',{options:{injectRuntime:false}}]
    ]) {
        const c = await convert(options);
        check('#465 decline '+tag,!slots((await c.run(0,'en'))[1],130).length);
    }
    const invalid = await convert({zh:original.replace('英§c输 {0}','英§a§l赢 {0}')});
    const [,loss] = await invalid.run(1,'en');
    check('#465 an old winning caption is not a loss',!slots(loss,172).length &&
        JSON.stringify(loss.value).includes('You lost') && has(loss,331,['00','Green']));
    const swapped = await convert({zh:original.replace('英号码 §e{0} {1}','英号码 §e%2$s/%1$s')});
    check('#465 translator order does not change argument order',
        NS.parseLang(swapped.zh).get(key(331))==='英号码 §e%2$s/%1$s' &&
        has((await swapped.run(1,'en'))[1],331,['00','Green']));
    const labelRows = ['en','es'].map((name,i) => ({...lang[i],
        'col.green':i?'Verde':'Green', 'color.green':i?'Verde':'Green'}));
    const labels = (left,right) => ({
        script:games.replace("'00', 'Green'","'00', t(p, 'color.green')"),
        source:'const en='+JSON.stringify(labelRows[0])+'; const es='+JSON.stringify(labelRows[1])+'; export const L={en,es};',
        en:files(false)+key(104)+'=Green\n'+key(570)+'=Verde\n',
        zh:files(true)+key(104)+'='+left+'\n'+key(570)+'='+right+'\n'
    });
    const paired = await convert(labels('草青','草青'));
    const [,wheel] = await paired.run(0,'en'), [,table] = await paired.run(1,'en');
    check('#465 wheel keeps a single compound argument, roulette has two',
        same(slots(wheel,130)[0]?.[0]?.rawtext,[{text:'x2 ('},{translate:key(104)},{text:')'}]) &&
        has(table,331,['00',key(104)]));
    const clash = await convert({...labels('草青','草青'),script:games});
    check('#465 unrelated literal shares a colour key and blocks substitution',
        has((await clash.run(1,'en'))[1],331,['00','Green']));
    const oldLabels = await convert(labels('草青','其他规则'));
    check('#465 mismatched colour fields cannot become payout text',
        has((await oldLabels.run(1,'en'))[1],331,['00','Green']));
    // Keep non-target positions in the series. A malformed roulette
    // template must not displace the following wheel translation.
    const order = new Map(rows.flatMap(r=>[0,1].map(i=>[r[1+i],[r[0],r[3+i],(i?'西':'英')+r[5]]])));
    const enTable = {}, esTable = {};
    let old = mark;
    const badSlots = {331:'§e%1$s %3$s',593:'§6{0}{0}'};
    for (let i=0;i<=812;i++) {
        const [name,word,value] = order.get(i) || ['fixed'+i,'Stable phrase '+i,'Stable phrase '+i];
        (i<500 ? enTable : esTable)[name] = word;
        old += (i ? key(i) : 'script.lang.str')+'='+(badSlots[i] || value)+'\n';
    }
    const mixed = await convert({en:null,zh:old,
        source:'const en='+JSON.stringify(enTable)+'; const es='+JSON.stringify(esTable)+'; export const L={en,es};'});
    check('#465 mixed bad slots preserve the old registration and translator input',
        NS.parseLang(mixed.zh).get(key(593))===badSlots[593] &&
        mixed.dict.includes(JSON.stringify([rows[0][4],key(593)])) &&
        !slots((await mixed.run(0,'es'))[1],593).length);
    check('#465 out-of-range roulette argument remains inactive',
        !slots((await mixed.run(1,'en'))[1],331).length);
    let prev = result;
    for (let n=1;n<=2;n++) {
        prev = await convert({en:prev.en,zh:prev.zh});
        check('#465 untouched bilingual reimport '+n,rows.every(r=>[r[1],r[2]].every(k=>
            NS.parseLang(prev.zh).get(key(k))===zh.get(key(k)))) &&
            has((await prev.run(3,'es'))[1],807,['Comet','30','$20']));
    }
};
