const assert = require('node:assert/strict');

module.exports = function tellrawArrows(NS, check) {
    const heading = '§2=> §a§lRiverside Team§r§2 <=';
    const names = '§eDesign: §7Mira, Lin\n§bTesting: §7Sam';
    const text = heading+'\n'+names+'\n§2=> §b-§r§2 <=';
    const tail = [{selector:'@p'},{score:{name:'@s',objective:'points'}},{translate:'other.key',with:['A']}];
    function run(value,split=true,verb='tellraw @a ',spaced=false) {
        const ctx = new NS.ExtractContext({splitNewlines:split});
        const data = {rawtext:[{text:value},...tail]};
        const cmd = verb+JSON.stringify(data,null,spaced?2:0);
        const result = NS.translateCommand(cmd,ctx,'function.test.message','test.mcfunction');
        assert.ok(result.cmd.startsWith(verb));
        const output = JSON.parse(result.cmd.slice(verb.length)).rawtext;
        assert.deepEqual(output.slice(-tail.length),tail);
        const body = output.slice(0,-tail.length);
        const display = body.map(n=>n.text??ctx.entries.get(n.translate)?.value).join('');
        assert.equal(display,value);
        return {body,items:[...ctx.entries.values()].map(x=>x.value),changed:result.changed};
    }
    for (const split of [false,true]) {
        const a = run(text,split);
        const b = run(text,split,'/execute as @a run tellraw @s ',true);
        assert.deepEqual(a,b);
        check('#194 paired arrows and formatting survive '+(split?'line splitting':'whole message'),
            a.changed && a.items.length===(split?3:1) && a.items[0].startsWith('=> ') && a.items[0].includes(' <='));
    }
    const single = run('=> Guest Artists <=',false);
    check('#194 paired unformatted heading keeps both original arrows',single.items[0]==='=> Guest Artists <=');
    const uncertain = ['(user) => user.name','x => hi <=','=> Heading','=> x => x <=',
        '=> function hello() {} <=','=> return obj.value; <=','=> map.title.key <=',
        '=> First <=\nvalue => value.trim()', '=> %other.key <='];
    check('#194 keep code, unpaired arrows and language references out',
        uncertain.every(v=>!run(v).changed));
    check('#194 other command and extraction paths retain existing rules',
        !run(text,true,'titleraw @p title ').changed && !NS.looksLikeText(text) &&
        new NS.ExtractContext().rawParts(text,'other')===null);
};
