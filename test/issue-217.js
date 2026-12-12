const vm = require('node:vm');

module.exports = async function lockBar(NS, MemFS, check) {
    const main = [
        'import * as U from "./util.js"; import * as EV from "./events.js";',
        'function hud(){ for(const p of players) { const d=p.data;',
        'const lk=d.busy?"§cBusy "+d.time+"s":d.wait?"§8Wait "+d.time+"s":"§aAvailable";',
        'U.bar(p,"§6$"+d.money+" §7| §a+$"+d.rate+"/s §7| §f"+d.count+"/"+d.max+" §7| "+lk+',
        '(EV.EV.cur?" §7| "+EV.EV.cur.color+EV.EV.cur.name+" "+EV.secondsLeft()+"s":"")); }}',
    ].join('\n');
    const util = 'export function bar(p, msg){try{p.onScreenDisplay.setActionBar(msg);}catch(e){}}';
    const events = 'export const EV={cur:{color:"§d",name:"Rare Flowers"}};export function secondsLeft(){return 3;}';
    const manifest = type => JSON.stringify({ format_version: 2,
        header: { uuid: '10000000-1111-2222-3333-44444444444' + type.length, version: [1,0,0], name: 'Example', description: 'Example' },
        modules: [{ type }] });
    const run = async (wrapper = util, injectRuntime = true) => {
        const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            ['BP/scripts/util.js',wrapper],['BP/scripts/main.js',main],['BP/scripts/events.js',events]]);
        await NS.runPipeline(fs,{ targetLangs:['en_US','zh_CN'], processScripts:true, injectRuntime });
        const files = await Promise.all(['main','util','events'].map(n => fs.readText('BP/scripts/' + n + '.js')));
        files.forEach(code => acorn.parse(code, { ecmaVersion:'latest', sourceType:'module' }));
        return { files, en:NS.parseLang(await fs.readText('RP/texts/en_US.lang')) };
    };
    const {files:[app,helper,source],en} = await run();
    const program = 'const U=(()=>{' + helper.replace('export function bar', 'function bar') + '\nreturn {bar}})();\n' +
        'const EV=(()=>{' + source.replace(/\bexport /g,'') + '\nreturn {EV,secondsLeft}})();\n' +
        app.replace(/^import .*$/m,'') + '\n' + [
            'const rows=[],players=[0,1,2].map(i=>({ data:{busy:i===0,wait:i===1,time:i+4,money:21,rate:8,count:1,max:6},',
            'onScreenDisplay:{setActionBar(msg){rows.push(msg)}}}));',
            'hud(); EV.EV.cur=null; hud(); JSON.stringify(rows);',
        ].join('\n');
    const data = JSON.parse(vm.runInNewContext(program, {}, { timeout: 2000 }));
    const key = v => [...en].find(([,s])=>s===v)?.[0];
    const states = ['§cBusy %1$ss','§8Wait %1$ss','§aAvailable'].map(key), event = key('Rare Flowers');
    const refs = m => Array.from(JSON.stringify(m).matchAll(/"translate":"([^"]+)"/g), x=>x[1]);
    check('#217 锁定、冷却和就绪引用各自原键，活动仅在生效时追加',
        data.length === 6 && event && states.every(Boolean) && data.every((r,i) =>
            JSON.stringify(refs(r)) === JSON.stringify(i < 3 ? [states[i],event] : [states[i%3]])));
    check('#217 数字前缀、分隔符、锁定秒数和活动尾部不改',
        data.every((r,i) => r.rawtext?.[0]?.text === '§6$21 §7| §a+$8/s §7| §f1/6 §7| ' &&
            (i%3 === 2 || JSON.stringify(r).includes('"text":"' + (4+i%3) + '"')) &&
            (i < 3 ? r.rawtext[2].text === ' §7| §d' && r.rawtext[4].text === ' 3s' : r.rawtext.length === 2)));
    const other = await run(util.replace('setActionBar(msg)','setActionBar(msg.trim())')), off = await run(util,false);
    check('#217 需要字符串的包装器和关闭运行时均保留原实参',
        [other,off].every(r => r.files[0].includes('U.bar(p,"§6$"+d.money')));
};
