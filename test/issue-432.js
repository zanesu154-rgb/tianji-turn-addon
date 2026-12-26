const vm = require('node:vm');

module.exports = async function inputAliases(NS, MemFS, check) {
    const root='BP/scripts/', main=root+'main.js', dir=root+'no_moon/chat/';
    const manifest=(type,i)=>JSON.stringify({
        format_version:2, header:{name:'Input', description:type, uuid:'30000000-0000-4000-8000-00000000000'+i},
        modules:[{type}],
    });
    const files=[['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)]];
    async function run(scripts,opt={}) {
        const fs=new MemFS([...files,...scripts]);
        const out=await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,sourceLang:'en_US',targetLangs:['zh_CN'],...opt});
        for(const path of fs.list().filter(p=>p.endsWith('.js')))acorn.parse(await fs.readText(path),{ecmaVersion:'latest',sourceType:'module'});
        const csv=out.workbook['input_aliases.csv'];
        const [head=[],...rows]=csv?NS.worldParseCsv(csv):[];
        return {fs,head,rows,words:new Map([...out.ctx.entries].map(([k,e])=>[e.value,k]))};
    }
    const palette={2:'blue_garden',5:'hidden_woods',6:'deep_mist',9:'sky_arch',14:'unused_mesa'};
    const types={gate:{dim:0},road:{dim:0}};
    const labels={gate:'Tower gate',road:'Road',spawn:'World center',stronghold:'Old castle',spawner:'Old cage'};
    const script=[
        'import { BIOME_NAMES } from "./palette.js";',
        'import { TYPES } from "./gen/structures.js";',
        'import { NETHER_IDS, END_IDS } from "./gen/nether_end.js";',
        'const LABELS='+JSON.stringify(labels)+';',
        'const SURFACE_BIOMES=[2], CAVE_BIOMES=[5];',
        'function biomeLabel(id){return BIOME_NAMES[id].split("_").map(w=>w[0].toUpperCase()+w.slice(1)).join(" ");}',
        'function findTypes(v){ const out=Object.keys(TYPES).filter(t=>TYPES[t].dim===v.dim);',
        ' if(v.dim===0)out.push("stronghold"); if(v.real)out.push("spawner"); return out; }',
        'function showFindStructure(v,q){return findTypes(v).filter(t=>!q||LABELS[t].toLowerCase().includes(q));}',
        'function showFindBiome(v,q){const pool=v.dim===-1?NETHER_IDS:v.dim===1?Object.values(END_IDS):SURFACE_BIOMES.concat(CAVE_BIOMES);',
        ' return pool.filter(b=>BIOME_NAMES[b]!==undefined&&(!q||biomeLabel(b).toLowerCase().includes(q)));}',
        'function gridPick(){} function showModeList(){} function hudRenderRaw(){return "vsmh:";}',
        'function other(t,q){return LABELS[t].toLowerCase().includes(q);}',
    ].join('\n');
    const map=async(opt={},code=script)=>{
        const out=await run([[main,code],[root+'palette.js','export const BIOME_NAMES='+JSON.stringify(palette)+';'],
            [root+'gen/structures.js','export const TYPES='+JSON.stringify(types)+';'],
            [root+'gen/nether_end.js','export const NETHER_IDS=[6];export const END_IDS={sky:9};']],opt);
        const text=(await out.fs.readText(main)).replace(/^import .*;$/gm,'');
        out.api=vm.runInNewContext(text+'\n({showFindStructure,showFindBiome,other})',
            {BIOME_NAMES:palette,TYPES:types,NETHER_IDS:[6],END_IDS:{sky:9}},{timeout:2000});
        return out;
    };
    const fresh=await map(),tr=new Map([['Tower gate','塔楼大门'],['Blue Garden','蔚蓝花园'],['Sky Arch','天穹拱门']]
        .map(([s,v])=>[fresh.words.get(s),v]));
    const baked=await map({bakeZh:true,bakeLang:tr});
    const entries=(r,key)=>r.rows.filter(x=>x.at(-1)===key);
    const places=entries(baked,'structure_search'),biomes=entries(baked,'biome_search');
    check('#432 搜索表区分群系与结构，仅列出可搜索的名称',places.length===4&&biomes.length===4&&
        !baked.rows.some(r=>r[1]==='spawn'||r[1]==='14')&&places.some(r=>r[1]==='spawner'));
    check('#432 别名表沿用已有列，标明原词和固定译文',baked.head[9]==='add_zh_CN'&&baked.head.at(-1)==='input_stage'&&
        biomes.some(r=>r[1]==='2'&&r[3]==='Blue Garden | 蔚蓝花园')&&places.some(r=>r[1]==='gate'&&r[3]==='Tower gate | 塔楼大门'));
    const v={dim:0},api=baked.api;
    check('#432 搜索现有固定译文的片段，仍返回原 ID',api.showFindBiome(v,'花园').join()==='2'&&api.showFindStructure(v,'塔楼').join()==='gate');
    check('#432 不跨维度，保留英文过滤、空查询、无结果与同名普通过滤',api.showFindBiome(v,'sky').length===0&&
        api.showFindBiome({dim:1},'拱门').join()==='9'&&api.showFindBiome(v,'').join()==='2,5'&&
        api.showFindBiome(v,'garden').join()==='2'&&api.showFindBiome(v,'森林').length===0&&
        !api.other('gate','大门')&&api.showFindStructure(v,'gate').join()==='gate');
    const off=await map({bakeZh:true,bakeLang:tr,injectRuntime:false});
    check('#432 关闭注入或固定译文只导出英文入口', [off,fresh].every(r=>r.rows.length===8&&
        r.rows.every(x=>!x[3].includes(' | '))&&!r.api.showFindBiome(v,'花园').length));
    const decoy=await map({bakeZh:true,bakeLang:tr},script.replace('vsmh:','other:'));
    check('#432 无关地图和普通 includes 不生成搜索表',!decoy.rows.length&&!decoy.api.showFindStructure(v,'塔楼').length);

    const other=await map({bakeZh:true,bakeLang:tr},script.replace('findTypes(v).filter', 'also(v).filter'));
    check('#432 函数名相同但来源不同的筛选不生成结构别名', !entries(other,'structure_search').length &&
        entries(other,'biome_search').length===4);
    const menu=script
        .replace('function showFindBiome(v,q){','function showFindBiome(player,m,q,page){const v=m.v;')
        .replace('return pool.filter','const ids=pool.filter')
        .replace('includes(q)));}', 'includes(q))); const entries=ids.map(b=>({b,label:biomeLabel(b)}));' +
            'gridPick(player,m,q?"Results":"Find places",entries,page,(kind,e)=>{ m.picked=e.b; });}')
        .replace('function gridPick(){}','function gridPick(p,m,title,entries,page,choose){m.rows=entries;m.choose=e=>choose("item",e);}') +
        '\nfunction showModeFind(player,m){ showFindBiome(player,m); }' +
        '\nfunction searchThen(player,m,title,done){ m.modal=true; m.done=q=>{m.menu=false;done(q);}; }';
    const openMenu=(out,m)=>out.api.showFindBiome({},m);
    const menuMap=async source=>map({bakeZh:true,bakeLang:tr},source);
    const loaded=await menuMap(menu);
    const state={v};
    openMenu(loaded,state);
    const last=state.rows.at(-1);
    check('#432 无输入入口的原菜单保留原位，最后增加搜索',state.rows.length===3&&
        state.rows[0].b===2&&state.rows[1].b===5&&last.icon==='textures/ui/vsm/tool_find');
    state.choose(last);
    const opened=state.modal&&state.menu&&!state.picked;
    state.done?.('花园');
    state.choose(state.rows[0]);
    check('#432 从列表可达原来的输入框，选择译名后仍传递原始 ID',opened&&state.rows.length===1&&state.picked===2&&!state.menu);
    const otherMenu={v:{dim:-1}};
    openMenu(loaded,otherMenu);
    const existing=await menuMap(menu+'\nfunction go(p,m){searchThen(p,m,"Query",()=>{});}');
    const prior={v};
    openMenu(existing,prior);
    check('#432 无本维译名和已有输入入口时避免重复加按钮',otherMenu.rows.length===1&&prior.rows.length===2);
    const chat=name=>[
        'import { world } from "@minecraft/server";',
        'export function '+name+'(player,text){',
        ' const t=text.toLowerCase();',
        ' const pair=t.includes("show ") && t.includes(" me");',
        ' if(t.includes("help") && player.ready)return 1;',
        ' if(t==="go"||text==="Go!")return 2;',
        ' if(text.includes("Stop.")||pair)return 3;',
        ' if(t.includes("help")||text.includes(player.name))return 4;',
        ' log(t.includes("debug"));return 0; }',
        'world.afterEvents.chatSend.subscribe(event=>{if(event.sender.near)'+name+'(event.sender,event.message);});',
    ].join('\n');
    const alone=dir+'talk_alone.js',billy=dir+'talk_billy.js',a=chat('AloneChatProcedure_execute'),b=chat('BillyChatProcedure_execute');
    const talks=await run([[alone,a],[billy,b],[dir+'unused.js',b]]);
    const ar=talks.rows.filter(r=>r[8]===alone);
    check('#432 角色路径独立，按判断顺序保留同词、空格和重复分支',talks.rows.length===14&&
        ar.map(r=>r[3]).join('|')==='show | me|help|go|Go!|Stop.|help'&&new Set(talks.rows.map(r=>r[1])).size===14);
    check('#432 聊天包含、精确和大小写四种语义分别导出',ar.map(r=>r.at(-1)).join(',')===
        'chat_includes_lower,chat_includes_lower,chat_includes_lower,chat_exact_lower,chat_exact,chat_includes,chat_includes_lower');
    check('#432 不把日志、动态玩家名或无关脚本当作可编辑输入',!talks.rows.some(r=>r[8].endsWith('unused.js')||/debug|player/.test(r[3])));
    const payload=(await talks.fs.readText(alone)).replace(/^import .*;$/gm,'').replace('export function','function');
    let fn;
    const context={world:{afterEvents:{chatSend:{subscribe:f=>{fn=f;}}}},log(){}};
    const read=vm.runInNewContext(payload+'\nAloneChatProcedure_execute',context,{timeout:2000});
    const call=(text,p={})=>read({name:'tester',...p},text);
    check('#432 英文和原始分支顺序不变，不自动翻译玩家发言',typeof fn==='function' && call('HELP',{ready:true})===1 &&
        call('help')===4 && call('Go!')===2 && call('go!')===0 && call('go now')===0 && call('show me')===3 && call('帮助')===0);
    check('#432 原有短英文不报缺失，固定中文计入可用语言',ar.every(r=>r[5]==='en_US' && r[6]==='zh_CN') &&
        places.some(r=>r[1]==='gate' && r[5]==='en_US zh_CN' && !r[6]));
    for(const [title,value]of [['其他事件',a.replace('chatSend','other')],['其他输入',a.replace('event.message','event.name')],
        ['仅同名函数',a.replace('if(event.sender.near)AloneChatProcedure_execute','if(event.sender.near)other')]]) {
        const r=await run([[alone,value]]);
        check('#432 排除'+title,!r.rows.length);
    }
};
