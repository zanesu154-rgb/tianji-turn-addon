const assert = require('node:assert/strict');

module.exports = async function privateDictionaries(NS, MemFS, check) {
    const script = entry => ({type: 'script', language: 'javascript', entry: 'scripts/' + entry});
    const manifest = (id, modules) => JSON.stringify({format_version: 2, modules,
        header: {name: 'Sample', description: 'Demo pack', version: [1, 0, 0],
            uuid: '10000000-1111-2222-3333-44444444444' + id}});
    const dict = 'locales/blue.js', helper = 'locales/shared.js';
    const data = [
        'import {protectProperNames} from "./shared.js";',
        'const DIALOGUE_DATA = [{s:"Unused message",v:"Private word",d:false},{s:"Shared notice",v:"Another message",d:true}];',
        'const INPUT_RULES = [[/unused token/i, "private marker"]];',
        'export function translateInput(s){return protectProperNames(s);}',
        'export function translateOutput(s){return DIALOGUE_DATA.find(r=>r.s===s)?.v || s;}'
    ].join('\n');
    const library = 'export function protectProperNames(s){return s || "Keep private name";}' +
        'export function enforceProperNamesInOutput(s){return s;}';
    const main = 'import "./a/panel.js";';
    const labels = ['Shared notice', 'First status.', 'Second status.', 'Third status.', 'Last status.'];
    const panel = 'import "../app.js"; const routes=[[/show menu/i,"public marker"]];' +
        'export function display(player){' + labels.map(s => 'player.sendMessage(' + JSON.stringify(s) + ');').join('') + '}';
    const run = async ({head = '', extra = [], text = data, en, zh, reverse} = {}) => {
        const fs = new MemFS([
            ['BP/manifest.json', manifest(1, [{type:'data'}, script('app.js'), ...extra.map(script)])],
            ['RP/manifest.json', manifest(2, [{type:'resources'}])],
            ['BP/scripts/' + dict, text], ['BP/scripts/' + helper, library],
            ['BP/scripts/app.js', head + main], ['BP/scripts/a/panel.js', panel]
        ]);
        if (reverse) fs.files = new Map([...fs.files].reverse());
        if (zh) fs.writeText('RP/texts/zh_CN.lang', zh);
        if (en) fs.writeText('RP/texts/en_US.lang', en);
        const {workbook} = await NS.runPipeline(fs, {processScripts:true, injectRuntime:true,
            sourceLang:'en_US', targetLangs:['zh_CN']});
        for (const file of fs.list().filter(p => p.endsWith('.js')))
            acorn.parse(await fs.readText(file), {ecmaVersion:'latest', sourceType:'module'});
        const source = await fs.readText('RP/texts/en_US.lang');
        return {source, en:NS.parseLang(source), zh:await fs.readText('RP/texts/zh_CN.lang'),
            table:await fs.readText('BP/scripts/' + dict), helpers:await fs.readText('BP/scripts/' + helper),
            show:await fs.readText('BP/scripts/a/panel.js'), csv:workbook['strings.csv'], aliases:workbook['input_aliases.csv']};
    };
    const fresh = await run(), loaded = await run({head:'import "./locales/blue.js";'});
    const key = s => [...loaded.en].find(([, v]) => v === s)?.[0];
    check('#227 入口循环外的对话表与专用助手保留原字节，专用文本不发布',
        fresh.table === data && fresh.helpers === library && !fresh.csv.includes('locales/') &&
        ![...fresh.en.values()].some(s => /Unused message|Keep private name/.test(s)) && !!key('Unused message'));
    check('#227 可达脚本共享词条保留历史键，工作表归属实际调用方',
        labels.every(s => !!key(s) && fresh.en.get(key(s)) === s && fresh.show.includes(JSON.stringify(key(s)))) &&
        fresh.csv.split('\n').some(r => r.includes('Shared notice') && r.includes('a/panel.js')));
    check('#227 仅离线模块的输入规则不进入工作表',
        fresh.aliases.includes('public marker') && !fresh.aliases.includes('private marker') && loaded.aliases.includes('private marker'));
    for (const [name, opts] of [
        ['静态导入',{head:'import "./locales/blue.js";'}],
        ['转导出',{head:'export * from "./locales/blue.js";'}],
        ['命名转导出',{head:'export {translateOutput} from "./locales/blue.js";'}],
        ['字面量动态导入',{head:'import("./locales/blue");'}],
        ['未知动态导入',{head:'import(getModuleName());'}],
        ['未知路径',{head:'import "./missing.js";'}],
        ['其他加载方式',{head:'require(name);'}],
        ['第二个入口',{extra:[dict]}],
        ['缺失入口',{extra:['no-entry.js']}],
        ['结构不符',{text:data.replace('d:true','d:flag')}]
    ]) {
        const result = await run(opts);
        check('#227 ' + name + '保留原有词表提取', result.csv.includes('Unused message') && result.aliases.includes('private marker'));
    }
    const sharedHelper = await run({head:'import "./locales/shared.js";'});
    check('#227 助手被入口引用后继续提取', sharedHelper.csv.includes('Keep private name') && sharedHelper.table === data);
    const history = loaded.zh.replace('=Unused message','=历史私有译文').replace('=Shared notice','=共享通知')
        .replace('=First status.','=第一条').replace(/^.*=Second status\.\r?\n/m,'')
        .replace('=Third status.','=第三条').replace('=Last status.','=最后一条');
    for (const source of [loaded.source, undefined]) {
        const result = await run({en:source, zh:history});
        const repacked = await run({en:source, zh:history, reverse:true});
        check('#343 ' + (source ? '双语' : '仅中文') + '重新打包后共享词条仍由原文件分配',
            labels.every(s => repacked.en.get(key(s)) === s && repacked.show.includes(JSON.stringify(key(s)))) &&
            NS.parseLang(repacked.zh).get(key('Shared notice')) === '共享通知');
        const zh = NS.parseLang(result.zh);
        check('#343 ' + (source ? '双语' : '仅中文') + '缺行只回退本行，旧译文不复制到工作表',
            labels.every((s,i) => result.en.get(key(s)) === s && zh.get(key(s)) ===
                ['共享通知','第一条','Second status.','第三条','最后一条'][i] && result.show.includes(JSON.stringify(key(s)))) &&
            !result.csv.includes('Unused message') && zh.get(key('Unused message')) === '历史私有译文' &&
            (source || !result.en.has(key('Unused message'))));
    }
    assert.ok(loaded.csv.includes('Unused message'));
};
