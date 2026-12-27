'use strict';

const vm = require('node:vm');
const bp = 'BP/scripts/casino/', rp = 'RP/texts/';
const shared = bp+'games/shared.js', dict = bp+'lang.js', ui = bp+'ui.js', core = bp+'core.js';
const key = n => 'script.lang.str_'+n;
const mark = '## ==== addon-i18n ====\n';
const locale = m => mark+[...m].map(([k,v]) => k+'='+v+'\n').join('');
const groups = [['red','black'],['even','odd'],['low','high'],['dozen1','dozen2','dozen3'],['col1','col2','col3']];
const codes = [...groups.flat(),'straight'];
const words = [
    ['Red','Black','Even','Odd','1-18','19-36','1st dozen (1-12)','2nd dozen (13-24)',
        '3rd dozen (25-36)','Column 1','Column 2','Column 3','Number'],
    ['Rojo','Negro','Par','Impar','1-18','19-36','1ª docena (1-12)','2ª docena (13-24)',
        '3ª docena (25-36)','Columna 1','Columna 2','Columna 3','Número']
];
const ids = [[312,108,313,314,0,0,315,316,317,318,319,320,311],[758,574,759,760,0,0,761,762,763,764,765,766,757]];
const normal = ['红方','黑方','偶','奇','1-18','19-36','甲 (1-12)','乙 (13-24)','丙 (25-36)','列 1','列 2','列 3','选号'];
const old = ['花牌顺','黑方','选号','红方','1-18','19-36','偶','奇','甲 (1-12)','乙 (13-24)','丙 (25-36)','列 1','乙组'];
const wrongRule = '完成越快得分越高。';
const manifest = (type,i,v=0) => JSON.stringify({format_version:2,
    header:{version:[2,7,v],name:type,description:type,uuid:'12fa1fde-59c5-491f-bbd5-54782c65f0e'+i},modules:[{type}]});
const coreSource = 'export function getLang(p) { return p.lang; }';
const menu = `import { ActionFormData } from '@minecraft/server-ui';
export async function menu(p, titleText, body, buttons) {
  const f = new ActionFormData().title(titleText).body(body);
  return f;
}`;
const game = `import { ModalFormData } from '@minecraft/server-ui';
import { t } from '../core.js';
import { menu } from '../ui.js';
import { rouletteReturn, numColor, numText } from '../mathlib.js';
const R_GROUPS = ${JSON.stringify(groups.map((row,i)=>['type.'+i,row]))};
export function playRoulette(pp,v) {
    const f = new ModalFormData();
    R_GROUPS.forEach(([key, types], i) => {
        f.dropdown(t(pp, key), [t(pp, 'none'), ...types.map(k => t(pp, 'rl.t.' + k))], { defaultValueIndex: v[i * 2] });
    });
    return f;
}
const rBetText = (p, b) => b.type === 'straight' ? t(p, 'rl.t.straight') + ' ' + numText(b.num) : t(p, 'rl.t.' + b.type);
function spinRoulette(p,tt,n,texts,pid) {
    const lines = tt.lines.map(b => (rouletteReturn(b, n) ? '§a» ' : '§c× ') + '§r' + rBetText(p, b) + ' §e' + fmt(b.amount));
    texts.set(pid, t(p, 'rl.result', numText(n), t(p, 'color.' + numColor(n))) + '\\n' + lines.join('\\n') + '\\n\\nend');
}
async function sharedLoop(p, ent, game, s, historyText, btn) {
    let last = t(p, 'quick.hint');
    if (ent) last = ent;
    const body = [historyText(p, s), '', last].join('\\n');
    return menu(p, t(p, 'game.' + game), body, btn);
}`;
function fields(texts) {
    const t = Object.fromEntries(codes.map((k,i)=>['rl.t.'+k,texts[i]]));
    t['color.red'] = texts[0];
    t['color.black'] = t['col.black'] = texts[1];
    return t;
}
function dictionary(a,b) {
    const en = {...fields(a),'pk.h.flush':'Flush','pk.h.full':'Full house','pk.h.quads':'Four of a kind',
        'pk.h.straight':'Straight','pk.h.straight_flush':'Straight flush'};
    const es = {...fields(b),'pk.h.straight_flush':'Escalera de color'};
    return 'const en='+JSON.stringify(en)+', es='+JSON.stringify(es)+'; export const L={en,es};';
}
const lines = pair => new Map(ids.flatMap((keys,i) => keys.flatMap((n,j) => n ? [[key(n),pair[i][j]]] : [])));
function translated(shift=false) {
    const pair = shift ? [[...old],[...old]] : [[...normal],[...normal]];
    if (shift) pair[1][1] = wrongRule;
    return pair;
}
async function convert(NS,MemFS,opts={}) {
    const pair = opts.pair || translated(opts.shift);
    const extras = [wrongRule,'倒计时。'+wrongRule,'规则。\\n倒计时。'+wrongRule,'选号 (35:1) 0,00',
        '偶 / 奇 (1:1)','§c红§r / §f黑§r (1:1)'];
    const input = lines(pair);
    extras.slice(1).forEach((s,i)=>input.set(key(800+i),s));
    const source = lines(words);
    ['Straight','Flush','Full house','Four of a kind'].forEach((s,i) => {
        source.set(key(306+i),s);
        input.set(key(306+i),['对子','甲组','顺列','花牌'][i]);
    });
    for (const [n,s] of [[310,'Straight flush'],[756,'Escalera de color']]) {
        source.set(key(n),s);
        input.set(key(n),'顺牌');
    }
    for (const n of opts.omit||[]) input.delete(key(n));
    const files = new MemFS([
        ['BP/manifest.json',manifest('data',1,opts.v)],['RP/manifest.json',manifest('resources',2)],
        [dict,opts.dictionary||dictionary(...words)],[core,opts.core||coreSource],[ui,opts.menu||menu],
        [shared,opts.game||game],[rp+'en_US.lang',opts.en??locale(source)],
        [rp+'zh_CN.lang',opts.zh||locale(input)],...opts.more||[]
    ]);
    await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],fillMissing:true,injectRuntime:true,...opts.options});
    const script = files.files.get(shared);
    for (const n of [shared,dict,ui]) acorn.parse(files.files.get(n),{sourceType:'module',ecmaVersion:'latest'});
    const text = lang => files.files.get(rp+lang+'.lang');
    const extra=['es_ES','es_MX'].flatMap(s=>text(s)?[[rp+s+'.lang',text(s)]]:[]);
    return {script,extra,ui:files.files.get(ui),dict:files.files.get(dict),en:text('en_US'),zh:text('zh_CN'),
        table:NS.parseLang(text('zh_CN')),has:script.includes('function __lfmcRouletteLines')};
}
// Load the generated registrations, selector, formatter and menu together.
// Check the rendered labels as well as the original indices and amounts.
function harness(r) {
    const box = vm.createContext({
        ModalFormData:class {
            rows=[];
            dropdown(title,opts,meta) { this.rows.push([opts,meta.defaultValueIndex]); return this; }
        },
        ActionFormData:class {
            title() { return this; }
            body(v) { this.value=v; return this; }
        },
        t:(p,k,n,c)=>{
            if (k==='rl.result') { box.color=c; return 'RESULT '+n; }
            return box.L[p.lang][k] || k;
        },
        fmt:n=>'$'+n.toLocaleString('en-US'),
        rouletteReturn:b=>b.win,numText:n=>n,numColor:n=>n===3?'red':'black'
    });
    for (const [source,expose] of [[r.dict,'L'],[coreSource,'getLang,__lfmcRouletteLang:getLang'],[r.ui,'menu'],
        [r.script,'playRoulette,spinRoulette,sharedLoop'+(r.has?',__lfmcRouletteLines':'')]]) {
        const ast = acorn.parse(source,{sourceType:'module',ecmaVersion:'latest'});
        const body = ast.body.filter(n=>n.type!=='ImportDeclaration')
            .map(n=>source.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+expose+'});\n}',box,{timeout:1000});
    }
    return box;
}
function view(x,table) {
    if (typeof x === 'string') return x;
    if (x?.text != null) return x.text;
    if (x?.translate) return table.get(x.translate) ?? '?'+x.translate;
    return x.rawtext.map(t=>view(t,table)).join('');
}
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
async function run(r,tag,pair,NS,check) {
    const api=harness(r);
    for (const [i,lang] of ['en','es'].entries()) {
        for (const client of ['zh-CN',null,'en_US','error']) {
            const name = '#477 '+tag+' '+lang+' '+client;
            const p = {lang};
            if (client==='error') Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('unavailable');}});
            else if (client) p.clientSystemInfo = {locale:client};
            const labels = client==='en_US' ? words[i] : pair[i];
            const table = client==='en_US' ? NS.parseLang(r.en) : r.table;
            const show = v=>view(v,table);
            const v = [1,0,2,0,0,0,3,0,1];
            const f = api.playRoulette(p,v);
            const opts = f.rows.flatMap(([row])=>row.slice(1).map(show));
            check(name+' options', same(opts,labels.slice(0,12)) &&
                same(f.rows.map(r=>r[1]),[1,2,0,3,1]) && f.rows.every(([a])=>show(a[0])==='none'),opts);
            let baseline;
            const play = async (bets,n) => {
                const results = new Map();
                api.spinRoulette(p,{lines:bets},n,results,'a');
                const last = results.get('a');
                baseline = show((await api.menu(p,'test','before\n\n'+last,[])).value);
                const result = await api.sharedLoop(p,last,'roulette',null,()=>'before',[]);
                return show(result.value);
            };
            const bets = codes.map((type,j)=>({type,num:'00',win:j%2===0,amount:1230+j}));
            bets.push({type:'straight',num:36,win:false,amount:8});
            const expected = labels.map((s,j)=>(j%2===0?'§a» ':'§c× ')+'§r'+s+(j===12?' 00':'')+' §e$1,'+(230+j));
            expected.push('§c× §r'+labels[12]+' 36 §e$8');
            const many = await play(bets,3);
            // The generic matcher folds some separators. Every character
            // outside the labels must survive exactly as the menu mapped it.
            const parts = /§[ac][»×] §r[^§\n]+ §e\$[\d,]+/g;
            check(name+' multiple',same(many.match(parts),expected) && api.color===words[i][0] &&
                many.replace(parts,'#')===baseline.replace(/§[ac][»×] §r[^§\n]* §e\$[\d,]+/g,'#'),many);
            let ok=true;
            for (const j of [0,1,2,3,6,10,12]) {
                const single = await play([bets[j]],8);
                if (api.color!==words[i][1] || single!=='before\n\nRESULT 8\n'+expected[j]+'\n\nend') ok=false;
            }
            check(name+' single',ok);
        }
    }
}
module.exports = async function rouletteTickets(NS,MemFS,check) {
    const a = await convert(NS,MemFS);
    check('#477 healthy registered history and callback',a.has&&a.ui.includes('mapBody'));
    await run(a,'intact',translated(),NS,check);
    if (a.has) {
        const resolve = harness(a).__lfmcRouletteLines;
        const p = {lang:'en'};
        const result = 'title\n§c× §rRed §e$8\n\nend';
        for (const [name,payload] of [
            ['null part',{rawtext:[null]}],['number part',{rawtext:[{text:9}]}],
            ['unmapped',{text:'unchanged'}],['other amount',result.replace('$8','$18')],
            ['other marker',result.replace('§c×','§a»')],['truncated',result.slice(0,-5)]
        ]) check('#477 leaves opaque payload '+name,resolve(p,'roulette',result,payload)===payload);
        check('#477 other game reuses the mapper',resolve(p,'bingo',result,result)===result);
    }
    const bad = await convert(NS,MemFS,{shift:true});
    const fallback = words.map(t=>[...t]);
    fallback[0][1]=old[1];
    await run(bad,'legacy',fallback,NS,check);

    const odds = translated(true), wantOdds = fallback.map(a=>[...a]);
    for (const [i,j,v] of [[0,11,'第三列 (2:1)'],[1,11,'第 3 列（2:1）']])
        odds[i][j]=wantOdds[i][j]=v;
    await run(await convert(NS,MemFS,{pair:odds}),'column odds',wantOdds,NS,check);

    const tinted = translated(true);
    for (const [i,j,v] of [[0,1,'§8黑方§r'],[0,12,'§e选号§r'],[1,0,'§c红方§r'],[1,11,'§a第 3 列（2:1）§r']])
        tinted[i][j]=v;
    const colored=await convert(NS,MemFS,{pair:tinted});
    const colorApi=harness(colored);
    for (const [i,lang] of ['en','es'].entries()) for (const locale of ['zh_CN',null,'en_US']) {
        const p={lang,clientSystemInfo:{locale}};
        const table=locale==='en_US'?NS.parseLang(colored.en):colored.table;
        const f=colorApi.playRoulette(p,[]);
        const opts=f.rows.flatMap(([row])=>row.slice(1).map(item=>view(item,table)));
        for (const j of i?[0,11]:[1,12]) {
            const expected=locale==='en_US'?words[i][j]:tinted[i][j];
            const results=new Map();
            colorApi.spinRoulette(p,{lines:[{type:codes[j],num:'00',amount:9,win:true}]},3,results,'u');
            const out=await colorApi.sharedLoop(p,results.get('u'),'roulette',null,()=>'info',[]);
            check('#477 saved formatting '+lang+' '+locale+' '+j,
                (j===12 || opts[j]===expected) && colored.table.get(key(ids[i][j]))===tinted[i][j] &&
                view(out.value,table)==='info\n\nRESULT 3\n§a» §r'+expected+(j===12?' 00':'')+' §e$9\n\nend');
        }
    }
    if (NS.btaRouletteTickets) {
        const {rows,hands}=NS.btaRouletteTickets(null,game,bad.dict,()=>true);
        for (const [value,expected] of [
            ['§a§r',null],['§c列 1 (2:1)§r',null],['§e乙 (13-24)§r',null],['§a列 3§r',key(320)],
            ['§zname'],['bad§'],['§c%1§r'],['§e{}'],['§eone\\ntwo']
        ]) {
            const table=new Map(bad.table).set(key(320),value);
            const routes=NS.btaWagerRoutes(rows,{map:table},table,()=>true,hands);
            check('#477 formatted column route '+value,routes.find(r=>r[0]==='Column 3')?.[3]===expected);
        }
    }

    const empty=translated(), visible=translated();
    for (const [i,pair] of empty.entries()) {
        pair[0]='';
        visible[i][0]=words[i][0];
    }
    const blank=await convert(NS,MemFS,{pair:empty});
    await run(blank,'empty colour',visible,NS,check);
    check('#477 leaves empty translations editable',
        [312,758].every(n=>blank.table.get(key(n))===''));

    const edited = translated(true), want = fallback.map(a=>[...a]);
    for (const [i,j,v] of [[0,2,'二倍'],[1,0,'赤玉'],[1,1,'墨玉'],[1,7,'中间区'],[0,12,'逐个号码']])
        edited[i][j]=want[i][j]=v;
    const custom = await convert(NS,MemFS,{pair:edited});
    await run(custom,'edited',want,NS,check);
    for (const omit of [[311],[757],[311,757]]) {
        const first = await convert(NS,MemFS,{en:'',omit});
        const second = await convert(NS,MemFS,{en:'',zh:first.zh});
        for (const [j,r] of [first,second].entries()) {
            const en = NS.parseLang(r.en);
            check('#477 number keeps its slot '+omit+' round '+j,
                [[310,'Straight flush'],[756,'Escalera de color'],[311,'Number'],[757,'Número']].every(([n,s])=>
                    en.get(key(n))===s && r.table.get(key(n))===(omit.includes(n)?s:n===310||n===756?'顺牌':'选号')));
        }
    }
    for (const numbers of [[311],[757],[311,757]]) {
        const pair=translated();
        for (const n of numbers) pair[n===311?0:1][12]='§e'+(n===311?'选号':'号码')+'§r';
        let r=await convert(NS,MemFS,{pair,en:''});
        for (const pass of [1,2]) {
            const en=NS.parseLang(r.en);
            check('#477 formatted number in Chinese-only history '+numbers+' pass '+pass,
                [[310,'Straight flush'],[756,'Escalera de color'],[311,'Number'],[757,'Número']].every(([n,s])=>
                    en.get(key(n))===s && r.table.get(key(n))===(n===310||n===756?'顺牌':pair[n===311?0:1][12])));
            if (pass===1) r=await convert(NS,MemFS,{zh:r.zh,en:''});
        }
    }
    if (NS.btaNumberHistory) {
        const parse=s=>acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
        const ast=parse(dictionary(...words));
        const options=NS.btaRouletteOptions(parse(game),ast,game);
        const history=lines(translated());
        history.set(key(311),'§6选定号码§r');
        const bound=NS.btaNumberHistory(ast,options,history);
        check('#477 pin both confirmed sides of a formatted number',
            [311,757].every((n,i)=>bound?.fields.some(([k,v])=>k===key(n) && v===words[i][12])));
        history.delete(key(315));
        history.delete(key(316));
        check('#477 no reservation from formatting alone',!NS.btaNumberHistory(ast,options,history));
    }
    // An older translated file has a full set of ranges under different
    // keys. With no English source its edited numbers may go unclaimed.
    const older=translated(true);
    for (const [i,words] of older.entries()) {
        words[2]=i?'§e专选§r':'§e自选号码§r';
        words[3]=i?'朱色':'赤红';
        words[11]=i?'一列（2:1）':'第一列 (2:1)';
    }
    // Keep the first (unnumbered) dictionary key outside the bet groups.
    const oldDict=dictionary(...words).replace('const en={','const en={"game.roulette":"Play {0}",');
    let only=await convert(NS,MemFS,{pair:older,en:'',dictionary:oldDict});
    for (const pass of [1,2,3]) {
        const box=harness(only);
        for (const [i,lang] of ['en','es'].entries()) {
            const p={lang}, results=new Map(), show=x=>view(x,only.table);
            const names=box.playRoulette(p,[]).rows.flatMap(([row])=>row.slice(1).map(show));
            const line=older[i];
            box.spinRoulette(p,{lines:[{type:'straight',num:'00',amount:42,win:true}]},3,results,'a');
            const menu=await box.sharedLoop(p,results.get('a'),'roulette',null,()=>'info',[]);
            check('#477 older return '+pass+' '+lang+' options',
                same(names.slice(6,10),line.slice(8,12)) && names[0]===line[3] &&
                same(names.slice(2,4),line.slice(6,8)) && same(names.slice(10,12),words[i].slice(10,12)),names);
            check('#477 older return '+pass+' '+lang+' number',
                show(menu.value)==='info\n\nRESULT 3\n§a» §r'+line[2]+' 00 §e$42\n\nend',show(menu.value));
            check('#477 older return '+pass+' '+lang+' saved lines',
                [0,2,3,6,7,8,9,10,11].every(j=>only.table.get(key(ids[i][j]))===line[j]));
        }
        if (pass!==3) only=await convert(NS,MemFS,{zh:only.zh,en:'',dictionary:oldDict});
    }
    if (NS.btaSavedWagers) {
        const {rows}=NS.btaRouletteTickets(null,game,bad.dict,()=>true);
        const history=lines(older), setup=NS.btaSavedWagers(rows,history,()=>true);
        check('#477 confirms the older number fields',
            [[313,'Number'],[759,'Número'],[314,'Red'],[760,'Rojo']].every(([n,source])=>
                setup.some(([r,k])=>k===key(n) && r.source===source)));
        for (const n of [312,313,314,317,318,319,758,763,764,765]) {
            const copy=new Map(history);
            copy.delete(key(n));
            check('#477 no guessing with missing or shared evidence '+n,
                !NS.btaSavedWagers(rows,copy,()=>true).length &&
                !NS.btaSavedWagers(rows,history,k=>k!==key(n)).length);
        }
        const sparse=rows.map(({id,both})=>({id,both:id==='dozen1'?both.slice(1):both}));
        check('#477 incomplete range registrations do not authorize a legacy layout',
            !NS.btaSavedWagers(sparse,history,()=>true).length);
        for (const [r,k] of setup) {
            if (k) r.saved=k;
            else r.alias=true;
        }
        const routes=NS.btaWagerRoutes(rows,{map:history},history,()=>true);
        const anchor=NS.btaRouletteTickets(null,game,bad.dict,()=>true).anchor;
        const caption=game+`
function __lfmcRoundBody(p, game, body, last, mapped) {
    const args = [null,{text:last}], field = 'rl.result';
    const labelFor = s => ({text:'other '+s});
    if (field === 'rl.result') args[1] = labelFor(args[1].text);
    return args[1];
}`;
        for (const named of [true,false]) {
            const input=named?caption:caption.replace('__lfmcRoundBody(p,','__lfmcRoundBody(player,');
            const code=NS.patchBtaRouletteTickets(input,anchor,routes,rows);
            const run=vm.runInNewContext(code.slice(code.indexOf('function __lfmcRoundBody('))
                .replace(/^import .+$/gm,'')+'\n__lfmcRoundBody');
            for (const [lang,word,label] of [['en','Red','赤红'],['es','Rojo','朱色'],['en','Green','other Green']]) {
                const x=run({lang},'roulette','',word,null);
                check('#477 saved result heading '+named+' '+lang+' '+word,
                    view(x,history)===(named?label:'other '+word));
            }
        }
        const hand=new Map(history).set(key(312),'另一种文字');
        check('#477 unmatched hand and current layout',
            !NS.btaSavedWagers(rows,hand,()=>true).length &&
            !NS.btaSavedWagers(rows,lines(translated()),()=>true).length);
    }
    // A previously Chinese-only export may be returned with all of its
    // generated languages. Copied ticket labels must not be reassigned.
    const cross = lines(words), prior = lines(older);
    const copies = [312,313,758,759];
    for (const n of copies) cross.set(key(n),prior.get(key(n)));
    for (const [j,fields] of [[314,words[0]],[760,words[1]]]) {
        [0,2,3,6,7,8,9].forEach((id,i)=>cross.set(key(j+i),fields[id]));
    }
    cross.set(key(574),'Max {1} balls.');
    cross.set(key(927),'Negro');
    prior.set(key(927),'Negro');
    const mixed={en:locale(cross),zh:locale(prior),dictionary:oldDict};
    for (const keep of [false,true]) {
        const more=keep?['es_ES','es_MX'].map(s=>[rp+s+'.lang',mixed.en]):[];
        let input={...mixed,more};
        for (const pass of [1,2,3]) {
            const out=await convert(NS,MemFS,input), box=harness(out);
            const show=x=>view(x,out.table);
            for (const [i,lang] of ['en','es'].entries()) {
                const p={lang}, results=new Map(), row=older[i];
                const names=box.playRoulette(p,[]).rows.flatMap(([labels])=>labels.slice(1).map(show));
                box.spinRoulette(p,{lines:[{type:'straight',num:'00',amount:42,win:true}]},3,results,'a');
                const ticket=await box.sharedLoop(p,results.get('a'),'roulette',null,()=>'info',[]);
                check('#477 returns with source table '+keep+' '+pass+' '+lang,
                    same(names.slice(6,10),row.slice(8,12)) && names[0]===row[3] &&
                    show(ticket.value).includes(row[2]+' 00'),[names,show(ticket.value)]);
            }
            check('#477 no unrelated owner after a language switch '+keep+' '+pass,
                copies.every(n=>out.table.get(key(n))===prior.get(key(n)) && !out.dict.includes('"'+key(n)+'"')));
            input={...input,en:out.en,zh:out.zh,more:keep?out.extra:[]};
        }
    }
    if (NS.btaReturnedWagers) {
        const options={tickets:true,fields:words.flat().map(source=>({source}))};
        const detect=(english=cross,history=prior,owns=()=>true,group=options)=>
            NS.btaReturnedWagers(group,history,english,owns);
        const reserved=detect();
        check('#477 reserves only matching previous copies',
            reserved?.size===copies.length && copies.every(n=>reserved.has(key(n))));
        for (const n of [108,312,313,314,317,318,319,574,758,759,760,763,764,765,927]) {
            const changed=new Map(cross).set(key(n),'Other user label');
            check('#477 incomplete language switch '+n,
                !detect(changed) && !detect(cross,prior,k=>k!==key(n)));
        }
        check('#477 unchanged and ambiguous inputs',
            !detect(lines(words)) && !detect(cross,lines(translated())) &&
            !detect(cross,prior,()=>true,{...options,tickets:false}));
        check('#477 duplicate source color cannot identify this return',
            !detect(new Map(cross).set(key(928),'Negro')));
        check('#477 placeholder left in a copied name is ambiguous',
            !detect(new Map(cross).set(key(313),'Beta {1}'),new Map(prior).set(key(313),'Beta {1}')));
        check('#477 menu shape is verified before holding unowned names',
            NS.btaWagerMenu(menu) && NS.btaWagerMenu(menu.replace(/\n/g,'\r\n')) &&
            !NS.btaWagerMenu(menu+menu) && !NS.btaWagerMenu(menu.replace('.body(body)','.body(titleText)')));
    }

    const normalDict = dictionary(...words);
    const guards = [
        ['runtime off',{options:{injectRuntime:false}}],
        ['other format',{options:{splitNewlines:true}}],
        ['custom fields',{options:{scriptLangFields:'other'}}],
        ['other version',{v:1}],
        ['no mark',{zh:locale(lines(translated())).slice(mark.length)}],
        ['other game',{game:game.replace('playRoulette','playDemo')}],
        ['other helper',{game:game.replace('../mathlib.js','../other.js')}],
        ['other menu',{game:game.replace('../ui.js','../custom.js')}],
        ['other scope',{game:game.replace('quick.hint','other')}],
        ['other formatter',{game:game.replace("b.type === 'straight'","b.type === 'count'")}],
        ['other amount',{game:game.replace('fmt(b.amount)','fmt(b.counter)')}],
        ['missing language reader',{core:coreSource.replace('getLang','getMode')}],
        ['ambiguous registry',{dictionary:normalDict.replace('en,es','en,es,fr:en')}],
        ['missing ranges',{omit:[315,316,317,761,762,763]}],
        ['existing helper',{game:game+'\nconst __lfmcRouletteLabels = [];'}]
    ];
    for (const [tag,opts] of guards) {
        const r = await convert(NS,MemFS,opts);
        check('#477 leaves '+tag+' alone',!r.has);
    }
    // Exercise a dictionary where both languages already contain literal
    // display strings. The original registrations must remain untouched.
    for (const [name,make] of [
        ['legacy copy',s=>s.replace(normalDict,dictionary(...translated(true)))],
        ['entity',s=>s.replace(JSON.stringify(['Red',key(312)]),JSON.stringify(['Red','entity.bta:net.name']))]
    ]) {
        const input = make(bad.dict);
        const parsed = NS.btaRouletteTickets?.(null,game,input,()=>true);
        check('#477 reads '+name,!!parsed && input!==bad.dict);
        if (!parsed) continue;
        const {rows,hands,anchor} = parsed;
        const routes = NS.btaWagerRoutes(rows,{map:bad.table},bad.table,()=>true,hands);
        const script = NS.patchBtaRouletteTickets(game,anchor,routes);
        check('#477 stable '+name,script!==game && NS.patchBtaRouletteTickets(script,anchor,routes)===script);
        check('#477 does not append to opaque '+name,
            [game+game,game.replace(anchor,'other'),game.replace('body, btn);','body, btn, other);')]
                .every(x=>NS.patchBtaRouletteTickets(x,anchor,routes)===x));
        if (name==='entity') {
            check('#477 local escape from the net name',routes.some(r=>r[0]==='Red' && r[3]===null) &&
                !script.includes('entity.bta:net.name'));
            const mapper=game+`
function __lfmcRoundBody(field, word) {
    const args = [null,{text:word}];
    const labelFor = s => ({translate:s});
    if (field === 'rl.result') args[1] = labelFor(args[1].text);
    return args[1];
}`;
            const patched=NS.patchBtaRouletteTickets(mapper,anchor,routes);
            const f=vm.runInNewContext('('+patched.slice(patched.indexOf('function __lfmcRoundBody('),
                patched.indexOf('\n}',patched.indexOf('function __lfmcRoundBody('))+2)+')');
            check('#477 heading ignores displaced red only',
                same(f('rl.result','Red'),{text:'Red'}) && same(f('rl.result','Rojo'),{text:'Rojo'}) &&
                same(f('rl.result','Black'),{translate:'Black'}) && same(f('rl.result','Green'),{translate:'Green'}));

            const saved=rows.find(r=>r.id==='red').both.find(r=>r.alias);
            saved.saved=key(312);
            const entries=new Map(bad.table);
            entries.set(saved.saved,'自选红方');
            const rules=NS.btaWagerRoutes(rows,{map:entries},entries,()=>true,hands);
            const result=NS.patchBtaRouletteTickets(game,anchor,rules);
            const api=harness({...bad,script:result,dict:input});
            for (const [locale,expected] of [['zh_CN','自选红方'],['en_US','Red']]) {
                const p={lang:'en',clientSystemInfo:{locale}},results=new Map();
                const row=api.playRoulette(p,[]).rows[0][0][1];
                api.spinRoulette(p,{lines:[{type:'red',amount:9,win:false}]},3,results,'u');
                const out=await api.sharedLoop(p,results.get('u'),'roulette',null,()=>'info',[]);
                const table=locale==='en_US'?NS.parseLang(bad.en):entries;
                check('#477 saved Red separate from entity '+locale,view(row,table)===expected &&
                    view(out.value,table)==='info\n\nRESULT 3\n§c× §r'+expected+' §e$9\n\nend');
            }
        } else {
            const api = harness({...bad,dict:input,script});
            for (const [i,lang] of ['en','es'].entries()) {
                const p={lang},results=new Map();
                api.spinRoulette(p,{lines:[{type:'red',amount:9,win:true}]},3,results,'u');
                const out = await api.sharedLoop(p,results.get('u'),'roulette',null,()=>'info',[]);
                check('#477 baked winning colour and ticket '+lang,api.color===words[i][0] &&
                    view(out.value,bad.table)==='info\n\nRESULT 3\n§a» §r'+words[i][0]+' §e$9\n\nend');
            }
        }
    }
    // A 265 export can keep an existing hand but append its English or
    // Spanish source in place of a missing number. Feed back the unedited
    // results, with the extra language files on the first pass.
    const section = mark.trim()+' 自动提取（源语言 en_US，待翻译）\n';
    const master = mark.trim()+' 自动提取（源语言 en_US）\n';
    function reversed(missing) {
        const english=lines(words), chinese=lines(translated());
        const orphan=[];
        for (const [a,b,h,w] of [[310,311,'Straight flush','Number'],[756,757,'Escalera de color','Número']]) {
            english.set(key(a),missing.includes(b)?w:h);
            chinese.set(key(a),'顺牌');
            if (!missing.includes(b)) continue;
            english.set(key(b),h);
            chinese.delete(key(b));
            orphan.push(key(b)+'='+h+'\n');
        }
        const en=locale(english).replace(mark,master);
        const zh=locale(chinese).replace(mark,section)+section+orphan.join('');
        return {en,zh,more:['es_ES','es_MX'].map(s=>[rp+s+'.lang',en.replace(master,section)])};
    }
    for (const missing of [[311],[757],[311,757]]) for (const bi of [true,false]) {
        const input=reversed(missing);
        const fixed=await convert(NS,MemFS,bi?input:{zh:input.zh,en:''});
        const again=await convert(NS,MemFS,{zh:fixed.zh,en:bi?fixed.en:''});
        for (const [j,out] of [fixed,again].entries()) {
            const en=NS.parseLang(out.en);
            check('#477 restores generated sources '+missing+' '+bi+' '+j,
                [[310,311,'Straight flush','Number'],[756,757,'Escalera de color','Número']].every(([a,b,h,w])=>
                    en.get(key(a))===h && en.get(key(b))===w && out.table.get(key(a))==='顺牌' &&
                    out.table.get(key(b))===(missing.includes(b)?w:'选号')));
        }
    }
    const saved = reversed([311]);
    const other = '另一种文字';
    for (const [name,opts] of [
        ['changed game',{...saved,game:game.replace('quick.hint','other')}],
        ['changed formatter',{...saved,game:game.replace('fmt(b.amount)','fmt(b.other)')}],
        ['changed dictionary',{...saved,dictionary:normalDict.replace('en,es','en,es,fr:en')}],
        ['changed reader',{...saved,core:coreSource.replace('getLang','getMode')}],
        ['inline note',{...saved,zh:saved.zh.replace('=Straight flush','=Straight flush\t# intentional')}],
        ['different witness',{...saved,zh:saved.zh.replace(key(310)+'=顺牌',key(310)+'='+other)}],
        ['same section',{...saved,zh:saved.zh.replace(section+key(311),key(311))}],
        ['other language',{...saved,more:[[rp+'fr_FR.lang',mark+key(310)+'=Autre\n']]}]
    ]) {
        const out=await convert(NS,MemFS,opts);
        check('#477 preserves ambiguous '+name,out.table.get(key(311))==='Straight flush' &&
            out.table.get(key(310))===(name==='different witness'?other:'顺牌'));
    }
};
