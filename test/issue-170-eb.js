const vm = require('node:vm');

module.exports = async function placementMessages(NS, MemFS, check) {
    const bp='BP/scripts/',file=bp+'main.js';
    const uuid=type=>(type==='data'?'1701':'1702')+'def0-dddd-4222-bbbb-0123456789ab';
    const manifest=type=>JSON.stringify({format_version:2,header:{name:'Garden tiles',description:'Demo',
        version:[1,0,0],uuid:uuid(type)},modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/main.js'}]:[{type}],
        dependencies:type==='data'?[{uuid:uuid('resources'),version:[1,0,0]}]:[]});
    const helper=[
        'export function t(id,...args){',
        ' if(!args.length)return {translate:id};',
        ' if(args.some(x=>typeof x==="object"))return {translate:id,with:{rawtext:args.map(x=>typeof x==="object"?x:{text:String(x)})}};',
        ' return {translate:id,with:args.map(String)};',
        '}'
    ].join('\n');
    const registry=[
        'import {Flat} from "./Flat.js";import {Ramp} from "./Ramp.js";import {Air} from "./Air.js";',
        'const REGISTRY={floor:Flat,slope_floor:Ramp,air_build:Air,copy_paste:null};',
        'export const MODE_LIST=[{id:"floor"},{id:"slope_floor"},{id:"air_build"},{id:"copy_paste"}];',
        'export function getModeHandler(id){return REGISTRY[id]}'
    ].join('\n');
    const main=[
        'import { getState } from "./core/PlayerState.js";',
        'import { getModeHandler } from "./modes/ModeRegistry.js";',
        'import { placeBlocks } from "./core/BlockPlacer.js";',
        'import { t } from "./utils/Text.js";',
        'function confirmPlacement(player){',
        ' const state=getState(player);const mode=state.mode;const handler=getModeHandler(mode);',
        ' system.run(()=>{',
        '  if(player.erase){player.onScreenDisplay.setActionBar(t("eb.bar.destroyed",2,mode));return}',
        '  if(player.curve){',
        '   const placed=placeBlocks(player,handler);',
        '   if(placed>0){player.onScreenDisplay.setActionBar(t("eb.bar.placed",placed,mode))}',
        '   return;',
        '  }',
        '  const placed=placeBlocks(player,handler);',
        '  if(placed>0){player.onScreenDisplay.setActionBar(t("eb.bar.placed",placed,mode))}',
        ' });',
        '}',
        'function other(player,placed,mode){player.onScreenDisplay.setActionBar(t("eb.bar.placed",placed,mode))}'
    ].join('\n');
    const en=['eb.bar.placed=Built %1 tiles in %2.','eb.bar.destroyed=Removed %1 tiles in %2.',
        'eb.mode.floor=Ground','eb.mode.slope_floor=Ramp','eb.mode.air_build=Float','eb.mode.unlisted=Extra'].join('\n');
    const zh=en.replace('Ground','庭院').replace('Ramp','斜面').replace('Built %1 tiles in %2.','%2建好%1块。');
    async function convert(options={}) {
        const {injectRuntime=true,english=en,chinese=zh,fillMissing=true,source=main,text=helper}=options;
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,source],[bp+'modes/ModeRegistry.js',registry],[bp+'utils/Text.js',text],
            [bp+'modes/Flat.js','export const Flat={getPositions(){return []}};'],
            [bp+'modes/Ramp.js','export const Ramp={getPositions(){return []}};'],
            [bp+'modes/Air.js','export const Air={floating:true};'],
            ['RP/texts/en_US.lang',english],['RP/texts/zh_CN.lang',chinese]]);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime,fillMissing});
        const js=fs.files.get(file),lang=fs.files.get('RP/texts/zh_CN.lang'),queue=[],calls=[];
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        const env={system:{run:fn=>queue.push(fn)},getState:p=>p.state,getModeHandler:id=>({id}),
            placeBlocks:(p,h)=>{calls.push(h.id);return p.count}};
        vm.runInNewContext(text.replace('export ','')+'\n'+js.replace(/^import .*$/gm,''),env);
        function run(mode,count,flags={}) {
            const bars=[];
            const player={count,state:{mode},onScreenDisplay:{setActionBar:m=>bars.push(m)},...flags};
            calls.length=0;
            if(flags.other)env.other(player,count,mode);else env.confirmPlacement(player);
            if(flags.next)player.state.mode=flags.next;
            while(queue.length)queue.shift()();
            return JSON.parse(JSON.stringify({bars,calls,state:player.state}));
        }
        return {js,lang,zh:NS.parseLang(lang),run};
    }
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const message=(n,id)=>({translate:'eb.bar.placed',with:{rawtext:[{text:String(n)},{translate:'eb.mode.'+id}]}});
    const fallback=(pack,id,opts)=>same(pack.run(id,4,opts).bars,[{translate:'eb.bar.placed',with:['4',id]}]);
    for(const injectRuntime of [true,false]){
        const label='#170 EB-1 '+(injectRuntime?'开启':'关闭')+'注入';
        const first=await convert({injectRuntime});
        const r=await convert({injectRuntime,chinese:first.lang});
        check(label+'数量与确认时模式保持，延迟执行不回读新模式',same(r.run('floor',15,{next:'slope_floor'}),
            {bars:[message(15,'floor')],calls:['floor'],state:{mode:'slope_floor'}})&&
            (injectRuntime||!r.js.includes('__i18n')));
        check(label+'另一条放置分支复用旧译',same(r.run('slope_floor',8,{curve:true}).bars,[message(8,'slope_floor')])&&
            r.zh.get('eb.mode.floor')==='庭院'&&r.zh.get('eb.mode.slope_floor')==='斜面'&&r.zh.get('eb.bar.placed')==='%2建好%1块。');
        check(label+'无放置、销毁和其他函数不变',!r.run('floor',0).bars.length&&
            same(r.run('floor',2,{erase:true}).bars,[{translate:'eb.bar.destroyed',with:['2','floor']}])&&
            fallback(r,'floor',{other:true}));
        check(label+'未注册、有名无放置处理器的模式均回退',['unlisted','air_build','copy_paste','unknown'].every(id=>fallback(r,id)));
    }
    const missing=await convert({english:en.replace('eb.mode.floor=Ground','')});
    const sparse=await convert({chinese:zh.replace('eb.mode.floor=庭院',''),fillMissing:false});
    check('#170 EB-1 缺少可用模式键时只回退该参数', [missing,sparse].every(r=>fallback(r,'floor')&&
        same(r.run('slope_floor',5).bars,[message(5,'slope_floor')])));
    const custom=await convert({text:'export function t(k,...v){return {translate:k,with:v.map(String)}}'});
    const local=await convert({source:main.replace('system.run(()=>{','system.run(()=>{const mode="floor";')});
    check('#170 EB-1 不支持嵌套参数或存在同名局部变量时保持原样',fallback(custom,'floor')&&fallback(local,'floor'));
};
