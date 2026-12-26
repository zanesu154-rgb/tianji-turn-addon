const vm = require('node:vm');

module.exports = async function kingdomBranches(NS, MemFS, check) {
    const bp='BP/scripts/', file=bp+'kingdom.js', rp='RP/texts/';
    const en=rp+'en_US.lang', zh=rp+'zh_CN.lang';
    const manifest=(type,n)=>JSON.stringify({format_version:2,header:{name:'Example',description:type,
        uuid:'43600000-0000-4000-8000-00000000000'+n},modules:[{type}]});
    const code=[
        'const _KG={',
        ' en_US:{home:"Home base",',
        '  score:(team,n)=>¤Green team @team@\\nPoints today @n@¤,',
        '  rank:name=>¤Local rank for @name@¤, captain:name=>¤Team captain @name@¤,',
        '  target:name=>¤Current target @name@¤,',
        '  retry:¤Try again soon¤, different:x=>¤Different rule @x@¤},',
        ' ru_RU:{home:"Наш дом",',
        '  score:(team,n)=>¤Команда дня @team@\\nОчки сегодня @n@¤,',
        '  rank:name=>¤Место игрока @name@¤, captain:name=>¤Лидер группы @name@¤,',
        '  target:name=>¤Лидер группы @name@¤,',
        '  retry:¤Попробуйте еще раз¤, different:x=>¤Иное правило @x+1@¤, unique:name=>¤Уникальная ветка @name@¤},',
        ' zh_CN:{home:"大厅",',
        '  score:(team,n)=>¤绿色队伍 @team@\\n今日积分 @n@¤,',
        '  rank:name=>¤本地排名 @name@¤, captain:name=>¤小队队长 @name@¤,',
        '  target:name=>¤当前目标 @name@¤,',
        '  retry:¤请再尝试一次¤, different:x=>¤不同规则 @x@¤}',
        '};',
        'function kgT(locale,key,...args){',
        ' const dict=_KG[locale]??_KG.en_US;',
        ' const val=dict[key]??_KG.en_US[key];',
        ' return typeof val==="function"?val(...args):(val??key);',
        '}',
        'function show(player,l,k,a,b){player.sendMessage(kgT(l,k,a,b));}',
        'const other="Another player arrived";',
        'const labels=["Русский","English","中文"];'
    ].join('\n').replace(/¤/g,'\x60').replace(/@([^@]+)@/g,'$'+'{$1}');
    async function run({history=[],options={},src=code}={}) {
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [file,src],...history]);
        const out=await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,splitNewlines:false,
            targetLangs:['en_US','zh_CN','ru_RU'],...options});
        const script=await fs.readText(file);
        acorn.parse(script,{ecmaVersion:'latest'});
        const api=vm.runInNewContext(script+'\n({kgT,labels,show})',{}, {timeout:2000});
        const map=async p=>NS.parseLang(await fs.readText(p));
        return {script,fs,api,source:await map(en),cn:await map(zh),ru:await map(rp+'ru_RU.lang'),work:out.ctx.entries};
    }
    const first=await run();
    const key=(table,v)=>[...table.source].find(([,s])=>v===s)?.[0];
    const rank=key(first,'Local rank for %1$s'), score=key(first,'Green team %1$s\\nPoints today %2$s');
    const other=key(first,'Another player arrived');
    const template='Место игрока %1$s', values=[...first.source.values()];
    check('#436 语言表模板按英文路径合并，其他语言不再各占一条',rank&&score&&!values.includes(template)&&
        !values.includes('Команда дня %1$s')&&!values.includes('Попробуйте еще раз'));
    check('#436 模板参数和多行颜色以各语言原始位置为准',first.ru.get(rank)===template&&
        first.cn.get(score)==='绿色队伍 %1$s\\n今日积分 %2$s'&&first.ru.get(score)==='Команда дня %1$s\\nОчки сегодня %2$s');
    check('#436 独有分支和参数不同的模板不得按字符集删除',values.includes('Уникальная ветка %1$s')&&
        values.includes('Иное правило %1$s')&&first.api.kgT('ru_RU','different',1)==='Иное правило 2');
    check('#436 同一外语模板对应两个英文意义时保留独立键',values.includes('Лидер группы %1$s')&&
        first.api.kgT('ru_RU','target','Q')==='Лидер группы Q');
    check('#436 原始语言选项和默认分支不变',first.api.labels.join('/')==='Русский/English/中文'&&
        first.api.kgT('none','rank','Q')==='Local rank for Q'&&first.api.kgT('en_US','unknown')==='unknown');
    function sent(result,lang,id) {
        let shown;
        result.api.show({sendMessage:s=>{shown=s;}},lang,id,'Alex',4);
        return JSON.stringify(shown);
    }
    check('#436 俄文分支送入显示端时复用原文键和动态参数',
        sent(first,'ru_RU','rank').includes('"translate":"'+rank+'"')&&sent(first,'ru_RU','rank').includes('Alex'));
    check('#436 多行模板复用原键且两个参数保持顺序',sent(first,'ru_RU','score').includes('"translate":"'+score+'"')&&
        sent(first,'ru_RU','score').includes('Alex')&&sent(first,'ru_RU','score').includes('4'));
    const previous=await run({src:code.replace('val(...args)','val.apply(null,args)')});
    const foreign=key(previous,template);
    check('#436 同名但不匹配的查表函数不启用专用改写',foreign&&previous.ru.get(rank)==='Local rank for %1$s');
    const write=(raw,edits)=>raw.split(/\r?\n/).map(line=>{
        const k=line.split('=')[0];
        return edits.has(k)?edits.get(k)==null?null:k+'='+edits.get(k):line;
    }).filter(line=>line!=null).join('\n');
    const src=await previous.fs.readText(en), old=await previous.fs.readText(zh);
    const custom=new Map([[rank,'自定义排名 %1$s'],[other,'新玩家到达']]);
    const extraTarget=await run({history:[[en,src],[zh,write(old,custom)]]});
    check('#436 请求了未回填的第三种语言时仍可补译',extraTarget.work.has(other)&&extraTarget.cn.get(other)==='新玩家到达');
    const ru=rp+'ru_RU.lang';
    const bi=await run({history:[[en,src],[zh,write(old,custom)],[ru,await previous.fs.readText(ru)]]});
    check('#436 仅清理未编辑的重复键，旧英文占位恢复作者译名',!bi.source.has(foreign)&&!bi.cn.has(foreign)&&
        bi.cn.get(score)===first.cn.get(score)&&bi.cn.get(rank)==='自定义排名 %1$s');
    check('#436 保留非词典文字及编号，不把已回填行再次列入待译表',bi.cn.get(other)==='新玩家到达'&&
        bi.source.get(other)==='Another player arrived'&&!bi.work.has(other)&&!bi.work.has(rank));
    const edited=await run({history:[[en,src],[zh,write(old,new Map([...custom,[foreign,'特定分支 %1$s']]))]]});
    check('#436 原本单独修改的分支仍使用自己的历史键',edited.cn.get(foreign)==='特定分支 %1$s'&&
        sent(edited,'ru_RU','rank').includes('"translate":"'+foreign+'"')&&edited.cn.get(rank)==='自定义排名 %1$s');
    const partial=await run({history:[[zh,write(old,new Map([...custom,[score,null]]))]]});
    check('#436 缺行只补当前语言且不移动后续译稿',partial.cn.get(score)===first.cn.get(score)&&
        partial.cn.get(rank)==='自定义排名 %1$s'&&partial.cn.get(other)==='新玩家到达'&&partial.work.has(score));
    const again=await run({history:[[zh,await partial.fs.readText(zh)]],options:{splitNewlines:true}});
    check('#436 连续仅中文回填时沿用原拆行顺序',again.cn.get(rank)==='自定义排名 %1$s'&&
        again.cn.get(other)==='新玩家到达'&&again.source.get(score)===first.source.get(score));
    const split=await run({options:{splitNewlines:true}});
    const head=key(split,'Green team %1$s'),tail=key(split,'Points today %1$s');
    check('#436 首次按行拆分时每行分别对齐参数',head&&tail&&split.ru.get(head)==='Команда дня %1$s'&&split.cn.get(tail)==='今日积分 %1$s');
    const outside=code+'\nconst visit=n=>¤Visiting valley @n@¤;'.replace(/¤/g,'\x60').replace(/@([^@]+)@/g,'\x24'+'{$1}');
    const lines=await run({src:outside,options:{splitNewlines:true}});
    const marked=write(await lines.fs.readText(zh),new Map([[head,'甲队 %1$s'],[tail,'总分 %1$s']]));
    const reuse=await run({src:outside,history:[[zh,marked]]});
    const repeat=await run({src:outside,history:[[zh,await reuse.fs.readText(zh)]]});
    for (const [i,result] of [reuse,repeat].entries()) {
        check('#436 只剩译文时按词典外的原文识别拆行布局，第'+(i+1)+'次恢复',
            result.source.get(head)==='Green team %1$s'&&result.source.get(tail)==='Points today %1$s'&&
            result.cn.get(head)==='甲队 %1$s'&&result.cn.get(tail)==='总分 %1$s'&&
            key(result,'Visiting valley %1$s')===key(lines,'Visiting valley %1$s'));
    }
    const noRuntime=await run({options:{injectRuntime:false}});
    check('#436 关闭注入不改源脚本，仍可提取语言表',noRuntime.script===code&&noRuntime.ru.get(rank)===template);
    const off=await run({options:{scriptLangFields:'off'}});
    check('#436 关闭多语言字段识别后走原提取逻辑',!!key(off,template));
    const control=code+[
        'function label(item,player){const lines=[]; lines.push({text:¤§@player.ok?"c":"a"@Private medal (@player.name@): @player.ok?"+":""@@player.count@¤});player.sendMessage({rawtext:lines});}',
        'const camp=n=>¤Nearest camp @n@¤, otherPlace=n=>¤Another valley @n@¤;',
        'const visit=n=>¤Visiting village @n@¤;'
    ].join('\n').replace(/¤/g,'\x60').replace(/@([^@]+)@/g,'\x24'+'{$1}');
    const on=await run({src:control}),offMode=await run({src:control,options:{injectRuntime:false}});
    for(const [from,injectRuntime] of [[on,false],[offMode,true]]) {
        const slot=key(from,'Nearest camp %1$s');
        const inactive=[...from.source].find(([,value])=>value.includes('Private medal'))?.[0];
        const zhText=write(await from.fs.readText(zh),new Map([[slot,'最近营地 %1$s'],[inactive,'奖牌保留稿']]));
        const switched=await run({src:control,history:[[zh,zhText]],options:{injectRuntime,targetLangs:['en_US','zh_CN']}});
        const back=await run({src:control,history:[[zh,await switched.fs.readText(zh)]],options:{injectRuntime:!injectRuntime}});
        check('#436 '+(injectRuntime?'开启':'关闭')+'注入后提示语不占用后续译稿',switched.cn.get(slot)==='最近营地 %1$s'&&
            switched.source.get(slot)==='Nearest camp %1$s'&&switched.cn.get(inactive)==='奖牌保留稿'&&
            back.cn.get(inactive)==='奖牌保留稿'&&back.cn.get(slot)==='最近营地 %1$s'&&back.source.get(slot)==='Nearest camp %1$s');
    }
    await NS.runPipeline(bi.fs,{processScripts:true,injectRuntime:true});
    check('#436 整包重新导入不重复注入',await bi.fs.readText(file)===bi.script);
};
