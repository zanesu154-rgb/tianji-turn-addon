// #440: namespaced command registration and user input can share the same spelling.
module.exports = async function commandAliases(NS, MemFS, check) {
    const manifest = (type,i) => JSON.stringify({format_version:2,
        header:{name:'Example',description:'Commands',uuid:'44000000-0000-4000-8000-00000000000'+i},
        modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/main.js'}]:[{type}]});
    const path='BP/scripts/main.js';
    const source=[
        'import {VanillaCommand as Register} from "./lib/canopy/Canopy";',
        'import {CommandPermissionLevel as Level} from "@minecraft/server";',
        'function act(origin){return origin;}',
        'new Register({name:"trial:inspect",permissionLevel:Level.GameDirectors,',
        '  description:"commands.inspect",callback:act,aliases:["trial:i","trial:inspect_here"]});'
    ].join('\n');
    const chat='const talk=[{aliases:["trial:i","look here"],answers:["I see you"]}];';
    const event='system.afterEvents.scriptEventReceive.subscribe(ev=>{ if(ev.id==="trial:event")act(ev); });';
    async function run(text,options={}) {
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],[path,text],
            ['BP/scripts/name.js','export function spawn(e){ e.nameTag = "Old Guard"; }']]);
        const result=await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,sourceLang:'en_US',targetLangs:['zh_CN'],...options});
        const script=await fs.readText(path);
        acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'});
        const csv=result.workbook['input_aliases.csv'];
        return {script,rows:csv?NS.worldParseCsv(csv).slice(1):[],csv,session:result.manualSession};
    }
    for (const injectRuntime of [true,false]) {
        const cmd=await run(source+'\n'+event,{injectRuntime});
        check('#440 只有命令和脚本事件时不产生聊天别名表 '+injectRuntime,!cmd.csv);
        check('#440 命令名、别名、回调和脚本 ID 完整保留 '+injectRuntime,
            ['name:"trial:inspect"','aliases:["trial:i","trial:inspect_here"]','callback:act','ev.id==="trial:event"']
                .every(s=>cmd.script.includes(s)));
        const both=await run(source+'\n'+chat+'\n'+event,{injectRuntime});
        check('#440 同文件同文的聊天入口按原有回答分组 '+injectRuntime,
            both.rows.length===1 && both.rows[0][4]==='trial:i | look here' && both.rows[0][8]===path);
        let rejected=false;
        try { both.session.importCsv(both.csv.replace(/,$/,',测试建议')); }
        catch (e) { rejected=/ref.*translation/.test(e.message); }
        check('#440 建议列不被当作可写回的手工翻译表 '+injectRuntime,rejected && !both.session.edits);
    }
    for (const [label,other] of [
        ['另一模块中同名类',source.replace('/canopy/','/chat/')],
        ['仅目录后缀相同',source.replace('/canopy/','/talk-canopy/')],
        ['同时含关键词',source.replace('here"]','here"],keywords:["hi"]')],
        ['权限值来自其他模块',source.replace('@minecraft/server','./dialog.js')],
        ['局部同名构造器',source.replace('new Register','function local(Register){new Register')+'}'],
        ['混合自然语言',source.replace('trial:i"','inspect it"')],
        ['同时声明聊天模式',source.replace('callback:act','patterns:[/inspect/],callback:act')],
        ['同时声明回答',source.replace('callback:act','answers:["Here it is"],callback:act')],
        ['缺少命令回调',source.replace('callback:act,','')],
        ['普通对象',source.replace('new Register(', 'const table=(')]
    ]) {
        const r=await run(other);
        check('#440 保留原扫描结果 '+label,r.rows.length===1 && r.rows[0][4].includes('trial:inspect_here'));
    }
};
