const vm = require('node:vm');

module.exports = async function enchantmentHistory(NS, MemFS, check) {
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Workshop',description:'A workshop',version:[1,0,0],
        uuid:(type==='data'?'2a10':'2a11')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}]:[{type}]});
    const file='BP/scripts/demo.js';
    const source=[
        'const SOUL_MAPPING={cloud_bird:"cloud"};',
        'function handleEnchantmentTableInteraction(player,item) {',
        ' if(!item.hasTag("ssmc_sc:sword_enchant_book"))return;',
        ' player.sendMessage("Please add a book first.");',
        ' player.sendMessage("Saved successfully.");',
        ' player.sendMessage("The original book was returned and all the changes were discarded.");',
        ' player.sendMessage("Please insert your book.");',
        ' player.sendMessage("You have this effect already.");',
        ' player.sendMessage("You have 3 effects.");',
        ' player.sendMessage("Done applying.");',
        '}',
        'function collect(player,mobs) {',
        ' for(const mob of mobs) {',
        '  const baseName=mob.typeId.replace("ntap:","");',
        '  const isRare=baseName.endsWith("_rare");',
        '  const cleanName=isRare?baseName.replace("_rare",""):baseName;',
        '  if(mob.ready) {',
        '   const soulType=isRare?"rare":"common";',
        '   const soulId=`ssmc_sc:${SOUL_MAPPING[cleanName]}_soul_${soulType}`;',
        '   if(player) player.sendMessage(`Caught ${cleanName} with quality ${soulType}`);',
        '  }',
        ' }',
        '}',
        'function after(player,n){player.sendMessage(`Please wait ${n} seconds.`);}'
    ].join('\n');
    async function convert(zh,en,code=source) {
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,code],['RP/texts/en_US.lang',en||'entity.ssmc_sc:cloud_bird.name=Cloud bird']]);
        if(zh)fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN']});
        const env={},script=fs.files.get(file),log=[];
        acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'});
        vm.runInNewContext(script,env);
        const player={sendMessage(msg){log.push(msg.rawtext.find(x=>x.translate).translate)}};
        env.handleEnchantmentTableInteraction(player,{hasTag:()=>true});
        env.collect(player,[{typeId:'ntap:cloud_bird',ready:true}]);
        env.after(player,17);
        const lang=l=>fs.files.get('RP/texts/'+l+'.lang');
        return {log,zh:lang('zh_CN'),en:lang('en_US'),values:NS.parseLang(lang('zh_CN')),originals:NS.parseLang(lang('en_US'))};
    }
    const first=await convert(),ids=first.log;
    const labels=ids.map((k,i)=>'翻译【'+i+'】'+(i===7?'%2$s的%1$s':i===8?'%1$s':''));
    function translated(skip,same=false) {
        return first.zh.split('\n').flatMap(row=>{
            const k=row.split('=')[0],i=ids.indexOf(k);
            if(i<0)return [row];
            return skip.includes(i)?[]:[k+'='+(same&&i<7?'同一译文':labels[i])];
        }).join('\n');
    }
    const valid=(v,skip,same=false)=>ids.length===9&&ids.every((k,i)=>
        k===v.log[i]&&v.originals.get(k)===first.originals.get(k)&&
        v.values.get(k)===(skip.includes(i)?first.originals.get(k):same&&i<7?'同一译文':labels[i]));
    for (const gap of [[],...ids.map((_,i)=>[i]),[0,3,4],[1,4,5,7]]) {
        let zh=translated(gap),ok=true;
        for (let i=0;i<3;i++) {
            const r=await convert(zh);
            if(!valid(r,gap))ok=false;
            zh=r.zh;
        }
        check('#347 仅中文连续三轮保留各条消息与参数，缺行 '+(gap.join(',')||'无'),ok);
    }
    const same=await convert(translated([1,4],true));
    check('#347 译文相同仍分别保留各消息身份',valid(same,[1,4],true));
    const both=await convert(translated([3,5]),first.en);
    check('#347 双语缺行沿用原文身份',valid(both,[3,5]));
    const swap=s=>s.replace(ids[2]+'=','swap.test=').replace(ids[4]+'=',ids[2]+'=').replace('swap.test=',ids[4]+'=');
    const shifted=await convert(swap(translated([])),swap(first.en));
    check('#347 双语明确调换原文时不以序号覆盖',shifted.log[2]===ids[4]&&shifted.log[4]===ids[2]&&
        shifted.log.every((k,i)=>shifted.values.get(k)===labels[i]));
};
