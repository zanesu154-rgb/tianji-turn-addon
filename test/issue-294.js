const vm = require('node:vm');

module.exports = async function chatNames(NS, MemFS, check) {
    const manifest = type => JSON.stringify({ format_version: 2, modules: [{ type }],
        header: { name:'Demo', description:'Example', uuid:'10000000-1111-2222-3333-44444444444' + type.length, version:[1,0,0] } });
    const util = [
        'export const C = "§";',
        'export const PREFIX = C + "8[" + C + "bExample City" + C + "8] " + C + "7";',
        'export function say(t){try{world.sendMessage(t)}catch(e){}}',
        'export function tell(p,t){try{p.sendMessage(t)}catch(e){}}',
    ].join('\n');
    const script = [
        'import * as U from "./util.js";',
        'const ore="Silver Moon", other="Wild Wind", replyName="night shift";',
        'function show(p,victim) {',
        'U.tell(p,U.PREFIX + "§aWelcome " + p.name + " to the city!");',
        'U.say(U.PREFIX + "§6" + p.name + " found " + ore + " with " + (victim ? victim.n : "a friend") + "!");',
        '}',
        'const command = (p,n,name) => {',
        'const reply = (t) => { if (p) U.tell(p, U.PREFIX + "§f" + t); else U.say(U.PREFIX + "§f" + t); };',
        'reply(n ? "Freed the base of " + name + "." : "Try again.");',
        '};',
    ].join('\n');
    const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
        ['BP/scripts/util.js',util],['BP/scripts/main.js',script]]);
    await NS.runPipeline(fs,{ targetLangs:['en_US','zh_CN'], processScripts:true, injectRuntime:true });
    const en = NS.parseLang(await fs.readText('RP/texts/en_US.lang'));
    const app = await fs.readText('BP/scripts/main.js'), helper = await fs.readText('BP/scripts/util.js');
    for (const js of [app,helper]) acorn.parse(js, {ecmaVersion:'latest',sourceType:'module'});
    const prog = 'const rows=[],world={sendMessage:x=>rows.push(x)},p={name:"Silver Moon",sendMessage:world.sendMessage};\n' +
        'const U=(()=>{' + helper.replace(/\bexport /g,'') + '\nreturn {PREFIX,say,tell}})();\n' +
        app.replace(/^import .*$/m,'') + '\nshow(p,{n:other}); command(p,1,replyName); command(null,0,replyName); JSON.stringify(rows);';
    const [welcome, found, free, retry] = JSON.parse(vm.runInNewContext(prog, {}, {timeout:2000}));
    const slots = msg => msg.rawtext?.[0]?.with?.rawtext || [];
    const item = [...en].find(([,v]) => v === 'Silver Moon')?.[0];
    check('#294 前缀消息按实参识别玩家与另一名玩家，同文的物品名称仍可翻译',
        item && slots(welcome)[1]?.text === 'Silver Moon' && slots(found)[1]?.text === 'Silver Moon' &&
        slots(found)[2]?.rawtext?.[0]?.translate === item && slots(found)[3]?.text === 'Wild Wind');
    check('#294 释放基地的名字作为已规范化的纯文本，未命中分支仍发送原回复',
        free.rawtext?.[2]?.with?.rawtext?.[0]?.text === 'night shift' &&
        en.get(free.rawtext[2].translate) === 'Freed the base of %1$s.' &&
        JSON.stringify(retry).includes('script.util.fmt') && !JSON.stringify(retry).includes('night shift'));
};
