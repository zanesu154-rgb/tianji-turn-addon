const vm = require('node:vm');

module.exports = function chatPrefix(NS, check) {
    const file = 'Pack/scripts/util.js', k = 'script.util.fmt';
    const source = [
        'export const STYLE = "§";',
        'export const PREFIX = STYLE + "8[" + STYLE + "bExample City" + STYLE + "8] " + STYLE + "7";',
        'export function say(t){try{world.sendMessage(t)}catch(e){}}',
        'export function tell(p,t){try{p.sendMessage(t)}catch(e){}}',
        'export const status="Round started.";',
    ].join('\n');
    const extract = (values, code = source, injectRuntime = true) => {
        const ctx = new NS.ExtractContext(values ? { knownKeys:new Set([k]), prevKeys:new Set([k]),
            keyLangs:new Map([[k,new Set(values.length === 1 ? ['zh_CN'] : ['en_US','zh_CN'])]]),
            existingValues:new Map([[k,new Set(values)]]) } : {});
        const result = NS.processScript(code, file, ctx, { injectRuntime });
        acorn.parse(result.content, { ecmaVersion:'latest', sourceType:'module' });
        return { code:result.content, ctx };
    };
    const replay = r => JSON.parse(vm.runInNewContext('const captured=[],world={sendMessage:x=>captured.push(x)};\n' +
        r.code.replace(/\bexport /g,'') + '\nsay(PREFIX);tell(world,PREFIX+"§f"+status);say(PREFIX+"#77");tell(world,{rawtext:[{text:"X"}]});JSON.stringify(captured);',
        {}, { timeout:2000 }));
    const fresh = extract(), full = '§8[§bExample City§8] §7';
    const msg = replay(fresh);
    check('#216 常量颜色前缀保留同一键，首次提取不再生成四段颜色参数',
        fresh.ctx.entries.get(k)?.value === full && msg[0].rawtext[0].translate === k && !msg[0].rawtext[0].with);
    const old = '%1$s8[%2$sbExample City%3$s8] %4$s7', zh = old.replace('Example City','示例城');
    const legacy = [extract([zh]),extract([old,zh])].map(replay);
    check('#216 两种旧文件保留四个 § 参数，拼接已登记正文时不漏前缀或状态',
        legacy.every(rows => rows[0].rawtext[0].translate === k &&
            rows[0].rawtext[0].with.rawtext.map(x => x.text).join('') === '§§§§') &&
        [msg,...legacy].every(rows => {
            const text = JSON.stringify(rows[1]);
            return text.includes(k) && text.includes('script.util.str') && text.includes('§f');
        }));
    check('#216 未登记的正文保持原文，RawMessage、自定义变量及关闭注入不受影响',
        JSON.stringify(msg[2]).includes(k) && JSON.stringify(msg[2]).includes('#77') &&
        JSON.stringify(msg[3]) === '{"rawtext":[{"text":"X"}]}' &&
        !extract(null,source.replace('"§"','getStyle()')).code.includes('_chat(') &&
        extract(null,source,false).code === source);
};
