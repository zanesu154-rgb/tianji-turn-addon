const vm = require('node:vm');

module.exports = async function harvestFields(NS, MemFS, check) {
    const file='BP/scripts/main.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Test pack',description:'Tests',version:[1,0,0],
        uuid:(type==='data'?'1301':'1302')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/main.js'}]:[{type}]});
    const code=[
        'var SOUL_MAPPING = {cloud_bird:"sky", stray:"wind", lost:"rain"};',
        'handleMobDeathSnail("entities/ssmc_sc_breeze","ssmc_sc:wind_soul_common");',
        'handleMobDeathSnail("entities/ssmc_sc_breeze","ssmc_sc:wind_soul_rare");',
        'function collect(player,mobs) {',
        ' for (const mob of mobs) {',
        '  const baseName=mob.typeId.replace("ntap:","");',
        '  const isRare=baseName.endsWith("_rare");',
        '  const cleanName=isRare?baseName.replace("_rare",""):baseName;',
        '  if (mob.ready) {',
        '   const soulType=isRare?"rare":"common";',
        '   const soulId=`ssmc_sc:${SOUL_MAPPING[cleanName]}_soul_${soulType}`;',
        '   drop(soulId);',
        '   if(player) player.sendMessage(`§aCollected §6${cleanName}§a (${soulType})`);',
        '  }',
        ' }',
        '}',
        'function other(player,cleanName,soulType){player.sendMessage(`Other ${cleanName} (${soulType})`);}'
    ].join('\n');
    const direct='entity.ssmc_sc:cloud_bird.name',alias='entity.ssmc_sc:breeze.name';
    const rare='script.main.soul_type.rare',common='script.main.soul_type.common';
    const en=[direct+'=Cloud bird',alias+'=Breeze','entity.ssmc_sc:sky.name=Sky',
        'entity.ssmc_sc:cloud_bird_rare.name=Golden bird','item.test:color.name=rare'].join('\n');
    async function run(src=code,zh=null,injectRuntime=true) {
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,src],['RP/texts/en_US.lang',en]]);
        if (zh) fs.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],processScripts:true,injectRuntime});
        const script=fs.files.get(file), lang=NS.parseLang(fs.files.get('RP/texts/zh_CN.lang'));
        acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'});
        const items=[],messages=[],player={sendMessage:m=>messages.push(m)};
        const env={drop:id=>items.push(id),handleMobDeathSnail(){}};
        vm.runInNewContext(script,env);
        const draw=x=>typeof x==='string'?x:x.rawtext?x.rawtext.map(draw).join(''):x.translate?
            lang.get(x.translate)?.replace(/%(\d+)\$s/g,(_,n)=>draw(x.with.rawtext[n-1])):x.text;
        function get(id,ready=true,p=player) {
            messages.length=0;
            items.length=0;
            env.collect(p,[{typeId:'ntap:'+id,ready}]);
            return {id:items[0],text:messages.map(draw).join(''),raw:JSON.stringify(messages)};
        }
        return {get,lang,script,other(){
            messages.length=0;
            env.other(player,'cloud_bird','common');
            return draw(messages[0]);
        }};
    }
    const a=await run(),first=a.get('cloud_bird_rare'), second=a.get('stray');
    check('#191 用实体身份而非掉落 ID 或稀有变体，保留独立品质',
        first.id==='ssmc_sc:sky_soul_rare'&&first.text==='§aCollected §6Cloud bird§a (rare)'&&
        first.raw.includes(direct)&&first.raw.includes(rare));
    check('#191 普通和稀有注册指向同一实体，允许改名',second.id==='ssmc_sc:wind_soul_common'&&
        second.text==='§aCollected §6Breeze§a (common)'&&second.raw.includes(alias)&&second.raw.includes(common));
    check('#191 未知值与没有资源名的行保留原值', ['outsider','lost','constructor','toString'].every(k=>
        a.get(k).text==='§aCollected §6'+k+'§a (common)'));
    check('#191 没有玩家与未满足条件时不额外发消息',a.get('stray',true,null).text===''&&
        a.get('stray',true,null).id==='ssmc_sc:wind_soul_common'&&!a.get('stray',false).id);
    check('#191 其它消息不按同名变量绑定',a.other()==='Other cloud_bird (common)');
    check('#191 仅增加两种品质字段，不收集内部标签或复用同名物品',
        a.lang.get(rare)==='rare'&&a.lang.get(common)==='common'&&
        ![...a.lang.values()].some(v=>['stray','cloud_bird','_rare','lost','wind'].includes(v)));
    const template=[...a.lang].find(([,v])=>v.includes('Collected'))?.[0];
    const rows=[direct+'=云鸟',alias+'=微风',template+'=收集【%2$s】§6%1$s§a',rare+'=稀有',common+'=普通'];
    const b=await run(code,rows.join('\n'));
    check('#191 旧消息调整占位顺序仍按实体和品质解析',b.get('cloud_bird_rare').text==='§a收集【稀有】§6云鸟§a'&&
        b.get('stray').text==='§a收集【普通】§6微风§a');
    const c=await run(code,rows.filter(v=>!v.startsWith(rare+'=')).join('\n'));
    check('#191 缺一种品质只回退该字段',c.get('cloud_bird_rare').text==='§a收集【rare】§6云鸟§a'&&
        c.get('stray').text==='§a收集【普通】§6微风§a');
    for (const [reason,src] of [
        ['冲突',code.replace('breeze','cloud_bird')],
        ['只注册一类',code.replace('wind_soul_rare','rain_soul_rare')],
        ['多个名字共享掉落',code.replace('lost:"rain"','lost:"wind"')]
    ]) {
        const changed=await run(src);
        check('#191 别名证据'+reason+'时不猜测',changed.get('stray').text==='§aCollected §6stray§a (common)'&&
            changed.get('cloud_bird').raw.includes(direct));
    }
    for (const [reason,src] of [
        ['命名空间不同',code.replace('ssmc_sc:${','other:${')],
        ['来源不明',code.replace('baseName.endsWith("_rare")','mob.rare')],
        ['枚举相反',code.replace('?"rare":"common"','?"common":"rare"')],
        ['字典另有写入',code+'\nSOUL_MAPPING.stray="sky";']
    ]) {
        const changed=await run(src);
        check('#191 '+reason+'时不启用品质映射',!changed.lang.has(rare)&&!changed.get('stray').raw.includes(alias));
    }
    const off=await run(code,null,false);
    check('#191 不注入运行时时不增加专用依赖',!off.lang.has(rare)&&!off.script.includes('__i18n.T('));
};
