const vm = require('node:vm');

module.exports = async function nativeHistory(NS, MemFS, check) {
    const file='BP/scripts/desk.js';
    const manifest=type=>JSON.stringify({format_version:2,header:{
        name:'Library '+type,description:'Library',version:[1,0,0],
        uuid:(type==='data'?'3312':'4489')+'def0-dddd-4222-bbbb-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/desk.js'}]:[{type}]});
    const code=[
        'import {CustomForm, ObservableString, ObservableNumber} from "@minecraft/server-ui";',
        'export function open(p,client){',
        ' const f=new CustomForm(p,"Library desk");',
        ' const msg={title:new ObservableString("")};',
        ' const input={title:new ObservableString("Lookup"),text:new ObservableString("",{clientWritable:true})};',
        ' const order={title:new ObservableString("Arrange"),value:new ObservableNumber(4,{clientWritable:true}),',
        '  items:[{label:"Newest",value:4},{label:"Oldest",value:8}]};',
        ' f.label(msg.title); f.textField(input.title,input.text); f.dropdown(order.title,order.value,order.items);',
        ' msg.title.setData("Catalog\\nDetails");',
        ' msg.title.setData("Catalog\\nContents");',
        ' msg.title.setData("Remove");',
        ' msg.title.setData("Loading entries");',
        ' client.sendHttpRequest("https://example.invalid/",{method:"GET",headers:{',
        '  "User-Agent":"Sample desk version 4","Accept":"text/plain, audio/sample, */*"',
        ' }});',
        ' msg.title.setData("Previous"); msg.title.setData("Next");',
        ' msg.title.setData("Arrange books"); msg.title.setData("Search");',
        ' msg.title.setData("Author"); msg.title.setData("Published");',
        ' msg.title.setData(`Title ${p.name}\\nPages ${p.pages}`);',
        ' msg.title.setData(`Finding ${p.name}`);',
        ' msg.title.setData(`Results for ${p.name}: ${p.pages}`);',
        ' msg.title.setData(`Preview ${p.name}`);',
        ' return f;',
        '}'
    ].join('\n');
    const convert=async(splitNewlines,hist={},src=code)=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,src]]);
        for(const [l,s] of Object.entries(hist))fs.writeText('RP/texts/'+l+'.lang',s);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],splitNewlines});
        const raw=l=>fs.files.get('RP/texts/'+l+'.lang'), en=NS.parseLang(raw('en_US'));
        return {raw,script:fs.files.get(file),en,zh:NS.parseLang(raw('zh_CN')),key:v=>[...en].find(r=>r[1]===v)?.[0]};
    };
    class Line {
        constructor(x){this.v=x;this.all=[]}
        getData(){return this.v}
        setData(x){this.v=x;this.all.push(x)}
    }
    class Form {
        label(s){this.labelValue=s}
        dropdown(s,x,items){this.ids=items.map(r=>r.value)}
        textField(){}
    }
    const run=r=>{
        const ast=globalThis.acorn.parse(r.script,{ecmaVersion:'latest',sourceType:'module'});
        const env={CustomForm:Form,ObservableString:Line,ObservableNumber:Line};
        for(const d of ast.body)if(d.type==='ImportDeclaration')for(const s of d.specifiers){
            if(s.imported.name==='ObservableUIRawMessage')env[s.local.name]=Line;
        }
        vm.runInNewContext(r.script.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        const sent=[],f=env.open({name:'Next',pages:18},{sendHttpRequest:(url,o)=>sent.push(o.headers)});
        const draw=(v,m)=>typeof v==='string'?v:v.rawtext?v.rawtext.map(x=>draw(x,m)).join(''):
            !v.translate?v.text:m.get(v.translate)?.replace(/\\n/g,'\n').replace(/%([1-9]\d*)\$s/g,(_,n)=>draw(v.with.rawtext[n-1],m));
        return {sent,ids:f.ids,en:f.labelValue.all.map(x=>draw(x,r.en)),zh:f.labelValue.all.map(x=>draw(x,r.zh))};
    };
    const whole='Title %1$s\\nPages %2$s',lines=['Title %1$s','Pages %1$s'];
    const table=new Map([['Remove','移除'],['Arrange books','排列'],['Search','查找'],['Previous','上一页'],['Next','下一页'],
        ['Finding %1$s','查找 %1$s'],['Preview %1$s','预览 %1$s'],[lines[0],'书名 %1$s'],[lines[1],'页数 %1$s'],
        [whole,'共 %2$s 页\\n名字 %1$s']]);
    for(const split of [true,false]){
        const fresh=await convert(split);
        for(const bi of [false,true]){
            for(const missing of [false,true]){
                let en=fresh.raw('en_US'),zh=fresh.raw('zh_CN').split('\n').flatMap(line=>{
                    const k=line.split('=')[0],v=fresh.en.get(k);
                    if(missing&&['Arrange books','Finding %1$s'].includes(v))return [];
                    return [table.has(v)?k+'='+table.get(v):line];
                }).join('\n');
                let stable=true,visible=true,raw=true;
                for(let i=0;i<3;i++){
                    const r=await convert(!split,{zh_CN:zh,...(bi?{en_US:en}:{})}),v=run(r);
                    for(const [text,translated] of table){
                        if(text===whole&&split)continue;
                        const key=fresh.key(text),absent=missing&&['Arrange books','Finding %1$s'].includes(text);
                        stable &&= !!key&&r.key(text)===key&&r.zh.get(key)===(absent?text:translated);
                    }
                    const expected=split?'书名 Next\n页数 18':'共 18 页\n名字 Next';
                    visible &&= v.zh[2]==='移除'&&v.zh[6]===(missing?'Arrange books':'排列')&&v.zh[7]==='查找'&&
                        v.zh[10]===expected&&v.zh[11]===(missing?'Finding Next':'查找 Next')&&v.zh[13]==='预览 Next';
                    raw &&= (split||!r.key('Catalog\\nDetails'))&&v.en.join('|')===run(fresh).en.join('|')&&v.ids.join(',')==='4,8'&&v.sent.length===1&&
                        v.sent[0]['User-Agent']==='Sample desk version 4'&&v.sent[0].Accept==='text/plain, audio/sample, */*';
                    zh=r.raw('zh_CN');en=r.raw('en_US');
                }
                const name=(split?'join':'split')+(bi?' bi':' zh')+(missing?' gap':' full');
                check('#340 three reimports keep keys and individual missing rows '+name,stable);
                check('#340 rendered controls and parameters '+name,visible&&raw);
            }
        }
    }
    const original=await convert(false), wholeKey=original.key(whole);
    const edit=(s,k,v)=>s.split('\n').map(line=>line.startsWith(k+'=')?k+'='+v:line).join('\n');
    const marked=edit(original.raw('zh_CN'),wholeKey,table.get(whole));
    for(const [kind,h] of [
        ['untranslated',{zh_CN:original.raw('zh_CN')}],
        ['bad arguments',{zh_CN:edit(marked,wholeKey,'书名 %1$s\\n页数 %1$s')}],
        ['unrelated source',{zh_CN:marked,en_US:edit(original.raw('en_US'),original.key('Remove'),'Unrelated')}],
        ['moved original',{zh_CN:edit(marked,original.key('Remove'),'Preview %1$s')}]
    ]){
        const out=await convert(true,h);
        check('#340 respect split option for '+kind,!out.key(whole)&&lines.every(s=>out.key(s)));
    }
};
