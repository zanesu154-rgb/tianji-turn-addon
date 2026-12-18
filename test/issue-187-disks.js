module.exports = async function storageDisks(NS, MemFS, check) {
    const asn = 'fluffyalien_asn:', names = ['used_storage_disk','used_fluid_storage_disk','fluid_storage_disk','fluid_storage_disk_core','placeholder'];
    const keys = names.map(n => 'item.' + asn + n);
    const en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const uuid = n => '187' + n + 'def0-dddd-4222-bbbb-0123456789ab';
    const json = JSON.stringify;
    const manifest = (type, n) => json({format_version:2, header:{name:'Cabinet', description:'Test',version:[1,0,0],uuid:uuid(n)},
        modules:type==='data' ? [{type},{type:'script',language:'javascript',entry:'scripts/main.js'}] : [{type}],
        dependencies:type==='data' ? [{uuid:uuid(2),version:[1,0,0]}] : []});
    const script = [
        'import {ItemStack as Stack,system as bus} from "@minecraft/server";',
        'const disk={onPlayerBreak(e){const data=read(e.block);if(data){',
        ' const item=new Stack("fluffyalien_asn:used_storage_disk");',
        ' item.setDynamicProperty("data",data),e.block.dimension.spawnItem(item,e.block.location);',
        '}}};',
        'const liquid={onPlayerBreak(e){const ids=keys(e.block);if(ids.length){',
        ' const slot=new Stack("fluffyalien_asn:used_fluid_storage_disk");',
        ' for(const id of ids)slot.setDynamicProperty(id,load(e.block,id));',
        ' e.block.dimension.spawnItem(slot,e.block.location);',
        '}}};',
        'bus.beforeEvents.startup.subscribe(e=>{',
        ' e.blockComponentRegistry.registerCustomComponent("fluffyalien_asn:storage_drive",disk),',
        ' e.blockComponentRegistry.registerCustomComponent("fluffyalien_asn:fluid_drive",liquid);',
        '}),other();'
    ].join('\n');
    async function run({source=script, options, rename, missing, history, change}={}) {
        const files = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/main.js',source],[en,keys.map((k,i)=>k+'=Case '+i).join('\n')]]);
        for (const name of names) {
            const components = name===rename ? {'minecraft:display_name':{value:'custom.display'}} : {};
            files.writeText('BP/items/'+name+'.json',json({'minecraft:item':{
                description:{identifier:asn+name,menu_category:{category:'none'}},components
            }}));
        }
        for (const name of ['storage_drive','fluid_drive']) files.writeText('BP/blocks/'+name+'.json',json({'minecraft:block':{
            description:{identifier:asn+name},components:missing===name ? {} : {[asn+name]:{}}
        }}));
        for (const [kind,name] of [['shapeless',names[2]],['shaped',names[3]]]) {
            const data = {description:{identifier:asn+name},tags:['crafting_table'],result:{item:asn+name}};
            if (name===names[2] && change) change(data);
            files.writeText('BP/recipes/asn/'+name+'.bec.json',json({['minecraft:recipe_'+kind]:data}));
        }
        for (const [k,v] of history || []) files.writeText(k,v);
        const {workbook}=await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],...options});
        return {files,dict:NS.parseLang(files.files.get(zh)||''),csv:workbook['strings.csv']};
    }
    const indexes = r => keys.map((k,i)=>r.dict.has(k)?i:'').join('');
    const initial = await run();
    check('#187 拆除两种驱动器的掉落及工作台产物独立补名，隐藏占位物仍被过滤',
        indexes(initial)==='0123' && keys.slice(0,4).every((k,i)=>initial.dict.get(k)==='Case '+i && initial.csv.includes(k+',')));
    const variants = [script.replace('storage_drive",disk','storage_drive",liquid'),
        script.replace('new Stack','new Local'),script.replace('item.setDynamicProperty','item.nameTag="Private";item.setDynamicProperty'),
        script.replace('item.setDynamicProperty','change(item);item.setDynamicProperty'),
        script.replace('spawnItem(item','spawnItem(other'),script.replace('const data=', 'const Stack=Local;const data=')];
    const controls=await Promise.all(variants.map(source=>run({source})));
    check('#187 注册不符、局部构造、改名或换物品时不认领掉落名',controls.every(r=>indexes(r)==='123'));
    check('#187 方块未绑定或物品自带显示名时不扩展默认名',
        indexes(await run({missing:'fluid_drive'}))==='023' && indexes(await run({rename:names[0]}))==='123');
    check('#187 只接受对应工作台的产物',indexes(await run({change:r=>r.tags=[]}))==='013' &&
        indexes(await run({change:r=>r.result.item=asn+names[4]}))==='013');
    check('#187 拆除掉落尊重脚本开关，工作台独立于脚本，关闭补全及全量仍生效',
        indexes(await run({options:{processScripts:false}}))==='23' &&
        indexes(await run({options:{fillMissing:false}}))==='' && indexes(await run({options:{includeHiddenItems:true}}))==='01234');
    for (const bi of [false,true]) {
        let history = new Map([[en,initial.files.files.get(en)],[zh,keys[1]+'=蓝盘\n'+keys[4]+'=留存\n']]);
        let ok = true;
        for (let round=0;round<3;round++) {
            if (!bi) history.delete(en);
            const result = await run({history});
            ok &&= indexes(result)==='01234' && result.dict.get(keys[1])==='蓝盘' && result.dict.get(keys[4])==='留存' &&
                [0,2,3].every(i=>result.dict.get(keys[i])==='Case '+i);
            history = new Map([[en,result.files.files.get(en)],[zh,result.files.files.get(zh)]]);
        }
        check('#187 存储盘'+(bi?'双语':'仅中文')+'三轮回填独立补缺并保留旧译',ok);
    }
};
