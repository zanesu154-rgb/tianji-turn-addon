const vm = require('node:vm');

module.exports = async function adventureForms(NS, MemFS, check) {
    const root='BP/scripts/octovon/drag/', file=root+'forms.js', dict=root+'spells_v2/definitions.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Garden',description:'Field notes',version:[1,0,0],
        uuid:(type==='data'?'1901':'1902')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/octovon/drag/forms.js'}]:[{type}]});
    const definitions=[
        'export const LORE_TRANSLATIONS_INCANTATIONS={',
        ' leaf:{selected:"§aGreen Leaf",infused:"§a+ Green Leaf"},',
        ' moon:{selected:"spell.moon",infused:"§b+ Moon"}',
        '};'
    ].join('\n');
    const msg=text=>'{rawtext:[{translate:`'+text+'`}]}';
    const source=[
        'import * as ui from "@minecraft/server-ui";',
        'import {LORE_TRANSLATIONS_INCANTATIONS} from "./spells_v2/definitions.js";',
        'export function guidebookFormMain(){',
        ' const form=new ui.ActionFormData().title('+msg('Field guide')+')',
        '  .button('+msg('New leaves\\nDetails')+',"icons/log").button('+msg('Early shoots\\nDetails')+',"icons/log")',
        '  .divider().button('+msg('form.exit')+',"icons/exit");return form;',
        '}',
        ...['Early shoots','New leaves'].map((s,i)=>'export function changeLog'+(i+1)+'(){const form=new ui.ActionFormData().title('+msg(s)+');return form;}'),
        'export function openWandIncantationSelectionMenu(wandData){',
        ' const form=new ui.ActionFormData().title('+msg('Choose a spell')+')',
        '  .body('+msg('§7Slots: §r${wandData.availableIncantationSlots}/3\\nActive: ${wandData.selectedIncantation === "none" ? "Absent" : LORE_TRANSLATIONS_INCANTATIONS[wandData.selectedIncantation]?.selected}')+');',
        ' if(wandData.infusedIncantations.length){for(const incantation of wandData.infusedIncantations){',
        '  form.button('+msg('${LORE_TRANSLATIONS_INCANTATIONS[incantation]?.selected}')+',`icons/${incantation}${wandData.selectedIncantation===incantation?"_on":""}`);',
        ' }}',
        ' const remainingSlots=wandData.availableIncantationSlots-wandData.infusedIncantations.length;',
        ' if(remainingSlots){for(let i=0;i<remainingSlots;i++){form.button('+msg('Free space')+',"icons/free");}}',
        ' return form;',
        '}'
    ].join('\n');
    class Form {
        constructor(){this.buttons=[]}
        title(m){this.heading=m;return this}
        body(m){this.content=m;return this}
        button(m,icon){this.buttons.push({m,icon});return this}
        divider(){return this}
    }
    async function convert({src=source,labels=definitions,ui,zh,options}={}){
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,src],[dict,labels],['RP/texts/en_US.lang','form.exit=Close\nspell.moon=Moonlight']]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        if(ui)fs.writeText('RP/ui/route.json',JSON.stringify({visible:"(#title = '"+ui+"')"}));
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...options});
        const code=k=>{
            const script=fs.files.get(k);
            acorn.parse(script,{sourceType:'module',ecmaVersion:'latest'});
            return script.replace(/^import .*;$/gm,'').replace(/^export /gm,'');
        };
        const env={ui:{ActionFormData:Form}};
        const table=vm.runInNewContext('(()=>{'+code(dict)+'\nreturn LORE_TRANSLATIONS_INCANTATIONS;})()',env);
        env.LORE_TRANSLATIONS_INCANTATIONS=table;
        vm.runInNewContext(code(file),env);
        const wand=(selected='none',ids=[])=>env.openWandIncantationSelectionMenu({
            availableIncantationSlots:3,selectedIncantation:selected,infusedIncantations:ids});
        const lang=fs.files.get('RP/texts/zh_CN.lang');
        return {env,wand,lang,map:NS.parseLang(lang)};
    }
    const key=m=>m?.rawtext?.[0]?.translate;
    const first=await convert(),guide=first.env.guidebookFormMain(),empty=first.wand(),leaf=first.wand('leaf',['leaf','moon']);
    const text=m=>first.map.get(key(m)),args=f=>f.content.rawtext[0].with?.rawtext;
    check('#190 指南书标题、更新入口及两页标题复用本文件语言键',
        text(guide.heading)==='Field guide'&&key(guide.buttons[2].m)==='form.exit'&&
        [first.env.changeLog2(),first.env.changeLog1()].every((f,i)=>text(guide.buttons[i].m)===text(f.heading)+'\\nDetails'));
    check('#190 法杖未选时保留槽位数和空槽图标',text(empty.heading)==='Choose a spell'&&
        text(empty.content)==='§7Slots: §r%1$s/3\\nActive: %2$s'&&
        empty.buttons.length===3&&empty.buttons.every(b=>text(b.m)==='Free space'&&b.icon==='icons/free')&&
        args(empty)?.[0].text==='3'&&first.map.get(args(empty)[1].translate)==='Absent');
    check('#190 已选名称在正文和按钮指向同一键，不改图标和顺序',text(leaf.buttons[0].m)==='§aGreen Leaf'&&
        args(leaf)?.[1].translate===key(leaf.buttons[0].m)&&leaf.buttons.map(b=>b.icon).join()==='icons/leaf_on,icons/moon,icons/free');
    const moon=first.wand('moon',['moon']);
    check('#190 原生动态键在两个位置直接传递',key(moon.buttons[0].m)==='spell.moon'&&args(moon)?.[1].translate==='spell.moon');
    first.env.LORE_TRANSLATIONS_INCANTATIONS.leaf.selected='other.pack.label';
    const external=first.wand('leaf',['leaf']);
    check('#190 表中运行时传入的外部键保持原引用',key(external.buttons[0].m)==='other.pack.label'&&
        args(external)?.[1].translate==='other.pack.label');
    const marked=first.lang.replace('=§aGreen Leaf','=§a青叶').replace('=Choose a spell','=选择法术');
    const again=await convert({zh:marked}),selected=again.wand('leaf',['leaf']);
    check('#190 回填沿用法杖标题与咒语译文',again.map.get(key(selected.heading))==='选择法术'&&
        again.map.get(args(selected)?.[1].translate)==='§a青叶');
    const routed=await convert({ui:'Field guide'}),local=await convert({src:source.replace('@minecraft/server-ui','./local.js')});
    check('#190 界面路由及本地同名类保持原值',key(routed.env.guidebookFormMain().heading)==='Field guide'&&
        key(local.wand().heading)==='Choose a spell');
    const unrelated=await convert({labels:definitions.replaceAll('infused:', 'other:')});
    check('#190 缺少配套咒语表时保留原法杖表单',key(unrelated.wand().heading)==='Choose a spell'&&
        !args(unrelated.wand()));
    const off=await convert({options:{injectRuntime:false}});
    check('#190 关闭注入时不包裹动态字段',key(off.wand('leaf',['leaf']).buttons[0].m)==='§aGreen Leaf');
};
