const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function teamDisplay(NS, MemFS, check) {
    const dictionary = 'BP/scripts/ball/i18n.js', core = 'BP/scripts/ball/core.js';
    const en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const key = 'script.i18n.str_148', alias = lang => key+'.lfmc_joined_'+lang;
    const fields = {
        es:{c_joined:'§a[Blockball] Ahora juegas en {t}', c_no_team:'§7[Blockball] Sin equipo.'},
        en:{c_joined:'§a[Blockball] You now play for {t}', c_no_team:'§7[Blockball] No team.'},
    };
    const data = 'export const L = '+JSON.stringify(fields)+';';
    const script = `import { world } from "@minecraft/server";
import { t } from "./i18n.js";
export function msgT(p, key, params) { try { p.sendMessage(t(p, key, params)); } catch {} }
const logger = { sendMessage(value) { return value; } };`;
    const section = '## ==== addon-i18n ====\n';
    const line = (text,none) => section+(text?key+'='+text+'\n':'')+'script.i18n.str_149='+none+'\n';
    const english = line(fields.en.c_joined,fields.en.c_no_team), team = '§a[联赛] 欢迎加入 {t} §a球队';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:type,description:type,version:[2,7,0],
        uuid:(type==='data'?'2155':'2156')+'ace0-dddd-4222-bbbb-0123456789ab'
    },modules:[{type}]});
    async function convert(zhText,enText,source=script,table=data) {
        const mem = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [dictionary,table],[core,source],[zh,zhText]]);
        if (enText) mem.writeText(en,enText);
        await NS.runPipeline(mem,{targetLangs:['en_US','es_ES','zh_CN']});
        const messages = [];
        class Player { sendMessage(value) { messages.push(JSON.parse(JSON.stringify(value))); } }
        let calls = 0;
        const box = vm.createContext({t:(p,k,v)=>{
            calls++;
            return fields[p.lang][k].replace('{t}',()=>v?.t);
        }});
        for (const file of [dictionary,core]) {
            const js = await mem.readText(file);
            const ast = acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            for (const n of ast.body) if (n.source?.value === '@minecraft/server')
                for (const s of n.specifiers) if (s.imported?.name==='Player') box[s.local.name] = Player;
            const body = ast.body.filter(n=>n.type!=='ImportDeclaration')
                .map(n=>js.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+body+(file===core?'\nglobalThis.send=msgT;':'')+'\n}',box,{timeout:1000});
        }
        const send = (lang,locale,t,k='c_joined',fake=false)=>{
            const p = Object.assign(fake?{sendMessage:Player.prototype.sendMessage}:new Player(),{lang,clientSystemInfo:{locale}});
            calls = 0;
            messages.length = 0;
            box.send(p,k,{t});
            assert.equal(calls,1);
            assert.equal(messages.length,1);
            return messages[0];
        };
        return {send,zh:await mem.readText(zh),en:await mem.readText(en)};
    }
    const raw = (id,text) => ({rawtext:[{translate:id,with:{rawtext:[{text}]}}]});
    for (const both of [false,true]) {
        let cn = line(team,'§7[联赛] 暂无归属'), us = english;
        for (let i=0;i<4;i++) {
            const out = await convert(cn,both?us:undefined);
            cn = out.zh;
            us = out.en;
            const table = NS.parseLang(cn);
            assert.equal(table.get(key),team.replace('{t}','%1$s'));
            assert.equal(cn.split('\n').filter(s=>s.includes('.lfmc_joined_')).length,2);
            for (const lang of ['en','es']) for (const text of ['§bHOME $&','§c客队 {a}']) {
                const original = fields[lang].c_joined.replace('{t}',()=>text);
                assert.deepEqual(out.send(lang,'zh-CN',text),raw(key,text));
                assert.deepEqual(out.send(lang,undefined,text),raw(alias(lang),text));
                assert.equal(table.get(alias(lang)),table.get(key));
                assert.equal(NS.parseLang(us).get(alias(lang)).replace('%1$s',()=>text),original);
                assert.equal(out.send(lang,'es_ES',text),original);
                assert.equal(out.send(lang,'zh_CN',text,'c_joined',true),original);
                assert.equal(out.send(lang,'zh_CN',text,'c_no_team').rawtext[0].translate,'script.i18n.str_149');
            }
        }
        check('#205 BF-001 加入球队实参保留主客颜色和英西回退，连续回填 '+(both?'双语':'仅中文'),true);
    }
    for (const [label,cn,src,dict] of [
        ['缺行',line(null,'暂无归属')],
        ['异常参数',line(team+'{extra}','暂无归属')],
        ['重复参数',line(team+'{t}','暂无归属')],
        ['其他导入',line(team,'暂无归属'),script.replace('./i18n.js','./other.js')],
        ['注释中的导入',line(team,'暂无归属'),script.replace('./i18n.js','./other.js')+'\n// import { t } from "./i18n.js";'],
        ['导入了其他函数',line(team,'暂无归属'),script.replace('{ t }','{ fake as t }')+'\n// import { t } from "./i18n.js";'],
        ['其他字段',line(team,'暂无归属'),script,data.replaceAll('c_joined','c_other')]
    ]) {
        const out = await convert(cn,english,src,dict);
        check('#205 BF-001 实参不替换'+label,out.send('en','zh_CN','§bBlue')===fields.en.c_joined.replace('{t}','§bBlue') &&
            !out.zh.includes('.lfmc_joined_'));
    }
    const reserved = await convert(line(team,'暂无归属')+alias('en')+'=独立键\n',english);
    check('#205 BF-001 不覆盖已有同名键',NS.parseLang(reserved.zh).get(alias('en'))==='独立键' &&
        reserved.send('en',undefined,'§bBlue')===fields.en.c_joined.replace('{t}','§bBlue'));
    const first = await convert(line(team,'暂无归属'),english);
    // #424: putting a note after an automatic block used to strand its separator
    // in front of the note when the block was moved to the end of the file.
    const heading = '## ==== addon-i18n ==== BTA joined fallback';
    const offset = first.zh.indexOf('\n' + heading + '\n');
    assert.ok(offset > 0);
    const head = first.zh.slice(0, offset), block = first.zh.slice(offset);
    for (const eol of ['\n', '\r\n']) {
        const native = text => text.replace(/\n/g, eol);
        // Extra space before the generated separator belongs to the translator.
        let before = native(head + '\n\n  \n\n'), cn = before + native(block);
        const extra = native('# first\n\n\n \t\n# last') + '\n';
        for (let i = 0; i < 3; i++) {
            const out = await convert(cn + extra, first.en);
            before += extra;
            assert.equal(out.zh, before + block);
            cn = out.zh;
        }
        check('#424 回填只收回自动标题前的一个分隔行，保留手写注释和空白 ' + (eol === '\n' ? 'LF' : 'CRLF'), true);
    }
    const handwritten = alias('en') + '=手动翻译\n# end\n';
    const manualSection = head + '\n\n' + heading + '\n' + handwritten;
    const manualOut = await convert(manualSection, first.en);
    check('#424 标题后是手写同名键时不吞前面的空行',
        manualOut.zh.startsWith(head + '\n\n') && manualOut.zh.includes(handwritten) &&
        NS.parseLang(manualOut.zh).get(alias('en')) === '手动翻译');
    const indented = head + ' \t\n' + block.slice(1) + '# tail\n';
    const moved = await convert(indented, first.en);
    check('#424 仅含空格或制表符的行不属于自动分隔行',
        moved.zh === head + ' \t\n# tail\n' + block);
    let manual=first.zh+alias('en')+'=独立译文\n', us=first.en, kept=true;
    for (let i=0;i<3;i++) {
        const next=await convert(manual,us);
        kept &&= NS.parseLang(next.zh).get(alias('en'))==='独立译文' &&
            next.zh.split('\n').filter(l=>l.startsWith(alias('en')+'=')).length===1 &&
            next.send('en',undefined,'§bBlue')===fields.en.c_joined.replace('{t}','§bBlue');
        manual=next.zh;
        us=next.en;
    }
    check('#205 BF-001 自动别名之后追加的手写行从第一轮开始保留',kept);
};
