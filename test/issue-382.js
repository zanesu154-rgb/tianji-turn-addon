const vm = require('node:vm');

module.exports = async function requestMessage(NS, MemFS, check) {
    const file = 'BP/scripts/browser.js';
    const manifest = type => JSON.stringify({format_version:2, header:{
        name:'Browser '+type, description:'Clips', version:[1,0,0],
        uuid:(type === 'data' ? '1133' : '2211')+'abcd-abcd-4321-aaaa-0123456789ab'
    }, modules:type === 'data' ? [{type},{type:'script',language:'javascript',entry:'scripts/browser.js'}] : [{type}]});
    const message = '§cRequest failed! Run §e/function retry §7(if connected, change /clips:settings)';
    const translation = '§c请求失败！请执行 §e/function retry §7（已连接时请调整 /clips:settings）';
    const source = [
        'import {CustomForm as Panel} from "@minecraft/server-ui";',
        'const offline = `'+message+'`;',
        'const snippet = "function retry (opts) { return opts; }";',
        'export function open(p, query) {',
        ' const f = new Panel(p, "Clip list");',
        ' if (query === 1) { f.close(); p.sendMessage(offline); return; }',
        ' if (query === 2) { p.sendMessage(offline); f.close(); return; }',
        ' if (query === 3) { p.sendMessage(snippet); p.sendMessage(snippet); return; }',
        ' p.sendMessage(query); p.sendMessage("Ready to browse");',
        '}'
    ].join('\n');
    async function convert(script, zh, opts = {}) {
        const disk = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,script]]);
        if (zh) disk.writeText('RP/texts/zh_CN.lang',zh);
        await NS.runPipeline(disk,{targetLangs:['en_US','zh_CN'],...opts});
        const lang = l => disk.files.get('RP/texts/'+l+'.lang');
        const en = NS.parseLang(lang('en_US')), keys = [...en].filter(([,v]) => v === message).map(([k]) => k);
        return {keys,en,zh:NS.parseLang(lang('zh_CN')),code:disk.files.get(file)};
    }
    function run(result, query) {
        const env = {Panel:class { close() {} }};
        vm.runInNewContext(result.code.replace(/^import .*;$/gm,'').replace(/^export /gm,''),env);
        const sent = [];
        env.open({sendMessage:m => sent.push(m)},query);
        return sent;
    }
    const fresh = await convert(source), key = fresh.keys[0];
    const prior = await convert(source.replaceAll('sendMessage(offline)','sendMessage(query)'));
    check('#382 shared failure message owns one new key without shifting existing strings',
        fresh.keys.length === 1 && fresh.zh.get(key) === message && fresh.en.size === prior.en.size+1 &&
        [...prior.en].every(([k,v]) => fresh.en.get(k) === v));
    const saved = await convert(source,key+'='+translation);
    check('#382 translated branches keep formatting, commands and the original query literal',
        saved.zh.get(key) === translation && [1,2].every(i => run(saved,i)[0]?.rawtext?.[0]?.translate === key) &&
        run(saved,message)[0] === message && run(saved,3).every(v => typeof v === 'string') &&
        ![...saved.en.values()].some(v => v.includes('function retry (opts)')));
    const unsafe = [
        source.replace('const offline','export const offline'),
        source.replace('const offline','let offline'),
        source.replace('f.close();','p.record(offline); f.close();'),
        source.replace('p.sendMessage(offline)','other.sendMessage(offline)'),
        source.replace('p.sendMessage(offline)','((p) => p.sendMessage(offline))(query)'),
        source.replace('@minecraft/server-ui','./local')
    ];
    let skipped = !(await convert(source,null,{injectRuntime:false})).keys.length;
    for (const s of unsafe) skipped = skipped && !(await convert(s)).keys.length;
    check('#382 skip non-display, ambiguous, writable or non-native bindings',skipped);
};
