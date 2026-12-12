const vm = require('node:vm');

module.exports = async function equipmentDisplayFields(NS, MemFS, check) {
    const manifest = JSON.stringify({format_version:2,header:{name:'Garden',description:'Example pack',
        uuid:'45670002-1111-2222-3333-444444444444',version:[1,0,0]},modules:[{type:'script'}],
        dependencies:[{module_name:'@minecraft/server',version:'2.0.0'}]});
    const tables = ['RARITIES','QUALITIES','STAT_DEFS','EFFECT_DEFS'].map(id=>'export const '+id+'=[];').join('\n');
    const categories = [
        'const MATERIALS={blue:"Blue Stone"}, KINDS={pot:{label:"Plant Pot"}}, SPECIAL={jar:{baseName:"Garden Jar"}};',
        'export function classify(material,info){return {baseName:MATERIALS[material]+" / "+info.label};}',
    ].join('\n');
    const render = [
        'const R="§r";',
        'export function buildName(cls,roll){return R+roll.rarity.color+cls.baseName;}',
        'export function buildLore(cls){return [cls.baseName];}',
    ].join('\n');
    const commands = [
        'import {readMainhand} from "../core/aggregate.js";',
        'function describe(player){const held=readMainhand(player),data=held.data;}',
    ].join('\n');
    const writer = [
        'import {buildName,buildLore} from "./render.js";',
        'import {attachPayload} from "../lib/codec.js";',
        'export function stampItem(itemStack,c,data){',
        '  itemStack.nameTag=buildName(c,data);',
        '  itemStack.setLore(attachPayload(buildLore(c),data.seed));',
        '}',
    ].join('\n');
    const input = async (opts={},source=writer,renderer=render)=>{
        const fs=new MemFS([
            ['manifest.json',manifest],['scripts/data/tables.js',tables],['scripts/data/categories.js',categories],
            ['scripts/core/render.js',renderer],['scripts/core/itemData.js',source],['scripts/systems/commands.js',commands],
            ['scripts/lib/codec.js','export function attachPayload(lore,seed){return lore.concat(seed)}'],
        ]);
        const res=await NS.runPipeline(fs,{baseName:'example',...opts});
        const api=res.manualSession, fields=api?.ctx.untranslatable.filter(u=>u.nameSite)||[];
        const file='example_BP/scripts/core/itemData.js';
        const run=async()=>{
            const js=await fs.readText(file);
            acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            const init=render.replaceAll('export ','')+'\nfunction attachPayload(a,b){return a.concat(b)}';
            const probe=[
                'function val(material,kind,baseName){',
                ' const c=Object.freeze({material,kind,baseName}), item={setLore(a){this.rows=a}};',
                ' stampItem(item,c,{seed:"001",rarity:{color:"§b"}});return [item.nameTag,c.baseName,item.rows.at(-1)];',
                '}',
                'JSON.stringify([val("blue","pot","Blue Stone / Plant Pot"),val("","jar","Garden Jar"),',
                '  val("custom","pot","Blue Stone / Plant Pot"),val("blue","pot","Custom Name")])',
            ].join('\n');
            return JSON.parse(vm.runInNewContext(init+'\n'+js.replace(/^import .+$/gm,'').replace('export ','')+'\n'+probe,{}, {timeout:2000}));
        };
        return {fs,api,fields,run,res,file};
    };
    const {fields,fs,run,api,file,res}=await input();
    check('#203 分类名称、单独名称和双参数格式位于实际写入模块，没有新建其他语言键',
        fields.length===4 && fields.every(u=>u.file===file) &&
        fields.map(u=>u.text).join('|')==='Blue Stone|Plant Pot|Garden Jar|%1$s / %2$s' &&
        ![...res.ctx.entries.keys()].some(k=>/itemdata/i.test(k)));
    if (fields.length!==4) return;
    const before=await run(),original=await fs.readText(file);
    for (const [i,u] of fields.entries()) api.setValue(u.ref,['蓝石','花盆','罐子','%2$s〔%1$s〕'][i]);
    const applied=await api.applyTo(fs),edited=await run();
    check('#203 只改内置分类显示名，保留颜色、原分类、自定义名称、独立负载和词序',
        applied.missed===0 && applied.files===1 && edited[0][0]==='§r§b花盆〔蓝石〕' && edited[1][0]==='§r§b罐子' &&
        edited.every((v,i)=>v[1]===before[i][1] && v[2]==='001' && (i<2 || v[0]===before[i][0])));
    api.setValue(fields[0].ref,'§r蓝石');
    api.setValue(fields[3].ref,'%2$s%2$s');
    const invalid=await api.applyTo(fs);
    check('#203 拒绝引入颜色和丢失占位符，保留上次成功的修改',
        invalid.missed===2 && JSON.stringify(await run())===JSON.stringify(edited));
    for (const u of fields) api.setValue(u.ref,u.text);
    await api.applyTo(fs);
    await NS.runPipeline(fs,{baseName:'example'});
    check('#203 手改撤销与再次处理不会重复插入助手或改变原名',await fs.readText(file)===original);
    const key=s=>[...res.ctx.entries].find(([,v])=>v.value===s)?.[0];
    const fixed=await input({bakeZh:true,bakeLang:{[key('Plant Pot')]:'花盆',[key('Garden Jar')]:'罐子'}});
    const baked=await fixed.run();
    fixed.api.setValue(fixed.fields[1].ref,'园艺盆');
    await fixed.api.applyTo(fixed.fs);
    check('#203 固定简中按已归属的字段独立回退，手工修改只覆盖目标字段',
        baked[0][0]==='§r§bBlue Stone / 花盆' && baked[1][0]==='§r§b罐子' &&
        (await fixed.run())[0][0]==='§r§bBlue Stone / 园艺盆');
    const unsafe=await input({bakeZh:true},writer+'\nfunction store(item){save(item.nameTag)}');
    check('#203 额外保存名称时不暴露名称字段，跳过通用固定写入并警告',
        unsafe.fields.length===0 && (await unsafe.fs.readText(file)).includes('nameTag=buildName(c,data)') &&
        unsafe.res.ctx.warnings.some(w=>w.includes('保留原始 nameTag')));
    const variants=await Promise.all(['+cls.baseName','+roll.rarity.color+cls.baseName'].map(expr=>
        input({},writer,render.replace('R+roll.rarity.color+cls.baseName',expr))));
    check('#203 一元加号不能作为名称拼接，其他版本照常转换',variants.every(x=>x.fields.length===0));
    const escaped=await input({bakeZh:true},writer,render+
        '\nexport function needsDisplayRefresh(stack){const n=stack?.nameTag;save(n);return !n.startsWith(R)}');
    check('#203 即使在格式检查函数内也排除额外保存名称的版本',
        !escaped.fields.length && (await escaped.fs.readText(file)).includes('nameTag=buildName(c,data)'));
};
