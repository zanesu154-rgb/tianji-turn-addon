// The visible hook and its locked, fired state have distinct item keys.
module.exports = async function hookedItems(NS, MemFS, check) {
    const held = 'cc_bv:hook.2', first = 'item.cc_bv:hook', second = 'item.' + held;
    const spare = 'item.cc_bv:dummy', zh = 'RP/texts/zh_CN.lang', en = 'RP/texts/en_US.lang';
    const uuid = n => '197' + n + 'def0-dddd-4222-bbbb-0123456789ab';
    const manifest = (type,n) => JSON.stringify({format_version:2,header:{
        name:'Tools',description:'Testing',version:[1,0,0],uuid:uuid(n)
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/main.js'}]:[{type}],
        dependencies:type==='data'?[{uuid:uuid(2),version:[1,0,0]}]:[]});
    const src = [
        'import {ItemStack as Other, EntityComponentTypes as T} from "@minecraft/server";',
        'import {ItemStack as Native, EntityComponentTypes as Types, ItemLockMode as Mode} from "@minecraft/server";',
        'const fire="cc_bv:hook", active="cc_bv:hook.2";',
        'function copy(src, damage){const clone=src.clone();clone.setDynamicProperty("count",damage);',
        '  const prop=clone.getComponent("durability");return prop && (prop.damage=damage),clone;}',
        'function use(ev){const player=ev.source,slot=player.selectedSlotIndex;',
        '  const result=copy(new Native(active),8);',
        '  result.lockMode=Mode.slot,result.setDynamicProperty("linked.entity.id","test"),',
        '  player.getComponent(Types.Inventory)?.container?.setItem(slot,result);}',
        'const launch={onUse:use}, stop={onUse(){}};',
        'export function register(env){env.itemComponentRegistry.registerCustomComponent(fire,launch);',
        'env.itemComponentRegistry.registerCustomComponent(active,stop);}'
    ].join('\n');
    async function run({source=src, authored=false, detached=false, history=[], options={}}={}) {
        const files=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['Other/manifest.json',manifest('resources',3)],['BP/scripts/main.js',source],
            [en,first+'=Tool\n'+second+'=Tool\n'+spare+'=Other'],['Other/texts/en_US.lang',second+'=Other pack']]);
        for (const name of ['hook','hook.2','dummy']) {
            const id='cc_bv:'+name, components=detached && name==='hook'?{}:{[id]:{}};
            if (authored && id===held) components['minecraft:display_name']={value:'custom.name'};
            files.writeText('BP/items/'+name+'.json',JSON.stringify({'minecraft:item':{
                description:{identifier:id,menu_category:{category:name==='hook'?'items':'none'}},components
            }}));
        }
        for (const [k,v] of history) files.writeText(k,v);
        const {workbook}=await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],...options});
        return {files,dict:NS.parseLang(files.files.get(zh)||''),csv:workbook['strings.csv']};
    }
    const normal=await run(),disabled=await run({options:{injectRuntime:false}});
    check('#187 钩爪发射后临时物品独立补名，仅进配对资源包', [normal,disabled].every(r=>
        r.dict.get(second)==='Tool' && r.dict.get(first)==='Tool' && !r.dict.has(spare) &&
        r.csv.includes(second+',') && !r.csv.includes(spare+',') &&
        !NS.parseLang(r.files.files.get('Other/texts/zh_CN.lang')||'').has(second)));
    const all=await run({options:{includeHiddenItems:true}});
    check('#187 钩爪遵守关闭补全、关闭脚本分析与包含隐藏物品选项',
        !(await run({options:{fillMissing:false}})).dict.has(second) &&
        !(await run({options:{processScripts:false}})).dict.has(second) &&
        all.dict.has(second) && all.dict.has(spare));
    check('#187 钩爪自带名称或启动物品没有组件时不补隐藏行',
        !(await run({authored:true})).dict.has(second) && !(await run({detached:true})).dict.has(second));
    for (const [label,edits] of [
        ['物品归属',[['(slot,result)','(0,result)'],['player.getComponent','entity.getComponent'],['Types.Inventory','Types.Equipment']]],
        ['原生构造和绑定',[['new Native(active)','new Foreign(active)'],['use(ev){','use(ev){const Native=Other;'],['use(ev){','use(ev){const active="other:item";']]],
        ['改名或替换',[['src.clone();','src.clone();clone.nameTag="Special";'],['new Native(active)','new Native(fire)']]],
        ['组件入口',[['(fire,launch)','(fire,stop)'],['(active,stop)','(other,stop)'],['onUse:use','onHit:use']]]
    ]) {
        const list=await Promise.all(edits.map(([a,b])=>run({source:src.replace(a,b)})));
        check('#187 钩爪'+label+'不符时保留原筛选',list.every(r=>!r.dict.has(second)));
    }
    for (const bi of [true,false]) {
        let ok=true;
        for (const missing of [true,false]) {
            let old=new Map([[en,normal.files.files.get(en)],[zh,first+'=普通\n'+spare+'=已有译文\n'+(missing?'':second+'=已发射\n')]]);
            for(let i=0;i<3;i++){
                if(!bi)old.delete(en);
                const r=await run({history:old});
                ok &&= r.dict.get(first)==='普通' && r.dict.get(second)===(missing?'Tool':'已发射') && r.dict.get(spare)==='已有译文';
                old=new Map([[en,r.files.files.get(en)],[zh,r.files.files.get(zh)]]);
            }
        }
        check('#187 钩爪'+(bi?'双语':'仅中文')+'三轮回填保留同文不同译和独立缺行',ok);
    }
};
