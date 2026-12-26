const vm = require('node:vm');

module.exports = async function commandText(NS, MemFS, check) {
    const source = [
        'const sample = { description: "Open the menu", message: "Access denied" };',
        'function start(ev, other, next) {',
        '  const {customCommandRegistry} = ev;',
        '  customCommandRegistry.registerCommand({',
        '    name: "demo:menu", description: "Open the menu", permissionLevel: 1, cheatsRequired: false,',
        '    mandatoryParameters: [{ name: "Open the menu", type: 2 }]',
        '  }, (origin, ok) => {',
        '    function nested() { return {status: 0, message: "Access denied"}; }',
        '    if (ok === null) return nested();',
        '    if (!ok) return {status: 1, message: "Access denied"};',
        '    return {status: 0, message: ok === true ? "Opened the menu" : "Closed the menu"};',
        '  });',
        '  ev.customCommandRegistry.registerCommand({',
        '    name: "demo:move", description: "Move an item", permissionLevel: 2',
        '  }, () => ({status: 1, message: `Failed to move ${next()}`}));',
        '  other.registerCommand({name:"demo:other",description:"Open the menu",permissionLevel:0},',
        '    () => ({status: 1, message: "Access denied"}));',
        '  const makeCallback = options => () => options;',
        '  customCommandRegistry.registerCommand({name:"demo:factory",description:"Open the menu",permissionLevel:1},',
        '    makeCallback({status: 1, message: "Access denied"}));',
        '  return sample;',
        '}',
    ].join('\n');
    const trans = new Map([
        ['Open the menu', '打开菜单'], ['Access denied', '无权操作'],
        ['Opened the menu', '菜单已打开'], ['Closed the menu', '菜单已关闭'],
        ['Move an item', '移动物品'], ['Failed to move %1$s', '未能移动「%1$s」'],
    ]);
    const file = 'BP/scripts/main.js';
    function run(opts = {}) {
        const ctx = new NS.ExtractContext();
        const { content } = NS.processScript(source, file, ctx, opts);
        const env = vm.runInNewContext(content + '\n({start})', {}, { timeout: 2000 });
        const calls = [], unrelated = [];
        let reads = 0;
        const result = env.start({ customCommandRegistry: { registerCommand: (...v) => calls.push(v) } },
            { registerCommand: (...v) => unrelated.push(v) }, () => { reads++; return 'A$&'; });
        const [[a, perform], [b, move]] = calls;
        return { ctx, result, a, b, perform, unrelated, moved:move(), reads, factory:calls[2][1]() };
    }
    const initial = run();
    const sourceRows = ctx => [...ctx.entries].map(([k,e]) => [e.value,k]);
    const entries = new Map(sourceRows(initial.ctx));
    const translated = new Map([...trans].map(([s,v]) => [entries.get(s),v]));
    check('#430 原有命令译文登记', [...trans.keys()].every(k => entries.has(k)));
    const out = run({ bakeOf: k => translated.get(k) });
    check('#430 注册时写入固定描述，保留参数、标识和权限', out.a.description === '打开菜单' &&
        out.b.description === '移动物品' && out.a.name === 'demo:menu' && out.a.permissionLevel === 1 &&
        out.a.cheatsRequired === false && out.a.mandatoryParameters[0].name === 'Open the menu');
    const fail = out.perform({},false), yes = out.perform({},true), no = out.perform({},'off');
    check('#430 消费普通和条件返回消息，不改变状态码', fail.status === 1 && fail.message === '无权操作' &&
        yes.status === 0 && yes.message === '菜单已打开' && no.status === 0 && no.message === '菜单已关闭');
    check('#430 插值求值一次，原样保留美元符号', out.moved.message === '未能移动「A$&」' &&
        out.moved.status === 1 && out.reads === 1);
    check('#430 无关对象、嵌套返回和其他注册器不变', out.result.description === 'Open the menu' &&
        out.result.message === 'Access denied' && out.perform({},null).message === 'Access denied' &&
        out.unrelated[0][0].description === 'Open the menu' && out.unrelated[0][1]().message === 'Access denied');
    check('#430 回调工厂的配置对象不作为命令结果改写', out.factory.message === 'Access denied');
    check('#430 原文和键顺序不变', JSON.stringify(sourceRows(out.ctx)) === JSON.stringify(sourceRows(initial.ctx)));
    for (const [i, opt] of [
        {}, {injectRuntime:false, bakeOf:k=>translated.get(k)}, {bakeOf:()=>undefined},
        {bakeOf:()=> '   '}, {bakeOf:()=> '坏译文 %2$s'},
    ].entries()) {
        const r = run(opt);
        check('#430 未启用、缺译或格式异常时保留原文 ' + i,
            r.a.description === 'Open the menu' && r.perform({},false).message === 'Access denied' &&
            r.moved.message === 'Failed to move A$&' && r.reads === 1);
    }
    const two = [
        'customCommandRegistry.registerCommand({name: "demo:test", description: "Check progress", permissionLevel: 0},',
        '  function() { return { status: 0, message: `Moving ${step(1)} to ${step(2)}` }; });',
    ].join('\n');
    const ctx = new NS.ExtractContext();
    NS.processScript(two, file, ctx);
    const values = new Map(sourceRows(ctx));
    const key = values.get('Moving %1$s to %2$s');
    check('#430 双参数文本已登记', !!key);
    for (const [i, value] of ['目标 %2$s，进度 50%%，起点 %1$s', '缺少 %1$s', '重复 %1$s %1$s'].entries()) {
        const manifest = (type,id) => JSON.stringify({ format_version:2, header:{name:type, description:type,
            uuid:'11111111-0000-4000-8000-00000000000'+id}, modules:[{type}] });
        const mem = new MemFS([['BP/manifest.json', manifest('data',1)], ['RP/manifest.json', manifest('resources',2)], [file,two]]);
        await NS.runPipeline(mem, { processScripts:true, injectRuntime:true, bakeZh:true, bakeLang:new Map([[key, value]]) });
        const calls = [];
        let execute;
        const registry = { registerCommand(command, callback) { execute = callback; } };
        const step = n => {
            calls.push('get' + n);
            return { toString() { calls.push('str' + n); return 'S' + n; } };
        };
        vm.runInNewContext(await mem.readText(file), {customCommandRegistry:registry, step}, {timeout:2000});
        const result = execute();
        check('#430 整包按原序求值，缺参或重参不写入 ' + i, calls.join() === 'get1,str1,get2,str2' &&
            result.message === (i === 0 ? '目标 S2，进度 50%，起点 S1' : 'Moving S1 to S2'));
    }
};
