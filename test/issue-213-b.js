const vm = require('node:vm');

module.exports = async function trackerLabels(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Routes '+type,description:'Directions',version:[1,0,0],
        uuid:(type==='resources'?'3333':'4444')+'bbbb-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/gh/trackerUI.js'}]});
    const dictionary = [
        'export const IDIOMAS=["de","en"];',
        'export const NOME_DO_IDIOMA={en:"English",de:"Deutsch"};',
        'const NOMES={north:{en:"§bNorth Rail",de:"§bZug"},south:{en:"§bSouthern Rail",de:"§bZug"}};',
        'const TEXTOS={',
        '  "tracker.ligado":{en:"on",de:"an"},"tracker.desligado":{en:"off",de:"aus"},',
        '  "tracker.ligado_cor":{en:"§aon",de:"§aan"},"tracker.desligado_cor":{en:"§8off",de:"§8aus"},',
        '  "tracker.canal_sidebar":{en:"sidebar",de:"liste"},',
        '  "tracker.canal_alt":{en:"Show list",de:"liste"},',
        '  "tracker.agora":{en:"Widget: {canal}",de:"Bereich: {canal}"}',
        '};',
        'export function t(p,id,args){',
        '  let v=TEXTOS[id][p.lang];',
        '  if(args)for(const k of Object.keys(args)) v=v.split(`{${k}}`).join(String(args[k]));',
        '  return v;',
        '}',
        'export function nome(p,id,other){return NOMES[id]?.[p.lang] ?? other;}',
    ].join('\n');
    const shared = 'import {t,nome} from "./i18n.js";\n';
    const ui = shared+[
        'import {ActionFormData} from "@minecraft/server-ui";',
        'function canal(player,id){return t(player,`tracker.canal_${id}`);}',
        'const hudChannel=p=>p.channel;',
        'function stripColor(x){return x.replace(/§./g,"");}',
        'function say(player,msg){player.sendMessage(msg)}',
        'function openSystem(player,system){',
        '  const form=new ActionFormData();',
        '  form.button(`§7${t(player,system.on?"tracker.ligado":"tracker.desligado")}`);',
        '  const on=system.on;',
        '  say(player,`${stripColor(nome(player,system.id,system.name))}: `+t(player,on?"tracker.ligado_cor":"tracker.desligado_cor"));',
        '}',
        'export function openTracker(player,system){',
        '  const next=player.channel,form=new ActionFormData();',
        '  form.button(`§f${canal(player,hudChannel(player))}`);',
        '  form.button(`+ ${nome(player,system.id,system.name)}`);',
        '  say(player,t(player,"tracker.agora",{canal:canal(player,next)}));',
        '  openSystem(player,system);',
        '}',
    ].join('\n');
    const compass = shared+[
        'export function showCompass(player,entries,channel){',
        '  const lines=entries.map(e=>`§8< ${nome(player,e.body.id,e.body.name)} §f${e.d}m`);',
        '  write(player,channel,lines);',
        '}',
        'function write(player,channel,lines){',
        '  if(channel==="side")return player.save(lines);',
        '  player.onScreenDisplay.setActionBar(lines.join(" · "));',
        '}'
    ].join('\n');
    const dir='BP/scripts/gh/';
    const child='RP/subpacks/alt/texts/';
    async function run(history={},opt={},custom=ui,overlay=null){
        const fs=new MemFS([['RP/manifest.json',manifest('resources')],['BP/manifest.json',manifest('data')],
            [dir+'settings.js','export const loaded=true;'], [dir+'ambience.js',compass],[dir+'trackerUI.js',custom],
            [dir+'config.js','export const BODIES=[{id:"north"},{id:"south"}];'],[dir+'i18n.js',dictionary]]);
        for(const [l,v] of Object.entries(history))fs.writeText('RP/texts/'+l+'.lang',v);
        if(overlay!==null){
            const pack=JSON.parse(manifest('resources'));
            pack.subpacks=[{folder_name:'alt',name:'Express',memory_tier:0}];
            fs.writeText('RP/manifest.json',JSON.stringify(pack));
            fs.writeText(child+'en_US.lang','train=Express\n');
            if(overlay)fs.writeText(child+'zh_CN.lang',overlay);
        }
        await NS.runPipeline(fs,{targetLangs:['zh_CN','en_US'],...opt});
        const content=k=>fs.files.get(dir+k+'.js'), raw=l=>fs.files.get('RP/texts/'+l+'.lang');
        const buttons=[], messages=[], bar=[],side=[];
        const env={ActionFormData:class { button(x){buttons.push(x);return this} }};
        const player={lang:'de',channel:'sidebar',sendMessage:x=>messages.push(x),save:x=>side.push(x),
            onScreenDisplay:{setActionBar:x=>bar.push(x)}};
        for(const [file,expose] of [['i18n','t,nome'],['trackerUI','openTracker'],['ambience','showCompass']]){
            const script=content(file).replace(/^import .*;$/gm,'').replace(/^export /gm,'');
            vm.runInNewContext('(function(){\n'+script+'\nObject.assign(globalThis,{'+expose+'});})();',env);
        }
        for(const [id,on,channel] of [['south',true,'sidebar'],['north',false,'alt'],['unknown',false,'alt']]){
            player.channel=channel;env.openTracker(player,{id,on,name:'§bShow list'});
        }
        const data=['south','north','other'].map((id,i)=>({body:{id,name:'§aCustom'},d:i*23}));
        for(const c of ['side','bar'])env.showCompass(player,data,c);
        return {buttons,messages,bar,side,raw,table:l=>NS.parseLang(raw(l)),ui:content('trackerUI'),
            local:NS.parseLang(fs.files.get(child+'zh_CN.lang')||'')};
    }
    const keys=x=>x && typeof x==='object' ? [...(x.translate?[x.translate]:[]),...Object.values(x).flatMap(keys)] : [];
    const a=await run(), en=a.table('en_US');
    const key=v=>[...en].find(([,s])=>s===v)?.[0], north=key('§bNorth Rail'),south=key('§bSouthern Rail');
    const plain=key('Southern Rail'),other=key('North Rail'),on=key('on'),off=key('off');
    const has=(obj,k)=>k&&keys(obj).includes(k);
    check('#213 tracker states by role and plain names by ID, including equal author strings',
        has(a.buttons[2],on)&&has(a.buttons[5],off)&&has(a.buttons[1],south)&&has(a.buttons[4],north)&&
        has(a.messages[1],plain)&&has(a.messages[3],other)&&has(a.messages[1],key('§aon'))&&has(a.messages[3],key('§8off')));
    check('#213 route active channel and notification independently of an equal literal',
        has(a.buttons[0],key('sidebar'))&&has(a.buttons[3],key('Show list'))&&has(a.messages[0],key('sidebar'))&&
        has(a.messages[2],key('Show list')));
    check('#213 keep the custom name out of global matching', keys(a.messages[5]).length===1&&
        a.messages[5].rawtext?.[0].text==='Show list'&&has(a.messages[5],key('§8off')));
    check('#213 preserve compass order, dynamic distances and ordinary scoreboard lines',
        keys(a.bar).join('|')===[south,north].join('|') &&
        a.bar[0].rawtext?.map(v=>v.text||'_').join('')==='§8< _ §f0m · §8< _ §f23m · §8< §aCustom §f46m'&&
        a.side[0].join('/')==='§8< §bZug §f0m/§8< §bZug §f23m/§8< §aCustom §f46m');
    for(const dual of [false,true]){
        const edit=new Map([[north,'§b北线'],[south,'§b南线'],[plain,'南站'],[on,'运行'],[off,null]]);
        let en_US=a.raw('en_US'),zh_CN=a.raw('zh_CN').split('\n').flatMap(row=>{
            const k=row.split('=')[0];
            return !edit.has(k)?[row]:edit.get(k)===null?[]:[k+'='+edit.get(k)];
        }).join('\n');
        let ok=true;
        for(let i=0;i<3;i++){
            const b=await run(dual?{en_US,zh_CN}:{zh_CN}),z=b.table('zh_CN');
            ok &&= has(b.messages[1],plain)&&has(b.messages[3],other)&&z.get(plain)==='南站'&&
                z.get(other)==='北线'&&z.get(on)==='运行'&&z.get(off)==='off'&&b.table('de_DE').get(off)==='aus';
            en_US=b.raw('en_US');zh_CN=b.raw('zh_CN');
        }
        check('#213 derive only untouched plain names and keep state translations across '+(dual?'bilingual':'Chinese-only')+' history',ok);
    }
    const root=a.raw('zh_CN').replace(plain+'=Southern Rail',plain+'=南站')
        .replace(north+'=§bNorth Rail',north+'=§b北线');
    const inherited=await run({zh_CN:root},{},ui,'');
    const overlay='## ==== addon-i18n ==== subpack\n'+north+'=§b区间北线\n'+plain+'=南侧站\t# keep\n';
    const edited=await run({zh_CN:root},{},ui,overlay);
    check('#213 keep an explicit parent short label when an overlay has no short label',
        inherited.local.get(plain)==='南站'&&inherited.local.get(other)==='北线');
    check('#213 derive the local short label from the matching local name only when unedited',
        edited.local.get(plain)==='南侧站'&&edited.local.get(other)==='区间北线');
    const manual=await run({},{scriptLangFields:'de=de_DE,en=en_US'});
    const alien=await run({},{},ui.replace('./i18n.js','./other.js'));
    check('#213 skip manual fields and unrelated imports',![manual.ui,alien.ui].some(v=>v.includes('_trackerName')));
};
