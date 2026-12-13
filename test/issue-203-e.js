const vm = require('node:vm');

module.exports = async function gangLabels(NS, MemFS, check) {
    const scripts = {
        'bta/bod': [
            'import {STRINGS} from "./i18n.js";',
            'export const GANG_NAMES={vipers:"Oranges",reyes:"Pears",azules:"Cherries"};',
            'const GANG_COLOR={vipers:"§a",reyes:"§c",azules:"§9"};',
            'const L=k=>STRINGS[language][k];',
            'export function labelFor(e){const g=e.group, leader=e.leader;',
            ' return GANG_COLOR[g]+(leader?"★ "+L("role.gang_leader")+" · ":L("role.gang")+" · ")+GANG_NAMES[g]}',
            'export function setLabel(e){e.setDynamicProperty("bta:label",labelFor(e));e.nameTag=labelFor(e)}',
        ].join('\n'),
        'bta/i18n': [
            'const EN={"role.gang":"Member","role.gang_leader":"Captain"};',
            'const ES={"role.gang":"Miembro","role.gang_leader":"Capitán"};',
            'export const STRINGS={en:EN,es:ES};',
        ].join('\n'),
        'bod/sando/warfare': 'export function refresh(s,owned){s.nameTag=owned?s.custom:dp(s,"bta:label","")}',
        'bta/skylife': 'export function restore(e,n){const label=e.getDynamicProperty("bta:label"); if(label){n.nameTag=label;n.setDynamicProperty("bta:label",label)}}',
    };
    const file = id => 'BP/scripts/'+id+'.js';
    async function convert(opts={}, change={}, texts=[]) {
        const mem = new MemFS([
            ['BP/manifest.json',JSON.stringify({format_version:2,header:{name:'Fruit',description:'Fruit groups',
                uuid:'00112233-1111-2222-3333-444444444444',version:[2,7,0]},modules:[{type:'data'}]})],
            ...Object.entries({...scripts,...change}).map(([id,s]) => [file(id),s]),
            ...texts,
        ]);
        const res = await NS.runPipeline(mem,opts);
        const fields = res.ctx.untranslatable.filter(u => u.nameSite?.startsWith('gang.'));
        const run = async language => {
            // Register both saved-label consumers before loading the provider.
            let code = '';
            for (const [id,names] of [['bod/sando/warfare','refresh'],['bta/skylife','restore'],['bta/i18n','STRINGS'],['bta/bod','GANG_NAMES,setLabel']]) {
                const js = await mem.readText(file(id));
                acorn.parse(js,{ecmaVersion:'latest',sourceType:'module'});
                code += '{'+js.replace(/^import .*$/gm,'').replaceAll('export ','')+'\nObject.assign(globalThis,{'+names+'})}\n';
            }
            code += [
                'const dp=(e,k)=>e[k], entity=()=>({setDynamicProperty(k,v){this[k]=v},getDynamicProperty(k){return this[k]}});',
                'const a=Object.assign(entity(),{group:"vipers",leader:true}), b=entity();setLabel(a);',
                'const direct=a.nameTag; a.nameTag="";refresh(a,false);restore(a,b);',
                'const c=Object.assign(entity(),{custom:a["bta:label"]});refresh(c,true);',
                'const extra={"bta:label":"other · Oranges"};refresh(extra,false);',
                'JSON.stringify([direct,a.nameTag,b.nameTag,a["bta:label"],b["bta:label"],GANG_NAMES.vipers,c.nameTag,extra.nameTag]);',
            ].join('\n');
            return JSON.parse(vm.runInNewContext(code,{language},{timeout:2000}));
        };
        return {mem,res,fields,run};
    }
    const {fields,mem,res,run} = await convert();
    const matches = (values,original,visible) => values.slice(0,3).every(s=>s===visible) &&
        [3,4,6].every(i=>values[i]===original) && values[5]==='Oranges' && values[7]==='other · Oranges';
    const es='§a★ Capitán · Oranges', en='§a★ Captain · Oranges';
    check('#203 three group names and four author roles stay editable as plain text',
        fields.length===7 && new Set(fields.map(f=>f.where)).size===7 && matches(await run('es'),es,es));
    if (fields.length!==7) return;
    const api=res.manualSession, before=await mem.readText(file('bta/bod'));
    const input = items => ['ref,file,where,text,translation',...items.map(([id,text])=>{
        const u=fields.find(u=>u.nameSite==='gang.'+id);
        return ['F|812',u.file,u.where,u.text,text].join(',');
    })].join('\r\n');
    const bad=api.importCsv(input([['vipers','§e改变颜色'],['EN.gang','%1$s']]));
    const tr=api.importCsv(input([['vipers','甜橙'],['ES.gang_leader','领队']]));
    const r=await api.applyTo(mem);
    check('#203 direct, refreshed and restored labels share edits without changing the saved name or the owned branch',
        bad.skipped===2 && tr.applied===2 && !r.missed && matches(await run('es'),es,'§a★ 领队 · 甜橙') &&
        matches(await run('en'),en,'§a★ Captain · 甜橙'));
    api.importCsv(input([['vipers','Oranges'],['ES.gang_leader','Capitán']]));
    await api.applyTo(mem);
    check('#203 reverting the display edits restores the module exactly',await mem.readText(file('bta/bod'))===before);
    const k=res.ctx.dedupe.get('script\u0000Oranges');
    const baked=await convert({bakeZh:true,bakeLang:{[k]:'橙组'}});
    check('#203 baked names come from the original field and remain plain strings',
        !!k && matches(await baked.run('en'),en,'§a★ Captain · 橙组'));
    const identity=await convert({}, {'bta/bod':scripts['bta/bod']+'\nexport const test=e=>e.nameTag==="Oranges";'});
    const mismatch=await convert({}, {'bta/skylife':scripts['bta/skylife'].replace('getDynamicProperty("bta:label")','getDynamicProperty("other")')});
    check('#203 extra identity reads or a different saved property disable the display adapter',
        !identity.fields.length && !mismatch.fields.length && !(await identity.mem.readText(file('bta/bod'))).includes('_gangLabels'));
    const roleKeys = [953,954,1847,1848].map(i=>'script.i18n.str_'+i);
    const titles = ['Gang','Gang leader','Pandilla','Líder de pandilla'];
    const dictionary = scripts['bta/i18n'].replace('Member',titles[0]).replace('Captain',titles[1])
        .replace('Miembro',titles[2]).replace('Capitán',titles[3]);
    const partial = async (slot, conflict=false) => {
        const header='## ==== addon-i18n ====\n';
        const rp=JSON.stringify({format_version:2,header:{name:'Fruit',description:'Fruit texts',
            uuid:'00112233-1111-2222-3333-555555555555',version:[2,7,0]},modules:[{type:'resources'}]});
        const zh=roleKeys.map((k,i)=>i===slot?'':k+'=标记'+i+'\n').join('');
        return convert({bakeZh:true},{'bta/i18n':dictionary},[
            ['RP/manifest.json',rp],['RP/texts/zh_CN.lang',header+zh],
            ['RP/texts/en_US.lang',conflict?header+roleKeys[slot]+'=Unrelated\n':'pack.name=Fruit\n'],
        ]);
    };
    for (const i of [0,1,2,3]) {
        const test=await partial(i);
        const enMap=NS.parseLang(await test.mem.readText('RP/texts/en_US.lang'));
        const zhMap=NS.parseLang(await test.mem.readText('RP/texts/zh_CN.lang'));
        const k=roleKeys[i], owner=test.res.ctx.keyFiles.get(k);
        check('#312 missing role '+i+' keeps its dictionary identity and source fallback',
            owner?.has(file('bta/i18n')) && enMap.get(k)===titles[i] && zhMap.get(k)===titles[i] &&
            test.res.ctx.dedupe.get('script\u0000'+titles[i])===k);
    }
    const conflict=await partial(1,true);
    check('#312 do not claim a role key with a different supplied source',
        !conflict.res.ctx.btaPinnedScriptKeys?.has(roleKeys[1]));
};
