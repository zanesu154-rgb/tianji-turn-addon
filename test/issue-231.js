const vm = require('node:vm');

module.exports = function settingToggle(NS, check) {
    const convert = expr => {
        const ctx = new NS.ExtractContext();
        const source = 'function save(player,saved){' + expr + '}';
        const { content } = NS.processScript(source, 'BP/scripts/settings.js', ctx, {injectRuntime:true});
        acorn.parse(content, {ecmaVersion:'latest', sourceType:'module'});
        return { content, entries:ctx.entries };
    };
    const expr = 'player.sendMessage(`Settings updated: ${saved.enabled ? "§aOn" : "§cOff"}§f | Cap ${saved.limit}`);';
    const {content,entries} = convert(expr);
    const rows = JSON.parse(vm.runInNewContext(content + '\nconst log=[],p={sendMessage:m=>log.push(m)};' +
        'for (const enabled of [true,false]) save(p,{enabled,limit:64});JSON.stringify(log);', {}, {timeout:2000}));
    const arg = i => rows[i].rawtext[0].with.rawtext;
    const state = i => arg(i)[0].rawtext?.[0]?.translate;
    check('#231 已保存设置的开关各自可译，关闭键保留原位，数值不变',
        entries.get(state(0))?.value === '§aOn' && state(1) === 'script.settings.str' &&
        entries.get(state(1))?.value === '§cOff' && arg(0)[1].text === '64' && arg(1)[1].text === '64');
    const alternatives = [
        expr.replace('sendMessage','trace'), expr.replace('saved.enabled','saved.id'),
        expr.replace('§cOff','§cNo'), expr.replace('§aOn','§aID'),
        'const flags=saved.enabled?"§aOn":"§cOff";',
    ];
    check('#231 只放行显示模板里的成对状态，不放宽其他短标签与内部值',
        alternatives.every(code=>![...convert(code).entries.values()].some(e=>['§aOn','§aID'].includes(e.value))) &&
        convert(expr.replace('§aOn','On')).entries.get('script.settings.word')?.value === 'On');
};
