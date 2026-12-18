// #187. Match the machine, active chest cell and default button together.
module.exports = async function (NS,MemFS,check) {
    const source = [
        'import {world} from "@minecraft/server";',
        'function register(d){const payload={uiElements:d.description.ui?.elements};send(bus.RegisterMachine,payload)}',
        'const options={description:{id:"fluffyalien_energistics:tesseract",ui:{elements:{',
        'optionsButton:{type:"button",index:0,defaults:{itemId:"fluffyalien_energistics:ui_options_button"}}',
        '}}},events:{onButtonPressed(){}}};',
        'world.afterEvents.worldInitialize.subscribe(()=>{register(options);register({description:{id:"rc:quarry",ui:{elements:{',
        'startQuarry:{index:4,type:"button",defaults:{itemId:"rc:ui_start_quarry_slot"}},',
        'stopQuarry:{index:5,type:"button",defaults:{itemId:"rc:ui_stop_quarry_slot"}},',
        'assembleQuarry:{index:6,type:"button",defaults:{itemId:"rc:ui_assemble_slot"}},',
        'disassembleQuarry:{index:7,type:"button",defaults:{itemId:"rc:ui_disassemble_slot"}}',
        '}}},events:{onButtonPressed(){}},handlers:{updateUi:()=>({storageBars:{}})}})})'
    ].join('\n');
    const keys = ['rc:ui_start_quarry_slot','rc:ui_stop_quarry_slot','rc:ui_assemble_slot',
        'rc:ui_disassemble_slot','fluffyalien_energistics:ui_options_button','fluffyalien_energisticscore:ui_empty_slot'];
    const machines = [['rc:quarry','rc_quarry','quarry/quarry',[4,5,6,7]],
        ['fluffyalien_energistics:tesseract','fluffyalien_energistics:tesseract','fluffyalien/energistics/tesseract',[0]]];
    const name = 'fluffyalien_energisticscore:common', slot = name+'.container_item_slot';
    const json = JSON.stringify,lang = 'RP/texts/', label = i => 'item.'+keys[i];
    function manifest(type,key) {
        const uuid = i => 'a8ab000'+i+'-ab13-4111-bb12-123456789abc';
        return json({format_version:2,header:{name:'Gears',description:'Test',version:[1,0,0],uuid:uuid(key)},
            modules:key===1?[{type},{type:'script',entry:'scripts/index.js'}]:[{type}],
            dependencies:key===1?[{uuid:uuid(2),version:[1,0,0]}]:[]});
    }
    async function run({script=source,change=x=>x,options={},zh,en,sibling=false}={}) {
        const files = new Map([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/index.js',script],[lang+'en_US.lang',en||keys.map((_,i)=>label(i)+'=Button '+i).join('\n')]]);
        if (zh) files.set(lang+'zh_CN.lang',zh);
        if (sibling) {
            files.set('Other/manifest.json',manifest('resources',3));
            files.set('Other/texts/en_US.lang',label(0)+'=Other');
        }
        const data = {
            'ui/chest_screen.json':{namespace:'chest',small_chest_screen:{modifications:[{
                array_name:'variables',operation:'insert_back',value:machines.map(([id,ns])=>({
                    requires:"($new_container_title = '"+id+"')",$screen_content:ns+'.root'
                }))
            }]}},
            'ui/fluffyalien/energisticscore/common.json':{namespace:name,['container_item_slot_nobg@'+slot]:{},
                container_item_slot:{collection_name:'container_items',controls:[{'slot@chest.chest_grid_item':{collection_index:'$index'}}]}}
        };
        for (const [,ns,path,indices] of machines) {
            const link = {['small_chest_panel_top_half@'+ns+'.top_half']:{}};
            const panel = ns==='rc_quarry' ? link : {chest_panel:{controls:[link]}};
            data['ui/'+path+'.json'] = {namespace:ns,root:{controls:[{'root_panel@common.root_panel':{controls:[panel]}}]},
                top_half:{controls:indices.map(i=>({['control'+i+'_button@'+slot+'_nobg']:{$index:i}}))}};
        }
        data['ui/_ui_defs.json']={ui_defs:Object.keys(data)};
        const items = keys.map(identifier=>({description:{identifier,menu_category:{category:'none'}},
            components:{'minecraft:tags':{tags:['fluffyalien_energisticscore:ui_item']}}}));
        change(data,items);
        for (const [file,value] of Object.entries(data)) files.set('RP/'+file,json(value));
        items.forEach((item,i)=>files.set('BP/items/button'+i+'.json',json({'minecraft:item':item})));
        const mem = new MemFS(files);
        const {workbook} = await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...options});
        const translated=await mem.readText(lang+'zh_CN.lang'), map=NS.parseLang(translated);
        return {zh:translated,en:await mem.readText(lang+'en_US.lang'),csv:workbook['strings.csv'],mem,map,
            hits:keys.map((_,i)=>map.has(label(i))?i:'').join('')};
    }
    const first=await run({sibling:true});
    check('#187 采石场和选项按钮按配对面板补齐，技术空槽保持隐藏',first.hits==='01234'&&
        keys.slice(0,5).every((_,i)=>first.csv.includes(label(i)+','))&&
        !(await first.mem.readText('Other/texts/zh_CN.lang')).includes(label(0)+'='));
    check('#187 只有显示槽与注册索引相符才匹配',(await run({change:data=>{
        const c=data['ui/quarry/quarry.json'].top_half.controls;
        Object.values(c[0])[0].$index=8;Object.values(c[2])[0].visible=false;
    }})).hits==='134');
    check('#187 未注册页面、移除路由或断开底层索引时不取名',
        (await run({change:d=>d['ui/_ui_defs.json'].ui_defs.pop()})).hits==='0123'&&
        (await run({change:d=>d['ui/chest_screen.json'].small_chest_screen.modifications[0].value.shift()})).hits==='4'&&
        (await run({change:d=>d['ui/fluffyalien/energisticscore/common.json'].container_item_slot.controls=[]})).hits==='');
    check('#187 容器界面停用或改用其他命名空间时不取机器按钮名',
        (await run({change:d=>d['ui/chest_screen.json'].small_chest_screen.visible=false})).hits===''&&
        (await run({change:d=>d['ui/chest_screen.json'].namespace='other'})).hits===''&&
        (await run({change:d=>d['ui/fluffyalien/energisticscore/common.json'].namespace='other'})).hits==='');
    check('#187 机器根面板未挂载上半区、上级容器隐藏或引用错误时只跳过对应机器',
        (await run({change:d=>d['ui/quarry/quarry.json'].root.controls=[]})).hits==='4'&&
        (await run({change:d=>d['ui/fluffyalien/energistics/tesseract.json'].root.controls[0]['root_panel@common.root_panel'].visible=false})).hits==='0123'&&
        (await run({change:d=>d['ui/quarry/quarry.json'].root=d['ui/fluffyalien/energistics/tesseract.json'].root})).hits==='4');
    check('#187 有作者显示名、缺少 UI 标签和脚本覆盖按键名称时不占位',
        (await run({change:(d,items)=>{
            items[0].components['minecraft:display_name']={value:'Custom'};
            items[1].components={};
        },script:source.replace('ui_disassemble_slot"','ui_disassemble_slot",name:"Renamed"')})).hits==='24'&&
        (await run({script:source.replace('storageBars','buttons')})).hits==='4');
    for (const [name,handler] of [['计算属性','{["buttons"]:{}}'],['展开覆盖','{...other}'],['无法确认来源','custom()']]) {
        const result = await run({script:source.replace('{storageBars:{}}',handler)});
        check('#187 机器更新函数'+name+'时只保留已知独立按钮',result.hits==='4');
    }
    check('#187 空回调不能证明机器按键已连接',
        (await run({script:source.replace('onButtonPressed(){}','onButtonPressed:null')})).hits==='0123'&&
        (await run({script:source.replaceAll('onButtonPressed(){}','onButtonPressed:false')})).hits==='');
    check('#187 鼠标回调是函数且只写能量条时保留按钮',
        (await run({script:source.replaceAll('onButtonPressed(){}','onButtonPressed:()=>{}')
            .replace('updateUi:()=>({storageBars:{}})','updateUi(){return {storageBars:{}}}')})).hits==='01234');
    check('#187 同一项出现在其他类型、未登记描述或错误事件中仍保持隐藏',
        (await run({script:source.replace('type:"button"','type:"itemSlot"')})).hits==='0123'&&
        (await run({script:source.replace('register(options)','other(options)')})).hits==='0123'&&
        (await run({script:source.replace('worldInitialize','other')})).hits===''&&
        (await run({script:source.replace('RegisterMachine','Other')})).hits==='');
    check('#187 五个按钮遵守全量、脚本分析及缺行开关',
        (await run({options:{includeHiddenItems:true}})).hits==='012345'&&
        (await run({options:{processScripts:false}})).hits===''&&(await run({options:{fillMissing:false}})).hits==='');
    for (const both of [false,true]) {
        let old={...first,zh:first.zh.split('\n').filter(l=>!l.startsWith(label(2)+'=')).join('\n').replace('Button 4','旧译')},ok=true;
        for (let i=0;i<3;i++) {
            old=await run({zh:old.zh,en:both?old.en:undefined});
            ok &&= old.hits==='01234'&&old.map.get(label(4))==='旧译'&&old.map.get(label(2))==='Button 2';
        }
        check('#187 采石场缺一行、选项保留原译三轮'+(both?'双语':'仅中文'),ok);
    }
};
