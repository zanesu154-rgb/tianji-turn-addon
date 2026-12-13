const vm = require('node:vm');

module.exports = async function observedControls(NS, MemFS, check) {
    const file='BP/scripts/studio.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Studio '+type,description:'Control room', version:[1,0,0],
        uuid:(type==='data'?'1222':'2333')+'abcd-abcd-4321-aaaa-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/studio.js'}]:[{type}]});
    const src=[
        'import {CustomForm as Form,ObservableString as Line,ObservableNumber as Num} from "@minecraft/server-ui";',
        'export function open(p,notify){',
        ' const f=new Form(p,"Notebook");',
        ' const info={title:new Line("Select a page ")};',
        ' const field={title:new Line("Filter pages"),description:new Line(""),text:new Line("",{clientWritable:true})};',
        ' const order={title:new Line("Page order"),value:new Num(5,{clientWritable:true}),',
        '  items:[{label:"Alphabetic",value:5},{label:"Recent",value:12},{label:"Custom order",value:33}]};',
        ' const rows=[];',
        ' f.label(info.title);',
        ' f.textField(field.title,field.text,{description:field.description});',
        ' f.dropdown(order.title,order.value,order.items);',
        ' for(let i=0;i<2;i++){',
        '  const title=new Line("");',
        '  f.button(title,()=>rows[i].cb());',
        '  rows.push({title,cb:()=>{}});',
        ' }',
        ' const row=rows[0], next=rows[1];',
        ' row.title.setData("Load");',
        ' row.cb=()=>row.title.getData()==="Load"?7:9;',
        ' next.title.setData("Go");',
        ' info.title.subscribe(notify);',
        ' const cb=s=>field.description.setData(s?`Looking for ${s}`:"");',
        ' field.text.subscribe(cb);',
        ' function reset(err){info.title.setData(err?err:"Try again")}',
        ' function find(name){',
        '  if(!name)return reset("Enter a name");',
        '  next.title.setData(name);',
        '  info.title.setData(`Finding ${name} (Waiting)`);',
        '  return progress=>{',
        '   const before=info.title.getData().split(" (")[0];',
        '   info.title.setData(before+".".repeat(2)+` (${progress})`);',
        '  };',
        ' }',
        ' function finish(name,get,n,ok){',
        '  row.title.setData("Repeat");',
        '  info.title.setData(`Summary for ${name}\\nPoints: ${get()}/${n} (${100*n}%)${ok?"\\nWell done!":""}`);',
        ' }',
        ' function close(){field.text.unsubscribe(cb);info.title.unsubscribe(notify)}',
        ' return {f,find,finish,close,read:()=>[info.title.getData(),row.title.getData(),field.text.getData(),order.value.getData()]};',
        '}'
    ].join('\n');
    const output=async(code=src,lang={},opts={})=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,code]]);
        for (const [l,text] of Object.entries(lang))fs.writeText('RP/texts/'+l+'.lang',text);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...opts});
        const script=fs.files.get(file), raw=l=>fs.files.get('RP/texts/'+l+'.lang');
        const en=NS.parseLang(raw('en_US')), zh=NS.parseLang(raw('zh_CN'));
        const key=t=>[...en].find(([,v])=>v===t)?.[0];
        return {script,raw,key,en,zh};
    };
    class Line {
        constructor(value,opt){this.value=value;this.opt=opt;this.listeners=new Set()}
        getData(){return this.value}
        setData(s){this.value=s;for(const fn of this.listeners)fn(s)}
        subscribe(cb){this.listeners.add(cb)}
        unsubscribe(cb){this.listeners.delete(cb)}
    }
    class Raw extends Line {}
    class Num extends Line {}
    class Form {
        constructor(){this.buttons=[]}
        label(v){this.labelValue=v}
        textField(title,input,opts){Object.assign(this,{title,input,desc:opts.description})}
        dropdown(title,id,items){Object.assign(this,{sort:title,id,items})}
        button(title,cb){this.buttons.push({title,cb})}
        slider(v){(this.sliders ||= []).push(v)}
        toggle(v){(this.toggles ||= []).push(v)}
    }
    const run=r=>{
        const ast=globalThis.acorn.parse(r.script,{ecmaVersion:'latest',sourceType:'module'}),env={Form,Line,Num};
        for(const d of ast.body)if(d.type==='ImportDeclaration')for(const s of d.specifiers){
            if(s.imported.name==='ObservableUIRawMessage')env[s.local.name]=Raw;
        }
        vm.runInNewContext(r.script.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        const notices=[];
        return {notices,...env.open({},s=>notices.push(s))};
    };
    const render=(v,lang)=>{
        if(v instanceof Line)return render(v.getData(),lang);
        if(typeof v==='string')return v;
        if(v.rawtext)return v.rawtext.map(x=>render(x,lang)).join('');
        if(!v.translate)return v.text;
        return lang.get(v.translate)?.replace(/\\n/g,'\n').replace(/%([1-9]\d*)\$s/g,(_,n)=>render(v.with.rawtext[n-1],lang));
    };
    const fresh=await output(),screen=run(fresh),f=screen.f;
    const labels=['Page order','Alphabetic','Recent','Custom order','Load','Repeat','Looking for %1$s'];
    const ids=labels.map(fresh.key);
    check('#223 adapt only displays, keeping writable objects, options and item IDs',
        f.title instanceof Raw&&f.desc instanceof Raw&&f.sort instanceof Raw&&f.labelValue instanceof Raw&&
        f.input.constructor===Line&&f.input.opt.clientWritable&&f.id.constructor===Num&&f.id.opt.clientWritable&&
        f.items.every((x,i)=>x.value===[5,12,33][i]&&!!ids[i+1]&&x.label.translate===ids[i+1]));
    f.input.setData('Load');f.id.setData(33);
    check('#223 keep the query literal even when identical to a control',
        f.desc.getData().translate===ids[6]&&f.desc.getData().with.rawtext[0].text==='Load'&&
        f.input.listeners.size===1&&screen.read()[2]==='Load'&&screen.read()[3]===33);
    screen.find('');
    check('#223 forwarded prompt uses its key',!!fresh.key('Enter a name')&&f.labelValue.getData().translate===fresh.key('Enter a name'));
    const progress=screen.find('Load');
    progress('70%');
    check('#223 preserve getData, progress, dynamic names and callback branch',
        f.buttons[0].title.getData().translate===ids[4]&&f.buttons[1].title.getData().text==='Load'&&
        f.buttons[0].cb()===7&&f.labelValue.getData().translate?.endsWith('.progress')&&
        render(f.labelValue,fresh.en)==='Finding Load.. (70%)'&&screen.read()[0]==='Finding Load.. (70%)');
    for(const splitNewlines of [false,true]){
        const out=await output(src,{},{splitNewlines}),s=run(out);
        let count=0,ok=true;
        for(const perfect of [true,false]){
            s.finish('Load',()=>++count,1,perfect);
            const v=s.f.labelValue.getData(),msg='Summary for Load\nPoints: '+count+'/1 (100%)'+(perfect?'\nWell done!':'');
            ok &&= !!(v.translate||v.rawtext)&&render(v,out.en)===msg&&s.read()[0]===msg&&
                s.f.buttons[0].cb()===9&&s.notices.at(-1)===msg;
        }
        s.close();s.f.input.setData('after');
        check('#223 preserve score parameters, percentages and callbacks with split='+splitNewlines,
            ok&&count===2&&s.f.input.listeners.size===0);
    }
    const local=await output(src.replace('@minecraft/server-ui','./local.js'));
    const off=await output(src,{}, {injectRuntime:false});
    check('#223 skip unrelated imports and disabled runtime', [local,off].every(r=>!r.script.includes('ObservableUIRawMessage')));
    const unsafe=await output(src.replace('new Line("Filter pages")','new Line("Filter pages",{clientWritable:true})')
        .replace(' f.label(info.title);',' p.remember(info.title); f.label(info.title);')
        .replace(' f.dropdown(order.title',' p.remember(order.items); f.dropdown(order.title'));
    check('#223 do not claim escaped fields, shared rows or writable labels',
        !unsafe.script.includes('.bind(info.title')&&!unsafe.script.includes('.bind(field.title')&&
        !unsafe.script.includes('label: {translate:')&&!unsafe.script.includes('label:{translate:'));
    const sliders=['Position','Height','Depth'],toggles=['Open from left','Show this to visitors','Show this to editors'];
    const settings=src.replace(' f.label(info.title);',[
        ' f.label(info.title);',
        ...sliders.map(v=>' f.slider("'+v+'",new Num(1),0,10);'),
        ...toggles.map(v=>' f.toggle("'+v+'",false);')
    ].join('\n'));
    const old=await output(settings),controls=[...sliders,...toggles],prior=controls.map(old.key);
    const values=['','高度值','深度值','由左侧开启','','向作者显示'];
    let saved=old.raw('zh_CN').split('\n').flatMap(line=>{
        const [k]=line.split('='),j=prior.indexOf(k);
        if(j<0)return [line];
        return values[j]?[k+'='+values[j]]:[];
    }).join('\n'), stable=true;
    for(let i=0;i<3;i++){
        const out=await output(settings,{zh_CN:saved}),s=run(out).f;
        const views=s.sliders.concat(s.toggles);
        stable &&= views.length===6&&views.every((v,j)=>prior[j]&&out.key(controls[j])===prior[j]&&
            render(v,out.zh)===(values[j]||controls[j]));
        saved=out.raw('zh_CN');
    }
    check('#334 keep missing slider and toggle translations independent',stable);
    for(const bilingual of [true,false]){
        let en=fresh.raw('en_US'),zh=fresh.raw('zh_CN').split('\n').flatMap(line=>{
            const [k]=line.split('='), i=ids.indexOf(k);
            return i===2?[]:i<0?[line]:[k+'='+['顺序','按字母','','自定义','加载','重复','查找 %1$s'][i]];
        }).join('\n'), ok=true;
        for(let i=0;i<3;i++){
            const r=await output(src,{zh_CN:zh,...(bilingual?{en_US:en}:{})}),{f}=run(r);
            f.input.setData('Load');
            ok &&= labels.every((w,j)=>r.key(w)===ids[j])&&render(f.desc,r.zh)==='查找 Load'&&
                f.items.map(x=>render(x.label,r.zh)).join('|')==='按字母|Recent|自定义'&&render(f.buttons[0].title,r.zh)==='加载';
            zh=r.raw('zh_CN');en=r.raw('en_US');
        }
        check('#334 keep each dropdown ID and separate missing translations for three imports '+(bilingual?'bi':'zh'),ok);
    }
};
