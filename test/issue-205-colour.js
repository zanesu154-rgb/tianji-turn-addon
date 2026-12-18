const vm = require('node:vm');

module.exports = async function colorHistory(NS, MemFS, check) {
    const ball = 'BP/scripts/ball/i18n.js', bank = 'BP/scripts/bta/i18n.js', rp = 'RP/texts/';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:type,description:type,version:[2,7,0],
        uuid:(type==='data'?'2153':'2154')+'ace0-dddd-4222-bbbb-0123456789ab'
    },modules:[{type}]});
    const source = ['§f{a} §7on §f{b}',"§c§lSURROUNDED! §r§fEscape or you'll be arrested in §e{0} s",
        '§c§l¡RODEADO! §r§fHuye o te arrestan en §e{0} s'];
    const secondary = '§f{a} §7sobre §f{b}';
    const translated = ['§f{a} §7向 §f{b} §7犯规','§c§l警告！§r§f还有 §e{0} 秒§f逃走',
        '§c§l小心！§r§f仅剩 §e{0} 秒§f脱身'];
    const table = 'export const L='+JSON.stringify({es:{t_foul_sub:secondary},en:{t_foul_sub:source[0]}})+';';
    const field = n => JSON.stringify({'life.surrounded':source[n]});
    const dictionary = 'const EN='+field(1)+';\nconst ES='+field(2)+';\nexport function t(p,key,...args){return EN[key];}';
    const key = i => 'script.i18n.str_'+[127,1193,2069,3001][i];
    const lang = rows => '## ==== addon-i18n ====\n'+rows.map((v,i)=>v?key(i)+'='+v+'\n':'').join('');
    async function run({first=table,second=dictionary,zh=lang(translated),en}={}) {
        const mem = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [ball,first],[bank,second],[rp+'zh_CN.lang',zh]]);
        if (en) mem.writeText(rp+'en_US.lang',en);
        const {ctx} = await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN']});
        const runtime = async file => {
            const js = await mem.readText(file);
            acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            return vm.runInNewContext(js.split('// ---- end i18n runtime')[0]+'\n__i18n',{}, {timeout:1000});
        };
        const a = await runtime(ball), b = await runtime(bank);
        const out = await mem.readText(rp+'zh_CN.lang');
        return {zh:out,en:await mem.readText(rp+'en_US.lang'),map:NS.parseLang(out),
            id:(i,s=source[i])=>(i===0?a:b).M(s)?.rawtext?.[0]?.translate,
            pinned:i=>ctx.btaPinnedScriptKeys?.has(key(i))};
    }
    for (const both of [false,true]) {
        let last = {zh:lang(translated),en:lang(source)}, ok = true;
        for (let round=0;round<4;round++) {
            last = await run({zh:last.zh,en:both?last.en:undefined});
            ok &&= last.id(0,secondary)===key(0) && source.every((s,i)=>last.id(i)===key(i) &&
                NS.parseLang(last.en).get(key(i))===s && last.map.get(key(i))===translated[i]);
        }
        check('#205 犯规和包围提示保留参数后的颜色恢复，英西分属各自字段，连续回填 '+(both?'双语':'仅中文'),ok);
    }
    for (const n of [0,1,2]) {
        const r = await run({zh:lang(translated.map((s,i)=>n===i?'':s))});
        check('#205 缺行不占用另一个字段 '+key(n),!r.pinned(n) &&
            source.every((s,i)=>r.map.get(r.id(i))===(i===n?s:translated[i])));
    }
    const same = await run({zh:lang([translated[0],translated[1],translated[1]])});
    check('#205 两种语言译文相同时保留独立键',same.id(1)===key(1) && same.id(2)===key(2) &&
        same.map.get(key(1))===translated[1] && same.map.get(key(2))===translated[1]);
    for (const [name,n,opt] of [
        ['其他字段',0,{first:table.replaceAll('t_foul_sub','t_other')}],
        ['其他语言表',1,{second:dictionary.replace('const EN','const other')}],
        ['同文件重复原文',2,{second:dictionary+'\nconst extra='+JSON.stringify(source[2])+';'}],
        ['错位参数',0,{zh:lang(translated).replace('{b}','{a}')}],
        ['多余参数',2,{zh:lang(translated).replace('脱身','{1}脱身')}],
        ['错误颜色',1,{zh:lang(translated).replace('§f逃走','§c逃走')}],
        ['重复旧键',2,{zh:lang(translated)+key(2)+'='+translated[2]+'\n'}],
        ['作者键',1,{zh:key(1)+'='+translated[1]+'\n'+lang(translated)}],
        ['已有其他来源',0,{en:lang(['Another field',source[1],source[2]])}],
        ['双语键已移动',1,{en:lang([source[0],null,source[2],source[1]])}]
    ]) check('#205 颜色恢复不预留'+name,!(await run(opt)).pinned(n));
};
