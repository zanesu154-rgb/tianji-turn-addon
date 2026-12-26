// 名称进入背包、装备栏或放置限制提示，不等于在创造物品栏中可见。
module.exports = async function displayedAdventureItems(NS, MemFS, check) {
    const en='RP/texts/en_US.lang', zh='RP/texts/zh_CN.lang';
    const sword='div:boss_battle_sword', helm='div:boss_battle_helmet', barrel='div:fake_barrel_up';
    const token='div:color_blind_block_0_lime', base='div:fake_gold_block', head='div:king_cron_head';
    const hidden='div:color_blind_block_1_white', mask='div:fake_bedrock';
    const ids=[sword,helm,barrel,token,base,hidden,mask];
    const key=id=>([sword,helm].includes(id)?'item.':'tile.')+id+'.name';
    const uuid=n=>'43700000-0000-4000-8000-00000000000'+n;
    const manifest=(type,i)=>JSON.stringify({format_version:2,header:{uuid:uuid(i),name:'Example '+i,description:'Demo'},
        modules:[{type}],dependencies:i===1?[{uuid:uuid(2),version:[1,0,0]}]:[]});
    const names=ids.map((id,i)=>key(id)+'=Example '+i).join('\n');
    const equip='execute as @s[hasitem={item=golden_sword,location=slot.weapon.mainhand}] run replaceitem entity @s slot.weapon.mainhand 0 '+sword;
    const prize='give @a[tag=ClosestPlayer] '+token+' 1 0 {"can_place_on":{"blocks":["minecraft:bedrock"]}}';
    const hands='give @s '+head+' 1 0 {"can_place_on":{"blocks":["'+base+'"]}}';
    const paths=['boss/replace_boss_weapons','hub/give_red_items','adventure/give_king_heads','admin/give_barrels','adventure/load_source_furnaces'];
    const cmds=[equip+'\r\nexecute as @s run replaceitem entity @s slot.armor.head 0 '+helm,
        prize+'\r\nclear @a '+hidden+'\nsetblock 1 2 3 '+hidden+'\n# give @a '+mask,hands,'give @s '+barrel,'# empty'];
    async function run({edits={},options={},history=[],elsewhere=false,otherName=false,noHead=false,peer=false}={}) {
        const files=[['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],[en,names]];
        if (peer) files.push(['Peer/manifest.json',manifest('resources',3)],['Peer/texts/en_US.lang',names]);
        if (elsewhere) files.push(['Other/manifest.json',manifest('data',4)]);
        for (const id of [...ids,...(noHead?[]:[head])]) {
            const type=[sword,helm].includes(id)?'item':'block';
            const description={identifier:id,menu_category:{category:id===head?'items':'none'}};
            const name=otherName?'different.key':key(id);
            const components={'minecraft:display_name':type==='item'?{value:name}:name};
            if (id===sword) components['minecraft:hand_equipped']=true;
            if (id===helm) components['minecraft:wearable']={slot:'slot.armor.head'};
            files.push(['BP/'+type+'s/'+id.slice(4)+'.json',JSON.stringify({['minecraft:'+type]:{description,components}})]);
        }
        const functions=paths.map((p,i)=>[(elsewhere?'Other/':'BP/')+'functions/'+p+'.mcfunction',edits[i]??cmds[i]]);
        const fs=new MemFS([...files,...functions]);
        for (const [k,v] of history) fs.writeText(k,v);
        const {workbook}=await NS.runPipeline(fs,{processScripts:false,targetLangs:['en_US','zh_CN'],...options});
        return {fs,cn:NS.parseLang(fs.files.get(zh)||''),csv:workbook['strings.csv'],functions};
    }
    const has=(r,id)=>r.cn.has(key(id)), take=r=>ids.filter(id=>has(r,id)).join();
    const first=await run({peer:true});
    check('#437 玩家主手和防具栏实际替换的隐藏装备补名',has(first,sword)&&has(first,helm));
    check('#437 发放给玩家的辅助方块和管理员手动领取的桶补名',has(first,token)&&has(first,barrel));
    check('#437 可放置方块的冒险模式提示用到支撑方块名',has(first,base));
    check('#437 布景、清除目标和注释保持隐藏',!has(first,hidden)&&!has(first,mask));
    check('#437 仅已配对资源包补已有英文，顺序不变',[...first.cn.keys()].filter(k=>k.includes('div:')).join()===ids.slice(0,5).map(key).join()&&
        ![...NS.parseLang(first.fs.files.get('Peer/texts/zh_CN.lang')||'').keys()].some(k=>k.includes('div:'))&&
        ids.slice(0,5).every((id,i)=>first.cn.get(key(id))==='Example '+i));
    check('#437 待翻译表包含可见名称，不收布景',ids.slice(0,5).every(id=>first.csv.includes(key(id)))&&!first.csv.includes(key(hidden)));
    check('#437 不修改发放命令和选择器',first.functions.every(([p,s])=>first.fs.files.get(p)===s));
    const off=await run({options:{fillMissing:false}}),all=await run({options:{includeHiddenItems:true}});
    check('#437 尊重关闭补齐和显式包含隐藏物品的选择',take(off)===''&&take(all)===ids.join());
    for(const [label,edits] of [
        ['执行者切换成生物',{0:equip.replace(' run ',' as @e[type=armor_stand] run ')}],
        ['选择器里出现 run 文字',{0:'execute as @e[name=" as @s run "] run replaceitem entity @s slot.weapon.mainhand 0 '+sword}]
    ]) check('#437 '+label+'时不误判玩家持有装备',!has(await run({edits}),sword));
    check('#437 不把损坏的发放参数当成玩家用途',!has(await run({edits:{1:prize.replace('{"can_place_on"','{broken')}}),token));
    const extra=await run({options:{targetLangs:['en_US','fr_FR']},history:[['RP/texts/fr_FR.lang',key(barrel)+'=Tonneau']]});
    const fr=NS.parseLang(extra.fs.files.get('RP/texts/fr_FR.lang')||'');
    check('#437 新目标语言保留作者译稿、补其余空缺',fr.get(key(barrel))==='Tonneau'&&
        fr.get(key(helm))==='Example 1'&&!fr.has(key(hidden))&&!has(extra,sword));
    const furnace='replaceitem block ~ ~1 ~ slot.container 0 '+hands.slice('give @s '.length);
    check('#437 取自容器的方块也有放置提示',has(await run({edits:{2:'',4:furnace}}),base));
    for (const [label,params] of [
        ['发放函数在别的行为包',{elsewhere:true}],
        ['显示名指向其他键',{otherName:true}],
        ['目标不是玩家或命令仅为台词',{edits:{0:'execute as @e run replaceitem entity @e slot.armor.head 0 '+helm,
            1:'say '+prize,2:'say '+hands,3:'clear @s '+barrel}}],
        ['仿冒提示和错误槽位',{edits:{0:equip.replace('slot.weapon.mainhand 0','slot.armor.head 0'),
            1:'tellraw @a {"rawtext":[{"text":"give @a '+token+'"}]}',2:hands.replace('can_place_on','other'),3:'setblock 0 1 2 '+barrel}}]
    ]) check('#437 '+label+'时不认领隐藏键',take(await run(params))==='');
    check('#437 缺少可放置物定义时不猜提示',!has(await run({noHead:true}),base));
    check('#437 损坏的组件不提供提示依据',!has(await run({edits:{2:hands.slice(0,-2)}}),base));
    for (const bi of [false,true]) {
        let r=first,stable=true;
        for(let n=0;n<3;n++) {
            const text=(r.fs.files.get(zh)||'').split('\n').filter(s=>!s.startsWith(key(token)+'='))
                .map(s=>s.startsWith(key(sword)+'=')?key(sword)+'=保留的剑名':s).join('\n');
            r=await run({history:[[zh,text],...(bi?[[en,r.fs.files.get(en)]]:[])]});
            stable=stable&&r.cn.get(key(sword))==='保留的剑名'&&r.cn.get(key(token))==='Example 3'&&
                !r.csv.includes(key(sword))&&!has(r,hidden)&&!has(r,mask);
        }
        check('#437 '+(bi?'双语':'仅中文')+'连续三次回填保留译名，只补空缺',stable);
    }
};
