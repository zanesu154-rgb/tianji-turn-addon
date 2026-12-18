const vm=require('node:vm');

module.exports=async function questRoute(NS,MemFS,check) {
    const file='BP/scripts/quests.js',manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Album',description:'Trails',version:[1,0,0],
        uuid:(type==='data'?'0218':'0219')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/quests.js'}]:[{type}]});
    const route=['§4Quest','§4Achievements','§category ','§view ','§ignore','§done','§hide','§reward','§update','All','Locked','Completed','Ignored'];
    const src=[
        'import {ActionFormData} from "@minecraft/server-ui";',
        'import {categories,version} from "./achievements.js";',
        'function note(ach,button_text,is_ignored,is_done){',
        ' const form=new ActionFormData().title("§4Quest "+ach.title).button("§update"+button_text)',
        '    .button("§update"+"Return").button((is_ignored?"§ignore":is_done)+ach.title,ach.icon);',
        ' form.button("§hide"+"Dismiss","icon/stop");form.button("§reward"+"Collect","icon/star");return form;',
        '}',
        'function achievements_page(player,selected_category){',
        ' const form=new ActionFormData().title("§4Achievements - "+selected_category.name+version).body(player.getDynamicProperty("ach_view"));',
        ' categories.forEach(category=>form.button("§category "+category.name,category.icon));',
        ' form.button("§view All");form.button("§view Ignored");return form;',
        '}',
        'function ignored_achievements_page(ach){',
        ' const form=new ActionFormData().title("§4Skipped §4Achievements").body("ignored");',
        ' form.button("§ignore"+ach.title,ach.icon);return form;',
        '}',
        'function other(ach){return new ActionFormData().title("§4Quest "+ach.title)}'
    ].join('\n');
    class F{
        constructor(){this.items=[]}
        title(s){this.heading=s;return this}
        body(s){this.contents=s;return this}
        button(label,icon){this.items.push({label,icon});return this}
    }
    const tab={name:'Beacons',icon:'icon/tab'};
    const ach={title:'Signal fires',icon:'icon/fire'};
    async function build({path=file,ui=route,old,injectRuntime=true,source=src}={}) {
        const input=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [path,source],['RP/texts/en_US.lang','menu.name=Album'],['RP/ui/book.json',JSON.stringify({
                trail:{bindings:ui.map(s=>({source_property_name:"(#"+(s.startsWith('§4')?'title_text':'form_button_text')+" - '"+s+"')"}))}
            })]]);
        if(old)input.writeText('RP/texts/zh_CN.lang',old);
        const {ctx}=await NS.runPipeline(input,{targetLangs:['en_US','zh_CN'],injectRuntime});
        const js=input.files.get(path),env={categories:[tab],version:' - v6',ActionFormData:F};
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        vm.runInNewContext(js.replace(/^import .*;$/gm,''),env);
        const rt=env[Object.keys(env).find(k=>k.startsWith('__ADDON_I18N_'))];
        rt?.reg([['Signal fires','demo.trail'],['Beacons','demo.tab'],['Update','demo.save'],[' - v6','demo.bad'],['all','demo.bad']],[]);
        return {js,env,zh:input.files.get('RP/texts/zh_CN.lang'),warnings:ctx.warnings};
    }
    const fresh=await build(),{env}=fresh;
    const marked=new Map([['demo.trail','篝火'],['demo.tab','信标'],['demo.save','更新'],['demo.bad','不要翻译'],
        ['Return','返回'],['Collect','收取'],['Dismiss','略过'],['Skipped','跳过']]);
    const lab=NS.parseLang(fresh.zh);
    function text(m){
        if(typeof m==='string')return m;
        if(m.rawtext)return m.rawtext.map(text).join('');
        if(m.text!=null)return m.text;
        const value=lab.get(m.translate)||m.translate;
        return marked.get(value)||value;
    }
    const player={getDynamicProperty:()=> 'all'},view=env.achievements_page(player,tab);
    const row=env.note(ach,'Update',false,'§done'),skip=env.ignored_achievements_page(ach);
    check('#218 两种标题保持路由，动态名翻译而版本原样',
        text(row.heading)==='§4Quest 篝火'&&text(view.heading)==='§4Achievements - 信标 - v6'&&
        text(skip.heading)==='§4跳过 §4Achievements');
    check('#218 四个动作保留各自前缀、顺序和图标',row.items.map(i=>text(i.label)).join('/')===
        '§update更新/§update返回/§done篝火/§hide略过/§reward收取'&&
        row.items.map(i=>i.icon||'').join(',')===',,icon/fire,icon/stop,icon/star');
    check('#218 视图参数不参与文本匹配，类别名称可译',view.contents==='all'&&
        view.items.map(i=>text(i.label)).join('/')==='§category 信标/§view All/§view Ignored');
    check('#218 忽略和未完成的标题按钮不串状态',text(skip.items[0].label)==='§ignore篝火'&&
        text(env.note(ach,'Update',true,'§done').items[2].label)==='§ignore篝火'&&
        text(env.note(ach,'Update',false,'').items[2].label)==='篝火');
    check('#218 不从路由中提取残片',![...lab.values()].some(v=>/^(iew |ategory |pdate|gnore)/.test(v)));
    const previous='## ==== addon-i18n ====\nscript.quests.button=旧按钮%1$s\nscript.quests.title=旧标题%1$s\n';
    const again=await build({old:previous}),twice=await build({old:again.zh});
    check('#218 混合旧稿不被静默删除或误用',[again,twice].every(r=>{
        const map=NS.parseLang(r.zh);
        return map.get('script.quests.button')==='旧按钮%1$s'&&map.get('script.quests.title')==='旧标题%1$s'&&
            r.warnings.some(x=>x.includes('任务菜单'))&&text(r.env.note(ach,'Update',false,'').items[0].label)==='§update更新';
    }));
    const mapFile='BP/scripts/treasure_map.js',marker=['Treasure Map'];
    const mapScript=[
        'import {ActionFormData} from "@minecraft/server-ui";',
        'function show_map(markX,markZ,direction,playerX,playerZ){',
        ' const map=new ActionFormData().title("Treasure Map");',
        ' map.button(`T x${markX<10?"0":""}${markX}z${markZ}`);',
        ' map.button(`P d${direction}x${playerX<10?"0":""}${playerX}z${playerZ}`);',
        ' map.button("Unrelated button");return map;',
        '}'
    ].join('\n');
    const coordinates=await build({source:mapScript,path:mapFile,ui:marker});
    const pins=r=>r.env.show_map(3,21,7,12,8).items.map(i=>i.label);
    const pair=pins(coordinates);
    check('#218 原位保护地图坐标及前导零，不改相邻普通按钮',
        pair[0]==='T x03z21'&&pair[1]==='P d7x12z8'&&!!pair[2]?.rawtext&&
        ![...NS.parseLang(coordinates.zh).values()].some(s=>/^(T x|P d)/.test(s)));
    const otherMap=await build({source:mapScript,path:mapFile,ui:[]});
    check('#218 其他资源包未声明地图路由时不接管格式',!!pins(otherMap)[0]?.rawtext);
    const off=await build({injectRuntime:false});
    check('#218 关闭注入时动态标题安全回退，静态按钮仍可译',
        !off.js.includes('__i18n')&&off.env.note(ach,'Update',false,'').heading==='§4Quest Signal fires'&&
        text(off.env.note(ach,'Update',false,'').items[3].label)==='§hide略过');
    const plain=await build({ui:route.slice(1)}),other=await build({path:'BP/scripts/else.js'}),
        local=await build({source:src.replace('@minecraft/server-ui','./mock.js')});
    check('#218 缺少协议、其他脚本或本地表单时不适配',[plain,other,local].every(r=>!r.js.includes('.action.hide.')));
};
