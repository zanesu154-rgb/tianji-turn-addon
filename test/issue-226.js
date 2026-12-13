module.exports = async function itemAliases(NS, MemFS, check) {
    const pack = (id, type) => JSON.stringify({format_version:2, header:{name:'Demo', description:'Demo pack',
        uuid:'13000000-1111-2222-3333-44444444444'+id, version:[1,0,0]},
        modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/main.js'}]:[{type}]});
    const source = [
        'import {ItemComponentTypes as Unused,BlockTypes as Other} from "@minecraft/server";',
        'import {BlockTypes as Catalog,ItemComponentTypes as Components} from "@minecraft/server";',
        'const custom={pinkbrick:"sample:rose_brick",rosebrick:"sample:rose_brick",arena:"minecraft:sand"};',
        'function fold(v){return v.toLowerCase().trim().replace(/[-_ ]/g,"");}',
        'function known(){return new Map(Catalog.getAll().map(b=>[fold(b.id),b.id]));}',
        'function resolve(input){const trimmed=input.trim();if(!trimmed.length)return;',
        ' const code=fold(trimmed),found=custom[code];return void 0!==found ? found : known().get(code);}',
        'function search(entity){const label=entity.nameTag.trim();return resolve(label);}',
        'const rules=[{aliases:["underwater","water_breathing"],icon:"bubble",effect:"minecraft:water_breathing"}];',
        'function inspect(item){const potion=item.getComponent(Components.Potion);if(!potion)return;',
        ' const key=potion.potionEffectType.id.replace("minecraft:","").toLowerCase();',
        ' return rules.find(row=>row.aliases.some(value=>key.includes(value)));}',
        'const chat=[{aliases:["summon friend"],answers:["Welcome home"]}];',
        'export {inspect,search,chat};'
    ].join('\n');
    async function run(text) {
        const fs = new MemFS([['BP/manifest.json',pack(1,'data')],['RP/manifest.json',pack(2,'resources')],
            ['BP/scripts/main.js',text]]);
        const r=await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],processScripts:true,injectRuntime:true});
        const script=await fs.readText('BP/scripts/main.js');
        acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
        const [head,...rows]=NS.worldParseCsv(r.workbook['input_aliases.csv'] || 'head');
        return {head,rows,script, tags:rows.filter(r=>r.at(-1)==='name_tag'),
            potion:rows.some(r=>r[4].includes('underwater')), chat:rows.some(r=>r[4].includes('summon friend'))};
    }
    const result=await run(source), brick=result.tags.find(r=>r[1]==='sample:rose_brick');
    check('#226 重复 API 导入按实际绑定解析，仅导出玩家输入',!result.potion&&result.chat&&result.rows.length===3);
    check('#226 命名牌按方块 ID 合并，保留原别名和来源', result.tags.length===2 &&
        brick?.[0]==='命名牌' && brick[2]==='' && brick[3]==='pinkbrick | rosebrick' && brick[8]==='BP/scripts/main.js' &&
        result.tags.some(r=>r[1]==='minecraft:sand' && r[3]==='arena'));
    check('#226 命名牌允许填写目标语言，原脚本未知值兜底和药水查找不变',
        result.head.includes('add_zh_CN') && result.head.at(-1)==='input_stage' &&
        result.script.includes('found : known().get(code)') && result.script.includes('potion.potionEffectType.id') &&
        result.script.includes('row.aliases.some(value=>key.includes(value))'));
    for (const [label, changed] of [
        ['非玩家命名牌',source.replace('entity.nameTag','entity.typeId')],
        ['键没有经过规范化',source.replace('code=fold(trimmed)','code=trimmed')],
        ['没有方块注册表',source.replace('Catalog.getAll()','other.getAll()')],
        ['注册表和对象使用不同键',source.replace('known().get(code)','known().get(trimmed)')],
        ['混合普通文字',source.replace('"minecraft:sand"','"Sand block"')]
    ]) {
        const v=await run(changed);
        check('#226 '+label+'时不把字典标成命名牌',!v.tags.length&&v.chat&&!v.potion);
    }
    for (const [label,changed] of [
        ['同一表另有读取',source+'\nexport function readAliases(){return rules[0].aliases;}'],
        ['标签来自玩家',source.replace('potion.potionEffectType.id','item.nameTag')],
        ['相似组件',source.replace('Components.Potion','Components.Other')],
        ['其他包定义的同名类型',source.replace('as Components} from "@minecraft/server"','as Components} from "./other.js"')],
        ['查找使用别的输入',source.replace('key.includes(value)','query.includes(value)')]
    ]) {
        const v=await run(changed);
        check('#226 '+label+'时保留已有输入规则',v.potion&&v.chat);
    }
    const renamed=await run(source.replaceAll('rules','r1').replaceAll('custom','z9').replaceAll('fold','f7').replaceAll('resolve','b3'));
    check('#226 换用短变量名仍按实际输入来源处理',renamed.tags.length===2&&!renamed.potion&&renamed.chat);
};
