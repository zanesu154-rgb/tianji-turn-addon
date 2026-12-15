const vm = require('node:vm');

module.exports = async function preserveLore(NS, MemFS, check) {
    const file='BP/scripts/demo.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Sky garden',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'21c1':'21c2')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}]:[{type}]});
    const names=['Moon Dust','Morning Light','Rainbow Bloom'];
    const itemA='item.ssmc_sc:moon.name',itemB='item.ssmc_sc:sun.name';
    const source=[
        'const SOUL_MAPPING={cloud_bird:"cloud"};',
        'const rows=["Initial entry","Next entry"];',
        'function checkItem(item,active) {',
        ' const lore=item.getLore()??[];',
        ' const hasLore=(word)=>lore.some(line=>line.includes(word));',
        ' if(hasLore("Moon Dust")&&active)return 11;',
        ' if(hasLore("Morning Light")&&active)return 12;',
        ' if(hasLore("Rainbow Bloom")&&active)return 13;',
        ' return 0;',
        '}',
        'const more=["Final entry"];',
        'function handleEnchantmentTableInteraction(player,n){ player.sendMessage(`Ready in ${n} minutes`); }',
        'function collect(player,item,mobs,time){',
        ' if(!item.hasTag("ssmc_sc:sword_enchant_book"))return;',
        ' const label=`Remaining charges ${time}/3`;',
        ' player.runCommand(`tellraw @s {"rawtext":[{"text":"Please wait ${time} seconds."}]}`);',
        ' for(const mob of mobs){',
        '  const baseName=mob.typeId.replace("ntap:","");',
        '  const isRare=baseName.endsWith("_rare");',
        '  const cleanName=isRare?baseName.replace("_rare",""):baseName;',
        '  if(mob.ready){',
        '   const soulType=isRare?"rare":"common";',
        '   const soulId=`ssmc_sc:${SOUL_MAPPING[cleanName]}_soul_${soulType}`;',
        '   if(player) player.sendMessage(`Observed ${cleanName} with quality ${soulType}`);',
        '  }',
        ' }',
        '}'
    ].join('\n');
    async function convert(zh,en,script=source){
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,script],['RP/texts/en_US.lang',en||[itemA+'=§aMoon Dust',itemB+'=§dMorning Light',
                'entity.ssmc_sc:cloud_bird.name=Cloud bird'].join('\n')]]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN']});
        const js=fs.files.get(file),env={};
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        vm.runInNewContext(js+'\nglobalThis.lookup=__i18n.T;',env);
        const lang=l=>fs.files.get('RP/texts/'+l+'.lang');
        const lookup=v=>env.lookup(v).rawtext?.[0].translate;
        const test=(v,enabled=true)=>env.checkItem({getLore:()=>[v]},enabled);
        return {en:lang('en_US'),zh:lang('zh_CN'),e:NS.parseLang(lang('en_US')),z:NS.parseLang(lang('zh_CN')),lookup,test};
    }
    const initial=await convert(),fields=['Initial entry','Next entry',...names,'Final entry'];
    const ids=fields.map(initial.lookup);
    check('#348 首轮各项独立登记',new Set(ids).size===fields.length&&ids.every(k=>k?.startsWith('script.demo.str')));
    function marked(skip,match=false){
        return initial.zh.split('\n').flatMap(row=>{
            const k=row.split('=')[0],i=ids.indexOf(k);
            if(k===itemA||k===itemB)return [k+'=物品译文'];
            if(i<0)return [row];
            return skip.includes(i)?[]:[k+'='+(match?'同名译文':'脚本译文'+i)];
        }).join('\n');
    }
    function correct(v,skip,match=false){
        return [itemA,itemB].every(k=>v.z.get(k)==='物品译文')&&ids.every((k,i)=>
            v.lookup(fields[i])===k&&v.e.get(k)===fields[i]&&
            v.z.get(k)===(skip.includes(i)?fields[i]:match?'同名译文':'脚本译文'+i));
    }
    for(const lang of ['双语','仅中文'])for(const skip of [[],[2],[3],[4],[2,3],[1,3,5]]){
        let zh=marked(skip),en=initial.en,ok=true;
        for(let j=0;j<3;j++){
            const r=await convert(zh,lang==='双语'?en:null);
            if(!correct(r,skip))ok=false;
            zh=r.zh;en=r.en;
        }
        check('#348 '+lang+'回填三轮不丢记录，缺行 '+(skip.join(',')||'无'),ok);
    }
    for(const missing of [['fmt'],['command'],['fmt','command']]){
        const gap=marked([3]).split('\n').filter(row=>!missing.some(s=>row.startsWith('script.demo.'+s+'='))).join('\n');
        check('#348 相邻模板与脚本同时缺行 '+missing,correct(await convert(gap),[3]));
    }
    const result=await convert(marked([],true),initial.en);
    check('#348 同译保留不同身份',correct(result,[],true));
    check('#348 附魔条件仍读原字符串和开关',names.every((name,i)=>result.test('§6'+name)===i+11&&
        result.test(name,false)===0)&&result.test('同名译文')===0&&result.test('物品译文')===0);
    // Two scripts declare the same type labels. Repacking changes which
    // script registers them first unless the previous owner is recovered.
    async function repack(first,zh){
        const shared='const SerializableKinds={};const labels=["Morning Glow","Gentle Wind"];';
        const scripts=[['BP/scripts/main.js',shared+source],['BP/scripts/con-database.js',shared+'const extra=["Sunny Day"];']];
        const fs=new MemFS([['BP/manifest.json',manifest('data').replace('demo.js','main.js')],
            ['RP/manifest.json',manifest('resources')],...(first?scripts:scripts.reverse()),
            ['RP/texts/en_US.lang','entity.ssmc_sc:cloud_bird.name=Cloud bird']]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN']});
        const lang=l=>fs.files.get('RP/texts/'+l+'.lang');
        return {en:NS.parseLang(lang('en_US')),zh:lang('zh_CN')};
    }
    for(const first of [true,false]){
        const before=await repack(first);
        const labels=[...before.en].filter(([k])=>/^script\..+\.str/.test(k));
        const marked=before.zh.split('\n').map(line=>{
            const k=line.split('=')[0];
            return labels.some(([id])=>id===k)?k+'=独立记录'+k:line;
        }).join('\n');
        const after=await repack(!first,marked),translated=NS.parseLang(after.zh);
        check('#348 重打包后仍按原模块分配共用串 '+first,labels.length===9&&
            labels.every(([k,v])=>after.en.get(k)===v&&translated.get(k)==='独立记录'+k));
        const omit=labels.find(([,v])=>v===(first?'Sunny Day':'Morning Glow'))[0];
        const gap=marked.split('\n').filter(line=>!line.startsWith(omit+'=')).join('\n');
        const restored=await repack(!first,gap),values=NS.parseLang(restored.zh);
        check('#348 共享模块中缺一条记录 '+first,labels.every(([k,v])=>
            restored.en.get(k)===v&&values.get(k)===(k===omit?v:'独立记录'+k)));
    }
    const swap=s=>s.replace(ids[2]+'=','old.a=').replace(ids[3]+'=',ids[2]+'=').replace('old.a=',ids[3]+'=');
    const shifted=await convert(swap(marked([])),swap(initial.en));
    check('#348 原文证实换号时跟随原文',shifted.lookup(names[0])===ids[3]&&shifted.lookup(names[1])===ids[2]&&
        shifted.z.get(ids[3])==='脚本译文2'&&shifted.z.get(ids[2])==='脚本译文3');
    for(const [reason,s] of [
        ['非说明来源',source.replace('item.getLore()','item.history')],
        ['非逐行判断',source.replace('line.includes(word)','word.includes(line)')],
        ['无对应表',source.replace('ssmc_sc:sword_enchant_book','other:book')]
    ]){
        const r=await convert(marked([]),initial.en,s);
        check('#348 '+reason+'时沿用原物品名匹配',r.lookup(names[0])===itemA&&r.lookup(names[1])===itemB);
    }
};
