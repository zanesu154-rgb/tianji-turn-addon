// Existing language names for hidden items can still be shown to a player.
module.exports = async function visibleHiddenItems(NS, MemFS, check) {
    const prefix = 'fluffyalien_asn:storage_viewer_ui_', label = 'item.' + prefix;
    const treat = 'vtng_pb:honey_treat_type', upgrade = 'vtng_pb:upgrade_garden';
    const panel = 'fluffyalien_asn:storage_interface';
    const source = [
        'import {ItemStack as Icon} from "@minecraft/server";',
        'import * as api from "@minecraft/server";',
        'const prev="' + prefix + 'back", find="' + prefix + 'search", clear="' + prefix + 'cancel_search";',
        'const hidden="' + prefix + 'disabled",other="' + prefix + 'unused";',
        'function draw(user,state){',
        ' const bag=user.getComponent("inventory").container;',
        ' bag.setItem(1,new Icon(prev));bag.setItem(2,new Icon(state.query?clear:find));',
        ' bag.setItem(3,new Icon(`' + prefix + 'stack_size_${state.stackSize.toString()}`));',
        ' bag.setItem(4,new Icon(hidden));',
        '}',
        'function click(state){state.stackSize=state.stackSize>=64?1:2*state.stackSize}',
        'api.world.afterEvents.entitySpawn.subscribe(event=>{',
        ' const gift=new api.ItemStack("' + treat + '");',
        ' gift.setLore(["Sweet"]);',
        ' event.entity.dimension.spawnItem(gift,event.entity.location);',
        '});'
    ].join('\n');
    const lang = 'RP/texts/', path = 'BP/scripts/orchard.js';
    const json = JSON.stringify;
    function manifest(type,id) {
        const uuid = h => h + 'def0-dddd-4222-bbbb-0123456789ab';
        return json({format_version:2, header:{name:'Orchard',description:'Sample',version:[1,0,0],uuid:uuid(id)},
            modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/orchard.js'}]:[{type}],
            dependencies:type==='data'?[{uuid:uuid('1872'),version:[1,0,0]}]:[]});
    }
    const controls = [1,2,3,4].map(i => ({['tab'+i+'_btn_slot@'+panel+'.item_slot']:{$index:i,enabled:i!==4}}));
    const files = new Map([
        ['BP/manifest.json',manifest('data','1871')],['RP/manifest.json',manifest('resources','1872')],
        [path,source],
        ['RP/ui/selector.json',json({namespace:panel,item_slot:{collection_name:'container_items',
            controls:[{'slot@chest.chest_grid_item':{collection_index:'$index'}}]},top_half:{controls}})],
        ['BP/recipes/vtng_pb/upgrades/garden.json',json({'minecraft:recipe_shaped':{
            tags:['crafting_table'],key:{A:{item:'vtng_pb:upgrade_unused'}},pattern:['A'],result:{item:upgrade}
        }})],
        ['BP/entities/prop.json',json({'minecraft:entity':{description:{identifier:'demo:prop',is_spawnable:false}}})]
    ]);
    const visible = [label+'back',label+'search',label+'cancel_search',label+'stack_size_2',label+'stack_size_64','item.'+treat,'item.'+upgrade];
    const hidden = [label+'stack_size_3',label+'disabled',label+'unused','item.vtng_pb:upgrade_unused',
        'item.demo:storage_viewer_ui_back','item.spawn_egg.entity.demo:prop.name'];
    const keys = [...visible,...hidden];
    for (const k of keys.slice(0,-1)) {
        const id = k.slice(5),tags = [id.startsWith(prefix)?'fluffyalien_asn:ui_item':'vtng_pb:bee_upgrade'];
        files.set('BP/items/icon'+keys.indexOf(k)+'.json',json({'minecraft:item':{
            description:{identifier:id,menu_category:{category:'none'}},components:{'minecraft:tags':{tags}}
        }}));
    }
    files.set(lang+'en_US.lang',keys.map((k,i)=>k+'=Garden '+i).join('\n'));
    async function run({history,options={},script=source,sibling=false,change}={}) {
        const mem=new MemFS(files);
        mem.writeText(path,script);
        if (history) mem.writeText(lang+'zh_CN.lang',history);
        if (sibling) {
            mem.writeText('Elsewhere/manifest.json',manifest('resources','1873'));
            mem.writeText('Elsewhere/texts/en_US.lang',visible[0]+'=Other pack');
        }
        if (change) change(mem);
        const {workbook}=await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...options});
        const zh=mem.files.get(lang+'zh_CN.lang');
        return {zh,dict:NS.parseLang(zh),csv:workbook['strings.csv'],mem};
    }
    const base=await run();
    check('#187 容器按钮、组合搜索与动态堆叠值进入补全和工作表',visible.slice(0,5).every(k=>
        base.dict.get(k)==='Garden '+keys.indexOf(k)&&base.csv.includes(k+',')));
    check('#187 工作台产物及实际掉落实物保留已有名称',visible.slice(5).every(k=>base.dict.get(k)==='Garden '+keys.indexOf(k)));
    check('#187 未用标识、停用按钮、非循环值、配方材料、同名与隐藏刷怪蛋仍过滤',hidden.every(k=>!base.dict.has(k)));
    const panelCase = edit => run({change:mem=>{
        const path='RP/ui/selector.json', data=JSON.parse(mem.files.get(path));
        edit(data,data.item_slot.controls[0]['slot@chest.chest_grid_item']);
        mem.writeText(path,json(data));
    }});
    const noButtons = r => visible.slice(0,5).every(k=>!r.dict.has(k)) && visible.slice(5).every(k=>r.dict.has(k));
    const invisible = await panelCase(ui=>ui.top_half.visible=false);
    const ignored = await panelCase(ui=>ui.item_slot.ignored=true);
    const disabledSlot = await panelCase((ui,slot)=>slot.enabled=false);
    check('#187 隐藏的上半区、忽略的槽位模板和停用的格子不补按钮', [invisible,ignored,disabledSlot].every(noButtons));
    const disconnected = await panelCase((ui,slot)=>slot.collection_index=52);
    const missing = await panelCase(ui=>delete ui.item_slot.controls);
    check('#187 物品格必须消费按钮传入的索引', noButtons(disconnected)&&noButtons(missing));
    const shadow = await run({script:source.replace('const bag=', 'const prev="demo:other";const bag=')});
    const parameter = await run({script:source.replace('draw(user,state)', 'draw(user,state,prev)')});
    check('#187 渲染器内同名变量和参数不能沿用外层按钮标识',
        [shadow,parameter].every(r=>!r.dict.has(visible[0])&&visible.slice(1).every(k=>r.dict.has(k))));
    const all=await run({options:{includeHiddenItems:true}}),off=await run({options:{fillMissing:false}});
    check('#187 全量选项和关闭补全仍按原开关执行',keys.every(k=>all.dict.has(k)&&!off.dict.has(k)));
    const other=await run({script:source.replace('gift.setLore','gift.nameTag="Private";gift.setLore')
        .replace('new Icon(prev)','new Tool(prev)')});
    check('#187 名称已覆盖、非 ItemStack 构造不引入名称',!other.dict.has(visible[0])&&!other.dict.has('item.'+treat));
    const reassigned=await run({script:source.replace('const gift=', 'let gift=')
        .replace('gift.setLore','gift=new api.ItemStack("demo:replacement");gift.setLore')});
    const escaped=await run({script:source.replace('gift.setLore','customize(gift);gift.setLore')});
    check('#187 生成前已换物品或交给未知函数，不猜测掉落名',!reassigned.dict.has('item.'+treat)&&!escaped.dict.has('item.'+treat));
    const authored=await run({change:mem=>{
        const file='BP/items/icon0.json',item=JSON.parse(mem.files.get(file));
        item['minecraft:item'].components['minecraft:display_name']={value:'custom.garden'};
        mem.writeText(file,json(item));
    }});
    check('#187 物品有自定义显示名时不为其默认键补译',!authored.dict.has(visible[0])&&authored.dict.has(visible[1]));
    const disabled=await run({options:{processScripts:false}}),invalid=await run({script:source+'\nfunction broken('});
    check('#187 关闭脚本转换或脚本无法解析时仍保留配方，但不认领脚本物品',
        [disabled,invalid].every(r=>r.dict.has('item.'+upgrade)&&!r.dict.has('item.'+treat)&&!r.dict.has(visible[0])));
    for(const modules of [undefined,{},[{type:'data'}]]){
        const change=mem=>{
            const file='BP/manifest.json',data=JSON.parse(mem.files.get(file));
            data.modules=modules;
            mem.writeText(file,json(data));
        };
        const none=await run({change}),control=await run({change,script:''});
        check('#187 无脚本入口时与没有脚本内容的对照一致 '+(json(modules)||'无模块'),
            keys.every(k=>none.dict.get(k)===control.dict.get(k))&&(!Array.isArray(modules)||!none.dict.has('item.'+treat)));
    }
    const sibling=await run({sibling:true});
    const unrelated=NS.parseLang(sibling.mem.files.get('Elsewhere/texts/zh_CN.lang')||'');
    check('#187 只向配对资源包补名',sibling.dict.has(visible[0])&&!unrelated.has(visible[0]));
    const history=[visible[0]+'=作者保留',hidden[2]+'=技术名称不动',visible[4]+'=整组'].join('\n');
    let prior=history,ok=true;
    for(let i=0;i<3;i++){
        const r=await run({history:prior});
        if (!r.zh.includes(history)||r.dict.get(visible[2])!=='Garden 2'||r.dict.has(hidden[1]))ok=false;
        prior=r.zh;
    }
    check('#187 三轮保留手写译文、隐藏项原有译文和相邻顺序',ok);
};
