const vm = require('node:vm');

module.exports = async function chestLabels(NS, MemFS, check) {
    const file='BP/scripts/garden.js', path='RP/texts/';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Garden',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'61c1':'61c2')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/garden.js'}]:[{type}]});
    const ui='import {ActionFormData as Screen} from "@minecraft/server-ui";';
    const folder='textures/enchanting_plus/ui/enchanting/', marker='§c§h§e§s§t§5§4§r';
    const script=[ui,
        'const Basket=class {',
        ' constructor(){this.head={rawtext:[{text:"'+marker+'"}]};this.items=[]}',
        ' title(s){if(typeof s==="string")this.head.rawtext.push({text:s});else this.head.rawtext.push(...s.rawtext);return this}',
        ' button(i,s,lore,image,n=1,d=0){',
        '  const row={rawtext:[{text:`stack#${String(n).padStart(2,"0")}dur#${String(d).padStart(2,"0")}§r`}]};',
        '  if(typeof s==="string")row.rawtext.push({text:s+"§r"});else row.rawtext.push(...s.rawtext,{text:"§r"});',
        '  for(const line of lore)row.rawtext.push({text:"\\n"+line});',
        '  this.items[i]=[row,image];return this;',
        ' }',
        ' show(user){const ui=new Screen().title(this.head);for(const row of this.items)ui.button(row?.[0]??"",row?.[1]);ui.show(user)}',
        '};',
        'function home(user){new Screen().button("Orchard").show(user)}',
        'function garden(user,cost){',
        ' const a=new Basket("large").title("    §d§lOrchard§r").button(10,"§1§lFruit Trees§r",[],"'+folder+'tree");',
        ' a.button(28,`§a${user.name}§r`,[`§7Cost: §e${cost} levels§r`],"'+folder+'seed",3,1);a.show(user);',
        ' const b=new Basket("large").title("  §b§lDawn/Dusk§r");',
        ' b.button(11,"§1§lFruit Trees§r",[],"'+folder+'trees");',
        ' b.button(28,"§e§lOrchard§r",[],"'+folder+'apple");',
        ' b.button(37,"§e§lMeadow§r",[],"'+folder+'flower");b.show(user);',
        '}'
    ].join('\n');
    async function run(zh,en,source=script,injectRuntime=true,sibling=false) {
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,source]]);
        if(sibling)fs.writeText('BP/scripts/other/garden.js','const notes=["§2Shared garden sign§r"];');
        if(zh)fs.writeText(path+'zh_CN.lang',zh);
        if(en)fs.writeText(path+'en_US.lang',en);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime});
        const js=fs.files.get(file),forms=[];
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        class Screen {
            constructor(){this.rows=[]}
            title(t){this.heading=t;return this}
            button(label,icon){this.rows.push([label,icon]);return this}
            show(){forms.push(this)}
        }
        const env={Screen};
        vm.runInNewContext(js.replace(ui,''),env);
        env.home({});env.garden({name:'Plant 3'},18);
        const lang=l=>fs.files.get(path+l+'.lang');
        return {js,forms,en:lang('en_US'),zh:lang('zh_CN'),e:NS.parseLang(lang('en_US')),z:NS.parseLang(lang('zh_CN'))};
    }
    const initial=await run(),labels=['Orchard','§d§lOrchard§r','§b§lDawn/Dusk§r','§1§lFruit Trees§r','§e§lOrchard§r','§e§lMeadow§r'];
    const keys=labels.map(t=>[...initial.e].find(([,v])=>t===v)?.[0]);
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    function binds(r) {
        const [,a,b]=r.forms;
        const heading=(spaces,key)=>({rawtext:[{text:marker},{text:spaces},{translate:key}]});
        const slot=i=>({rawtext:[{text:'stack#01dur#00§r'},{translate:keys[i]},{text:'§r'}]});
        return same(a.heading,heading('    ',keys[1]))&&same(b.heading,heading('  ',keys[2]))&&
            same(a.rows[10],[slot(3),folder+'tree'])&&same(b.rows[11],[slot(3),folder+'trees'])&&
            same(b.rows[28],[slot(4),folder+'apple'])&&same(b.rows[37],[slot(5),folder+'flower']);
    }
    check('#198 普通按钮、同名彩色标题、带斜线标题及分类各自登记',keys.every(Boolean)&&new Set(keys).size===labels.length);
    check('#198 最终表单保留标题路由、空格、槽位、纹理与重置码',binds(initial));
    const dynamic=initial.forms[1].rows[28];
    check('#198 相邻动态格保留计数、耐久、名称及等级费用',dynamic[1]===folder+'seed'&&
        dynamic[0].rawtext[0].text==='stack#03dur#01§r'&&JSON.stringify(dynamic).includes('Plant 3')&&JSON.stringify(dynamic).includes('18'));
    const marked=initial.zh.split('\n').map(line=>{
        const k=line.split('=')[0],i=keys.indexOf(k);
        return i<0?line:k+'=选项'+i;
    }).join('\n');
    const partial=marked.replace(keys[3]+'=选项3',keys[3]+'=§1选项3§r');
    const reduced=await run(partial);
    check('#198 仅中文一项去掉粗体时保留全组旧译',binds(reduced)&&
        keys.slice(1).every((k,i)=>reduced.z.get(k)===(i===2?'§1选项3§r':'选项'+(i+1))));
    for(const bi of [true,false]){
        let zh=marked,en=initial.en,ok=true;
        for(let j=0;j<3;j++){
            const r=await run(zh,bi?en:null);
            if(!binds(r)||!keys.every((k,i)=>r.e.get(k)===labels[i]&&r.z.get(k)==='选项'+i))ok=false;
            zh=r.zh;en=r.en;
        }
        check('#198 三轮回填独立保留各项译文 '+(bi?'双语':'仅中文'),ok);
    }
    const off=await run(marked,initial.en,script,false);
    check('#198 无注入时静态标题及分类可直接传 RawMessage',binds(off)&&!off.js.includes('__i18n'));
    const missing=marked.split('\n').filter(row=>!row.startsWith(keys[2]+'=')&&!row.startsWith(keys[4]+'=')).join('\n');
    const gap=await run(missing);
    check('#198 仅中文缺两行时保留两侧译文并按原键补回',binds(gap)&&keys.every((k,i)=>
        gap.e.get(k)===labels[i]&&gap.z.get(k)===([2,4].includes(i)?labels[i]:'选项'+i)));
    const moved=await run(marked,initial.en,script.replaceAll('§e§lOrchard§r','§e§lTEMP§r')
        .replaceAll('§e§lMeadow§r','§e§lOrchard§r').replaceAll('§e§lTEMP§r','§e§lMeadow§r'));
    check('#198 英文在场时交换分类位置按原文认领',moved.forms[2].rows[28][0].rawtext[1].translate===keys[5]&&
        moved.forms[2].rows[37][0].rawtext[1].translate===keys[4]&&moved.z.get(keys[4])==='选项4'&&moved.z.get(keys[5])==='选项5');
    const shared='const open=["§2Garden open§r"];\n'+script+'\nconst close=["§2Garden closed§r"];';
    const nested=await run(null,null,shared,true,true);
    const target=[...nested.e].find(([,v])=>v===labels[1])?.[0];
    const prior=nested.zh.replace(target+'='+labels[1],target+'=果园');
    const replay=await run(prior,null,shared,true,true);
    check('#198 同名脚本共用系列时凭本模块前后原文保留去色译文',target&&replay.z.get(target)==='果园'&&
        replay.forms[1].heading.rawtext.at(-1).translate===target&&
        [...nested.e].some(([k,v])=>k.startsWith('script.garden.str')&&v==='§2Shared garden sign§r'&&replay.e.get(k)===v));
    for(const variant of [script.replaceAll(folder,'textures/garden/'),script.replace('stack#','count#')]){
        const other=await run(null,null,variant);
        check('#198 无关表单不改写 '+(variant.includes('count#')?'计数格式':'纹理路径'),
            other.js.includes('.title("  §b§lDawn/Dusk§r")')&&!other.e.has(keys[2]));
    }
};
