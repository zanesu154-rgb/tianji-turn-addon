const vm = require('node:vm');

module.exports = async function seedMap(NS, MemFS, check) {
    const palette = { 5: 'quiet_forest', 16: 'red_hills', 22: 'amber_meadow' };
    const dir = 'BP/scripts/', name = dir + 'main.js';
    const manifest = (type,i) => JSON.stringify({
        format_version: 2, header: {name:type, description:type, uuid:'20000000-0000-4000-8000-00000000000'+i},
        modules:[{type}],
    });
    const data = 'export const BIOME_NAMES = ' + JSON.stringify(palette) + ';';
    const source = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'import { BIOME_NAMES } from "./palette.js";',
        'const LABELS = {tower:"Watch Tower"}, DIMS = [{name:"Upper World"}];',
        'function biomeLabel(id) { const n=BIOME_NAMES[id]; return n.split("_").map(w=>w[0].toUpperCase()+w.slice(1)).join(" "); }',
        'function showFindBiome(id) { return biomeLabel(id); }',
        'function gridPick(entries) { const f=new ActionFormData();',
        '  for (const e of entries) f.button((e.sel ? "* " : "") + e.label, e.icon || ""); return f; }',
        'function showModeList(list) { return gridPick(list.map(s=>({s, label:LABELS[s.type]+" "+Math.round(s.dist)+"m",icon:s.icon}))); }',
        'function tipLabel(v) { return v; }',
        'const known=["Entry Point", "Cave Spawner", "Find a place"];',
        'function hudRenderRaw(id,near,fd) {',
        '  const hf=(s,n)=>String(s).slice(0,n).padEnd(n), fld=hf;',
        '  const sBio=biomeLabel(id), sFind=fd?(fd.label || LABELS[fd.type])+" 1/3, 108 blocks":"Find a place", tipPos="X 4 Z 7";',
        '  let tipName=""; tipName=tipLabel(near);',
        '  const head=hf(DIMS[0].name,12)+hf(sBio,30);',
        '  return {title:"vsmh:",sub:fld(tipName,40)+fld(tipPos,44)+fld(head,90)+fld(sBio,30)+fld(sFind,84)+"~VH~"};',
        '}',
        'function hudRender(){ return { title:"vsmh:", sub:"Entry Point", bar:"Watch Tower" }; }',
        'function send(p){const out=hudRender(); p.onScreenDisplay.setTitle(out.title,{subtitle:out.sub}); p.onScreenDisplay.setActionBar(out.bar);}',
        'function plain(){const fld=(s,n)=>s.slice(0,n); const sBio="Entry Point"; return fld(sBio,30);}',
    ].join('\n');
    async function run(opt = {}, prog = source, history = []) {
        const files = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [dir+'palette.js',data],[name,prog], ...history]);
        const result = await NS.runPipeline(files, { processScripts:true, injectRuntime:true, ...opt });
        const content = await files.readText(name);
        globalThis.acorn.parse(content,{ecmaVersion:'latest',sourceType:'module'});
        class Form { button(label,icon){ this.choice = {label,icon}; } }
        const code = content.replace(/^import .*;$/gm,'') + '\n({gridPick, showModeList, showFindBiome, hudRenderRaw, send, plain})';
        const api = vm.runInNewContext(code,{ BIOME_NAMES:palette, ActionFormData:Form },{timeout:2000});
        return { files, api, ctx:result.ctx, content };
    }
    const base = await run(), words = new Map([...base.ctx.entries].map(([k,e])=>[e.value,k]));
    const names = Object.values(palette).map(s=>s.split('_').map(x=>x[0].toUpperCase()+x.slice(1)).join(' '));
    check('#431 提取调色表生成的群系名，不改动调色表', names.every(s=>words.has(s)) &&
        await base.files.readText(dir+'palette.js') === data);
    const chosen = base.api.gridPick([{sel:true,label:base.api.showFindBiome(5),icon:'icons/old_forest'}]).choice;
    const str = v=>JSON.stringify(v);
    check('#431 已选群系保留图标、星号和内部英文名称', base.api.showFindBiome(5)==='Quiet Forest' &&
        chosen.icon==='icons/old_forest' && str(chosen.label).includes('* ') && str(chosen.label).includes(words.get('Quiet Forest')));
    const button = base.api.showModeList([{type:'tower',dist:12.8,icon:'icons/tower'}]).choice;
    check('#431 附近地标独立翻译，距离与图标不变', str(button.label).includes(words.get('Watch Tower')) &&
        str(button.label).includes(' 13m') && button.icon==='icons/tower');
    check('#431 已访问的地点使用群系名称', words.has('Red Hills') && str(base.api.showModeList([{type:'visited',b:16,dist:12}]).choice)
        .includes(words.get('Red Hills')));
    const long = '很长的测试名称'.repeat(9);
    const translated = [['Quiet Forest',long], ['Upper World','上层世界'], ['Entry Point','入口'],
        ['Cave Spawner','洞穴刷怪笼'], ['Find a place','查找地点']];
    const bakeLang = new Map(translated.map(([s,v])=>[words.get(s),v]));
    const baked = await run({bakeZh:true,bakeLang});
    const hud = baked.api.hudRenderRaw(5,'Entry Point');
    check('#431 固定写入在截断之前，保持后续字段位置', hud.title==='vsmh:' && hud.sub.length===292 &&
        hud.sub.slice(0,40).trim()==='入口' && hud.sub.slice(40,84).trim()==='X 4 Z 7' &&
        hud.sub.slice(84,96).trim()==='上层世界' && hud.sub.slice(96,126)===long.slice(0,30) &&
        hud.sub.slice(174,204)===long.slice(0,30) && hud.sub.slice(204,288).trim()==='查找地点' && hud.sub.endsWith('~VH~'));
    check('#431 刷怪笼高度后缀保留', baked.api.hudRenderRaw(5,'Cave Spawner (Y -17)').sub.startsWith('洞穴刷怪笼 (Y -17) '));
    check('#431 定宽协议外同名函数、关闭固定写入与缺译', baked.api.plain()==='Entry Point' &&
        base.api.hudRenderRaw(5,'Entry Point').sub.startsWith('Entry Point ') &&
        baked.api.hudRenderRaw(16,'Hidden Tower').sub.slice(174,204).trim()==='Red Hills');
    const info = baked.api.hudRenderRaw(16,'Entry Point',{label:'Entry Point'});
    check('#431 搜索结果含序号和距离时仍显示译名', info.sub.slice(204,288).trim() === '入口 1/3, 108 blocks');
    let title, sub, bar;
    baked.api.send({ onScreenDisplay: { setTitle(t,o){title=t; sub=o.subtitle;}, setActionBar(b){bar=b;} } });
    check('#431 整个定宽载荷不再按普通句子二次翻译', title==='vsmh:' && sub==='Entry Point' && bar==='Watch Tower');
    const progress = source.replace('" 1/3, 108 blocks"', '" "+fd.n+"/"+fd.size+", "+fd.dist+" blocks"')
        .replace('const known=[', 'const known=["Hills",');
    const progressBase = await run({},progress);
    const partial = new Map();
    for (const [k,e] of progressBase.ctx.entries) {
        if (e.value === 'Hills') partial.set(k,'丘陵');
        if (e.value === '%1$s %2$s/%3$s, %4$s blocks') partial.set(k,'%2$s/%3$s 距%1$s %4$s格');
    }
    const report = await run({bakeZh:true,bakeLang:partial},progress);
    const row = report.api.hudRenderRaw(16,'Entry Point',{label:'Red Hills',n:1,size:3,dist:108});
    check('#431 搜索进度缺少完整译名时，不借用后半段同名地名', partial.size===2 &&
        row.sub.slice(204,288).trim()==='1/3 距Red Hills 108格');
    const multi = source.replace('"Entry Point",', '"First page\\nSecond page", "Entry Point",');
    const fresh = await run({}, multi), zhPath = 'RP/texts/zh_CN.lang';
    const zh = await fresh.files.readText(zhPath);
    const key = [...fresh.ctx.entries].find(([,e])=>e.value==='First page\nSecond page')?.[0];
    const back = await run({_alignDry:true}, multi, [[zhPath,zh.replace('Upper World','上层世界')]]);
    const match = back.ctx.seriesLog.get('script.main.str')?.find(r=>r.text==='First page\nSecond page');
    check('#431 仅中文历史的多行原文在预演中精确认回旧键，避免后续地名错位', !!key && match?.exact===key);
    const off=await run({bakeZh:true,bakeLang,injectRuntime:false});
    check('#431 关闭运行时不改写列表或定宽字段', off.api.hudRenderRaw(5,'Entry Point').sub.startsWith('Entry Point ') &&
        off.api.showModeList([{type:'tower',dist:12}]).choice.label==='Watch Tower 12m');
    const other = await run({bakeZh:true,bakeLang},source.replaceAll('vsmh:', 'other:'));
    check('#431 不关联无关协议的调色表', ![...other.ctx.entries.values()].some(e=>e.value==='Quiet Forest') &&
        other.api.hudRenderRaw(5,'Entry Point').sub.startsWith('Entry Point '));
};
