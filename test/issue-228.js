module.exports = async function questionStages(NS, MemFS, check) {
    const manifest = (type, id) => JSON.stringify({format_version:2, modules: type === 'data'
        ? [{type}, {type:'script', language:'javascript', entry:'scripts/main.js'}] : [{type}],
        header:{name:'Example', description:'Chat pack', version:[1,0,0], uuid:'10000000-1111-2222-3333-44444444444'+id}});
    const intent = [
        'const SYNONYM_EXPAND = {place:["spot","corner"], trail:["route"]};',
        'export function normalizeQuestion(q){let s=q.toLowerCase();',
        '  s=s.replace(/n[ơo]i/g," place ").replace(/địa( điểm)?/g," place ").replace(/đường/g," trail ");',
        '  return s.replace(/[^\\p{L}\\s]/gu," ").replace(/\\s+/g," ").trim();}',
        'export function expandMessage(s){let out=s;',
        '  for(const [key,words] of Object.entries(SYNONYM_EXPAND)) for(const word of words){',
        '    if(out.includes(word)) out+=` ${key}`;',
        '  } return out.trim();}',
        'export function getMessageExpanded(q){return expandMessage(normalizeQuestion(q));}',
        'const GAMEPLAY_TIPS=[{pattern:/place/,replies:["Follow the river"]}];',
        'export function tryGameplayTip(q){const n=expandMessage(normalizeQuestion(q));',
        '  for(const tip of GAMEPLAY_TIPS) if(tip.pattern.test(n))return tip.replies[0];}',
        'function cleanLog(s){return s.replace(/trace/g, "logs");}'
    ].join('\n');
    const lib = [
        'import {normalizeQuestion,expandMessage} from "./intent.js";',
        'import {KNOWLEDGE_ENTRIES} from "./answers.js";',
        'const CHAT_ENTRIES=[{patterns:[/hello/],answers:["Follow the river"]}];',
        'export function tryBasicChat(q){for(const e of CHAT_ENTRIES)if(e.patterns[0].test(q))return e.answers[0];}',
        'const WORD_OPS=[[/plus/g,"+"]];',
        'function parseMathFragment(s){for(const [p,v] of WORD_OPS)s=s.replace(p,v);return s;}',
        'function scoreEntry(q,e){const raw=q.toLowerCase(),n=expandMessage(normalizeQuestion(q));',
        '  for(const p of e.patterns)if(p.test(raw)||p.test(n))return 10;return 0;}',
        'export const score=q=>KNOWLEDGE_ENTRIES.map(e=>scoreEntry(q,e));'
    ].join('\n');
    const run = async (source=intent, caller=lib) => {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/main.js',caller],['BP/scripts/intent.js',source],
            ['BP/scripts/answers.js','import {CARD} from "./extra.js";export const KNOWLEDGE_ENTRIES=[...CARD];'],
            ['BP/scripts/extra.js','export const CARD=[{patterns:[/trail/],keywords:["ridge"],answers:["Follow the river"]}];']]);
        const r = await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],processScripts:true,injectRuntime:true});
        for (const f of fs.list().filter(p=>p.endsWith('.js'))) acorn.parse(await fs.readText(f),{sourceType:'module',ecmaVersion:'latest'});
        const [head, ...rows]=NS.worldParseCsv(r.workbook['input_aliases.csv']);
        return {head,rows,stage:name=>rows.filter(r=>r.at(-1)===name),text:await fs.readText('BP/scripts/intent.js')};
    };
    const result=await run(), normal=result.stage('normalize'), alias=result.stage('expand');
    const place=normal.find(r=>r[1]==='place'), expansion=alias.find(r=>r[1]==='place');
    check('#228 只在已验证的输入链末列标明阶段，保留原有列位置',
        result.head.at(-1)==='input_stage' && result.head[8]==='file' && result.head[9]==='add_zh_CN' &&
        result.rows.every(r=>r.length===result.head.length));
    check('#228 同一个目标的两条规范化正则合并，保留重音、可选词和完整正则',
        normal.length===2 && place?.[3]==='nơi | noi | địa | địa điểm' && place[5]==='vi_VN' &&
        place[7]==='/n[ơo]i/g /địa( điểm)?/g' && place[8]==='BP/scripts/intent.js');
    check('#228 同名扩展与替换分开，不合并原有回答', alias.length===2 && expansion?.[3]==='spot | corner' && !expansion[2]);
    check('#228 下游同文回答按原文、规范化及两者兼用三路分开', ['raw','normalized','raw_or_normalized'].every(s=>
        result.stage(s).length===1 && result.stage(s)[0][1]==='Follow the river') &&
        result.stage('raw_or_normalized')[0][4]==='ridge');
    check('#228 数学运算词单独标明，清理标点与日志不进入入口表',
        result.stage('math')[0]?.[1]==='+' && result.rows.length===8 && result.rows.every(r=>!r[7].includes('trace')));
    check('#228 工作表不改写原作者的替换与扩展',result.text.includes('replace(/đường/g," trail ")') &&
        result.text.includes('if(out.includes(word)) out+=` ${key}`;'));
    for (const [name, changed] of [
        ['规范化没有到达扩展',intent.replace('expandMessage(normalizeQuestion(q))','expandMessage(q)')],
        ['扩展未实际消费同义词',intent.replace('out.includes(word)','out.includes(key)')],
        ['追加了错误的变量',intent.replace('${key}','${word}')],
        ['结果写到其他对象',intent.replace('s=s.replace','other=s.replace')],
        ['只同名的空映射',intent.replace('const SYNONYM_EXPAND = {','const SYNONYM_EXPAND = load();const other = {')]
    ]) {
        const control=await run(changed);
        check('#228 '+name+'保留旧工作表',!control.head.includes('input_stage') && !control.rows.some(r=>r[1]==='place'));
    }
    const decoy=await run(intent.replace('replace(/đường/g','replace(/.+/g'));
    check('#228 不把任意通配符展开成可输入词',decoy.stage('normalize').length===1 &&
        decoy.stage('normalize')[0]?.[1]==='place');
    const other=await run(intent,lib.replace('p.test(raw)||',''));
    check('#228 下游只测一侧时不错误标成两者兼用',other.stage('raw_or_normalized').length===0);
};
