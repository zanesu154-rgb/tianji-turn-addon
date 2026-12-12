const vm = require('node:vm');

module.exports = async function itemLabelFields(NS, MemFS, check) {
    const id = '45670001-1111-2222-3333-444444444444';
    const manifest = JSON.stringify({format_version:2,header:{name:'Harvest',description:'Sample pack',
        uuid:id,version:[1,0,0]},modules:[{type:'script'}]});
    const helper = [
        'import { ItemStack } from "@minecraft/server";',
        'export default class Box { static itemGive(player,data){',
        ' const parts=data.split("|");',
        ' const stack=new ItemStack(parts[0],1);stack.nameTag=parts[1];',
        ' stack.setLore([player.code]);return stack;',
        '}}',
    ].join('\n');
    const caller = [
        'import box from "./box.js";',
        'function give(player){switch(player.typeId){',
        ' case "mod:north":box.itemGive(player,"mod:fruit|Green Apple");break;',
        ' case "mod:south":box.itemGive(player,"mod:fruit|Gold Apple");break;',
        ' case "mod:plain":box.itemGive(player,"mod:apple");break;',
        '}}',
    ].join('\n');
    const k='script.harvest.str';
    const convert = async (src=helper,opts={},calls=caller)=>{
        const fs = new MemFS([['manifest.json',manifest],['scripts/box.js',src],['scripts/harvest.js',calls]]);
        const result=await NS.runPipeline(fs,{baseName:'fruit',...opts});
        const api=result.manualSession;
        const labels=(api?.ctx.untranslatable||[]).filter(x=>x.nameSite);
        const run=async()=>{
            const read=async name=>{
                const js=await fs.readText(fs.list().find(f=>f.endsWith('scripts/'+name+'.js')));
                acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
                return js.replace(/^import .+$/gm,'').replace('export default ','');
            };
            const init='let out=[];class ItemStack{constructor(id,n){this.id=id;this.n=n}setLore(a){out.push([this.id,this.nameTag,a[0],this.n])}}';
            const body=init+'\n{'+await read('box')+'\nglobalThis.box=Box}\n{'+await read('harvest')+
                '\nfor(let key of ["north","south","plain"])give({typeId:"mod:"+key,code:"009"})}\nJSON.stringify(out)';
            return JSON.parse(vm.runInNewContext(body,{}, {timeout:2000}));
        };
        return {fs,api,run,labels,entries:result.ctx.entries};
    };
    const initial=await convert();
    check('#203 物品 ID 与分隔符留在脚本，翻译表和人工表只输出两个名称',
        initial.labels.map(u=>u.text).join(',')==='Green Apple,Gold Apple' &&
        initial.entries.get(k)?.value==='Green Apple' && initial.entries.get(k+'_1')?.value==='Gold Apple');
    if (initial.labels.length!==2) return;
    const {run,fs,api,labels}=await convert(helper,{bakeZh:true,bakeLang:{[k]:'mod:fruit|青苹果',[k+'_1']:'金苹果'}});
    const expected=(a,b)=>JSON.stringify([['mod:fruit',a,'009',1],['mod:fruit',b,'009',1],['mod:apple',null,'009',1]]);
    check('#203 固定中文同时接受同物品的旧整行和新名称，保留原 ID、数量与独立编号',
        JSON.stringify(await run())===expected('青苹果','金苹果'));
    api.setValue(labels[0].ref,'Gold Apple');
    api.setValue(labels[1].ref,'bad|suffix');
    const saved=await api.applyTo(fs);
    check('#203 手改优先于固定中文，拒绝额外分隔符，不对同名译文二次查表',
        saved.missed===1 && JSON.stringify(await run())===expected('Gold Apple','金苹果'));
    for (const u of labels) api.setValue(u.ref,u.text);
    const reset=await api.applyTo(fs);
    check('#203 撤销人工选项恢复固定中文，错误前缀与缺译分别回退',
        reset.missed===0 && JSON.stringify(await run())===expected('青苹果','金苹果') &&
        JSON.stringify(await (await convert(helper,{bakeZh:true,bakeLang:{[k]:'mod:other|错误'}})).run())===expected('Green Apple','Gold Apple'));
    const stored=await convert(helper.replace('return stack;', 'save(parts[1]);return stack;'));
    const shadow=await convert(helper,{},caller.replace('give(player)','give(player,box)'));
    const wrong=await convert(helper.replace('parts[0]','parts[1]'));
    const guard=await convert(helper,{},caller+'\nfunction lookup(e){return e.nameTag==="Green Apple"}');
    check('#203 排除另有存档用途的参数、被遮蔽的导入、错位拆分与比较身份',
        !stored.labels.length && !shadow.labels.length && !wrong.labels.length &&
        guard.labels.length===1 && guard.labels[0].text==='Gold Apple');
};
