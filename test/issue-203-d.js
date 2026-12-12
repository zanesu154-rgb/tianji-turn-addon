const vm = require('node:vm');

module.exports = async function collectionLabels(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{name:'Farm',description:'Example pack',
        uuid:'45670003-1111-2222-3333-44444444444'+type.length,version:[1,0,0]},modules:[{type}]});
    const scripts={
        config:'export const BRAINROTS={lime:{id:"lime",name:"Sweet Lime",tier:0,price:20,income:5,blurb:"Pick a lime."}};\n'+
            'export const RARITY=[{name:"Very Rare"}], ORDER=["lime"];',
        ui:'export function openItem(it){const b=BRAINROTS[it[0]];return b.name}',
        econ:'export const MUTS=[{name:""},{name:"Gold Leaf"}];',
        state:[
            'import {BRAINROTS,RARITY} from "./config.js";',
            'import {MUTS} from "./econ.js";',
            'export function tagFor(item,belt){',
            ' const b=BRAINROTS[item[0]],r=RARITY[b.tier],m=MUTS[item[1]];',
            ' const title=r.name+" "+(m.name?m.name+" ":"")+b.name;',
            ' return title+"\\n"+b.income+"/s";',
            '}',
        ].join('\n'),
        belt:'import * as S from "./state.js";\nfunction show(e,item){e.nameTag=S.tagFor(item,true)}',
        carry:'import * as S from "./state.js";\nfunction hold(e,item,p){e.nameTag=S.tagFor(item,false)+"\\n§ePicked by "+p.name+"!"}',
        bases:[
            'import * as S from "./state.js";',
            'function place(d,item,pos){const e=d.spawnEntity("bh:" + item[0],pos);e.nameTag=S.tagFor(item,false)}',
            'const cache=new Map();function ensureLabel(id,found,text){if(cache.get(id)!==text){found.nameTag=text;cache.set(id,text)}}',
            'export function baseSignText(d){',
            ' if(!d)return "§aEmpty Plot\\n§bStart Here";',
            ' const st=!d.online?"§7Offline Now":d.locked?"§cClosed for "+d.sec+"s":"§aOpen Now";',
            ' return d.color+"§l"+d.n+" owns\\n§aHarvest "+d.nums+" / "+d.n1+" of "+d.n2+" plots\\n"+st;',
            '}',
            'export function updateSigns(d,a,b){ensureLabel("plot",a,baseSignText(d));ensureLabel("title",b,"§dGarden Days\\n§7Shop Here")}',
        ].join('\n'),
    };
    const convert=async(opts={},extra='')=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            ['RP/texts/en_US.lang','entity.bh:lime.name=Sweet Lime\n'],
            ...Object.entries(scripts).map(([k,s])=>['BP/scripts/'+k+'.js',s+(k==='bases'?extra:'')])]);
        const res=await NS.runPipeline(fs,opts),api=res.manualSession;
        const fields=api?.ctx.untranslatable.filter(u=>u.nameSite)||[];
        const script=async id=>fs.readText('BP/scripts/'+id+'.js');
        const run=async()=>{
            let code='';
            for (const file of ['config','econ','state','carry','bases','belt']) {
                const js=await script(file);
                acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
                const exp={config:'BRAINROTS,RARITY',econ:'MUTS',state:'tagFor',carry:'hold',bases:'updateSigns',belt:'show'}[file];
                code+='{'+js.replace(/^import .*$/gm,'').replaceAll('export ','')+'\nObject.assign(globalThis,{'+exp+'})}\n';
            }
            code+=[
                'const S={tagFor},a={},b={},e={},f={},item=["lime",1];show(e,item);hold(f,item,{name:"Very Rare"});',
                'updateSigns(null,a,b);const empty=a.nameTag;',
                'updateSigns({color:"§e",n:"Sweet Lime",locked:true,online:true,sec:19,nums:305,n1:3,n2:9},a,b);',
                'JSON.stringify([e.nameTag,f.nameTag,a.nameTag,b.nameTag,empty,BRAINROTS.lime.name,MUTS[1].name])',
            ].join('\n');
            return JSON.parse(vm.runInNewContext(code,{}, {timeout:2000}));
        };
        return {res,fs,api,fields,script,run};
    };
    const first=await convert();
    check('#203 收集展示用名字、速率、携带提示和六个告示牌字段，不暴露空变体',
        first.fields.length===11 && first.fields.every(u=>u.text && !/config|econ/.test(u.file)));
    if(first.fields.length!==11)return;
    const old=await first.run();
    const words={'Sweet Lime':'青柠','Very Rare':'特别稀有','Gold Leaf':'金叶','/s':'/秒'};
    const translations=first.fields.map(u=>words[u.text]||u.text.replace('Picked by','采摘人').replace('Closed for','关闭')
        .replace('owns','的庄园').replace('Garden Days','田园节').replace('Empty Plot','空地'));
    for (const [i,u] of first.fields.entries()) first.api.setValue(u.ref,translations[i]);
    const saved=await first.api.applyTo(first.fs),out=await first.run();
    check('#203 手改实际标签，保留同名玩家、金额、槽数、颜色和底层词表',
        saved.missed===0 && saved.files===3 && out[0]==='特别稀有 金叶 青柠\n5/秒' &&
        out[1]===out[0]+'\n§e采摘人 Very Rare!' &&
        out[2]==='§e§lSweet Lime 的庄园\n§aHarvest 305 / 3 of 9 plots\n§c关闭 19s' &&
        out[3]==='§d田园节\n§7Shop Here' && out[4]==='§a空地\n§bStart Here' && out[5]==='Sweet Lime' && out[6]==='Gold Leaf');
    const carry=first.fields.find(u=>u.nameSite==='collection.carried');
    first.api.setValue(carry.ref,'§e%2$s');
    const invalid=await first.api.applyTo(first.fs);
    check('#203 携带提示缺少已有标签、换行或玩家参数时拒绝写入',
        invalid.missed===1 && (await first.run())[1]===out[1]);
    for (const u of first.fields) first.api.setValue(u.ref,u.text);
    await first.api.applyTo(first.fs);
    check('#203 撤销所有分支后恢复原始标签',JSON.stringify(await first.run())===JSON.stringify(old));
    const bakeLang={'entity.bh:lime.name':words['Sweet Lime']};
    for (const [k,v] of first.res.ctx.entries) if (words[v.value]) bakeLang[k]=words[v.value];
    const fixed=await convert({bakeZh:true,bakeLang}),baked=await fixed.run();
    check('#203 固定写入按字段调用，已翻译名不误伤携带者或领地所有者',
        baked[0]==='特别稀有 金叶 青柠\n5/s' && baked[1].endsWith('Picked by Very Rare!') && baked[2].includes('Sweet Lime owns'));
    const stored=await convert({bakeZh:true,bakeLang},'\nfunction saveSign(d){save(baseSignText(d))}');
    check('#203 另有存档用途的告示牌回退原文并说明',
        !stored.fields.length && (await stored.run())[1]===old[1] && stored.res.ctx.warnings.some(w=>w.includes('独立读取')));
};
