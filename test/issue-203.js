const vm = require('node:vm');

module.exports = async function editableNameTags(NS, MemFS, check) {
    const manifest = JSON.stringify({format_version:2,header:{name:'Village',description:'Village guide',
        uuid:'45670000-1111-2222-3333-444444444444',version:[1,0,0]},modules:[{type:'script'}]});
    const code = [
        'const names={"mod:guide":"First Guide","mod:shop":"Market Keeper","mod:key":"Quest Name","mod:boss":"Mission Boss"};',
        'const same="First Guide";',
        'function show(e,player,owner,pet){',
        ' if(e.isValid && names[e.typeId])e.nameTag=names[e.typeId];',
        ' pet.nameTag=`§3${owner?.name} owns\\n§8Tiny Creature§r`;',
        ' const bag={};bag.nameTag=`${player.name} pack`;',
        ' return [e.nameTag,pet.nameTag,bag.nameTag,same];',
        '}',
    ].join('\n');
    const input = async (text=code,options={})=>{
        const fs = new MemFS([
            ['manifest.json',manifest],['scripts/player.js',text],
            ['scripts/state.js','function test(e){return e.nameTag==="Quest Name"}'],
            ['functions/tag.mcfunction','say @e[name="Mission Boss"]'],
        ]);
        const result=await NS.runPipeline(fs,{baseName:'village',...options});
        const file=fs.list().find(path=>path.endsWith('scripts/player.js'));
        const api=result.manualSession;
        const names=(api?.ctx.untranslatable || []).filter(u=>u.nameSite);
        const read=()=>fs.readText(file);
        const execute=async(typeId='mod:guide')=>{
            const js=await read();
            acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            const run='JSON.stringify(show({typeId:'+JSON.stringify(typeId)+',isValid:true},{name:"First Guide"},{name:"First Guide"},'+
                '{setDynamicProperty(k,v){if(v!=="§3First Guide owns\\n§8Tiny Creature§r")throw Error(k)}}))';
            return JSON.parse(vm.runInNewContext(js+'\n'+run,{}, {timeout:2000}));
        };
        return {fs,result,file,read,api,names,execute};
    };
    const {fs,file,api,names,execute,result}=await input();
    const guide=names.find(u=>u.text==='First Guide');
    const pet=names.find(u=>u.text.includes('Tiny Creature'));
    const bag=names.find(u=>u.text.endsWith(' pack'));
    check('#203 单行为包移动后按实体 ID 和玩家变量识别 4 项，排除脚本身份与选择器',
        names.length===4 && file==='village_BP/scripts/player.js' && names.every(u=>u.file===file) &&
        guide && pet && bag && !names.some(u=>/Quest|Boss/.test(u.text)));
    if (!guide || !pet || !bag) return;
    const rows=NS.worldParseCsv(result.workbook['untranslatable.csv'].replace(/^\uFEFF/,''));
    const translations=new Map([[guide.ref,'Market Keeper'],[bag.ref,'%1$s的包'],[pet.ref,'§3%1$s的\n§8生物`${untouched}§r']]);
    const csv=rows.filter((r,i)=>!i||translations.has(r[0])).map(([ref,...row],i)=>
        (i?['F|'+(i+60),...row.slice(0,-1),translations.get(ref)]:[ref,...row])
        .map(c=>'"'+c.replace(/"/g,'""')+'"').join(',')).join('\r\n');
    const applied=api.importCsv(csv);
    const saved=await api.applyTo(fs);
    const values=await execute();
    check('#203 旧序号表按文件、位置与原文导入，名字相同的普通字符串和表达式保持不变',
        applied.applied===3 && saved.missed===0 && saved.files===1 && saved.renamed===0 &&
        values.join('|')==='Market Keeper|§3First Guide的\n§8生物`${untouched}§r|First Guide的包|First Guide');
    api.setValue(pet.ref,'掉了玩家名');
    const invalid=await api.applyTo(fs);
    check('#203 丢失参数或颜色的译文不覆盖上次成功写入的名字',
        invalid.missed===1 && (await execute())[1]===values[1]);
    for (const u of names) api.setValue(u.ref,u.text);
    const undo=await api.applyTo(fs);
    check('#203 重复修改和恢复精确定位到原名字及模板',
        undo.missed===0 && api.edits===0 && (await execute()).join('|')==='First Guide|§3First Guide owns\n§8Tiny Creature§r|First Guide pack|First Guide');
    const unsafe=await input(code+'\nstore(names);');
    check('#203 词表还有存档用途时不列出字典项，独立模板继续可编辑',
        unsafe.names.length===2 && unsafe.names.every(u=>u.text.includes('%1$s')));
    const locate=s=>[...result.ctx.entries].find(([,v])=>v.value===s)?.[0];
    const bakeLang=Object.fromEntries([['First Guide','向导'],['Market Keeper','店员'],['Quest Name','任务'],['Mission Boss','首领'],
        [pet.text,'§3%1$s的\n§8宠物§r'],[bag.text,'%1$s背囊']].map(([s,v])=>[locate(s),v]));
    const fixed=await input(code,{bakeZh:true,bakeLang});
    const baked=await fixed.execute();
    check('#203 启用固定写入也保留身份比较与选择器读取的名称',
        (await fixed.execute('mod:key'))[0]==='Quest Name' && (await fixed.execute('mod:boss'))[0]==='Mission Boss');
    const stored=await input(code.replace('const bag={};','pet.setDynamicProperty("saved",pet.nameTag);const bag={};'),{bakeZh:true,bakeLang});
    check('#203 同一名字还直接写入存档时保留原赋值并说明',
        !stored.names.some(u=>u.text===pet.text) && stored.result.ctx.warnings.some(w=>w.includes('pet.2') && w.includes('存档')) &&
        (await stored.execute())[1]==='§3First Guide owns\n§8Tiny Creature§r');
    check('#203 固定中文时同名玩家不走词典查找',
        baked.join('|')==='向导|§3First Guide的\n§8宠物§r|First Guide背囊|First Guide',JSON.stringify({baked,bakeLang}));
    fixed.api.setValue(fixed.names.find(u=>u.text==='First Guide').ref,'Market Keeper');
    fixed.api.setValue(fixed.names.find(u=>u.text===bag.text).ref,'%1$s的包');
    const edited=await fixed.api.applyTo(fixed.fs);
    check('#203 手工填写另一个词条的原名时不再经过第二次固定翻译',
        edited.missed===0 && (await fixed.execute()).join('|')==='Market Keeper|§3First Guide的\n§8宠物§r|First Guide的包|First Guide');
};
