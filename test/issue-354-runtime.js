const vm = require('node:vm');

module.exports = function commandRuntime(NS, check) {
    const source = [
        'p.sendMessage("Alex");',
        'p.runCommand("execute as " + read(0) + ` run title ${read(1)} title Greetings @s ` + read(2) + ` and ${read(3)}`);',
        'p.runCommand("title " + read(0) + " subtitle Hello @a[tag=" + read(2) + "] " + read(6));',
        'p.runCommandAsync(`title @a actionbar Found @a[tag=${(read(4),read(5))}] near ${(read(4),read(6))}`);',
        'p.runCommand(`title @s title Visit @a[name="the ] king",hasitem=[{item=minecraft:stone}],tag=${read(5)}] with ${read(7)}!`);',
        'p.runCommand("say Collected " + (read(4),read(6)) + " and " + read(7) + " for @p!");',
        'p.runCommand(`title @s title Missing bracket @a[tag=${read(5)} and ${read(6)}`);',
        'try { p.runCommand(`title @s title Hello @p ${read(8)} and ${read(9)}`); } catch (e) { record(e.message); }',
        'p.sendMessage("All done.");'
    ].join('\n');
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    function execute(js) {
        acorn.parse(js, { ecmaVersion:'latest', sourceType:'module' });
        const commands = [], messages = [], calls = [];
        const run = cmd => commands.push(cmd);
        const p = { runCommand:run, runCommandAsync:run, sendMessage:m => messages.push(m) };
        function read(i) {
            calls.push(i);
            if (i === 8) return { toString() { throw new Error('stop'); } };
            if (i >= 4) return ['unused','yellow','Alex',['Blue','Bay']][i-4];
            return { [Symbol.toPrimitive](hint) {
                calls.push(hint);
                return (hint === 'default' ? ['@s','@s','oak','oak'] : ['@a','@a','elm','elm'])[i];
            } };
        }
        vm.runInNewContext(js, { p, read, record:x => calls.push(x) }, { timeout:1000 });
        return {commands,messages,calls};
    }
    const original = execute(source);
    for (const injectRuntime of [false,true]) {
        const ctx = new NS.ExtractContext();
        ctx.sayMode = 'tellraw';
        const js = NS.processScript(source, 'BP/scripts/runtime.js', ctx, { injectRuntime }).content;
        const {commands,messages,calls} = execute(js);
        check('#354 求值、对象转换与抛错时机和原调用一致 runtime=' + injectRuntime,
            same(calls,original.calls) && commands.length === original.commands.length);
        check('#354 相邻静态提示正常转换 runtime=' + injectRuntime,
            messages.length === 2 && messages.every((m,i) =>
                ctx.entries.get(m.rawtext?.[0]?.translate)?.value === original.messages[i]));
        if (!injectRuntime) {
            check('#354 不注入时复杂拼接和模板保留原命令',
                !js.includes('__i18n') && same(commands,original.commands));
            continue;
        }
        function matches(i, head, value, args) {
            if (!commands[i]?.startsWith(head)) return false;
            const node = JSON.parse(commands[i].slice(head.length)).rawtext.at(-1);
            return ctx.entries.get(node.translate)?.value === value && same(node.with?.rawtext,args);
        }
        check('#354 同一命令内加法和模板分别保留 default 和 string 转换',
            matches(0,'execute as @s run titleraw @a title ','Greetings %1$s %2$s and %3$s',
                [{selector:'@s'},{text:'oak'},{text:'elm'}]));
        check('#354 拼接目标和选择器保留对象求值，玩家名不借用同名翻译',
            matches(1,'titleraw @s subtitle ','Hello %1$s %2$s',[{selector:'@a[tag=oak]'},{text:'Alex'}]));
        check('#354 选择器与正文的逗号表达式分别取末项',
            matches(2,'titleraw @a actionbar ','Found %1$s near %2$s',[{selector:'@a[tag=yellow]'},{text:'Alex'}]));
        check('#354 选择器内的嵌套括号和带 ] 的名字保持完整',
            matches(3,'titleraw @s title ','Visit %1$s with %2$s!',
                [{selector:'@a[name="the ] king",hasitem=[{item=minecraft:stone}],tag=yellow]'},{text:'Blue,Bay'}]));
        check('#354 say 的数组与逗号表达式按原文转成字符串',
            matches(4,'tellraw @a ','Collected %1$s and %2$s for %3$s!',
                [{text:'Alex'},{text:'Blue,Bay'},{selector:'@p'}]));
        check('#354 选择器未闭合时不截断原命令', commands[5] === original.commands[5]);
    }
};
