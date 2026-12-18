// Hidden brewing ingredients and drinks can be obtained outside Creative.
module.exports = async function hiddenBrewing(NS, MemFS, check) {
    const ingredient = 'gs_cp:frog_lump_essence', drink = 'gs_cp:heat_potion', other = 'gs_cp:marker';
    const ids = [ingredient, drink, other], [first, second, unused] = ids.map(id => 'item.' + id);
    const path = 'recipes/gs/cp/magma_caves/heat_potion.json', zh = 'RP/texts/zh_CN.lang', en = 'RP/texts/en_US.lang';
    const uuid = n => '187' + n + 'def0-dddd-4222-bbbb-0123456789ab';
    function manifest(type, n) {
        return JSON.stringify({format_version:2, header:{name:'Brewing', description:'Test', version:[1,0,0], uuid:uuid(n)},
            modules:[{type}], dependencies:type === 'data' ? [{uuid:uuid(2),version:[1,0,0]}] : []});
    }
    async function run({recipe, root='BP/', authored, omit, options, history, peer=false, animation='drink'}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [en, first+'=Herb\n'+unused+'=Marker\n'+second+'=Tonic']]);
        for (const id of ids) {
            if (id === omit) continue;
            const components = id === drink ? {'minecraft:use_animation':animation} : {};
            if (id === authored) components['minecraft:display_name'] = {value:'custom.name'};
            fs.writeText('BP/items/'+id.split(':')[1]+'.json',JSON.stringify({'minecraft:item':{
                description:{identifier:id,menu_category:{category:'none'}}, components
            }}));
        }
        if (peer) {
            fs.writeText('Other/manifest.json',manifest('resources',3));
            fs.writeText('Other/texts/en_US.lang',first+'=Foreign');
        }
        if (root==='Elsewhere/') fs.writeText('Elsewhere/manifest.json',manifest('data',4));
        fs.writeText(root+path,JSON.stringify({'minecraft:recipe_brewing_container':{
            description:{identifier:drink},tags:['brewing_stand'],input:'minecraft:potion_type:awkward',
            reagent:ingredient,output:drink,unlock:[{item:ingredient}], ...recipe
        }}));
        for (const [k,v] of history || []) fs.writeText(k,v);
        const {workbook} = await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...options});
        const text = fs.files.get(zh) || '';
        return {fs,text,dict:NS.parseLang(text),csv:workbook['strings.csv']};
    }
    const initial = await run({options:{processScripts:false},peer:true});
    check('#187 隐藏酿造材料和成品独立补名，非材料不进入工作表',
        initial.dict.get(first)==='Herb' && initial.dict.get(second)==='Tonic' && !initial.dict.has(unused) &&
        [first,second].every(k=>initial.csv.includes(k+',')) && !initial.csv.includes(unused+','));
    check('#187 酿造名称只补入配对资源包',
        !NS.parseLang(initial.fs.files.get('Other/texts/zh_CN.lang') || '').has(first));
    const disabled = await run({options:{fillMissing:false}}), all = await run({options:{includeHiddenItems:true}});
    check('#187 酿造名称尊重关闭补全和全量包含选项',
        [first,second,unused].every(k=>!disabled.dict.has(k) && all.dict.has(k)));
    const special = await run({authored:ingredient});
    check('#187 自带显示名的材料不补默认名，成品独立补全',
        !special.dict.has(first) && special.dict.get(second)==='Tonic');
    for (const [label,params] of [
        ['配方不完整',[{recipe:{tags:[]}}, {recipe:{unlock:[null]}}, {recipe:{input:'missing'}}]],
        ['物品身份不匹配',[{recipe:{reagent:other}}, {recipe:{output:'other:heat_potion'}}, {recipe:{description:{identifier:other}}}]],
        ['用法或归属不匹配',[{animation:'eat'}, {root:'Elsewhere/'}]]
    ]) {
        const results = await Promise.all(params.map(run));
        check('#187 '+label+'时不认领酿造物品',results.every(r=>![first,second,unused].some(k=>r.dict.has(k))));
    }
    // 没有定义的英文键按普通语言行补全，仍有隐藏定义的一端不应被配方带入。
    const noHerb = await run({omit:ingredient}), noTonic = await run({omit:drink});
    check('#187 酿造缺一端定义时保留普通英文键的原有补全方式',
        noHerb.dict.get(first)==='Herb' && !noHerb.dict.has(second) &&
        noTonic.dict.get(second)==='Tonic' && !noTonic.dict.has(first));
    for (const bilingual of [true,false]) {
        let previous = new Map([[en,initial.fs.files.get(en)],[zh,first+'=草叶\n'+unused+'=原稿保留\n']]);
        let stable = true;
        for (let i=0;i<3;i++) {
            if (!bilingual) previous.delete(en);
            const round = await run({history:previous});
            stable &&= round.dict.get(first)==='草叶' && round.dict.get(second)==='Tonic' &&
                round.dict.get(unused)==='原稿保留' && round.text.includes(first+'=草叶\n'+unused+'=原稿保留');
            previous = new Map([[zh,round.text],[en,round.fs.files.get(en)]]);
        }
        check('#187 酿造材料'+(bilingual?'双语':'仅中文')+'三轮回填保留译文和顺序、独立补成品', stable);
    }
};
