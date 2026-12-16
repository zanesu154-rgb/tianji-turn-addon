const vm = require('node:vm');

module.exports = async function issue355(NS, MemFS, check) {
    const file='BP/scripts/imports.js', rp='RP/texts/', entity='entity.garden:amber_peak.name';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Cloud garden',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'41c1':'41c2')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/imports.js'}]:[{type}]});
    const author=[entity+'=Amber Peak','entity.garden:ridge.name=Emerald Ridge',
        'garden:waypointSystem.ui.changeIcon.dropdown=Your symbol',
        'garden:waypointSystem.ui.changeAccessMode.dropdown=Visitor rules',
        'garden:waypointSystem.notificationMessage.accessModeChanged=New rule %s',
        'garden:waypointSystem.notificationMessage.accessModeAlreadySame=Rule stays %s'].join('\n');
    const icons=['No Icon','Amber Peak','Silver Grove','Emerald Ridge'],modes=['Public','Private','Whitelist','Blacklist'];
    const labels=icons.concat(modes),use='import {ModalFormData as zu} from "@minecraft/server-ui";';
    const script=[use,
        'const ct={};',
        'ct.ICON_TEXTURES={"No Icon":"","Amber Peak":"textures/ui/a","Silver Grove":"textures/ui/b","Emerald Ridge":"textures/ui/c"};',
        'ct.PRIVACY_MODES=["public","private","whitelist","blacklist"];',
        'const $=ct;',
        'class rn {static identifierPrettier(t){return t.split("_").map(s=>s[0].toUpperCase()+s.slice(1)).join(" ")}}',
        'class Panel {',
        ' showChangeIconPanel(t){',
        '  let a=P(t),i=Object.entries($.ICON_TEXTURES),n=i.findIndex(([,s])=>s===this.iconTexturePath);',
        '  new zu().title(u(a,"waypoint.ui.shared.settings")).label(this.name).divider()',
        '   .dropdown(u(a,"waypoint.ui.changeIcon.dropdown"),i.map(([s])=>s),{defaultValueIndex:n===-1?0:n})',
        '   .show(t).then(r=>this.changeIcon(i[r.formValues[2]][1]));',
        ' }',
        ' showChangeAccessModePanel(t){',
        '  let a=P(t),i=$.PRIVACY_MODES.indexOf(this.privacyMode);',
        '  new zu().title(u(a,"waypoint.ui.shared.settings")).label(this.name).divider()',
        '   .dropdown(u(a,"waypoint.ui.changeAccessMode.dropdown"),$.PRIVACY_MODES.map(r=>rn.identifierPrettier(r)),{defaultValueIndex:i})',
        '   .show(t).then(r=>this.changePrivacyMode($.PRIVACY_MODES[r.formValues[2]]));',
        ' }',
        '}'
    ].join('\n');
    async function convert(zh,en,js=script,injectRuntime=true,fr=null){
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [rp+'en_US.lang',en||author],
            ['BP/entities/amber.json',JSON.stringify({format_version:'1.21.0','minecraft:entity':{
                description:{identifier:'garden:amber_peak',is_summonable:true,is_spawnable:true},components:{}
            }})],
            [file,js]]);
        if(zh)fs.writeText(rp+'zh_CN.lang',zh);
        if(fr)fs.writeText(rp+'fr_FR.lang',fr);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime});
        const out=fs.files.get(file),rows=[],defaults=[],updates=[];
        acorn.parse(out,{sourceType:'module',ecmaVersion:'latest'});
        class Form {
            title(){return this} label(){return this} divider(){return this}
            dropdown(_,options,params){rows.push(...options);defaults.push(params.defaultValueIndex);return this}
            show(){return {then:fn=>fn({formValues:[null,null,2]})}}
        }
        const env={zu:Form,P:x=>x,u:(_,k)=>k};
        vm.runInNewContext(out.replace(use,'')+'\nglobalThis.panel=new Panel();',env);
        Object.assign(env.panel,{name:'Sky',iconTexturePath:'textures/ui/a',privacyMode:'blacklist',
            changeIcon:v=>updates.push(v),changePrivacyMode:v=>updates.push(v)});
        env.panel.showChangeIconPanel({});env.panel.showChangeAccessModePanel({});
        const lang=l=>fs.files.get(rp+l+'.lang');
        return {rows,defaults,updates,ids:rows.map(r=>r?.rawtext?.[0]?.translate??r?.translate),
            en:lang('en_US'),zh:lang('zh_CN'),e:NS.parseLang(lang('en_US')),z:NS.parseLang(lang('zh_CN'))};
    }
    const first=await convert(),ids=first.ids;
    check('路标下拉共用独立系列',ids.length===labels.length&&new Set(ids).size===labels.length&&
        labels.every((v,i)=>ids[i]?.startsWith('script.imports.word')&&first.e.get(ids[i])===v));
    const marked=(skip,all)=>first.zh.split('\n').flatMap(row=>{
        const k=row.split('=')[0],i=ids.indexOf(k);
        if(k===entity)return [k+'=自定义实体'];
        if(i<0||(!all&&i<icons.length))return [row];
        return skip.includes(i)?[]:[k+'=标签'+i];
    }).join('\n');
    const selected=r=>r.defaults.join(',')==='1,3'&&r.updates.join(',')==='textures/ui/b,whitelist';
    for(const bi of [true,false])for(const [all,skip] of [[false,[]],[false,[5]],[true,[1,2,6]],[true,[4,5,6,7]]]){
        let zh=marked(skip,all),en=first.en,ok=true;
        for(let round=0;round<3;round++){
            const r=await convert(zh,bi?en:null);
            if(!selected(r)||r.z.get(entity)!=='自定义实体'||!labels.every((v,i)=>r.ids[i]===ids[i]&&
                r.e.get(ids[i])===v&&r.z.get(ids[i])===(skip.includes(i)||(!all&&i<icons.length)?v:'标签'+i)))ok=false;
            zh=r.zh;en=r.en;
        }
        check('路标三轮回填 '+(bi?'双语':'仅中文')+' 缺行 '+(skip.join(',')||'无'),ok);
    }
    const swap=s=>s.replace(ids[4]+'=','temporary=').replace(ids[5]+'=',ids[4]+'=').replace('temporary=',ids[5]+'=');
    const moved=await convert(swap(marked([],true)),swap(first.en));
    check('路标换号跟随原文',moved.ids[4]===ids[5]&&moved.ids[5]===ids[4]&&moved.z.get(ids[5])==='标签4'&&moved.z.get(ids[4])==='标签5');
    const damaged=lang=>lang.split('\n').filter(line=>!line.startsWith(ids[4]+'=')).join('\n');
    const repaired=await convert(damaged(marked([],false)),
        damaged(first.en).replace(ids[1]+'=Amber Peak',ids[1]+'=Public'));
    check('路标旧版英文把图标当成模式时只修正原文',
        repaired.e.get(repaired.ids[1])==='Amber Peak'&&repaired.z.get(repaired.ids[1])==='Amber Peak'&&
        repaired.e.get(repaired.ids[4])==='Public'&&repaired.z.get(repaired.ids[4])==='Public'&&
        repaired.z.get(ids[5])==='标签5');
    const conflict=await convert(marked([],false).replace('自定义实体','Public'));
    check('实体自定义译文与模式同名时保持独立',
        conflict.z.get(entity)==='Public'&&conflict.ids[4]===ids[4]&&conflict.z.get(ids[4])==='标签4');
    const offline=await convert(marked([],false),null,script,false);
    check('路标关闭注入保留原始选项及旧译',selected(offline)&&offline.rows.join('|')===labels.join('|')&&
        modes.every((_,j)=>offline.z.get(ids[4+j])==='标签'+(4+j)));
    for(const injectRuntime of [true,false]){
        const fr='## ==== addon-i18n ====\n'+ids[1]+'=Sommet ambré\n';
        const frGap=await convert(marked([5],false),null,script,injectRuntime,fr);
        check('路标旧译含另一目标语言且有缺行 '+injectRuntime,
            labels.every((v,i)=>frGap.e.get(ids[i])===v&&frGap.z.get(ids[i])===(i<4||i===5?v:'标签'+i))&&
            (!injectRuntime||frGap.ids.join('|')===ids.join('|')));
    }
    const shared=script
        .replace('let a=P(t),i=Object.entries','rn.identifierPrettier("garden:amber_peak"); let a=P(t),i=Object.entries')
        .replace('return t.split("_")','return t.split(":").pop().split("_")');
    const alias=await convert(marked([],false),null,shared);
    check('路标选项保持独立于运行时同名实体',alias.ids[1]===ids[1]&&alias.z.get(alias.ids[1])==='Amber Peak');
    const neighbor=script.replace('const $=ct;','ct.SIDE_TEXTURES={"Frost Gate":"textures/ui/d"};\nconst $=ct;')
        .replace(' showChangeIconPanel(t){',' side(){const list=Object.entries($.SIDE_TEXTURES); return new zu().dropdown("Pick a banner.",list.map(([s])=>s),{defaultValueIndex:0});}\n showChangeIconPanel(t){');
    const nextFirst=await convert(null,null,neighbor),nextIds=nextFirst.ids;
    const nextMarked=nextFirst.zh.split('\n').flatMap(row=>{
        const k=row.split('=')[0],i=nextIds.indexOf(k);
        return i<0?[row]:[1,5].includes(i)?[]:[k+'=窗口'+i];
    }).join('\n');
    const nextAgain=await convert(nextMarked,null,neighbor);
    check('同脚本前一组选项不抢缺行位置',nextIds[0]!==ids[0]&&labels.every((v,i)=>
        nextAgain.ids[i]===nextIds[i]&&nextAgain.e.get(nextIds[i])===v&&
        nextAgain.z.get(nextIds[i])===([1,5].includes(i)?v:'窗口'+i)));
    const neighborKey=[...nextFirst.e].find(([key,value])=>key.startsWith('script.imports.')&&value==='Frost Gate')?.[0];
    const translatedNeighbor=nextMarked.replace(neighborKey+'=Frost Gate',neighborKey+'=守望之门');
    const anchoredNeighbor=await convert(translatedNeighbor,null,neighbor);
    check('同一原脚本的相邻下拉选项已翻译时不挪用其他选项',anchoredNeighbor.z.get(neighborKey)==='守望之门'&&labels.every((v,i)=>
        anchoredNeighbor.ids[i]===nextIds[i]&&anchoredNeighbor.e.get(nextIds[i])===v&&
        anchoredNeighbor.z.get(nextIds[i])===([1,5].includes(i)?v:'窗口'+i)));
    const changedCaption=await convert(translatedNeighbor,null,neighbor.replace('Pick a banner.','Choose a flag.'));
    check('相邻下拉来源无锚点时保留旧译而不将旧译挪用',changedCaption.z.get(neighborKey)==='守望之门'&&
        nextIds.every((id,i)=>[1,5].includes(i)||changedCaption.z.get(id)==='窗口'+i)&&
        changedCaption.ids.every((id,i)=>changedCaption.e.get(id)===labels[i]&&
            !nextIds.some((old,j)=>old===id&&![1,5].includes(j))));
    const unrelated=await convert(marked([],false),first.en,script.replaceAll('ICON_TEXTURES','DECORATIONS'));
    check('普通选项表仍可复用实体名称',unrelated.ids[1]===entity);
};
