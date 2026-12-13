const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function summonNames(NS, MemFS, check) {
    const bp = 'BP/scripts/player.js', a = 'entity.mod:oak.name', b = 'entity.mod:guide.name';
    const manifest = (type,i) => JSON.stringify({format_version:2,header:{name:type,description:type,version:[1,0,0],
        uuid:'babc0000-1111-2222-3333-44444444444'+i},modules:[{type}]});
    const body = [
        'function spawn(d,t,r){',
        ' d.runCommand(`summon mod:oak ${t.x} ${t.y} ${t.z} ${r.x} ${r.y} minecraft:entity_spawned \\xA7cOak`);',
        ' d.runCommand(`/summon mod:guide ${t.x} ${t.y} ${t.z} ${r.x} ${r.y} minecraft:entity_spawned "§aRoad Guide"`);',
        '}',
    ].join('\n');
    const original = ['§cOak','§aRoad Guide'], labels = ['§c古树','§a向导 甲'];
    async function run({code=body,other=[],en='§cOak',zh='古树',...options}={}) {
        const files = new MemFS([
            ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [bp,code],['RP/texts/en_US.lang',a+'='+en+'\n'+b+'=Road Guide\n'],
            ['RP/texts/zh_CN.lang',(zh?a+'='+zh+'\n':'')+b+'=向导 甲\n'],...other,
        ]);
        const out = await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],fillMissing:true,...options});
        const api = out.manualSession, rows = (api?.ctx.untranslatable || []).filter(u=>u.nameSite?.startsWith('summon['));
        const invoke = async () => {
            const src = await files.readText(bp), commands = [];
            acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
            vm.runInNewContext(src+'\nspawn(d,{x:-1.5,y:12,z:0},{x:90,y:-45});',{d:{runCommand(c){commands.push(c);}}},{timeout:1000});
            return commands;
        };
        return {files,api,rows,invoke,out};
    }
    const expected = ([x,y]) => [
        'summon mod:oak -1.5 12 0 90 -45 minecraft:entity_spawned '+(/\s/.test(x)?'"'+x+'"':x),
        '/summon mod:guide -1.5 12 0 90 -45 minecraft:entity_spawned "'+y+'"',
    ];
    const fresh = await run(), fixed = await run({bakeZh:true});
    check('#225 export only literal summon names as editable fields',fresh.rows.length===2 &&
        fresh.rows.every((r,i)=>r.text===original[i]) && (await fresh.files.readText(bp))===body);
    check('#225 plain strings use matching entity resources, preserving command arguments',
        JSON.stringify(await fixed.invoke())===JSON.stringify(expected(labels)));
    check('#225 both editable fields remain available after baking',fixed.rows.length===2);
    if (fixed.rows.length===2) {
        const {api,rows,files} = fixed;
        const csv = data => data.map(row=>row.map(x=>'"'+x.replaceAll('"','""')+'"').join(',')).join('\r\n');
        const edit = tr => api.importCsv(csv([['ref','file','where','text','translation'],
            ...rows.map((u,i)=>['F|'+(91+i),bp,u.where,u.text,tr[i]])]));
        check('#225 sheet reflects fixed values without counting manual edits',api.edits===0 &&
            rows.every((u,i)=>api.getText(u.ref)===labels[i]) && fixed.out.workbook['untranslatable.csv'].includes(labels[1]));
        for (const invalid of [['§c"New"','§aNew\nGuest'],['§aTree','§aBad\\Name']]) {
            assert.equal(edit(invalid).applied,0);
            assert.deepEqual(await fixed.invoke(),expected(labels));
        }
        const next = ['§cOak Spirit','§a`${name}'];
        const result = edit(next);
        assert.equal((await api.applyTo(files)).missed,0);
        assert.deepEqual(await fixed.invoke(),expected(next));
        check('#225 CSV restores sites by ID, escapes templates and adds quotes only as needed',result.applied===2);
        rows.forEach((u,i)=>api.setValue(u.ref,labels[i]));
        assert.equal((await api.applyTo(files)).missed,0);
        assert.deepEqual(await fixed.invoke(),expected(labels));
        check('#225 repeat edit restores initial quote style and prefilled text',api.edits===0);
    }
    for (const [i,options] of [{en:'Special Oak'},{zh:''},{zh:'§b冲突'},{bakeLang:{[a]:'§cBad"Name'}},
        {other:[['BP/scripts/read.js','function use(e){return e.nameTag==="\\xA7cOak"}']]},
        {other:[['BP/functions/check.mcfunction','say @e[name=§cOak]']]}].entries()) {
        const r = await run({bakeZh:true,...options});
        check('#225 independent fallback for missing, conflicting or referenced names '+i,
            JSON.stringify(await r.invoke())===JSON.stringify(expected([original[0],labels[1]])) && (i<4||r.rows.length===1));
    }
    const disabled = await run({bakeZh:true,injectRuntime:false});
    check('#225 runtime disabled keeps the original names and manual entries',disabled.rows.length===2 &&
        JSON.stringify(await disabled.invoke())===JSON.stringify(expected(original)));
    const ambiguous = await run({bakeZh:true,other:[['RP2/manifest.json',manifest('resources',3)],
        ['RP2/texts/zh_CN.lang',a+'=别处\n']]});
    check('#225 a second owner cannot replace an entity name',
        JSON.stringify(await ambiguous.invoke())===JSON.stringify(expected([original[0],labels[1]])));
    const controls = [
        body.replaceAll('minecraft:entity_spawned','mod:other'),
        body.replaceAll('runCommand','log'),
        body.replaceAll('${r.y}','${r.z}'),
        body.replaceAll('minecraft:entity_spawned ','minecraft:entity_spawned ${t.name}'),
        body+'\n'+body.replace('function spawn','function other'),
    ];
    for (const [i,code] of controls.entries()) {
        check('#225 reject uncertain positions, dynamic names and ambiguous IDs '+i,(await run({code,bakeZh:true})).rows.length===0);
    }
};
