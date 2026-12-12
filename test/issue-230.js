const vm = require('node:vm');

module.exports = async function equippedLore(NS, MemFS, check) {
    const manifest = version => JSON.stringify({ format_version:2,
        header:{ name:'Gear', description:'Items', uuid:'12000000-1111-2222-3333-444444444444', version:[1,0,0] },
        modules:[{type:'script'}], dependencies:[{module_name:'@minecraft/server', version}] });
    const labels = ['Mythic tier', 'Normal quality', 'Attack power', 'Thunder strike'];
    const tables = ['RARITIES', 'QUALITIES', 'STAT_DEFS', 'EFFECT_DEFS'].map((name,i) =>
        'export const ' + name + '=[{label:"' + labels[i] + '"}];').join('\n');
    const writer = [
        'import {buildLore} from "./render.js";',
        'import {attachPayload} from "../lib/codec.js";',
        'export function stampItem(itemStack, data, seed){',
        '  itemStack.setLore(attachPayload(buildLore(data), seed));',
        '}',
    ].join('\n');
    const files = [
        ['scripts/core/render.js','export function buildLore(data){return data.slice();}'],
        ['scripts/lib/codec.js','export function attachPayload(rows, seed){return [...rows, seed];}'],
        ['scripts/data/tables.js', tables],
    ];
    const rp = 'gear_texts_RP/texts/', dir = 'gear_BP/scripts/';
    const convert = async (history = [], opts = {}, source = writer, version = '2.0.0') => {
        const fs = new MemFS([['manifest.json',manifest(version)], ...files, ['scripts/core/itemData.js',source], ...history]);
        await NS.runPipeline(fs, {baseName:'gear',bakeZh:true,...opts});
        const js = await fs.readText(dir + 'core/itemData.js');
        acorn.parse(js,{ecmaVersion:'latest',sourceType:'module'});
        const ctx = vm.createContext({});
        const execute = text => vm.runInContext('{\n' + text.replace(/^import .*$/gm,'').replace(/^export /gm,'') + '\n}', ctx, {timeout:2000});
        execute(await fs.readText(dir + 'data/tables.js'));
        const lines = ['§r§dMythic tier §8| §7Normal quality','§r§7Attack power §a+12','§r§5◈ §dThunder strike'];
        execute(js + '\nconst buildLore=x=>x.slice(),attachPayload=(x,s)=>x.concat(s);' +
            'stampItem({setLore:v=>globalThis.result=v},' + JSON.stringify(lines) + ',"Thunder strike");');
        return {js, lines, out:Array.from(ctx.result), zh:await fs.readText(rp + 'zh_CN.lang')};
    };
    const fresh = await convert();
    const marked = labels.reduce((raw, word, i) => raw.replace('=' + word + '\n', '=' + ['神话','标准','攻击','雷击'][i] + '\n'),fresh.zh);
    const expected = ['§r§d神话 §8| §7标准','§r§7攻击 §a+12','§r§5◈ §d雷击','Thunder strike'];
    const input = [['texts/zh_CN.lang',marked]];
    const current = await convert(input);
    check('#230 字符串 Lore 保留颜色、图标和数值，编码追加的同名负载绝不翻译',
        current.out.join('|') === expected.join('|') && current.out.every(s=>typeof s === 'string') &&
        !NS.upgradeRuntime(current.js));
    const missing = await convert([['texts/zh_CN.lang',marked.replace(/^.*=标准\n/m,'')]]);
    check('#230 品质一行缺译时不挤占属性或效果的旧键',
        missing.out.join('|') === expected.join('|').replace('标准','Normal quality'));
    const loose = await convert([[rp + 'zh_CN.lang',marked]]);
    const off = await convert(input, {bakeZh:false});
    const unrelated = await convert(input, {}, writer.replace('../lib/codec.js','../lib/other.js'));
    check('#230 无清单的历史可供固定写入，未开启或来源不符时保留原处理',
        loose.out.join('|') === expected.join('|') && off.out.join('|') === [...off.lines,'Thunder strike'].join('|') &&
        !unrelated.js.includes('_lore(') && unrelated.js.includes('.BA('));
    const tooLong = await convert(input, {bakeLang:{'script.tables.str_3':'长'.repeat(51)}});
    check('#230 过长的效果译文只让该行回退，其他可见字段仍可翻译',
        tooLong.out[2] === tooLong.lines[2] && tooLong.out[0] === expected[0] && tooLong.out[1] === expected[1]);
    const blank = await convert(input, {bakeLang:{'script.tables.str_1':' ', 'script.tables.str_3':'Invalid\nline'}});
    check('#230 空白及跨行字段按原文显示，保留同一行的其他译文',
        blank.out[0] === expected[0].replace('标准','Normal quality') && blank.out[1] === expected[1] &&
        blank.out[2] === blank.lines[2]);
};
