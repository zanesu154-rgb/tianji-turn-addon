const vm = require('node:vm');

module.exports = async function enchantLocale(NS, MemFS, check) {
    const root='BP/scripts/', lang='RP/texts/';
    const index='langs/index.js', en='langs/locales/en_US.js', vi='langs/locales/vi_VN.js';
    const cat='data/enchant_catalog.js', menu='ui/enchant_menu.js';
    const labels={ 'ui.stats':'§bXP {xp}\n\nGems {lapis}\n\n{list}', 'menu.slider':'{name} / {max}',
        'confirm.item':'Item: {item}', 'confirm.xp':'Spend {cost}, have {have}', 'confirm.yes':'Continue',
        'result.applied':'Applied {list}', 'result.cost':'Cost {xp} and {lapis}', 'result.none':'Nothing changed' };
    const other={...labels,'confirm.item':'Đồ {item}','confirm.xp':'Cần {cost} từ {have}'};
    const names={air:'Air shield',fire:'Fire shield',glow:'Morning light',cold:'Cold hands',sea:'Deep water'};
    const manifest=(type,n)=>JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Sample',description:type,uuid:'44000000-0000-4000-8000-00000000000'+n}});
    const files=[
        ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
        [en,'export const STR='+JSON.stringify(labels)+';'],[vi,'export const STR='+JSON.stringify(other)+';'],
        [index,[
            'import {STR as EN} from "./locales/en_US.js";',
            'import {STR as VI} from "./locales/vi_VN.js";',
            'function dictionary(player){const locale=player?.clientSystemInfo?.locale;',
            'return String(locale??"").toLowerCase().startsWith("vi")?VI:EN;}',
            'export function t(player,key,values){',
            ' const template=dictionary(player)[key]??EN[key]??key;',
            ' if(!values)return template;',
            ' return template.replace(/\\{(\\w+)\\}/g,(all,k)=>values[k]===undefined?all:String(values[k]));',
            '}'
        ].join('\n')],
        [cat,'const DISPLAY_NAMES='+JSON.stringify(names)+';\nexport {DISPLAY_NAMES};'],
        [menu,[
            'import {DISPLAY_NAMES} from "../data/enchant_catalog.js";',
            'import {t} from "../langs/index.js";',
            'function buildDesired(enchants,values,baseline){',
            ' return enchants.map((id,i)=>({id,level:values[i],name:DISPLAY_NAMES[id]??id}));',
            '}',
            'function showConfirm(player,enchants,values,baseline){',
            ' const desired=buildDesired(enchants,values,baseline);',
            ' const lines=[t(player,"confirm.item",{item:player.input}),t(player,"confirm.xp",{cost:values[0],have:0})];',
            ' player.sendMessage(lines.join("\\n"));return desired;',
            '}',
            'function openEnchantMenu(player,id){',
            ' const name=DISPLAY_NAMES[id]??id;',
            ' player.sendMessage(t(player,"menu.slider",{name,max:4}));',
            ' return t(player,"ui.stats",{list:name,xp:0,lapis:2});',
            '}',
            'function unrelated(id){return DISPLAY_NAMES[id];}',
            'function showNotice(receiver,lines){receiver.sendMessage(lines.join("\\n"));}',
            'export {openEnchantMenu,showConfirm,unrelated,showNotice};'
        ].join('\n')]
    ];
    const run=async (history=[],opt={},rows=files)=>{
        const fs=new MemFS([...rows.map(([p,v])=>[p.endsWith('.js')?root+p:p,v]),...history]);
        const out=await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,...opt});
        const text=async p=>fs.readText(root+p), map=async l=>NS.parseLang(await fs.readText(lang+l+'.lang'));
        const context=vm.createContext({});
        for(const [p,alias] of [[en,'EN'],[vi,'VI'],[cat,null],[index,null],[menu,null]]){
            const s=await text(p);
            acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
            const js=s.replace(/^import .*$/gm,'').replace(/export\s*\{[^}]*\};?/g,'').replace(/export /g,'');
            const exports=alias?'STR':p===cat?'DISPLAY_NAMES':p===index?'t':'openEnchantMenu,showConfirm,unrelated,showNotice';
            const obj=vm.runInContext('(()=>{'+js+'\nreturn {'+exports+'}})()',context,{timeout:2000});
            if(alias)context[alias]=obj.STR;else Object.assign(context,obj);
        }
        return {api:context,text,english:await map('en_US'),zh:await map('zh_CN'),fs,ctx:out.ctx};
    };
    const first=await run(), dict='script.locales.';
    const key=value=>[...first.english].find(([,s])=>s===value)?.[0];
    const words=new Map([
        [key(names.air),'气盾'],[key(names.fire),'火盾'],[key(names.glow),'晨光'],[key(names.cold),'冰手'],[key(names.sea),'深海'],
        [dict+'ui.stats','经验 {xp}\\n青金石 {lapis}\\n{list}'],[dict+'menu.slider','上限 {max}，{name}'],
        [dict+'confirm.xp','现有 {have}，消耗 {cost}'],[dict+'confirm.item','物品 {item}'],
        [dict+'confirm.yes','继续'],[dict+'result.cost','花费 {lapis} 和 {xp}']
    ]);
    const zh=lang+'zh_CN.lang',source=lang+'en_US.lang';
    const patch=(entries,skip=[])=>entries.split(/\r?\n/).map(line=>{
        const id=line.split('=')[0];
        return skip.includes(id)?'':words.has(id)?id+'='+words.get(id):line;
    }).join('\n');
    const old=await first.fs.readText(source),edited=patch(await first.fs.readText(zh));
    const bi=[[source,old],[zh,edited]], localized=await run(bi);
    const make=locale=>({clientSystemInfo:{locale},input:'Air shield',sent:[],sendMessage(m){this.sent.push(m);}});
    const v={cost:4,have:0};
    const {api}=localized,pl=make('zh_CN');
    check('#434 复用命名模板与附魔名的原键',words.size===11&&!words.has(undefined)&&[...words].every(([k,s])=>localized.zh.get(k)===s));
    check('#434 先选中文再插入命名参数，允许换序和零值',api.t(pl,'confirm.xp',v)==='现有 0，消耗 4');
    check('#434 空参数、缺失变量、未知键沿用原逻辑',api.t(pl,'confirm.xp')==='现有 {have}，消耗 {cost}'&&
        api.t(pl,'confirm.xp',{cost:0})==='现有 {have}，消耗 0'&&api.t(pl,'no.key',v)==='no.key');
    check('#434 多行、附魔名和级别一起显示',api.openEnchantMenu(pl,'air')==='经验 0\n青金石 2\n气盾'&&pl.sent[0]==='上限 4，气盾');
    const got=api.showConfirm(pl,['fire','glow','unknown'],[2,1,3],{});
    check('#434 不把物品名改成同名附魔，不改原始输入',
        pl.sent[1]==='物品 Air shield\n现有 0，消耗 2'&&pl.input==='Air shield');
    check('#434 只替换预览中的附魔展示名，保留编号与等级',
        got.map(e=>e.id+e.name+e.level).join('/')==='fire火盾2/glow晨光1/unknownunknown3');
    check('#434 非玩家调用与目录仍返回作者名称',api.unrelated('air')===names.air&&api.DISPLAY_NAMES.air===names.air);
    check('#434 分别保留英文、越南文及缺省语言',
        api.t(make('vi-VN'),'confirm.xp',v)==='Cần 4 từ 0'&&
        ['en_US','en-GB',undefined].every(l=>api.t(make(l),'confirm.xp',v)==='Spend 4, have 0'));
    check('#434 同时打开菜单时，简中和其他语言不串用',api.openEnchantMenu(make('zh-CN'),'air').includes('气盾')&&
        api.openEnchantMenu(make('en_US'),'air').includes('Air shield')&&api.openEnchantMenu(make('vi_VN'),'air').includes('Air shield'));
    let debug;
    try {api.showNotice({sendMessage(s){debug=s;}},['abc','xyz']);}catch{}
    check('#434 同文件的普通行拼接没有玩家参数也可调用',debug==='abc\nxyz');
    const custom=await run([],{bakeZh:true,bakeLang:Object.fromEntries(words)});
    check('#434 上传译文能提供简中词表，越南语仍由作者处理',custom.api.t(pl,'confirm.xp',v)==='现有 0，消耗 4'&&
        custom.api.t(make('vi_VN'),'confirm.xp',v)==='Cần 4 từ 0'&&custom.api.openEnchantMenu(pl,'fire').endsWith('火盾'));
    const invalid=await run([[source,old],[zh,edited.replace('现有 {have}，消耗 {cost}','无效 {cost} {other}')
        .replace('物品 {item}','物品 {item} {item}').replace('=气盾','=   ')]]);
    check('#434 缺少、新增或重复参数及空名称回退，不改变其他翻译',invalid.api.t(pl,'confirm.xp',v)==='Spend 4, have 0'&&
        invalid.api.t(pl,'confirm.item',{item:'foo'})==='Item: foo'&&invalid.api.openEnchantMenu(pl,'air').endsWith('Air shield')&&
        invalid.api.openEnchantMenu(pl,'glow').endsWith('晨光'));
    for (const skip of [[],[key(names.air),key(names.cold),dict+'confirm.item']]){
        let history=patch(await first.fs.readText(zh),skip),ok=true;
        for(let i=0;i<3;i++){
            const now=await run([[zh,history]],{splitNewlines:i===1},i===1?files.slice().reverse():files);
            ok&&=[...words].every(([k,v])=>now.english.get(k)===first.english.get(k)&&now.zh.get(k)===(skip.includes(k)?first.english.get(k):v));
            ok&&=now.api.openEnchantMenu(pl,'sea').endsWith('深海')&&now.api.openEnchantMenu(pl,'air').endsWith(skip.length?'Air shield':'气盾');
            history=await now.fs.readText(zh);
        }
        check('#434 仅中文回填三轮不跨行借译 '+(skip.length?'缺译':'完整'),ok);
    }
    const reserved=await run([[source,old],[zh,edited.replace('=气盾','=book').replace('=火盾','=enchantable')]]);
    const preview=reserved.api.showConfirm(make('zh_CN'),['air','fire','sea'],[1,2,3],{});
    check('#434 附魔名不能冒充原包的两种失败状态',
        preview.map(x=>x.name).join('/')==='Air shield/Fire shield/深海');
    const missing=await run([[zh,patch(await first.fs.readText(zh),[dict+'confirm.item'])]]);
    const back=await run([[zh,await missing.fs.readText(zh)]]);
    const author=NS.parseLang(await back.fs.readText(lang+'vi_VN.lang'));
    check('#434 缺少中文后继续回填，越南语表仍取作者原文',
        author.get(dict+'confirm.item')===other['confirm.item']&&back.zh.get(dict+'confirm.item')===labels['confirm.item']);
    const once=await localized.text(index);
    await NS.runPipeline(localized.fs,{processScripts:true,injectRuntime:true});
    const twice=await localized.text(index);
    await NS.runPipeline(localized.fs,{processScripts:true,injectRuntime:true});
    check('#434 整包重新导入时不会再次提取生成的中文词典',twice===once&&await localized.text(index)===once);
    const fieldsOff=await run(bi,{scriptLangFields:'off'});
    check('#434 关闭内置字段识别后不改语言选择',await fieldsOff.text(index)===new Map(files).get(index));
    const off=await run(bi,{injectRuntime:false});
    check('#434 关闭脚本注入不改词典和表单',await off.text(index)===new Map(files).get(index)&&
        await off.text(menu)===new Map(files).get(menu)&&off.api.t(pl,'confirm.item',{item:'TV'})==='Item: TV');
    const unrelated=await run(bi,{},files.map(([p,v])=>[p,p===menu?v.replace('../data/enchant_catalog.js','../data/other.js'):v]));
    check('#434 同名函数从其他表导入不触发专用改写',unrelated.api.t(pl,'confirm.xp',v)==='Spend 4, have 0');
};