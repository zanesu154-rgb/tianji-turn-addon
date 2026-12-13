const vm = require('node:vm');

module.exports = async function scoreFeedback(NS, MemFS, check) {
    const file='BP/scripts/arcade.js', base='script.arcade.feedback.';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Arcade '+type,description:'Round', version:[1,0,0],
        uuid:(type==='data'?'1111':'2222')+'abcd-abcd-4321-aaaa-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/arcade.js'}]:[{type}]});
    const source=[
        'import {CustomForm as Form,ObservableString as Line} from "@minecraft/server-ui";',
        'export function game(p,notify){',
        ' const f=new Form(p,"Arcade");',
        ' const box={title:new Line("")}, pad="\\u2009";',
        ' f.label(box.title); f.slider("Power",0,10,3); f.toggle("Show hint",true);',
        ' box.title.subscribe(notify);',
        ' p.latest="";',
        ' function play(n){',
        '  if(n===1){p.latest=" ".repeat(3).replaceAll(" ",pad)+`§eClear!`; p.stats.clear++}',
        '  if(n===2){p.latest=" ".repeat(2).replaceAll(" ",pad)+`§6Late`; p.stats.late++}',
        '  if(n===3){p.latest=" ".repeat(2).replaceAll(" ",pad)+`§6Late`; p.stats.late++}',
        '  if(!n)p.latest="";',
        '  let view=""; view+=p.name;',
        '  view+=`\\n${p.latest??""}\\n${p.stats.clear}\\n`;',
        '  box.title.setData(view);',
        '  return box.title.getData();',
        ' }',
        ' return {f,play};',
        '}'
    ].join('\n');
    const output=async(code=source,hist={},opts={})=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,code]]);
        for(const [l,s] of Object.entries(hist))fs.writeText('RP/texts/'+l+'.lang',s);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...opts});
        const raw=l=>fs.files.get('RP/texts/'+l+'.lang');
        return {script:fs.files.get(file),en:NS.parseLang(raw('en_US')),zh:NS.parseLang(raw('zh_CN')),raw};
    };
    class Line {
        constructor(v){this.v=v}
        subscribe(cb){this.notify=cb}
        getData(){return this.v}
        setData(v){this.v=v;this.notify?.(v)}
    }
    class Raw extends Line {}
    class Form {
        label(x){this.line=x}
        slider(){} toggle(){}
    }
    const run=r=>{
        const ast=globalThis.acorn.parse(r.script,{ecmaVersion:'latest',sourceType:'module'}),env={Form,Line};
        for(const d of ast.body)if(d.type==='ImportDeclaration')for(const s of d.specifiers){
            if(s.imported.name==='ObservableUIRawMessage')env[s.local.name]=Raw;
        }
        vm.runInNewContext(r.script.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        const p={name:'\u2009\u2009§6Late',stats:{clear:0,late:0}},events=[];
        return {p,events,...env.game(p,s=>events.push(s))};
    };
    const names={en_US:'entity.actor.name=Late\n',zh_CN:'entity.actor.name=迟来者\n'};
    const fresh=await output(source,names),s=run(fresh);
    const clear=base+'clear',late=base+'late';
    check('#223 use the score counter for duplicate updates, separate from entity names',
        fresh.en.get(clear)==='Clear!'&&fresh.en.get(late)==='Late'&&
        [...fresh.en.keys()].filter(k=>k.startsWith(base)).length===2&&fresh.zh.get('entity.actor.name')==='迟来者');
    const a='\u2009\u2009\u2009§e',b='\u2009\u2009§6',head=b+'Late\n',tail='\n1\n';
    const x=s.play(1),first=s.f.line.getData(),y=s.play(2),second=s.f.line.getData();
    const draw=v=>v.rawtext?.map(m=>m.text??({[clear]:'过关',[late]:'慢了'})[m.translate]).join('')??v.text;
    check('#223 replace only the final hit word, preserving the rest including a player name',
        s.f.line instanceof Raw&&draw(first)===head+a+'过关'+tail&&draw(second)===head+b+'慢了'+tail);
    check('#223 retain string subscriptions, score, getters and reset',
        x===head+a+'Clear!'+tail&&y===head+b+'Late'+tail&&s.play(3)===y&&s.p.latest===b+'Late'&&
        s.p.stats.clear===1&&s.p.stats.late===2&&s.play(0)===head+tail&&s.f.line.getData().text===head+tail&&
        JSON.stringify(s.events)===JSON.stringify([x,y,y,head+tail]));
    s.p.latest=b+'Later';s.play(4);
    check('#223 unknown and partial lines remain literal',s.f.line.getData().text===head+b+'Later'+tail);
    const zh=fresh.raw('zh_CN').split('\n').filter(s=>!s.startsWith(clear+'=')).map(s=>s.startsWith(late+'=')?late+'=慢了':s).join('\n');
    for(const bilingual of [true,false]){
        const r=await output(source,bilingual?{zh_CN:zh,en_US:fresh.raw('en_US')}:{zh_CN:zh});
        check('#223 isolated missing hit word '+(bilingual?'with source':'translation only'),
            r.zh.get(late)==='慢了'&&r.zh.get(clear)==='Clear!'&&r.zh.get('entity.actor.name')==='迟来者');
    }
    for(const [name,code] of [
        ['writable',source.replace('new Line("")','new Line("",{clientWritable:true})')],
        ['uncontrolled write',source.replace('if(!n)p.latest=""','if(!n)p.latest=p.name')],
        ['conflicting counter',source.replace('p.stats.late++','p.stats.early++')],
        ['non-score field',source.replace('p.stats.clear++','p.count++')]
    ]){
        const r=await output(code);
        check('#223 skip '+name,![...r.en.keys()].some(k=>k.startsWith(base))&&!r.script.includes('.feedback('));
    }
};
