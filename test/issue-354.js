const vm = require('node:vm');

module.exports = async function commandArgs(NS, MemFS, check) {
    const file='BP/scripts/demo.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Chimes',description:'Demo',version:[1,0,0],
        uuid:(type==='data'?'3541':'3542')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/demo.js'}]:[{type}]});
    const source=[
        'function show(p,read){',
        ' p.runCommand(`execute as ${read(0)} run title "${read(1)}" subtitle Wind ${read(2)} @s and @a[tag=${read(3)}] ${read(4)} at 50%`);',
        ' p.runCommand(`title @a title Greetings @s ${read(5)}`);',
        ' p.runCommand("say Collected " + read(6) + " shells!");',
        ' p.runCommand(`tell @p Show @s the ${read(7)} map.`);',
        ' p.runCommand("title @s actionbar All clear.");',
        '}'
    ].join('\n');
    const values=['@p','Blue Bay','"wind"\\snow\nrain','red','north','Alex',3,'blue'];
    function execute(js) {
        const env={},commands=[],calls=[];
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        vm.runInNewContext(js,env);
        env.show({runCommand:c=>commands.push(c)},i=>{calls.push(i);return values[i]});
        return {commands,calls:calls.join(',')};
    }
    async function run(src=source,options={},previous={},extra,reverse=false) {
        const other='BP/scripts/extra.js',scripts=[[file,src]];
        if(extra)scripts.push([other,extra]);
        if(reverse)scripts.reverse();
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],...scripts]);
        for(const [lang,text] of Object.entries(previous))fs.writeText('RP/texts/'+lang+'.lang',text);
        const {ctx}=await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...options});
        const js=fs.files.get(file),en_US=fs.files.get('RP/texts/en_US.lang'),zh_CN=fs.files.get('RP/texts/zh_CN.lang');
        return {...execute(js),extra:extra&&execute(fs.files.get(other)),js,en_US,zh_CN,
            en:NS.parseLang(en_US),zh:NS.parseLang(zh_CN),warnings:ctx.warnings};
    }
    function raw(cmd,head) {
        if(!cmd?.startsWith(head))return [];
        try {return JSON.parse(cmd.slice(head.length)).rawtext||[];}catch{return [];}
    }
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const before=execute(source),on=await run(),off=await run(source,{injectRuntime:false});
    const [wind]=raw(on.commands[0],'execute as @p run titleraw "Blue Bay" subtitle ');
    check('#354 前缀、带空格目标、正文和选择器内部的插值按原顺序各求值一次',on.calls===before.calls&&
        on.en.get(wind?.translate)==='Wind %1$s %2$s and %3$s %4$s at 50%%'&&
        same(wind?.with?.rawtext,[{text:values[2]},{selector:'@s'},{selector:'@a[tag=red]'},{text:'north'}]));
    const title=r=>raw(r.commands[1],'titleraw @a title ')[0];
    check('#354 标题选择器和脚本参数均保留',on.en.get(title(on)?.translate)==='Greetings %1$s %2$s'&&
        same(title(on)?.with?.rawtext,[{selector:'@s'},{text:'Alex'}]));
    const say=raw(on.commands[2],'tellraw @a '),tell=raw(on.commands[3],'tellraw @p ');
    check('#354 普通拼接和带选择器的消息保留发送者、目标及参数',
        same(say.slice(0,3),[{text:'['},{selector:'@s'},{text:'] '}])&&
        on.en.get(say[3]?.translate)==='Collected %1$s shells!'&&same(say[3]?.with?.rawtext,[{text:'3'}])&&
        on.en.get(tell[3]?.translate)==='Show %1$s the %2$s map.'&&
        same(tell[3]?.with?.rawtext,[{selector:'@s'},{text:'blue'}]));
    const kept=await run(source,{sayMode:'keep'});
    check('#354 keep 模式保持原消息',same(kept.commands.slice(2,4),before.commands.slice(2,4))&&kept.calls===before.calls);
    check('#354 关闭注入时保留动态命令和求值顺序，静态标题照常翻译',!off.js.includes('__i18n')&&
        off.calls===before.calls&&same(off.commands.slice(0,4),before.commands.slice(0,4))&&
        off.commands[4]===on.commands[4]&&off.commands[4].startsWith('titleraw @s actionbar '));
    const clean=r=>!/[\ue000-\ue005]\d+[\ue000-\ue005]/.test(r.en_US+r.zh_CN);
    check('#354 新生成语言行不泄漏内部标记',clean(on)&&clean(off));

    // 用同一套生成键构造旧版输出。旧选择器编号与新位置不同，译文的语序也不同。
    const single='function show(p,read){p.runCommand(`title @s title Found ${read(5)} with @p and @s`);}';
    const line=r=>raw(r.commands[0],'titleraw @s title ')[0]?.translate;
    const fresh=await run(single),key=line(fresh);
    const replace=(text,v)=>text.split('\n').map(row=>row.startsWith(key+'=')?key+'='+v:row).join('\n');
    const old='Found \ue0000\ue001 with %1$s and %2$s',correct='Found %1$s with %2$s and %3$s';
    const original='与%2$s和%1$s找到\ue0000\ue001',translated='与%3$s和%2$s找到%1$s';
    const en_US=replace(fresh.en_US,old),zh_CN=replace(fresh.zh_CN,original);
    for(const [label,zh] of [['旧标记译文',zh_CN],['已手工修复',replace(zh_CN,translated)]]) {
        const one=await run(single,{}, {en_US,zh_CN:zh});
        const two=await run(single,{}, {en_US:one.en_US,zh_CN:one.zh_CN});
        check('#354 '+label+'沿用旧键，回填两轮保持参数身份',[one,two].every(r=>
            line(r)===key&&r.en.get(key)===correct&&r.zh.get(key)===translated&&clean(r)));
    }
    const only=await run(single,{}, {zh_CN});
    check('#354 仅有旧译时保留用户原行，另建可用键并提示核对',line(only)!==key&&
        only.zh.get(key)===original&&only.en.get(line(only))===correct&&only.zh.get(line(only))===correct&&
        only.warnings.some(w=>w.includes(key)));
    const repeat=await run(single,{}, {zh_CN:only.zh_CN});
    check('#354 重复回填仅中文时保留旧稿且新键不漂移',line(repeat)===line(only)&&repeat.zh.get(key)===original);
    const partial=await run(single,{}, {en_US:fresh.en_US,zh_CN});
    check('#354 英文已更新且旧译无匹配依据时不误认原键',line(partial)!==key&&
        partial.zh.get(key)===original&&partial.zh.get(line(partial))===correct);
    const broken='缺一个参数 %1$s \ue0000\ue001';
    const ambiguous=await run(single,{}, {en_US,zh_CN:replace(zh_CN,broken)});
    check('#354 参数不全时保留旧稿',line(ambiguous)!==key&&ambiguous.zh.get(key)===broken);

    // 修正后两句的英文相同，但选择器译文和脚本参数译文可能不同。
    const show=body=>'function show(p,read){'+body+'}';
    for(const isTitle of [false,true])for(const split of [false,true])
    for(const dynamicFirst of [true,false])for(const zhOnly of [false,true]) {
        const cmd=isTitle?'title @s title':'say',tail=isTitle?' and @s!':'!';
        const oldEnd=isTitle?' and %1$s!':'!',newEnd=isTitle?' and %2$s!':'!';
        const spoken='p.runCommand(`'+cmd+' Welcome ${read(5)}'+tail+'`);';
        const selected=spoken.replace('${read(5)}','@p');
        const draft=split||dynamicFirst?key:key+'_1';
        const active=split?'script.extra.command':dynamicFirst?key+'_1':key;
        const rows=(a,b)=>'## ==== addon-i18n ====\n'+draft+'='+a+'\n'+active+'='+b+'\n';
        const oldText='动态\ue0000\ue001'+oldEnd,newText='动态%1$s'+newEnd,cleanText='选择器%1$s'+newEnd;
        let previous={en_US:rows('Welcome \ue0000\ue001'+oldEnd,'Welcome %1$s'+newEnd),zh_CN:rows(oldText,cleanText)};
        let ok=true;
        for(const first of [dynamicFirst,dynamicFirst,!dynamicFirst,dynamicFirst]) {
            const script=split?spoken:first?spoken+selected:selected+spoken;
            const r=await run(show(script),{},zhOnly?{zh_CN:previous.zh_CN}:previous,split&&show(selected),!first);
            const cmds=split?[r.commands[0],r.extra.commands[0]]:first?r.commands:r.commands.slice().reverse();
            const [arg,sel]=cmds.map(x=>raw(x,isTitle?'titleraw @s title ':'tellraw @a ').at(-1));
            ok=ok&&r.calls==='5'&&arg?.with.rawtext[0].text==='Alex'&&sel?.with.rawtext[0].selector==='@p'&&
                sel.translate===active&&r.zh.get(active)===cleanText&&r.zh.get(draft)===(split&&!zhOnly?newText:oldText)&&
                (split?zhOnly?arg.translate!==active&&arg.translate!==draft:arg.translate===draft:arg.translate===active);
            previous=r;
        }
        check('#354 '+cmd+(split?' 跨文件':' 同文件')+(dynamicFirst?' 插值在前':' 选择器在前')+
            (zhOnly?' 仅中文':' 双语')+'回填与换序均保留两条旧译',ok);
    }
    for(const partial of ['只有%1$s和%2$s','%1$s、%2$s和%2$s','无标记','%1$s、%2$s和%4$s']) {
        const draft=await run(single,{}, {en_US,zh_CN:replace(zh_CN,partial)});
        check('#354 手工删除标记后编号不全或重复时保留旧稿并警告 '+partial,
            line(draft)!==key&&draft.zh.get(key)===partial&&draft.zh.get(line(draft))===correct&&
            draft.warnings.some(w=>w.includes(key)));
    }
    // 两个不同的旧命令会同时变成同一英文模板，不能让它们下一轮凭序号互换。
    for(const isTitle of [false,true])for(const first of [true,false]){
        const cmd=isTitle?'title @s title':'say',head=isTitle?'titleraw @s title ':'tellraw @a ';
        const a='p.runCommand(`'+cmd+' Welcome ${read(5)} and @p!`);';
        const b='p.runCommand(`'+cmd+' Welcome @p and ${read(2)}!`);';
        const rows=(x,y)=>'## ==== addon-i18n ====\n'+key+'='+x+'\n'+key+'_1='+y+'\n';
        const one='甲\ue0000\ue001与%1$s',two='乙%1$s与\ue0000\ue001';
        let prev={en_US:rows('Welcome \ue0000\ue001 and %1$s!','Welcome %1$s and \ue0000\ue001!'),zh_CN:rows(one,two)};
        let ok=true;
        for(const order of [first,first,!first,first]){
            const r=await run(show(order?a+b:b+a),{},prev);
            const keys=r.commands.map(x=>raw(x,head).at(-1)?.translate);
            ok=ok&&r.calls===(order?'5,2':'2,5')&&r.zh.get(key)===one&&r.zh.get(key+'_1')===two&&
                keys.every(k=>r.en.get(k)==='Welcome %1$s and %2$s!'&&r.zh.get(k)===r.en.get(k))&&
                [key,key+'_1'].every(k=>r.warnings.some(w=>w.includes(k)));
            prev=r;
        }
        check('#354 '+cmd+' 两个动态命令修正后同文，保留旧稿并警告 '+first,ok);
    }
};
