// Protocol constants can also occur in ordinary player-facing text.
const vm = require('node:vm');
module.exports = async function protocolValues(NS, MemFS, check) {
    const manifest = (type,i)=>JSON.stringify({format_version:2,
        header:{name:'Test',description:'Protocol',uuid:'44100000-0000-4000-8000-00000000000'+i},modules:[{type}]});
    const path='BP/scripts/main.js';
    const gate=[
        'const permissions=["visit","admin","builder"];',
        'function canOpen(player){return permissions.some(choice=>player.hasTag?.(choice)===true)}',
        'function explain(player,message){player.onScreenDisplay.setActionBar(String(message))}',
        'function openMenu(player){if(canOpen(player))return true;',
        ' explain(player,`Choose one of these tags: ${permissions.join(" / ")}.`);return false}'
    ].join('\n');
    const directions=[
        'function attach(e){const {face}=e;',
        ' const pairs=[{face:"North",direction:"south"},{face:"South",direction:"north"}];',
        ' for(const row of pairs){if(row.face===face)e.permutationToPlace=e.permutationToPlace.withState("minecraft:block_face",row.direction)}}',
        'function neighbor(block,side){const table=[{face:"Down",offset:{x:0,y:1,z:0}},{face:"Up",offset:{x:0,y:-1,z:0}}];',
        ' for(const row of table){if(side!==row.face)continue;',
        ' const dest={x:block.location.x+row.offset.x,y:block.location.y+row.offset.y,z:block.location.z+row.offset.z};',
        ' return block.dimension.getBlock(dest)}}'
    ].join('\n');
    const run=async (source,options={})=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],[path,source]]);
        const r=await NS.runPipeline(fs,{targetLangs:['zh_CN'],sourceLang:'en_US',...options});
        const script=await fs.readText(path);
        acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
        const values=[...r.ctx.entries.values()].filter(x=>x.file===path).map(x=>x.value);
        return {script,values,entries:r.ctx.entries};
    };
    for(const injectRuntime of [true,false]){
        const {script,values}=await run(gate+'\n'+directions,{injectRuntime});
        check('#441 权限列表保留为字面值，提示模板可译 '+injectRuntime,
            !values.some(v=>['visit','admin','builder'].includes(v)) &&
            values.includes('Choose one of these tags: %1$s.') && script.includes('player.hasTag?.(choice)'));
        check('#441 两种放置表只读方向与偏移，技术值不进翻译表 '+injectRuntime,
            !values.some(v=>['Down','Up','North','South'].includes(v)) &&
            script.includes('withState("minecraft:block_face",row.direction)') && script.includes('row.offset.y'));
        const {open,attach,neighbor,reg,lookup}=vm.runInNewContext(script+
            '\n;({open:openMenu,attach,neighbor,reg:typeof __i18n==="undefined"?null:__i18n.reg,lookup:typeof __i18n==="undefined"?null:__i18n.M})');
        let calls=[],display;
        const attempt=tag=>open({hasTag(t){calls.push(t);return tag===t;},
            onScreenDisplay:{setActionBar(v){display=v;}}});
        check('#441 允许原文标签且拒绝译名 '+injectRuntime,attempt('admin') && calls.join(',')==='visit,admin' && !attempt('管理员'));
        if(injectRuntime){
            reg([['admin','other.label'],['visit','other.visit'],['builder','other.builder']],[]);
            attempt('管理员');
            const value=JSON.stringify(display);
            check('#441 其他菜单同文仍可译，但提示参数完整保留',value.includes('translate') &&
                value.includes('visit / admin / builder') && !value.includes('other.label') && JSON.stringify(lookup('admin')).includes('other.label'));
        }else check('#441 关闭注入后提示字符串不变',display==='Choose one of these tags: visit / admin / builder.');
        const e={face:'North',permutationToPlace:{withState(k,v){return [k,v]}}};
        attach(e);
        const p=neighbor({location:{x:2,y:4,z:-1},dimension:{getBlock:v=>v}},'Down');
        check('#441 方向与目标方块不变 '+injectRuntime,
            e.permutationToPlace.join(',')==='minecraft:block_face,south' && p.x===2 && p.y===5 && p.z===-1);
    }
    // An independent lower-case label previously relied on the joined word
    // table. It must keep its original slot even in translation-only history.
    const sharedNames=gate+'\nfunction labels(p){const caption="admin";p.sendMessage(caption);p.sendMessage("builder");p.hasTag("visit")}';
    const oldKey='script.main.word_1', lastKey='script.main.word_2';
    for(const injectRuntime of [true,false]){
        const out=await run(sharedNames,{injectRuntime});
        check('#441 同文变量和独立小写标签沿用原键，纯标签不登记 '+injectRuntime,
            out.entries.get(oldKey)?.value==='admin' && out.entries.get(lastKey)?.value==='builder' &&
            !out.values.includes('visit') && out.script.includes('hasTag("visit")'));
        if(injectRuntime){
            const invoke=vm.runInNewContext(out.script+'\n;({labels,openMenu})');
            const seen=[];
            const target={sendMessage(v){seen.push(v);},hasTag(){return false;},onScreenDisplay:{setActionBar(v){seen.push(v);}}};
            invoke.labels(target);
            invoke.openMenu(target);
            check('#441 同文标签映射只进显示，权限说明仍为完整原文',
                JSON.stringify(seen[0]).includes(oldKey) && JSON.stringify(seen[1]).includes(lastKey) &&
                JSON.stringify(seen[2]).includes('visit / admin / builder') && !JSON.stringify(seen[2]).includes(oldKey));
        }
        const only=await run(gate+'\nfunction protocol(p){const caption="admin";return p.hasTag(caption)}',{injectRuntime});
        check('#441 非显示的同名常量不占用翻译行 '+injectRuntime,
            !only.values.some(v=>['visit','admin','builder'].includes(v)));
    }
    const sameName=await run(directions.replace('const row of pairs','const direction of pairs')
        .replace('row.face===face','direction.face===face').replace('row.direction','direction.direction'));
    check('#441 局部变量与字段同名不产生额外读取',
        !sameName.values.some(v=>['North','South'].includes(v)));
    const label=await run(directions+'\nfunction show(player){player.sendMessage("North");player.sendMessage("Down");}');
    check('#441 同文独立显示节点保留',label.values.includes('North') && label.values.includes('Down'));
    const plain=await run(gate.replace('hasTag?.','accepts?.'));
    check('#441 普通拼接列表仍提取', ['visit','admin','builder'].every(v=>plain.values.includes(v)));
    const shared=await run(directions.replace('if(row.face===face)','e.player.sendMessage(row.face); if(row.face===face)'));
    check('#441 方向表本身也送到显示时保留',shared.values.includes('North') && shared.values.includes('South'));
    const fallback=await run(directions.replace('minecraft:block_face','arbitrary').replace('getBlock(dest)','show(dest)'));
    check('#441 没有方块放置证据时照常处理',
        ['North','South','Down'].every(v=>fallback.values.includes(v)));
};
