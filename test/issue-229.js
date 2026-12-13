const assert = require('node:assert/strict');

module.exports = function executeSender(NS, check) {
    function run(prefix, verb='say', mode='tellraw', named=true) {
        const lines = [];
        let senders = 0;
        const ctx = {
            sayMode:mode, alloc(key,v) { lines.push([key,v]); return key; }, report() {},
        };
        const cmd = prefix + verb + ' Hello @p, 75% done!';
        const sender = () => { senders++; return named ? {translate:'block.name'} : {text:'@'}; };
        const out = NS.translateCommand(cmd,ctx,'msg','test',{sender});
        if (mode === 'keep') {
            assert.deepEqual(out,{cmd,changed:false});
            return {lines,senders};
        }
        assert.ok(out.changed && out.cmd.startsWith(prefix));
        const rest = out.cmd.slice(prefix.length);
        const raw = JSON.parse(rest.slice(rest.indexOf('{'))).rawtext;
        return {lines,senders,raw,head:rest.slice(0,rest.indexOf('{'))};
    }
    const actor = [
        '/execute as @a[x=0, y=8, z=-1, r=3] run ',
        '  execute\tAS @e[type=player, scores={hits=1..}] at @s run /',
        'execute positioned as @p rotated as @s as "Player One" run ',
        '/execute at @p run /execute as @a run execute at @s run ',
        'execute if entity @e[name="run as @p"] unless score @s as matches 1.. as @a run ',
        'execute in overworld positioned ~ ~ ~ anchored eyes align xy rotated ~ ~ facing entity @p feet as @p run ',
        'execute if block ~ ~ ~ stone ["some"="as test", "n"=1] as @p run ',
        'execute if blocks ~ ~ ~ ~ ~ ~ ~ ~ ~ all unless score @s one > @a two as @e run ',
    ];
    const block = [
        '', '/', 'execute at @a run ', 'execute at as run ', 'execute positioned as @a rotated as @p run ',
        'execute at "Player as One" run /execute if entity @e[name="run as @p"] run ',
        'execute unless score @p as matches 1 run ', 'execute if score @a a = @s as run ',
        'execute if entity as run ', 'execute facing entity as feet run ', 'execute unknown as @p run ',
    ];
    const body = {translate:'msg',with:{rawtext:[{selector:'@p'}]}};
    for (const [i,prefix] of actor.entries()) {
        const {head,raw,lines,senders} = run(prefix,'say','tellraw',i%2===0);
        assert.equal(head,'tellraw @a ');
        assert.deepEqual(lines,[['msg','Hello %1$s, 75%% done!']]);
        check('#229 execute as uses current sender and no block key '+i,
            senders===0 && JSON.stringify(raw)===JSON.stringify([{text:'['},{selector:'@s'},{text:'] '},body]));
    }
    for (const [i,prefix] of block.entries()) {
        const named = i%2===0;
        const {raw,senders} = run(prefix,'say','tellraw',named);
        assert.deepEqual(raw.at(-1),body);
        check('#229 ordinary command block sender '+i,
            senders===1 && (named ? raw[1].translate==='block.name' : raw[1].text==='@'));
    }
    const {raw} = run(actor[0]);
    const render = name => raw.slice(0,3).map(x=>x.selector==='@s'?name:x.text).join('');
    check('#229 separate execution contexts resolve independently',render('Lin')==='[Lin] ' && render('Wei')==='[Wei] ');
    for (const mode of ['actionbar','title']) {
        const r = run(actor[0],'say',mode);
        assert.deepEqual(r.raw,[body]);
        check('#229 preserve '+mode,r.head==='titleraw @a '+mode+' ');
    }
    assert.deepEqual(run(actor[0],'say','keep'),{lines:[],senders:0});
    check('#229 tell, me and unconverted say keep existing handling',
        ['tell @p','msg @p','w @p','me'].every(v=>run(actor[0],v).raw[1].translate==='block.name'));
};
