const vm=require('node:vm');

module.exports=async function bookRows(NS,MemFS,check) {
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Notebook',description:'Archive',version:[1,0,0],
        uuid:(type==='data'?'0178':'0179')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/core/masteryUi.js'}]:[{type}]});
    const ui='import { ActionFormData } from "@minecraft/server-ui";';
    const guide=[
        ui,
        'import { formatMasteryBody } from "./masteryUiLayout.js";',
        'import { buildPowerGuide } from "./masteryGuide.js";',
        'function bodyText(player,entry){return formatMasteryBody({player,entry})}',
        'export function openMasteryBook(player,entry){return new ActionFormData().title("Archive book").body(bodyText(player,entry))}',
        'export function openMasteryGuide(player,track){',
        ' const pages=buildPowerGuide(player,track), page=pages[0];',
        ' return new ActionFormData().title("Archive guide").body(`${track.name} / ${page.title}\\n\\n${page.body}`);',
        '}',
        'function other(entry){return new ActionFormData().title("Archive book").body(entry)}'
    ].join('\n');
    const monitor=[
        ui,
        'const TYPES={a:"Leaves",b:"Flowers"};',
        'function manage(p){',
        ' const requirements=Object.entries(TYPES).map(([k,v])=>{',
        '  const bar="§a"+"|".repeat(3)+"§8"+"|".repeat(7);',
        '  return v+": "+p.n+" seconds\\n"+bar+" §7"+(p.n+"% collected");',
        ' }).join("\\n\\n");',
        ' return new ActionFormData().title("Scores").body("Garden log\\n\\n"+requirements+"\\n\\nEnd of log");',
        '}'
    ].join('\n');
    const ledger='BP/scripts/core/masteryUi.js',score='BP/scripts/powers/adaptive.js';
    class Form {title(s){this.name=s;return this} body(s){this.message=s;return this}}
    async function convert({file=ledger,src=guide,options={},zh}={}) {
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,src],['RP/texts/en_US.lang','test.ready=Ready']]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...options});
        const js=fs.files.get(file);
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        let calls=0;
        const env={ActionFormData:Form,formatMasteryBody:({entry})=>{calls++;return entry},
            buildPowerGuide:(p,t)=>[{title:'Notes',body:t.details}]};
        vm.runInNewContext(js.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        const rt=env[Object.keys(env).find(k=>k.startsWith('__ADDON_I18N_'))];
        return {js,env,rt,zh:fs.files.get('RP/texts/zh_CN.lang'),count:()=>calls,lang:NS.parseLang(fs.files.get('RP/texts/en_US.lang'))};
    }
    const plain=(msg,lang)=>{
        if(typeof msg==='string')return msg;
        if(msg.rawtext)return msg.rawtext.map(x=>plain(x,lang)).join('');
        if(msg.text!=null)return msg.text;
        const args=msg.with?.rawtext||[];
        return (lang.get(msg.translate)||msg.translate).replace(/\\n/g,'\n').replace(/%(\d+)\$s/g,(_,n)=>plain(args[+n-1],lang));
    };
    const book=await convert(),{env,rt,lang}=book;
    // Synthetic dictionary mirrors a load from other modules. A whole-block
    // match must not swallow an independent row, even if the joined text exists.
    const present='§6Gift: §eSilver petals§r',stat='Range: 40%',note='§7About: flower beds.§r',more='§7North field only.§r';
    const lines=['§bJournal§r','','',present,'',''],body=lines.join('\n');
    const details=[stat,note,more].join('\n');
    if(rt){
        rt.reg([[body,'demo.joined'],[details,'demo.joined'],[present,'demo.gift'],[note,'demo.note'],[stat,'demo.range'],[more,'demo.more']],[]);
        for(const [key,s] of [['gift',present],['note',note],['more',more],['range',stat]])lang.set('demo.'+key,s);
    }
    const actual=env.openMasteryBook({},body).message,read=JSON.stringify(actual);
    check('#179 奖励行独立查键并保留空行',read.includes('demo.gift')&&!read.includes('demo.joined')&&plain(actual,lang)===body);
    check('#179 正文只构造一次',book.count()===1);
    const total=env.openMasteryBook({},'§70 / 60 challenges§r\n\n§f§l28  Daffodil challenge§r').message;
    check('#179 挑战进度和数字标题的首尾颜色不进参数',
        total.rawtext?.[0]?.text==='§7'&&total.rawtext?.at(-1)?.text==='§r'&&
        total.rawtext.filter(x=>x.text==='§r').length===2&&total.rawtext.some(x=>x.text==='§f§l'));
    const page=env.openMasteryGuide({},{name:'Clover',details}).message;
    check('#178 单独的属性、适用范围、说明均保留行序',JSON.stringify(page).includes('demo.note')&&
        plain(page,lang).endsWith('\n\n'+details));
    check('#179 同文件无关表单仍能命中整段',JSON.stringify(env.other(body).message).includes('demo.joined'));
    const prose='One long\nsoft wrap';
    rt?.reg([[prose,'demo.story']],[]);
    check('#178 非属性页保留已登记整段',JSON.stringify(env.openMasteryGuide({},{name:'Clover',details:prose})).includes('demo.story'));
    const progress=await convert({file:score,src:monitor});
    const msg=progress.env.manage({n:25}).message,content=plain(msg,progress.lang);
    const bars=content.split('\n').filter(s=>s.includes('|||'));
    check('#178 两行进度条留在各自说明下方',bars.length===2&&bars.every(s=>s==='§a|||§8||||||| §725% collected')&&
        content.split('\n').length===9);
    check('#178 百分比槽不包含进度条',JSON.stringify(msg).includes('"text":"25%"')&&
        !JSON.stringify(msg).includes('||||||| §725%'));
    // Older releases added the progress pattern after the three other fields.
    const list=monitor+'\n'+[
        'function summary(x,y){return x+" seconds after "+y+" minutes"}',
        'function amount(x,y,z){return x+" flowers for "+y+" stems and "+z+" petals"}',
        'function dismiss(x){return "§7Discarded "+x+". Your tools are safe."}'
    ].join('\n');
    const full=await convert({file:score,src:list});
    const base='script.adaptive.fmt',last=base+'_5',entries=[
        '%1$s：%2$s 秒\\n%3$s §7%4$s','%1$s：%2$s 秒','%2$s 分钟后 %1$s 秒',
        '%1$s 朵花配 %2$s 根茎和 %3$s 片花瓣','§7舍弃了 %1$s。工具已保留。','已采集 %1$s'
    ];
    const previous=entries.map((v,i)=>base+(i?'_'+i:'')+'='+v).join('\n');
    const again=rows=>convert({file:score,src:list,zh:'## ==== addon-i18n ====\n'+rows+'\n'});
    const recovered=await again(previous),repeat=await convert({file:score,src:list,zh:recovered.zh});
    check('#178 旧版末尾的百分比译文在仅中文连续回填时沿用',
        full.lang.get(base+'_2')==='%1$s collected'&&[recovered,repeat].every(r=>
        r.lang.get(last)==='%1$s collected'&&NS.parseLang(r.zh).get(last)===entries[5]&&
        plain(r.env.manage({n:25}).message,NS.parseLang(r.zh)).includes('已采集 25%')));
    const missing=await again(previous.slice(0,previous.lastIndexOf('\n')));
    check('#178 原百分比行缺失时不占用其他格式行',
        !plain(missing.env.manage({n:25}).message,NS.parseLang(missing.zh)).includes('舍弃')&&
        NS.parseLang(missing.zh).get(base+'_4')===entries[4]);
    const off=await convert({options:{injectRuntime:false}});
    check('#178 #179 关闭注入不生成辅助函数',!off.js.includes('_rows(')&&off.env.openMasteryBook({},body).message===body);
    const moved=await convert({file:'BP/scripts/other/masteryUi.js'});
    const local=await convert({src:guide.replace('@minecraft/server-ui','./myUi.js')});
    check('#178 #179 同名模块及自定义类不适用',!moved.js.includes('_rows(')&&!local.js.includes('_rows('));
};
