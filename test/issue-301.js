const vm = require('node:vm');

module.exports = async function inspectEquipment(NS, MemFS, check) {
    const categories = [
        'const MATERIALS={wood:"Wood"}, KINDS={rod:{label:"Rod"}}, SPECIAL={bow:{baseName:"Bow"}};',
        'export function classify(material,info){return {baseName:MATERIALS[material]+" / "+info.label};}',
    ].join('\n');
    const source = [
        'import {readMainhand} from "../core/aggregate.js";',
        'function describe(player){',
        ' const held=readMainhand(player), data=held.data;',
        ' const lines=["Equipment Details", "Item: "+data.cls.baseName+" ("+held.item.typeId+")",',
        '   "Rarity: "+data.rarity.color+data.rarity.label, "Quality: "+data.quality.color+data.quality.label+" times "+data.quality.mult,',
        '   "Level: "+data.level, "Seed: "+data.seed];',
        ' const bits=["Set level","Set tier"]; lines.push("Override: "+bits.join(" + "));',
        ' for(const def of data.stats){',
        '   const total=8, base=5;',
        '   const suffix=total===base?"":" (Base "+base+" plus "+(total - base)+")";',
        '   lines.push("  §7"+def.label+": §f"+total+suffix);',
        ' }',
        ' for(const id of data.effects)lines.push("  §d◈ "+(EFFECT_BY_ID[id]?.label ?? id));',
        ' player.sendMessage(lines.join("\\n"));',
        '}',
    ].join('\n');
    const convert = code => {
        const ctx = new NS.ExtractContext();
        const info = NS.collectScriptInfo(code);
        const inspectionNames = NS.equipmentNames?.(NS.collectScriptInfo(categories).ast, info.ast);
        const {content} = NS.processScript(code, 'BP/scripts/systems/commands.js',ctx,{injectRuntime:true,info,inspectionNames});
        acorn.parse(content,{ecmaVersion:'latest',sourceType:'module'});
        return {content,ctx};
    };
    const {content,ctx}=convert(source);
    const probe = [
        'const out=[], EFFECT_BY_ID={spark:{label:"Sparks"}};',
        'const readMainhand=p=>({item:{typeId:"custom:rod"},data:{cls:p.cls,rarity:{color:"§b",label:"Rare"},',
        ' quality:{color:"§a",label:"Fine",mult:1.5},stats:[{label:"Power"}],effects:["spark","Rare"],level:3,seed:42}});',
        '__i18n.reg(["Wood","Rod","Rare","Fine","Power","Sparks","Bow"].map(s=>[s,"word."+s]),[]);',
        'for (const cls of [{material:"wood",kind:"rod",baseName:"Wood / Rod"},{material:"custom",kind:"bow",baseName:"Bow"}])',
        ' describe({cls,sendMessage:m=>out.push(m)});',
        'JSON.stringify(out);',
    ].join('\n');
    const [main,custom]=JSON.parse(vm.runInNewContext(content.replace(/^import .*$/gm,'')+'\n'+probe,{}, {timeout:2000}));
    const get=(m,pattern)=>m.rawtext.find(x=>ctx.entries.get(x.translate)?.value===pattern)?.with?.rawtext;
    const args=get(main,'Rarity: %1$s%2$s'), quality=get(main,'Quality: %1$s%2$s times %3$s');
    const item=get(main,'Item: %1$s (%2$s)'), other=get(custom,'Item: %1$s (%2$s)');
    const tag=x=>x?.rawtext?.[0]?.translate;
    check('#301 检视模板内独立传入颜色、稀有度、品质与倍率',
        args?.[0].text==='§b' && tag(args[1])==='word.Rare' && quality?.[0].text==='§a' &&
        tag(quality[1])==='word.Fine' && quality[2].text==='1.5');
    check('#301 作者材料与类别按字段组合，原始 ID 与同名自定义项不翻译',
        ctx.entries.get(item?.[0].translate)?.value==='%1$s / %2$s' &&
        item[0].with.rawtext.map(tag).join('|')==='word.Wood|word.Rod' && item[1].text==='custom:rod' && other?.[0].text==='Bow');
    const stat=main.rawtext.find(x=>x.rawtext?.[0].text==='  §7');
    const effects=main.rawtext.filter(x=>x.rawtext?.[0].text==='  §d◈ ');
    check('#301 保留加成的两个参数、效果图标、未知效果 ID 和重排用的覆盖参数',
        stat?.rawtext[3].with?.rawtext.map(p=>p.text).join('|')==='5|3' && tag(effects[0]?.rawtext[1])==='word.Sparks' &&
        effects[1]?.rawtext[1].text==='Rare' && get(main,'Override: %1$s')?.[0].rawtext[1].text===' + ');
    check('#301 行数组还有其他业务用途或读取来源不符时不改消息组装',
        [source.replace('player.sendMessage','audit(lines);player.sendMessage'),source.replace('aggregate.js','other.js')]
            .every(s=>convert(s).content.includes('lines.join("\\n")')));

    // Emulate the two passes on translated-only exports that already moved a
    // template. No filename outside the recognized inspection gets this plan.
    const old = 'script.commands.fmt_21', key = 'script.commands.fmt', file = 'bp/scripts/systems/commands.js';
    const oldRow = '§7阶级[%1$s%2$s]', newRow = '§7Tier: %1$s%2$s';
    const bind = (keys,rows,author=false) => {
        const extract = plan => {
            const ctx = new NS.ExtractContext({
                knownKeys:new Set(keys),prevKeys:new Set(keys),
                existingValues:new Map(keys.map(k => [k,new Set([oldRow])])),
                keyLangs:new Map(keys.map(k => [k,new Set(['zh_CN'])])),
                recordSeries:!plan,alignPlan:plan,
            });
            ctx.indexedTables = {
                files:new Set(), hudSeries:new Map(), hudFiles:new Set(), scripts:new Set(), equipmentTables:new Set([file]),
                authorKeys:new Set(author ? keys : []), sources:[], next:new Map(),
            };
            return {ctx,used:rows.map(row=>ctx.alloc(key,row,{kind:'script',file}))};
        };
        return extract(NS.alignSeries(extract().ctx)).used;
    };
    check('#301 仅中文移位旧模板须双向唯一，保留原键并按独立参数识别',
        bind([old],['§7Item: %1$s (%2$s)',newRow]).join('|')===key+'|'+old);
    check('#301 不借用重复旧译、同形原文或作者所有的模板',
        bind([old,old+'0'],[newRow])[0]===key && bind([old],[newRow,newRow+'!']).every(k=>k!==old) &&
        bind([old],[newRow],true)[0]===key);

    const game = [
        ['manifest.json', JSON.stringify({format_version:2,header:{name:'Tools',description:'Tool box',
            uuid:'23400000-1111-2222-3333-444444444444',version:[1,0,0]},modules:[{type:'script'}]})],
        ['scripts/data/categories.js',categories],
        ['scripts/data/tables.js','export const RARITIES=[],QUALITIES=[],STAT_DEFS=[],EFFECT_DEFS=[];'],
        ['scripts/core/render.js','export function buildLore(d){return [d.label];}'],
        ['scripts/lib/codec.js','export function attachPayload(rows){return rows;}'],
        ['scripts/core/itemData.js','import {buildLore} from "./render.js";import {attachPayload} from "../lib/codec.js";' +
            'export function stampItem(itemStack,d){itemStack.setLore(attachPayload(buildLore(d)));}'],
        ['scripts/systems/commands.js',source.replace('Rarity: ','§7Tier: ')],
    ];
    const path = 'tools_texts_RP/texts/zh_CN.lang';
    let history = '## ==== addon-i18n ====\n'+old+'='+oldRow+'\n';
    for (let round=1; round<=2; round++) {
        const fs = new MemFS([...game.map(([f,s])=>['tools_BP/'+f,s]), [path,history]]);
        await NS.runPipeline(fs,{baseName:'tools'});
        const js = await fs.readText('tools_BP/scripts/systems/commands.js');
        history = await fs.readText(path);
        check('#301 并排放回无清单语言目录，第'+round+'轮实际消息仍引用旧键',
            js.includes('translate:"'+old+'"') && NS.parseLang(history).get(old)===oldRow);
    }
};
