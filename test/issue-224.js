const vm = require('node:vm');

module.exports = async function requestFields(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Test '+type,description:'Request options',version:[1,0,0],
        uuid:(type==='resources'?'6677':'7788')+'ffff-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/ui.js'}]});
    const file='BP/scripts/ui.js', agent='Example reader version 6', accept='text/plain, audio/sample, */*';
    const code=[
        'import {CustomForm, ObservableString} from "@minecraft/server-ui";',
        'export function screen(p,client){',
        ' const form=new CustomForm(p,"Clips viewer");',
        ' const fields={status:new ObservableString("Select a clip")},status=fields.status;',
        ' const layout={headers:{title:"Section headings"}};',
        ' form.label(status);',
        ' status.setData("Loading clips");',
        ' client.sendHttpRequest("https://example.invalid/", {method:"GET",headers:{',
        '  "User-Agent":"'+agent+'","Accept":"'+accept+'","X-Count":"n=1"',
        ' }},null,39,()=>status.setData("Reading content"));',
        ' status.setData("Previous page");status.setData("Next page");',
        ' status.setData("Choose order");status.setData("Filter clips");',
        ' status.setData("Empty list");',
        ' form.show();',
        '}'
    ].join('\n');
    const run=async (src=code,langs={},extra=null,opts={})=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,src]]);
        if(extra)fs.writeText('BP/scripts/another.js',extra);
        for(const [l,v] of Object.entries(langs))fs.writeText('RP/texts/'+l+'.lang',v);
        const r=await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...opts});
        const script=fs.files.get(file);
        const raw=l=>fs.files.get('RP/texts/'+l+'.lang'), en=NS.parseLang(raw('en_US')),zh=NS.parseLang(raw('zh_CN'));
        const key=v=>[...en].find(([,text])=>text===v)?.[0];
        const registered=v=>{
            const pos=script.lastIndexOf('__i18n.reg(');
            if(pos<0)return;
            const text=script.slice(pos+'__i18n.reg('.length).split(');')[0];
            return new Map(JSON.parse('['+text+']')[0]).get(v);
        };
        return {script,en,zh,key,raw,registered,book:Object.values(r.workbook).join('\n')};
    };
    const previous=await run(code.replace('sendHttpRequest','inspect'));
    const fresh=await run();
    const labels=['Loading clips','Reading content','Previous page','Next page','Choose order','Filter clips','Empty list'];
    check('#224 exclude only headers passed directly to a request',
        [agent,accept].every(v=>previous.key(v)&&!fresh.key(v)&&!fresh.registered(v)&&!fresh.book.includes(v))&&
        fresh.key('Section headings')&&fresh.book.includes('Loading clips'));
    check('#224 keep header numbering gaps and the progress callback registration',
        labels.every(v=>previous.key(v)&&previous.key(v)===fresh.key(v)&&fresh.registered(v)===fresh.key(v)));
    const updates=[],args=[];
    const env={CustomForm:class{label(){}show(){}},ObservableString:class{setData(s){updates.push(s)}}};
    vm.runInNewContext(fresh.script.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
    env.screen({}, {sendHttpRequest(...a){args.push(...a);a[4]();}});
    check('#224 preserve method, header bytes, other arguments and all callback updates',
        args[1].method==='GET'&&args[1].headers['User-Agent']===agent&&args[1].headers.Accept===accept&&
        args[1].headers['X-Count']==='n=1'&&args[2]===null&&args[3]===39&&updates.join('|')===labels.join('|'));
    const shared=await run(code.replace('form.show();','status.setData("'+agent+'");form.show();'));
    const earlier=await run(code.replace('Select a clip',accept));
    const foreign=await run(code,{},'export const labels=["'+accept+'"];');
    check('#224 keep identical text when another label needs it before, after, or in another module',
        [shared,earlier,foreign].every((r,i)=>r.book.includes(i?accept:agent))&&shared.registered(agent)&&earlier.registered(accept));
    const edited=(v,missing)=>v.split('\n').flatMap(line=>{
        const k=line.split('=')[0];
        for(const [i,s]of labels.entries())if(previous.key(s)===k&&i>0&&i<labels.length-1)
            return missing===s?[]:[k+'=状态'+i];
        return [line];
    }).join('\n');
    for(const [start,bilingual] of [[previous,false],[fresh,false],[previous,true],[fresh,true]]){
        let ok=true;
        for(const gap of ['Previous page','Next page']){
            let en_US=start.raw('en_US'),zh_CN=edited(start.raw('zh_CN'),gap);
            for(let i=0;i<3;i++){
                const out=await run(code,bilingual?{en_US,zh_CN}:{zh_CN});
                ok &&= labels.every((v,n)=>out.registered(v)===previous.key(v)&&out.zh.get(previous.key(v))===
                    (n===0||n===labels.length-1||v===gap?v:'状态'+n))&&![agent,accept].some(v=>out.book.includes(v));
                en_US=out.raw('en_US');zh_CN=out.raw('zh_CN');
            }
        }
        check('#330 keep both paging directions separate with '+(start===previous?'old':'new')+' '+(bilingual?'bilingual':'Chinese-only')+' history',ok);
    }
    const panels=code+[
        '', 'export function notify(player,n){',
        ' player.onScreenDisplay.setActionBar(`Queue: ${n}`);',
        ' player.sendMessage("Screen ready");',
        ' return `Step ${n} of 4`;',
        '}'
    ].join('\n');
    const complete=await run(panels);
    const left=complete.key('Previous page'), right=complete.key('Next page');
    const full=complete.raw('zh_CN').split('\n').flatMap((line,i)=>{
        const [k,v]=line.split('=');
        if(!k.startsWith('script.ui.'))return [line];
        if(k===left)return [];
        return [k+'='+(k===right?'下一页':v.replace(/[A-Za-z]+/g,s=>s==='s'?'s':'项目'+i))];
    }).join('\n');
    let only=full, stable=true;
    for(let i=0;i<3;i++){
        const out=await run(panels,{zh_CN:only});
        stable &&= out.registered('Previous page')===left&&out.registered('Next page')===right&&
            out.zh.get(left)==='Previous page'&&out.zh.get(right)==='下一页';
        only=out.raw('zh_CN');
    }
    check('#330 keep missing page separate even when all sibling UI fields were translated',stable);
    const alt=await run(code.replace('method:"GET"','message:"Test box"'));
    const other=await run(code.replace('sendHttpRequest','otherFunction'));
    check('#224 no suppression based on property names alone', [alt,other].every(r=>r.key(agent)&&r.key(accept)));
};
