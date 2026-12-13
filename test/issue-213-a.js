const vm = require('node:vm');

module.exports = async function namedMessages(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Reader '+type,description:'Captions',version:[1,0,0],
        uuid:(type==='resources'?'3333':'4444')+'aaaa-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/gh/settings.js'}]});
    const folder='BP/scripts/gh/', file=folder+'i18n.js';
    const source=[
        'export const IDIOMAS=["de","en"];',
        'export const NOME_DO_IDIOMA={de:"Deutsch",en:"English"};',
        'const TEXTOS={',
        ' "header":{en:"§lOur survey",de:"§lUnsere Umfrage"},',
        ' "east":{en:"§7East route: {s}s",de:"§7Ostroute: {s}s"},',
        ' "west":{en:"§7West route: {s}s",de:"§7Westroute: {s}s"},',
        ' "totals":{en:"§7Selected {n} of {total} routes",de:"§7Von {total} Routen sind {n} ausgewählt"},',
        ' "point":{en:"Location {x} / {z}",de:"Position {x} / {z}"},',
        ' "more":{en:"Return to menu",de:"Zurück zum Menü"}',
        '};',
        'export function t(p,k,args){',
        ' const row=TEXTOS[k]; if(!row)return "["+k+"]"; let text=row[p.lang]??row.en;',
        ' if(args)for(const n of Object.keys(args)) text=text.split(`{${n}}`).join(String(args[n]));',
        ' return text;',
        '}',
        'export function announce(p,k,args){p.sendMessage(t(p,k,args));}',
    ].join('\n');
    const run=async (old={},code=source,opts={},child='')=>{
        const mem=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,code],[folder+'settings.js','import {announce} from "./i18n.js";\nexport function show(p){announce(p,"header");}']]);
        for(const [lang,v]of Object.entries(old))mem.writeText('RP/texts/'+lang+'.lang',v);
        const local='RP/subpacks/alt/texts/';
        if(child){
            const desc=JSON.parse(manifest('resources'));
            desc.subpacks=[{folder_name:'alt',name:'Variant',memory_tier:0}];
            mem.writeText('RP/manifest.json',JSON.stringify(desc));
            mem.writeText(local+'en_US.lang','menu=Info\n');
            mem.writeText(local+'zh_CN.lang',child);
        }
        await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...opts});
        const script=mem.files.get(file);
        const env={};
        vm.runInNewContext(script.replace(/^export /gm,''),env);
        const read=l=>mem.files.get('RP/texts/'+l+'.lang');
        const say=(lang,field,values)=>{
            let sent;
            env.announce({lang,sendMessage:m=>{sent=m;}},field,values);
            const row=sent?.rawtext?.find(n=>n.translate);
            const params=row?.with?.rawtext?.map(p=>p.text);
            return [row?.translate,params?.join('|'),sent];
        };
        return {say,zh:read('zh_CN'),en:read('en_US'),table:l=>NS.parseLang(read(l)),local:mem.files.get(local+'zh_CN.lang')};
    };
    const a=await run();
    const find=part=>[...a.table('en_US')].find(([,v])=>v.includes(part))?.[0];
    const east=find('East route:'),west=find('West route:'),counts=find('Selected'),point=find('Location ');
    check('#213 register the original dictionary rows with ordered named slots',
        a.table('en_US').get(counts)==='§7Selected %1$s of %2$s routes' &&
        a.table('de_DE').get(counts)==='§7Von %2$s Routen sind %1$s ausgewählt' &&
        a.table('zh_CN').get(east)==='§7East route: %1$ss');
    check('#213 use actual interpolation and reorder captures for each author language',
        ['en','de','invalid'].every(l=>{
            const [k,args]=a.say(l,'totals',{n:0,total:13});
            const [time,duration]=a.say(l,'east',{s:8});
            return k===counts && args==='0|13' && time===east && duration==='8';
        }) && a.say('en','missing',{})[2]==='[missing]');
    const edit = (raw,values)=>raw.split('\n').flatMap(line=>{
        const k=line.slice(0,line.indexOf('='));
        return !values.has(k)?[line]:values.get(k)==null?[]:[k+'='+values.get(k)];
    }).join('\n');
    const labels=new Map([[east,'§7东线 {s} 秒'],[west,'§7西线 {s} 秒'],
        [counts,'总数 {total}，选择 {n}，进度 25%'],[point,'位置 {z} / {x}']]);
    const history=edit(a.zh,labels);
    const english=edit(a.en,new Map([[east,'§7East route: {s}s'],[west,'§7West route: {s}s'],
        [counts,'§7Selected {n} of {total} routes'],[point,'Location {x} / {z}']]));
    for(const dual of [true,false]){
        let zh=history,en=english,ok=true;
        for(let i=0;i<3;i++){
            const out=await run(dual?{zh_CN:zh,en_US:en}:{zh_CN:zh});
            const [k,values]=out.say('de','point',{x:-93,z:84});
            ok &&= k===point && values==='-93|84' && out.table('zh_CN').get(counts)==='总数 %2$s，选择 %1$s，进度 25%%' &&
                out.table('zh_CN').get(point)==='位置 %2$s / %1$s' && out.table('zh_CN').get(west)==='§7西线 %1$s 秒';
            zh=out.zh;en=out.en;
        }
        check('#213 keep old slots and edited translations through repeated '+(dual?'bilingual':'Chinese-only')+' input',ok);
    }
    for(const [missing,keep,field] of [[west,east,'east'],[east,west,'west']]){
        let zh=edit(history,new Map([[missing,null]])),ok=true;
        for(let i=0;i<3;i++){
            const r=await run({zh_CN:zh});
            const [k,args]=r.say('de',field,{s:16});
            ok &&= k===keep && args==='16' && r.table('zh_CN').get(keep)===labels.get(keep).replace('{s}','%1$s') &&
                r.table('zh_CN').get(missing)===a.table('en_US').get(missing);
            zh=r.zh;
        }
        check('#213 removing one matching shape keeps '+field+' independent',ok);
    }
    const local='## ==== addon-i18n ==== subpack\r\n'+west+'=本地 {s} 秒\t# 保留 {s}\r\n';
    const annotated=await run({zh_CN:history},source,{},local);
    check('#213 keep the local translation and comment when upgrading a subpack parameter',
        annotated.local.startsWith(local.replace('本地 {s}','本地 %1$s')));
    const changed=await run({},source.replace('Ostroute: {s}','Ostroute: {other}'));
    const manual=await run({},source,{scriptLangFields:'en=en_US,de=de_DE'});
    const foreign=await run({},source.replaceAll('TEXTOS','OTHER'));
    check('#213 do not infer arguments for incompatible rows, manual grouping or another dictionary',
        [changed,manual,foreign].every(r=>r.table('en_US').get(east)==='§7East route: {s}s'));
};
