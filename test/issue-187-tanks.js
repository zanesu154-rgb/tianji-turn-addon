module.exports = async function (NS,MemFS,check) {
    const path='BP/scripts/display.js', lang='RP/texts/', json=JSON.stringify;
    const source=[
        'import {world,ItemStack} from "@minecraft/server";',
        'const rack=new class {',
        'changeItemSlot(box,index,id){const bag=box.getComponent("inventory").container;',
        'const stack=new ItemStack(id,1);bag.setItem(index,stack)}',
        'updateTanks(){return {"minecraft:water_bucket":"water","minecraft:lava_bucket":"lava"}}',
        'spawnBackpackEntity(d,tank){let box;(box=d.spawnEntity("rc:backpack_container")).nameTag="screen.backpack";',
        'let amount=tank.amount,levels=[0,0,0];',
        'for(let i=0;i<3;i++)amount>8?(levels[i]=8,amount-=8):(levels[i]=amount,amount=0);',
        'const icons=levels.map(n=>0===n?"rc:empty_tank":8===n?`rc:${tank.type}_tank_full`:`rc:${tank.type}_tank_${n}`);',
        'this.changeItemSlot(box,38,icons[0]),this.changeItemSlot(box,39,icons[1]),this.changeItemSlot(box,40,icons[2]);',
        '}};',
        'function replace(player,from,to){const bag=player.getComponent("minecraft:inventory").container;',
        'for(let i=0;i<bag.size;i++){const old=bag.getItem(i);if(old?.typeId===from){const item=new ItemStack(to,old.amount);',
        'return item.setLore(old.getLore()),void bag.setItem(i,item)}}}',
        'world.afterEvents.itemStartUse.subscribe(e=>{const {source:p}=e;replace(p,"sg_vtng:slingshot","sg_vtng:slingshot_empty")});',
        'world.afterEvents.itemStopUse.subscribe(e=>{const {source:p}=e;replace(p,"sg_vtng:slingshot_empty","sg_vtng:slingshot")});'
    ].join('\n');
    const tanks=['rc:empty_tank',...['water','lava'].flatMap(s=>[1,2,3,4,5,6,7,'full'].map(i=>'rc:'+s+'_tank_'+i))];
    const sling='sg_vtng:slingshot', empty=sling+'_empty', ids=[...tanks,empty,'rc:lava_tank_8','rc:milk_tank_1'];
    const key=id=>'item.'+id;
    function manifest(type,n) {
        const uuid='dd711f0'+n+'-0817-403f-9888-876543210012';
        return json({format_version:2,header:{name:'Fixture',description:'Example',version:[1,0,0],uuid},
            modules:n===1?[{type},{type:'script',entry:'scripts/display.js'}]:[{type}]});
    }
    const route="(($new_container_title - ($new_container_title - 'screen.backpack')) = 'screen.backpack')";
    async function run({script=source,zh,en,show=true,hover=true,slot=39,inventory=46,options={},custom=false,
        namespace='chest',visible=true,requires=route}={}) {
        const files=new Map([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [path,script],[lang+'en_US.lang',en||ids.map((id,i)=>key(id)+'=Fixture '+i).join('\n')]]);
        if (zh) files.set(lang+'zh_CN.lang',zh);
        files.set('BP/entities/bag.json',json({'minecraft:entity':{description:{identifier:'rc:backpack_container'},
            components:{'minecraft:inventory':{inventory_size:inventory}}}}));
        for (const id of [...ids,sling]) {
            const components={'minecraft:icon':id===empty?sling:id};
            if (custom && [empty,tanks[1]].includes(id)) components['minecraft:display_name']={value:'Other'};
            files.set('BP/items/'+id.split(':')[1]+'.json',json({'minecraft:item':{
                description:{identifier:id,menu_category:{category:id===sling?'items':'none'}},components}}));
        }
        const controls=['bottom','middle','top'].map((k,i)=>({[k+'_tank_slot@ui_utils.invisible_grid_item']:{$index:[38,slot,40][i]}}));
        const data={
            'ui/chest_screen.json':{namespace,small_chest_screen:{visible,modifications:[{
                array_name:'variables',operation:'insert_back',value:[{requires,
                    $screen_content:'backpack.backpack_panel'}]}]}},
            'ui/backpacks/backpack_screen.json':{namespace:'backpack',backpack_panel:{controls:[
                {'tanks_panel@backpack.tanks_panel':{visible:show}}]},tanks_panel:{controls:[{primary_tank_panel:{controls}}]}},
            'ui/backpacks/ui_utils.json':{namespace:'ui_utils',invisible_grid_item:{collection_name:'container_items',controls:[
                {'grid_item@chest.chest_grid_item':{collection_index:'$index',$highlight_control:'ui_utils.highlight_slot_panel'}}]},
                highlight_slot_panel:{controls:[{'hover_text@common.hover_text':{'$hover_text_binding_name|default':'#hover_text',
                    bindings:hover?[{binding_name:'$hover_text_binding_name',binding_name_override:'#hover_text',
                        binding_collection_name:'$item_collection_name'}]:[]}}]}}
        };
        data['ui/_ui_defs.json']={ui_defs:Object.keys(data)};
        for (const [k,v] of Object.entries(data)) files.set('RP/'+k,json(v));
        const mem=new MemFS(files);
        const {workbook}=await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...options});
        const translated=await mem.readText(lang+'zh_CN.lang'), map=NS.parseLang(translated);
        return {zh:translated,en:await mem.readText(lang+'en_US.lang'),map,csv:workbook['strings.csv'],
            items:ids.filter(id=>map.has(key(id)))};
    }
    const first=await run();
    check('#187 背包透明背景保留悬停名，只补八档水、岩浆及空槽和空弹弓',first.items.length===18&&
        [...tanks,empty].every(id=>first.map.has(key(id))&&first.csv.includes(key(id)+',')));
    for (const [label,patch] of [['悬停解绑',{hover:false}],['面板隐藏',{show:false}],['格子错位',{slot:47}],['容量不足',{inventory:27}],
        ['改写液位物品名',{script:source.replace('bag.setItem(index','stack.nameTag="Later";bag.setItem(index')}],
        ['同一声明中改名',{script:source.replace('ItemStack(id,1);','ItemStack(id,1),renamed=(stack.nameTag="Other");')}],
        ['写回参数改名',{script:source.replace('setItem(index,stack)','setItem(index,stack,stack.nameTag="Other")')}],
        ['显示模板不同',{script:source.replace('_tank_full','_tank_last')}],
        ['液位上限不同',{script:source.replace('amount>8','amount>5')}],
        ['跳过循环',{script:source.replace('let i=0','let i=3')}],
        ['跳过中间格',{script:source.replace('i++','i+=2')}],
        ['满格写错值',{script:source.replace('levels[i]=8','levels[i]=0')}],
        ['余量被清空',{script:source.replace('levels[i]=amount','levels[i]=0')}],
        ['读取错误属性',{script:source.replace('amount=tank.amount','amount=tank.other')}],
        ['写错容器格',{script:source.replace('box,38','box,28')}]]) {
        check('#187 '+label+'不补背包液位名',(await run(patch)).items.join()===empty);
    }
    check('#187 删除岩浆桶映射不扩展对应液位',
        (await run({script:source.replace('minecraft:lava_bucket','minecraft:other')})).items.join()===[...tanks.slice(0,9),empty].join());
    check('#187 背包路由必须指向可见的容器界面，空弹弓不受影响',
        (await run({visible:false})).items.join()===empty&&(await run({namespace:'other'})).items.join()===empty);
    check('#187 背包直接相等时允许液位名，反向和无关条件不能凭同名片段匹配',
        (await run({requires:"($new_container_title = 'screen.backpack')"})).items.length===18&&
        (await run({requires:route.replace(' = ',' != ')})).items.join()===empty&&
        (await run({requires:"($other = 'screen.backpack')"})).items.join()===empty);
    check('#187 空弹弓和液位已有名称则独立跳过',(await run({custom:true})).items.join()===tanks.filter((_,i)=>i!==1).join());
    for (const [name,script] of [['另有显示名',source.replace('return item.setLore','item.nameTag="Custom";return item.setLore')],
        ['恢复事件错误',source.replace('itemStopUse','other')],['构造函数遮蔽',source.replace('const item=new','const ItemStack=Fake;const item=new')],
        ['写到其他槽',source.replace('setItem(i,item)','setItem(0,item)')]]) {
        check('#187 空弹弓'+name+'时仅保留液位',(await run({script})).items.join()===tanks.join());
    }
    check('#187 液位和弹弓遵守开关',(await run({options:{includeHiddenItems:true}})).items.length===ids.length&&
        !(await run({options:{processScripts:false}})).items.length&&!(await run({options:{fillMissing:false}})).items.length);
    for (const bi of [true,false]) {
        let old={...first,zh:first.zh.split('\n').filter(l=>!l.startsWith(key(tanks[7])+'=')).join('\n')
            .replace('Fixture 17','旧译甲').replace('Fixture 10','旧译乙')},ok=true;
        for (let i=0;i<3;i++) {
            old=await run({zh:old.zh,en:bi?old.en:undefined});
            ok &&= old.items.length===18&&old.map.get(key(empty))==='旧译甲'&&old.map.get(key(tanks[10]))==='旧译乙'&&
                old.map.get(key(tanks[7]))==='Fixture 7';
        }
        check('#187 液位缺行、弹弓及其他液位保留旧稿三轮'+(bi?'双语':'仅中文'),ok);
    }
};
