const vm = require('node:vm');

module.exports = async function joinedHistory(NS, MemFS, check) {
    const file = 'BP/scripts/ball/i18n.js', rp = 'RP/texts/';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:type,description:type,version:[2,7,0],
        uuid:(type==='data'?'2151':'2152')+'ace0-dddd-4222-bbbb-0123456789ab'
    },modules:[{type}]});
    const en = ['§a[Blockball] Teams: {h} §fvs {a}','§a[Blockball] You now play for {t}','§7[Blockball] No team.'];
    const es = ['§a[Blockball] Equipos: {h} §fvs {a}','§a[Blockball] Ahora juegas en {t}','§7[Blockball] Sin equipo.'];
    const cn = ['§a[联赛] 对阵：{h} §fvs {a}','§a[联赛] 欢迎加入 {t} §a球队','§7[联赛] 暂无归属'];
    const row = n => 'script.i18n.str_' + (147+n);
    const fields = ['c_teams','c_joined','c_no_team'];
    const table = values => Object.fromEntries(fields.map((f,i)=>[f,values[i]]));
    const script = 'export const L = '+JSON.stringify({es:table(es),en:table(en)})+';';
    const lang = values => '## ==== addon-i18n ====\n' +
        values.map((s,i)=>s == null?'':row(i)+'='+s+'\n').join('');

    async function run({path=file,src=script,zh=lang(cn),english}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [path,src],[rp+'zh_CN.lang',zh]]);
        if (english) fs.writeText(rp+'en_US.lang',english);
        const {ctx} = await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN']});
        const js = await fs.readText(path);
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        const rt = vm.runInNewContext(js.split('// ---- end i18n runtime')[0]+'\n__i18n',{}, {timeout:1000});
        const output = await fs.readText(rp+'zh_CN.lang');
        return {zh:output,english:await fs.readText(rp+'en_US.lang'),map:NS.parseLang(output),
            key:s=>rt.M(s)?.rawtext?.[0]?.translate,pin:ctx.btaPinnedScriptKeys?.has(row(1))};
    }

    for (const both of [false,true]) {
        let last = {zh:lang(cn),english:lang(en)}, ok = true;
        for (let round=0;round<4;round++) {
            last = await run({zh:last.zh,english:both?last.english:undefined});
            ok &&= cn.every((v,i)=>last.key(en[i])===row(i) && last.key(es[i])===row(i) &&
                last.map.get(row(i))===v && NS.parseLang(last.english).get(row(i))===en[i]);
        }
        check('#205 BF-001 加入球队后的颜色恢复不影响两种原文及相邻译文，连续回填 '+(both?'双语':'仅中文'),ok);
    }
    const gap = await run({zh:lang([cn[0],null,cn[2]])});
    check('#205 BF-001 缺失加入提示仅此条回退',!gap.pin && gap.map.get(gap.key(en[1]))===en[1] &&
        [0,2].every(i=>gap.map.get(gap.key(en[i]))===cn[i]));
    const moved = await run({english:lang([en[0],'Different field',en[2],en[1]]),
        zh:lang([cn[0],cn[1],cn[2],'§a[联赛] 已加入 {t}'])});
    check('#205 BF-001 有双语原文时按原文认领',!moved.pin && moved.key(en[1])===row(3));
    for (const [name,opt] of [
        ['其他模块',{path:'BP/scripts/other/i18n.js'}],
        ['其他字段',{src:script.replaceAll('c_joined','c_other')}],
        ['其他词典',{src:script.replace('const L','const local')}],
        ['重复原文',{src:script.replace('};',
            '};export const X='+JSON.stringify({es:{x:es[1]},en:{x:en[1]}})+';')}],
        ['重复旧键',{zh:lang(cn)+row(1)+'='+cn[1]+'\n'}],
        ['错误占位符',{zh:lang(cn).replace('{t}','{other}')}],
        ['额外占位符',{zh:lang(cn).replace('{t}','{n}{t}')}],
        ['作者键',{zh:row(1)+'='+cn[1]+'\n'+lang(cn)}]
    ]) check('#205 BF-001 不预留'+name,!(await run(opt)).pin);
};
