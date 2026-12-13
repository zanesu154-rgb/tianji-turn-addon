// Synthetic dictionaries. Identical display values have different owners.
function makeMenuHistory(NS, MemFS) {
    const root = 'BP/scripts/', file = root + 'casino/lang.js', rp = 'RP/texts/';
    const manifest = (type,i,v = 0) => JSON.stringify({format_version:2,
        header:{version:[2,7,v],name:type,description:type,uuid:'dfcee750-6a52-4242-a6cd-c52a48c69c2'+i},modules:[{type}]});
    const key = n => 'script.lang.str_' + n;
    const en = {stats:'My stats',rules:'Rules',paytable:'Payouts','guide.games_body':'Choose an entry'};
    const es = {stats:'Estadística',rules:'Normas',paytable:'Premios','guide.games_body':'Elige un juego'};
    const labels = new Map([[94,en.stats],[95,en.rules]]), names = new Map();
    for (const [id,a,b] of [['roulette',201,659],['fortune_wheel',207,660],['horse_race',208,661],
        ['lucky_wheel',209,662],['coin_flip',210,663],['lucky_dice',211,664],['slot_classic',0,654],
        ['slot_fruit',0,656],['slot_jackpot',0,657],['slot_mob',0,658],['exchange',390,834],['press',411,855]]) {
        const field = id === 'press' ? 'press.title' : id === 'exchange' ? 'npc.exchange' : 'game.'+id;
        const name = id === 'press' ? 'tile.sando:money_press.name' :
            'entity.sando:' + ({roulette:'table_roulette',exchange:'npc_exchange'}[id] || id) + '.name';
        en[field] = 'Game number '+b;
        es[field] = 'Juego número '+b;
        if (a) labels.set(a,en[field]);
        labels.set(b,es[field]);
        names.set(name,[en[field],es[field]]);
    }
    en['rl.t.red'] = en['color.red'] = 'Red';
    es['rl.t.red'] = es['color.red'] = 'Rojo';
    labels.set(312,'Red');
    en['game.poker'] = es['game.poker'] = 'Shared title';
    labels.set(202,'Shared title');
    const net = 'entity.bta:net.name', horse = 'entity.sando:horse_race.name';
    names.set(net,['Net','Red']);
    const join = rows => rows.map(([k,v])=>k+'='+v+'\n').join('');
    const mark = '## ==== addon-i18n ====\n';
    async function run({legacy=false,omit,version=0,other=false,conflict=false,feedback,zhOnly=false,extra=[],runtime=true}={}) {
        const series = [...labels].filter(([n])=>!legacy || n < 100);
        const files = new MemFS([
            ['BP/manifest.json',manifest('data',1,version)], ['RP/manifest.json',manifest('resources',2)],
            [root+'bod/sando/lang.js','export const STR = {en:{},es:{}};'],
            [file,`const en=${JSON.stringify(en)}; const es=${JSON.stringify(es)}; export const L={en,es};`],
            [rp+'en_US.lang',join([...names].map(([k,[v]])=>[k,v])) + (zhOnly ? '' :
                mark+join(series.map(([n,v])=>[key(n),conflict && n===208?'Other title':v])))],
            [rp+'es_ES.lang',join([...names].map(([k,[,v]])=>[k,v]))],
            [rp+'zh_CN.lang',feedback ?? mark+join([...names.keys()].map(k=>[k,'资源名'+k]))+
                join(series.filter(([n])=>n!==omit).map(([n])=>[key(n),'标题'+n]))],
            ...extra,
            ...other ? [['RP2/manifest.json',manifest('resources',3)],['RP2/texts/en_US.lang',key(208)+'=Foreign\n']] : [],
        ]);
        const {ctx} = await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],fillMissing:true,injectRuntime:runtime});
        const source = files.files.get(file);
        const ast = acorn.parse(source,{sourceType:'module',ecmaVersion:'latest'});
        const pairs = ast.body.filter(s=>s.expression?.callee?.property?.name==='reg')
            .flatMap(s=>s.expression.arguments[0].elements.map(e=>e.elements.map(n=>n.value)));
        const id = v => new Map(pairs).get(v);
        const raw = files.files.get(rp+'zh_CN.lang');
        return {id, raw, files:files.files, zh:NS.parseLang(raw), pinned:ctx.btaMenuNames?.has(file)};
    }
    return {en,es,labels,key,net,horse,run};
}

module.exports = async function menuHistory(NS, MemFS, check) {
    const {en,es,labels,key,net,horse,run} = makeMenuHistory(NS,MemFS);
    const a = await run();
    check('#318 different script and resource translations survive bilingual input',
        a.id(en['game.horse_race'])===key(208) && a.id(es['game.horse_race'])===key(661) &&
        a.zh.get(key(208))==='标题208' && a.zh.get(key(661))==='标题661' && a.zh.get(horse)==='资源名'+horse);
    check('#318 Spanish entity alias cannot steal the English color',
        a.id('Red')===key(312) && a.zh.get(key(312))==='标题312' && a.zh.get(net)==='资源名'+net);
    const old = await run({legacy:true,zhOnly:true});
    const again = await run({feedback:old.raw,zhOnly:true});
    for (const [i,r] of [old,again].entries()) {
        check('#316 old output preserves only the verified alias on Chinese-only import '+i,
            r.id(en['game.horse_race'])===horse && r.id(es['game.horse_race'])===horse &&
            r.id('Red')===key(312) && r.zh.get(key(312))==='Red' && r.zh.get(horse)==='资源名'+horse);
    }
    for (const n of [208,661]) {
        const r = await run({zhOnly:true,omit:n}), other = n===208?661:208;
        check('#316 isolated missing menu title falls back independently '+n,
            r.id(labels.get(n))===key(n) && r.zh.get(key(n))===labels.get(n) &&
            r.id(labels.get(other))===key(other) && r.zh.get(key(other))==='标题'+other);
    }
    for (const n of [94,95,202]) {
        const r = await run({zhOnly:true,omit:n});
        check('#316 missing stats, rules or shared title leaves the others intact '+n,
            [94,95,202].every(i=>r.id(labels.get(i))===key(i) &&
                r.zh.get(key(i))===(i===n ? labels.get(i) : '标题'+i)));
    }
    check('#316 decline conflicting history, another owner or another build',
        !(await run({conflict:true})).pinned && !(await run({other:true})).pinned && !(await run({version:1})).pinned);
    const deleted = [201,659,208,661];
    const partial = a.raw.split('\n').filter(row=>!deleted.some(i=>row.startsWith(key(i)+'='))).join('\n');
    const gap = await run({zhOnly:true,feedback:partial});
    const next = await run({zhOnly:true,feedback:gap.raw});
    for (const [i,r] of [gap,next].entries()) {
        check('#316 missing two pairs of titles does not prove legacy resource reuse '+i,
            deleted.every(n=>r.id(labels.get(n))===key(n) && r.zh.get(key(n))===labels.get(n)) &&
            r.zh.get(horse)==='资源名'+horse && r.zh.get(key(202))==='标题202');
    }
    const single = a.raw+'\n'+key(562)+'=第一行\\n第二行\n';
    const shifted = single+key(447)+'=甲\\n乙\\n丙\n';
    check('#316 two independent multiline conflicts decline the layout, one custom line break does not',
        (await run({feedback:single,zhOnly:true})).pinned && !(await run({feedback:shifted,zhOnly:true})).pinned);
};
module.exports.makeMenuHistory = makeMenuHistory;
