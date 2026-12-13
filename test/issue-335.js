const vm = require('node:vm');

module.exports = async function songNames(NS, MemFS, check) {
    const file = 'BP/scripts/radio.js';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Radio '+type,description:'Station controls',version:[1,0,0],
        uuid:(type==='data'?'1222':'2333')+'abcd-abcd-4321-aaaa-0123456789ab'
    },modules:type==='data'?[{type},{type:'script',language:'javascript',entry:'scripts/radio.js'}]:[{type}]});
    const code = [
        'import {world as storage} from "@minecraft/server";',
        'import {CustomForm as Menu} from "@minecraft/server-ui";',
        'function controls(p){',
        ' const panel=new Menu(p,"Radio");',
        ' panel.label("Recently added"); panel.label("No track");',
        ' const label=p.currentSongName;',
        ' panel.label(`Control ${label}`);',
        ' return [p.songInterval,p.currentSongEvents,p.songTick,label];',
        '}',
        'function perform(p){',
        ' const title=p.currentSongName ?? "No track";',
        ' if(p.songInterval&&p.currentSongEvents){',
        '  p.onScreenDisplay.setActionBar(`Listening to ${title} at ${p.songTick}`);',
        '  p.sendMessage(`Other ${title}`);',
        '  { const title="Recently added"; p.onScreenDisplay.setActionBar(`Filter ${title}`); }',
        ' }',
        ' return title;',
        '}',
        'function save(id,title,cb){',
        ' const data=api.sendMidiRequest(id,cb);',
        ' storage.setDynamicProperty(`track.${title}.part`,data);',
        '}',
        'function fetchTrack(p,row){',
        ' save(row.id,row.title,n=>{',
        '  p.onScreenDisplay.setActionBar(`Receiving ${row.title} (${n}%)`);',
        '  {const row={title:"Recently added"};p.onScreenDisplay.setActionBar(`Sorting by ${row.title}`);}',
        ' });',
        '}',
        'function other(p){',
        ' const name=p.currentSongName;',
        ' p.onScreenDisplay.setActionBar(`Attribute ${name}`);',
        '}'
    ].join('\n');
    const generate=async (lang={},opts={})=>{
        const fs=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,code]]);
        for (const [l,v] of Object.entries(lang)) fs.writeText('RP/texts/'+l+'.lang',v);
        await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],...opts});
        const raw=l=>fs.files.get('RP/texts/'+l+'.lang'),en=NS.parseLang(raw('en_US'));
        const key=text=>[...en].find(([,v])=>v===text)?.[0];
        return {script:fs.files.get(file),raw,key};
    };
    function execute(out,name) {
        const labels=[],bars=[],messages=[],calls=[];
        let reads=0,fields=0;
        const p={get currentSongName(){reads++;return name},songInterval:41,currentSongEvents:[],songTick:53,
            onScreenDisplay:{setActionBar:v=>bars.push(v)},sendMessage:v=>messages.push(v)};
        const env={Menu:class{label(v){labels.push(v)}},storage:{setDynamicProperty:(...v)=>calls.push(v)},
            api:{sendMidiRequest(id,cb){calls.push([id]);cb(65);return 'ok'}}};
        globalThis.acorn.parse(out.script,{ecmaVersion:'latest',sourceType:'module'});
        vm.runInNewContext(out.script.replace(/^import .*;$/gm,''),env);
        const r=env.controls(p),title=env.perform(p);
        env.fetchTrack(p,{id:86,get title(){fields++;return name}});
        env.other({currentSongName:'Recently added',onScreenDisplay:p.onScreenDisplay});
        return {r,title,reads,fields,labels,bars,messages,calls};
    }
    const first=v=>v.rawtext.find(x=>x.translate),arg=v=>first(v).with.rawtext[0];
    const fresh=await generate(),real='Recently added',missing='No track',sort=fresh.key(real),unknown=fresh.key(missing);
    const x=execute(fresh,real);
    check('#335 preserve names on manager and playback, preserve statement and parameter order',
        arg(x.labels[2]).text===real&&arg(x.bars[0]).text===real&&first(x.bars[0]).with.rawtext[1].text==='53'&&
        first(x.bars[0]).translate===fresh.key('Listening to %1$s at %2$s'));
    check('#335 download display does not translate a track title or alter progress and storage',
        arg(x.bars[2]).text===real&&first(x.bars[2]).with.rawtext[1].text==='65%'&&
        x.fields===2&&JSON.stringify(x.calls)===JSON.stringify([[86],['track.'+real+'.part','ok']]));
    check('#335 controls, shadowed variables and non-player data still use the runtime',
        !!sort&&first(x.labels[0]).translate===sort&&[x.bars[1],x.bars[3],x.bars[4],x.messages[0]].every(v=>first(arg(v)).translate===sort));
    const names=[undefined,null,missing,real,'  §bNotes 25%  ', ''];
    check('#335 distinguish a missing title from an actual track named like the fallback, read once per site',
        !!unknown&&names.every(name=>{
            const a=execute(fresh,name),slot=arg(a.bars[0]);
            return a.reads===2&&a.title===(name??missing)&&a.r[3]===name&&
                (name==null?first(slot).translate===unknown:slot.text===name);
        }));
    const off=await generate({},{injectRuntime:false});
    check('#335 disabled runtime leaves original field reads and interpolation intact',
        off.script.includes('const title=p.currentSongName ?? "No track"')&&off.script.includes('`Control ${label}`'));
    for(const bilingual of [true,false]){
        let en=fresh.raw('en_US'),zh=fresh.raw('zh_CN').split('\n').flatMap(line=>{
            const [k]=line.split('=');
            if(k===fresh.key('Control %1$s'))return [];
            return [k===sort?k+'=最近添加':k===unknown?k+'=没有曲目':line];
        }).join('\n'),ok=true;
        for(let i=0;i<3;i++){
            const out=await generate({zh_CN:zh,...(bilingual?{en_US:en}:{})}),a=execute(out,real);
            en=out.raw('en_US');zh=out.raw('zh_CN');
            const lang=NS.parseLang(zh);
            ok &&= out.key(real)===sort&&lang.get(sort)==='最近添加'&&lang.get(unknown)==='没有曲目'&&
                [a.labels[2],a.bars[0],a.bars[2]].every(v=>arg(v).text===real)&&first(arg(a.bars[1])).translate===sort;
        }
        check('#335 retain control translations and literal titles after three reimports '+(bilingual?'bi':'zh'),ok);
    }
};
