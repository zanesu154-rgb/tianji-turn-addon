const vm=require('node:vm');

module.exports=async function blueprintPreview(NS,MemFS,check) {
    const file='BP/scripts/rc_bv/main.js',rp='RP/texts/';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Model garage',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'1703':'1704')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/rc_bv/main.js'}]:[{type}]});
    const slab='minecraft:smooth_quartz_slab',wheel='rc_bv:wheel',other='demo:smooth_quartz_slab';
    const plan={p:[{i:slab},{i:wheel}]};
    const source=[
        'import {CustomForm as Sr} from "@minecraft/server-ui";',
        'const unrelated=["Winch","Starter switch","Wooden crate"];',
        'const n_='+JSON.stringify({demo:{text:JSON.stringify(plan)}})+';',
        'function e_(id){const name=id.split(":").pop().replaceAll("_"," ");return name[0].toUpperCase()+name.slice(1)}',
        'function cV(player,l,n,creative){',
        ' let d;d=new Sr(player,n.title);',
        ' d.label(`Model front to the §f${n.facing}`);',
        ' const _=[...l].sort((a,b)=>b[1]-a[1]),m=[];',
        ' for(const [y,b] of _.slice(0,20)){',
        '  const g=n.stock.get(y)||0;',
        '  m.push(creative?`§f${b} x ${e_(y)}`:g>=b?`§a${b} x ${e_(y)}`:`§c${b} x ${e_(y)} §7(you have ${g})`);',
        ' }',
        ' if(_.length>20)m.push(`§7and ${_.length-20} more kinds`);',
        ' d.label(m.length?m.join("\\n"):"No materials");',
        ' d.button("Apply",()=>[n.facing,...l]);',
        ' return d;',
        '}',
        'function otherPanel(player,n){let d=new Sr(player,n.title);d.label(`Model front to the §f${n.facing}`);return d}'
    ].join('\n');
    const key='script.main.blueprint.',face=key+'facing.west',part=key+'material.wheel';
    const supported='tile.stone_slab4.smooth_quartz.name';
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    async function convert(injectRuntime=true,previous={},js=source){
        const files=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,js],[rp+'en_US.lang','tile.rc_bv:wheel.name=Wheel§r\\n§9Workshop']]);
        for(const [id,lang] of Object.entries(previous))files.writeText(rp+id+'.lang',lang);
        await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],injectRuntime});
        class Form{
            constructor(player,title){this.title=title;this.labels=[]}
            label(value){this.labels.push(value)}
            button(label,action){this.apply=action}
        }
        const env={Sr:Form},generated=files.files.get(file);
        acorn.parse(generated,{sourceType:'module',ecmaVersion:'latest'});
        vm.runInNewContext(generated.replace(/^import .*$/gm,''),env);
        function run({facing='west',creative=true,count=12,items=[[wheel,2],[slab,12]]}={}){
            const state={title:'west',stock:new Map([[slab,count],[wheel,2]]),facing};
            const form=env.cV({},new Map(items),state,creative);
            const other=env.otherPanel({},state);
            return JSON.parse(JSON.stringify({title:form.title,head:form.labels[0],rows:form.labels[1],
                action:form.apply(),stock:[...state.stock],other:other.labels[0]}));
        }
        const en=files.files.get(rp+'en_US.lang'),zh=files.files.get(rp+'zh_CN.lang');
        return {run,en,zh,dict:NS.parseLang(zh)};
    }
    const first=await convert(),raw=first.run();
    const slot=row=>row?.rawtext?.find(x=>x.translate)?.with?.rawtext;
    check('#170 BV-A 仅朝向参数用独立键，标题与其他面板原样',slot(raw.head)?.[0]?.translate===face&&
        first.dict.get(face)==='west'&&raw.title==='west'&&slot(raw.other)?.[0]?.text==='west');
    check('#170 BV-A 创造模式按完整 ID 显示材料短名，保留排序和换行',
        same(raw.rows.rawtext,[{text:'§f12 x '},{translate:supported},{text:'\n'},{text:'§f2 x '},{translate:part}])&&
        first.dict.get(part)==='Wheel');
    const enough=first.run({creative:false}),missing=first.run({creative:false,count:3});
    check('#170 BV-A 足量与缺料均保留数量和颜色',enough.rows.rawtext?.[0]?.text==='§a12 x '&&
        enough.rows.rawtext[1]?.translate===supported&&same(slot(missing.rows),[{text:'12'},{translate:supported},{text:'3'}]));
    check('#170 BV-A 回调和库存仍读 ID、数量和方向',same(missing.stock,[[slab,3],[wheel,2]])&&
        same(missing.action,['west',[wheel,2],[slab,12]]));
    const odd=first.run({facing:'sideways',items:[[other,1]]});
    check('#170 BV-A 同名异命名空间与未知方向不借键',slot(odd.head)?.[0]?.text==='sideways'&&
        !JSON.stringify(odd.rows).includes(supported)&&JSON.stringify(odd.rows).includes('Smooth quartz slab'));
    const unknown=first.run({creative:false,items:[['demo:winch',10],['minecraft:winch',1]]});
    check('#170 BV-A 缺料模板中的未知材料不借同名标题键',same(slot(unknown.rows),[{text:'10'},{text:'Winch'},{text:'0'}])&&
        unknown.rows.rawtext?.at(-1)?.with?.rawtext?.[1]?.text==='Winch');
    const tooMany=first.run({items:[...Array.from({length:20},(_,i)=>['demo:brick_'+i,5]),[slab,1]]});
    check('#170 BV-A 超过二十类时保留汇总行',!JSON.stringify(tooMany.rows).includes(supported)&&
        tooMany.rows.rawtext?.filter(x=>x.text==='\n').length===20);
    const marked=first.zh.split('\n').map(line=>line.startsWith(face+'=')?face+'=西侧':
        line.startsWith(part+'=')?part+'=短轮':line).join('\n');
    for(const bilingual of [true,false]){
        const r=await convert(true,bilingual?{en_US:first.en,zh_CN:marked}:{zh_CN:marked});
        check('#170 BV-A '+(bilingual?'双语':'仅中文')+'回填保留短名、方向及原始标签键',
            r.dict.get(face)==='西侧'&&r.dict.get(part)==='短轮'&&same(r.run(),raw));
    }
    const off=await convert(false),foreign=await convert(true,{},source.replace('@minecraft/server-ui','other-ui'));
    check('#170 BV-A 关闭注入或非原生表单不启用适配',!off.dict.has(face)&&!foreign.dict.has(face)&&
        off.run().rows==='§f12 x Smooth quartz slab\n§f2 x Wheel');
};
