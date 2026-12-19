const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function directoryHistory(NS, MemFS, check) {
    const root = 'BP/scripts/bta/', lang = 'RP/texts/';
    const manifest = (type,n,version = [2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'40620000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'40620000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const groups = [
        ['en','shop',[[377,'black_market','Black Market'],[378,'restaurant','Restaurant'],[379,'cafe','Café']]],
        ['en','job',[[575,'waiter','Waiter'],[576,'driver','Driver'],[577,'security','Security guard'],
            [578,'police','Police officer'],[579,'transporter','Transporter'],[580,'restaurant','Restaurant worker']]],
        ['es','job',[[1497,'waiter','Mesero'],[1498,'driver','Conductor'],[1499,'security','Guardia de seguridad'],
            [1500,'transporter','Transportista'],[1501,'restaurant','Trabajador de restaurante']]],
    ];
    const fields = groups.flatMap(([locale,type,slots]) => slots.map(([i,k,source]) => ({
        i,locale,field:type+'.'+k,source,key:'script.i18n.str_'+i,value:'译文'+i
    })));
    const props = l => Object.fromEntries(fields.filter(x => x.locale === l).map(x => [x.field,x.source]));
    const script = `const EN = ${JSON.stringify(props('en'))};
const ES = ${JSON.stringify(props('es'))};
export function t(p, k) { return (p === 'es' ? ES : EN)[k]; }`;
    const marker = '## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const table = (zh,gap) => 'item.sando:coffee='+(zh?'饮品':'Coffee')+'\n'+marker+
        fields.filter(r => !zh || r.i !== gap).map(r => r.key+'='+(zh?r.value:r.source)).join('\n')+'\n';
    const convert = async (zh,en,src=script,splitNewlines=false,es='item.sando:coffee=Café\n') => {
        const disk = new MemFS([
            ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [root+'i18n.js',src],[root+'shops.js','export const SHOPS = {};'],[root+'jobs.js','export const JOBS = {};'],
            [lang+'es_ES.lang',es],
            [lang+'en_US.lang',en || 'item.sando:coffee=Coffee\n'], [lang+'zh_CN.lang',zh],
        ]);
        await NS.runPipeline(disk,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true,splitNewlines});
        const code = disk.files.get(root+'i18n.js').replace(/^export /gm,'');
        const read = vm.runInNewContext(code+'\n(p,k) => __i18n.M(t(p,k))',{},{timeout:1000});
        return {read,zh:disk.files.get(lang+'zh_CN.lang'),en:disk.files.get(lang+'en_US.lang'),
            es:disk.files.get(lang+'es_ES.lang')};
    };
    for (const bilingual of [true,false]) for (const gap of [0,379,575,579,1497,1500]) {
        let zh = table(true,gap), en = table(false);
        for (let n=0; n<3; n++) {
            const out = await convert(zh,bilingual ? en : null);
            zh = out.zh;
            en = out.en;
            const values = NS.parseLang(zh);
            for (const {i,locale,field,key,source,value} of fields) {
                assert.equal(out.read(locale,field)?.rawtext?.[0].translate,key,field);
                assert.equal(values.get(key),i === gap ? source : value,key);
            }
        }
        check('#389 directory and roles after two reimports, bilingual='+bilingual+', missing='+gap,
            NS.parseLang(zh).get('item.sando:coffee') === '饮品');
    }
    const bilingual = await convert(table(true),table(false),script,true);
    const partial = await convert(bilingual.zh,null,script,true);
    check('#389 split-newline mode keeps the cafe distinct from the drink',
        [bilingual,partial].every(out => out.read('en','shop.cafe').rawtext[0].translate === 'script.i18n.str_379' &&
            NS.parseLang(out.zh).get('script.i18n.str_379') === '译文379'));
    const npcHistory = [
        [394,'realestate','Real Estate Office'],[395,'casino','Casino Cashier'],[396,'jobs','Job Center'],[397,'gang_boss','Gang Boss'],
        [398,'police_chief','Police Chief'],[399,'army_officer','Army Officer'],[400,'casino_boss','Casino Manager'],[401,'coach','Football Coach']
    ];
    const npc = i => 'entity.sando:npc_'+(i === 395?'cashier':'manager')+'.name';
    const slot = i => 'script.i18n.str_'+i;
    const npcScript = 'const EN = '+JSON.stringify(Object.fromEntries(npcHistory.map(([,key,s])=>['shop.'+key,s])))+
        ';\nexport function t(p,k) { return EN[k]; }';
    const legacyTable = (translated,own) => marker + npcHistory.flatMap(([i,,source])=>{
        const rows = [slot(i)+'='+(translated?'商户'+i:source)];
        if (i!==395 && i!==400) return rows;
        return [npc(i)+'='+(translated?'实体'+i:source),...(own?rows:[])];
    }).join('\n')+'\n';
    for (const [own,source] of [[true,true],[false,false],[false,true]]) {
        let zh=legacyTable(true,own), en=legacyTable(false,source);
        for (let n=0;n<2;n++) {
            const out=await convert(zh,en,npcScript);
            zh=out.zh;
            en=out.en;
            for (const [i,key] of npcHistory) {
                const direct = own || (i!==395 && i!==400);
                const id = out.read('en','shop.'+key).rawtext[0].translate;
                assert.equal(id,direct?slot(i):npc(i),key);
                assert.equal(NS.parseLang(zh).get(id),(direct?'商户':'实体')+i);
            }
        }
        check('#389 two imports keep independent casino rows or the original NPC alias, own='+own+', source='+source,
            NS.parseLang(zh).get(npc(395)) === '实体395' && NS.parseLang(zh).get(npc(400)) === '实体400');
    }
    for (const custom of [true,false]) {
        let zh = legacyTable(true,true).replace('商户395','实体395'), en = legacyTable(false,true);
        let es = npc(395)+'=Cajero de prueba\n'+marker+(custom ? slot(395)+'=Caja especial\n' : '');
        for (let i=0;i<2;i++) {
            const out=await convert(zh,en,npcScript,false,es);
            zh=out.zh;
            en=out.en;
            es=out.es;
            const id=out.read('en','shop.casino').rawtext[0].translate;
            assert.equal(id,custom?slot(395):npc(395));
            assert.equal(NS.parseLang(es).get(id),custom?'Caja especial':'Cajero de prueba');
            assert.equal(NS.parseLang(zh).get(slot(395)),'实体395');
        }
        check('#389 keep Spanish NPC labels and distinct captions after two imports, custom='+custom,
            NS.parseLang(es).get(npc(395)) === 'Cajero de prueba');
    }
    const ast = src => acorn.parse(src,{ecmaVersion:'latest',sourceType:'module'});
    const hist = NS.parseLang(table(true)), en = NS.parseLang(table(false));
    const ids = (src,english = en) => NS.btaDirectoryHistory(ast(src),hist,english).flat().map(row => row[0]);
    const cafe = 'script.i18n.str_379', old = new Map(en);
    old.set(cafe,'A different purpose');
    check('#389 conflicting source does not reserve the group',!ids(script,old).includes(cafe) && ids(script,old).length === 11);
    check('#389 modified, duplicate or missing dictionary fields are rejected',
        !ids(script.replace('Café','Coffeehouse')).includes(cafe) &&
        !ids(script.replace('"shop.cafe":','"shop.cafe":"Café","shop.cafe":')).includes(cafe) &&
        !ids(script.replace('shop.cafe','shop.other')).includes(cafe));
    check('#389 require a historical table and the exported translator',
        NS.btaDirectoryHistory(ast(script),new Map(),en).length === 0 && !ids(script.replace('export function','function')).length);
};
