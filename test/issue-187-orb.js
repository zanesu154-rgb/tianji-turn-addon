// A picked-up orb can contain a dragon. Its lore does not replace the item name.
module.exports = async function (NS, MemFS, check) {
    const orb = 'oct_drag:dragon_orb', key = 'item.' + orb, empty = key + '_empty';
    const folder = 'BP/scripts/octovon/drag/', en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const manifest = (type,id) => JSON.stringify({format_version:2,
        header:{name:'Orbs',description:'Test',version:[1,0,0],uuid:id},
        modules:type==='data' ? [{type},{type:'script',entry:'scripts/octovon/drag/main.js'}] : [{type}],
        dependencies:type==='data' ? [{uuid:'bbbbbbbb-abcd-4bbb-bbbb-123456789abc',version:[1,0,0]}] : []});
    const source = [
        'import {system as s,ItemStack as Stack} from "@minecraft/server";',
        's.afterEvents.scriptEventReceive.subscribe(e=>{',
        'const msg=e.message,id=e.id,src=e.sourceEntity;',
        'switch (msg) {case "pickup":',
        'if(id!="oct_drag:dragon_orb")return;',
        'const n=src.getComponent("minecraft:variant").value;',
        'const obj=n===1?new Stack("oct_drag:dragon_orb"):new Stack("oct_drag:dragon_orb_empty");',
        'const p=src.dimension.getPlayers({closest:1})[0],inv=p.getComponent("minecraft:inventory").container;',
        'obj.setDynamicProperty("test",1); if(n===1)obj.setLore(["test"]);',
        'inv.addItem(obj);break;}});'
    ].join('\n');
    async function run({script=source,command='scriptevent '+orb+' pickup',detached=false,custom=false,sensor='oct_drag:pickup',
        options={},history=[]}={}) {
        const files = new MemFS([
            ['BP/manifest.json',manifest('data','aaaaaaaa-abcd-4aaa-bbbb-123456789abc')],
            ['RP/manifest.json',manifest('resources','bbbbbbbb-abcd-4bbb-bbbb-123456789abc')],
            ['alt/manifest.json',manifest('resources','cccccccc-abcd-4ccc-bbbb-123456789abc')],
            [folder+'main.js','import "./spells_v2/main.js"'],
            [folder+'spells_v2/main.js',detached?'':'import "./events.js"'],
            [folder+'spells_v2/events.js',script],
            [en,key+'=Orb\n'+empty+'=Orb'],['alt/texts/en_US.lang',key+'=Other'],
            ['BP/entities/octovon/drag/spells/dragon_orb.json',JSON.stringify({'minecraft:entity':{
                description:{identifier:orb},events:{'oct_drag:pickup':{queue_command:{command}}},
                component_groups:{'oct_drag:filled':{'minecraft:variant':{value:1}},
                    'oct_drag:item':{'minecraft:entity_sensor':{subsensors:[{event:sensor}]}}}
            }})],
            ['BP/items/filled.json',JSON.stringify({'minecraft:item':{
                description:{identifier:orb,menu_category:{category:'none'}},
                components:{[orb]:{},...(custom?{'minecraft:display_name':{value:'label'}}:{})}
            }})]
        ]);
        for (const [path,raw] of history) files.writeText(path,raw);
        const {workbook} = await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],...options});
        return {files,rows:NS.parseLang(files.files.get(zh)||''),csv:workbook['strings.csv']};
    }
    const fresh=await run();
    check('#187 拾取装龙宝珠的默认名称只补入所属资源包，物品描述不覆盖名称',
        fresh.rows.get(key)==='Orb' && fresh.csv.includes(key+',') &&
        !NS.parseLang(fresh.files.files.get('alt/texts/zh_CN.lang')||'').has(key));
    for(const [label,variants] of [
        ['事件未绑定',[{detached:true},{sensor:'other'},{command:'scriptevent test:other pickup'}]],
        ['物品自带名称或关闭分析',[{custom:true},{options:{processScripts:false}},{options:{fillMissing:false}}]],
        ['来源不符',['src.dimension','minecraft:variant','@minecraft/server','n===1?','inv.addItem','scriptEventReceive'].map(s=>
            ({script:source.replace(s,s==='n===1?'?'n===0?':'other')}))],
        ['原生构造被遮蔽',['let Stack=other;','function Stack(){}'].map(s=>({script:source.replace('switch (msg)',s+'switch (msg)')}))],
        ['未执行入包',['break;','if(n===1)return;','new '].map(s=>({script:source.replace('inv.addItem',s+'inv.addItem')}))],
        ['改名、替换或别名逃逸',['obj.nameTag="X";','alias(obj);','const Stack=foo;'].map(s=>({script:source.replace('switch (msg)',s.startsWith('const')?s+'switch (msg)':'switch (msg)').replace('inv.addItem',s.startsWith('const')?'inv.addItem':s+'inv.addItem')}))]
    ]) {
        let ok=true;
        for(const opt of variants) if ((await run(opt)).rows.has(key)) ok=false;
        check('#187 宝珠'+label+'时不放宽隐藏筛选',ok);
    }
    for (const bi of [true,false]) {
        let ok=true;
        for (const missing of [true,false]) {
            let history=new Map([[en,fresh.files.files.get(en)],[zh,empty+'=空球\n'+(missing?'':key+'=装龙球\n')]]);
            for(let i=0;i<3;i++){
                if(!bi)history.delete(en);
                const r=await run({history});
                ok &&= r.rows.get(empty)==='空球' && r.rows.get(key)===(missing?'Orb':'装龙球');
                history=new Map([[en,r.files.files.get(en)],[zh,r.files.files.get(zh)]]);
            }
        }
        check('#187 宝珠'+(bi?'双语':'仅中文')+'三轮回填保持同文独立译名',ok);
    }
};
