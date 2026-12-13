const vm = require('node:vm');

module.exports = async function languagePicker(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Sample '+type,description:'Settings',version:[1,0,0],
        uuid:(type==='resources'?'2222':'1111')+'0000-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/picker.js'}]});
    const src = [
        'export const IDIOMAS = ["fr","en","de"];',
        'export const NOME_DO_IDIOMA = {de:"Deutsch",fr:"Français",en:"English"};',
        'const message = {fr:"Bonsoir",en:"Good evening",de:"Guten Abend"};',
        'export function show(active){',
        '  const form = new ActionFormData();',
        '  for(const code of IDIOMAS) form.button(code===active',
        '    ? `§a+ §f${NOME_DO_IDIOMA[code]}` : `§8- §7${NOME_DO_IDIOMA[code]}`);',
        '  form.title(message[active]);',
        '}',
    ].join('\n');
    const run = async (options={}, previous={}, code=src) => {
        const file='BP/scripts/picker.js';
        const mem = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,code]]);
        for (const [l,raw] of Object.entries(previous)) mem.writeText('RP/texts/'+l+'.lang',raw);
        await NS.runPipeline(mem,{sourceLang:'en_US',targetLangs:['en_US','zh_CN'],...options});
        const output = await mem.readText(file);
        const raw = lang => mem.files.get('RP/texts/'+lang+'.lang');
        const table = l=>NS.parseLang(raw(l));
        const env={};
        vm.runInNewContext(output.replace(/^export /gm,''),env);
        const display = active=>{
            const buttons=[], titles=[];
            env.ActionFormData=class {
                button(b){ buttons.push(b);return this; }
                title(t){ titles.push(t);return this; }
            };
            env.show(active);
            const keys = v=>v && typeof v==='object'?[...(v.translate?[v.translate]:[]),...Object.values(v).flatMap(keys)]:[];
            const render = (x,m)=>typeof x==='string'?x:x.translate?m.get(x.translate):(x.rawtext||[]).map(p=>p.text||render(p,m)).join('');
            return {keys:keys(buttons),title:keys(titles)[0],rows:l=>buttons.map(b=>render(b,table(l)))};
        };
        return {raw,table,display,output};
    };
    const fresh=await run(), de=fresh.display('de'), en=fresh.display('en'), fr=fresh.display('fr');
    check('#212 simultaneous choices have separate identities, including a non-source first option',
        de.keys.length===3 && new Set(de.keys).size===3 && de.keys.join()===en.keys.join() &&
        de.keys[1]==='script.picker.str' && de.rows('zh_CN').join('|')==='§8- §7Français|§8- §7English|§a+ §fDeutsch');
    check('#212 keep the next parallel message and current selection',
        fr.title==='script.picker.str_1' && fr.title===de.title && fr.title===en.title &&
        fresh.table('de_DE').get(fr.title)==='Guten Abend' && fr.rows('fr_FR')[0]==='§a+ §fFrançais' &&
        en.rows('de_DE')[1]==='§a+ §fEnglish');
    const legacy=await run({scriptLangFields:'fr=fr_FR,en=en_US,de=de_DE'});
    check('#212 respect an explicit grouping and reject unpaired or incomplete lists',
        new Set(legacy.display('de').keys).size===1 &&
        new Set((await run({}, {},src.replace('export const IDIOMAS','const IDIOMAS'))).display('de').keys).size===1 &&
        new Set((await run({}, {},src.replace('["fr","en","de"]','["fr","en","de","it"]'))).display('fr').keys).size===1);
    const old = {};
    for (const l of ['en_US','zh_CN','fr_FR','de_DE']) old[l]=legacy.raw(l);
    old.zh_CN=old.zh_CN.replace('=English','=英语').replace('=Good evening','=晚上好');
    old.de_DE=old.de_DE.replace('=Deutsch','=Local edit');
    const upgraded=await run({},old);
    check('#212 repair an exact generated alias, preserve a translated source and a local override',
        upgraded.display('en').rows('fr_FR')[1]==='§a+ §fEnglish' &&
        upgraded.display('en').rows('de_DE')[1]==='§a+ §fLocal edit' &&
        upgraded.display('en').rows('zh_CN')[1]==='§a+ §f英语' && upgraded.table('zh_CN').get(de.title)==='晚上好');
    const edited=upgraded.raw('zh_CN').replace('=Français','=法语').replace('=Deutsch','=德语');
    for (const bi of [true,false]) {
        let state=upgraded, zh=edited;
        for(let r=0;r<3;r++){
            state=await run({},bi?{en_US:state.raw('en_US'),zh_CN:zh}:{zh_CN:zh});
            zh=state.raw('zh_CN');
        }
        check('#212 independent translations survive repeated '+(bi?'bilingual':'Chinese-only')+' feedback',
            state.display('fr').keys.join()===fr.keys.join() && state.display('fr').rows('zh_CN').join('|')==='§a+ §f法语|§8- §7英语|§8- §7德语' &&
            state.table('zh_CN').get(de.title)==='晚上好');
    }
    const gap=await run({}, {zh_CN:edited.split('\n').filter(l=>!l.endsWith('=德语')).join('\n')});
    check('#212 removing one translation only falls back for that option',
        gap.display('en').rows('zh_CN').join('|')==='§8- §7法语|§a+ §f英语|§8- §7Deutsch');
};
