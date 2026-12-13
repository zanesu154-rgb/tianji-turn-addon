const vm = require('node:vm');

module.exports = async function playbackHistory(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Concert '+type,description:'Stage',version:[1,0,0],
        uuid:(type==='data'?'1222':'2333')+'abcd-abcd-4321-aaaa-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/deck.js'}]:[{type}]});
    const code = [
        'import {system} from "@minecraft/server";',
        'function seconds(n){return Math.round(n/20)+"s"}',
        'function show(p){',
        ' if(p.songInterval && p.currentSongEvents){',
        '  const name=p.currentSongName ?? "Missing track";',
        '  const bar="|----";',
        '  p.onScreenDisplay.setActionBar(`§7On air: §e${name}\\n§8[${bar}] §f${seconds(p.songTick)} / ${seconds(100)}`);',
        ' }',
        '}'
    ].join('\n');
    const whole='On air: §e%1$s\\n§8[%2$s] §f%3$s / %4$s',title='On air: §e%1$s';
    const labels=['当前 %3$s / %4$s %1$s\\n进度 %2$s','曲目 §e%1$s'];
    const generate=async(splitNewlines,lang={},back=false,source=code)=>{
        const files=['BP/scripts/deck.js','BP/scripts/board.js'];
        if(back)files.reverse();
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            ...files.map(p=>[p,source])]);
        for (const [l,v] of Object.entries(lang)) fs.writeText('RP/texts/'+l+'.lang',v);
        const result=await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],splitNewlines});
        const raw=l=>fs.files.get('RP/texts/'+l+'.lang'),en=NS.parseLang(raw('en_US')),zh=NS.parseLang(raw('zh_CN'));
        const key=[...en].find(([,v])=>v===whole||v===title)?.[0];
        return {key,files,raw,en,zh,fs,info:result.ctx,script:p=>fs.files.get(p)};
    };
    const run=(r,p)=>{
        const list=[],env={};
        const script=r.script(p);
        globalThis.acorn.parse(script,{ecmaVersion:'latest',sourceType:'module'});
        vm.runInNewContext(script.replace(/^import .*;$/gm,''),env);
        env.show({currentSongName:'Missing track',currentSongEvents:[],songTick:40,songInterval:1,
            onScreenDisplay:{setActionBar:x=>list.push(x)}});
        const v=list[0]?.rawtext?.find(x=>x.translate);
        return {msg:v,args:v?.with?.rawtext||[],lines:list[0]?.rawtext?.filter(a=>a.text==='\n').length};
    };
    for(const priorSplit of [false,true]){
        const before=await generate(priorSplit),key=before.key,source=priorSplit?title:whole;
        const target=labels[Number(priorSplit)],slots=priorSplit?1:4;
        const edit=text=>before.raw('zh_CN').split('\n').flatMap(row=>
            row.startsWith(key+'=')?(text?[key+'='+text]:[]):[row]).join('\n');
        for(const bilingual of [true,false]){
            let en=before.raw('en_US'),zh=edit(target),ok=!!key;
            for(let i=0;i<3;i++){
                const next=await generate(i===1?priorSplit:!priorSplit,{zh_CN:zh,...(bilingual?{en_US:en}:{})},i!==1);
                const actual=next.files.map(p=>run(next,p));
                ok &&= next.key===key && next.zh.get(key)===target && next.en.get(key)===source &&
                    actual.every(({msg,args,lines})=>msg?.translate===key && args.length===slots &&
                        args[0].text==='Missing track' && lines===Number(priorSplit) &&
                        (priorSplit || args.slice(1).map(x=>x.text).join(',')==='|----,2s,5s'));
                en=next.raw('en_US');zh=next.raw('zh_CN');
            }
            check('#337 use the saved playback layout in both consumers over three option changes '+priorSplit+' '+bilingual,ok);
        }
        for(const missing of [false,true]){
            const other=await generate(!priorSplit,{en_US:before.raw('en_US'),zh_CN:missing?edit(null):before.raw('zh_CN')});
            const desired=priorSplit?whole:title;
            check('#337 untranslated or absent rows follow the current setting '+priorSplit+' '+missing,
                other.key===key && other.en.get(key)===desired && other.zh.get(key)===desired &&
                other.files.every(p=>run(other,p).args.length===(priorSplit?4:1)));
        }
        const separate=await generate(!priorSplit,{zh_CN:edit(target)},false,
            code.replace('p.onScreenDisplay.setActionBar(', 'p.onScreenDisplay.setActionBar("Loading stage"); p.onScreenDisplay.setActionBar('));
        check('#337 ambiguous sibling action bars do not trigger playback history pinning '+priorSplit,
            !separate.info.sourceOverride.has(key));
    }
};
