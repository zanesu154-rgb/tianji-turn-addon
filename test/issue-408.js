const assert = require('node:assert/strict');

module.exports = async function choiceHistory(NS, MemFS, check) {
    const rp = 'RP/texts/', scripts = 'BP/scripts/';
    const manifest = (type, n, version = [2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'84080000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'84080000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const marker = '## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const names = (prefix,n) => Array.from({length:n}, (_,i) => prefix+' '+String.fromCharCode(65+Math.floor(i/26),65+i%26));
    const a = names('First',24), b = names('Second',78);
    const teams = ['fc_barcelona','ac_milan','inter_milan','real_madrid','atletico_madrid',
        'manchester_city','manchester_united','borussia_dortmund','bayern_munich',
        'south_korea','south_africa','ivory_coast','cape_verde','new_zealand','saudi_arabia'];
    const ball = 'ball/core.js', point = 'bta/npcpoints.js';
    const kits = Object.fromEntries(teams.map((id, i) => [id, a[i+7]]));
    const traits = {
        'sando:trionda_2026':{name:a[3],nameEn:a[3]},
        'sando:champions_league_ball':{name:a[4]},
        'sando:champions_league_black_ball':{name:a[5],nameEn:a[6]},
    };
    const field = (k,v) => 'export const '+k+' = '+JSON.stringify(v)+';\n';
    const soccer = field('start',a.slice(0,3)) + field('BALL_TRAITS',traits) +
        'export function prettyKit(id) { const special = '+JSON.stringify(kits)+'; return special[id]; }\n' +
        field('last',a.slice(22));
    const pair = (id,i) => [id,b[i],b[i+1]];
    const people = field('first',b.slice(0,16)) +
        field('SHOP_KINDS',[pair('bank',16),pair('hospital',18),pair('jobs',20),['police_chief',b[22]],pair('dispatcher',23)]) +
        field('CASINO',['cashier','gambler','manager','receptionist','exchange'].map((id,i) => pair('sando:npc_'+id,25+i*2))) +
        field('TYPES',{civ:b.slice(35,37),merchant:b.slice(37,38),extra:b.slice(38,51),
            casino:b.slice(51,53),dancers:b.slice(53,55),fans:b.slice(55,57)}) + field('last',b.slice(57));
    const entity = [ ['trionda_2026',a[3],a[3]], ['npc_gambler',b[27],b[28]],
        ['npc_receptionist',b[31],b[32]], ['dancers',b[53],b[53]] ];
    const key = (base,i) => 'script.'+base+'.str'+(i?'_'+i:'');
    const id = s => 'entity.sando:'+s+'.name';
    const shared = n => entity.map(x => id(x[0])+'='+(n?x[n]:'公用 '+x[0])+'\n').join('');
    const rows = [['core',a],['npcpoints',b]].flatMap(([base,labels])=>labels.map((s,i)=>[key(base,i),s]));
    const old = (skip = [], edits = new Map()) => marker+rows.map(([k],i) => skip.includes(k) ? '' : k+'='+(edits.get(k) || '译名'+i)+'\n').join('')+shared(0);
    const en = shared(1)+marker+rows.map(([k,s]) => k+'='+s+'\n').join('');
    const run = async (zh,source=shared(1),version,code=soccer) => {
        const disk = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [scripts+ball,code],[scripts+point,people],[rp+'zh_CN.lang',zh],[rp+'en_US.lang',source],[rp+'es_ES.lang',shared(2)]]);
        const {ctx} = await NS.runPipeline(disk,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
        const read = file => {
            const code = disk.files.get(scripts+file);
            const line = code.split('\n').find(s => s.startsWith('__i18n.reg('));
            assert.ok(line,file);
            return new Map(JSON.parse('['+line.slice(11,-2)+']')[0]);
        };
        const output = disk.files.get(rp+'zh_CN.lang');
        return {core:read(ball), npc:read(point), values:NS.parseLang(output), zh:output, plan:ctx.alignPlan};
    };
    const aliases = new Map([[a[3],id('trionda_2026')],[b[27],id('npc_gambler')],[b[28],id('npc_gambler')],
        [b[31],id('npc_receptionist')],[b[32],id('npc_receptionist')],[b[53],id('dancers')]]);
    const missing = rows.filter(([,s]) => aliases.has(s)).map(([k])=>k);
    function verify(out, initial, skip) {
        const current = NS.parseLang(initial);
        for (const [k,s] of rows) {
            const expected = skip.includes(k) && aliases.get(s) || k;
            assert.equal((k.startsWith('script.core.') ? out.core : out.npc).get(s), expected, s);
            assert.equal(out.values.get(expected), current.get(expected) || s, k);
        }
    }
    const at = (a,b) => [...a.map(i => key('core',i)), ...b.map(i => key('npcpoints',i))];
    let rounds = 0;
    for (const gaps of [[],at([7],[18,33,55]),at([5],[19,34,56]),at([7,8],[18,19,33,34]),at([0],[0])]) {
        const skip = [...missing, ...gaps];
        const initial = old(skip, new Map([[key('core',9),'球衣手改 75%% $1'],[key('npcpoints',20),'自选名称']]));
        const first = await run(initial);
        verify(first, initial, skip);
        verify(await run(first.zh), initial, skip);
        rounds += 2;
    }
    check('#408 mixed imports preserve both menus and keep missing names in their own positions',rounds === 10);
    const heads = old(missing, new Map([[key('core',0),a[0]],[key('npcpoints',0),b[0]]]));
    const unchanged = await run(heads);
    verify(unchanged,heads,missing);
    check('#408 exact matches at the start of a list keep the same menu positions',
        unchanged.core.get(a[7]) === key('core',7) && unchanged.npc.get(b[18]) === key('npcpoints',18));
    const stale = new Map([[key('core',3),a[20]],[key('npcpoints',27),b[17]],[key('npcpoints',28),b[26]],
        [key('npcpoints',31),b[33]],[key('npcpoints',32),b[37]],[key('npcpoints',53),b[56]]]);
    const repaired = await run(old([],stale));
    verify(repaired,old(missing),missing);
    verify(await run(repaired.zh),old(missing),missing);
    check('#408 a source left in a verified entity slot cannot take over a translated choice',
        repaired.core.get(a[20]) === key('core',20) && repaired.npc.get(b[37]) === key('npcpoints',37));
    const manual = old();
    const both = await run(manual,en);
    verify(both,manual,[]);
    verify(await run(both.zh),manual,[]);
    check('#408 dedicated edits survive a bilingual import followed by a Chinese-only import',
        both.core.get(a[3]) === key('core',3) && both.npc.get(b[27]) === key('npcpoints',27));
    const sharedKey = out => out.plan?.get('script.core.str')?.get(3)?.entity;
    const valid = sharedKey(await run(old(missing)));
    const reordered = soccer.replace('fc_barcelona','different_kit');
    const conflicting = shared(1).replace(a[3], 'Another ball');
    const author = key('core',9)+'=Not generated\n'+old(missing);
    for (const result of [await run(old(missing),undefined,[2,6,0]),await run(old(missing),undefined,undefined,reordered),
        await run(old(missing),conflicting), await run(author), await run(old(missing),en)]) {
        assert.equal(sharedKey(result),undefined);
    }
    check('#408 other versions, changed fields, author keys and conflicting sources do not claim shared slots',
        valid === id('trionda_2026'));
};
