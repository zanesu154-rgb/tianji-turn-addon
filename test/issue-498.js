'use strict';

const vm = require('node:vm');

module.exports = async function guideHistory(NS, MemFS, check) {
    const root = 'BP/scripts/GearGuideBook/', data = root + 'data.js', reader = root + 'main.js';
    const en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang', entity = 'entity.harbor:petrel.name';
    const titles = ['Coastal journal', 'Petrel', 'Sea breeze', 'High tide', 'Harbor lights'];
    const pages = Object.fromEntries(titles.map((title,i) => ['p'+i, {
        id: 'p'+i, title: { content: title }, body: { content: 'Read this chapter about ' + title + '.' },
        buttons: [{ text: titles[(i+1)%titles.length], destination: 'p'+((i+1)%titles.length), iconPath:'textures/ui/icon' }]
    }]));
    const guide = { pack_id:'harbor', home_page:'p0', pages };
    const moduleText = book => 'export default ' + JSON.stringify(book) + ';';
    const main = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'import * as data from "./data.js";',
        'const content = data.default, pages = content.pages;',
        'const processText = text => { const m = {rawtext:[{text:""}]}; m.rawtext.push({text}); return m; };',
        'function showGuidebookPage(player, id) {',
        '    const page = pages[id], form = new ActionFormData();',
        '    form.title(processText(page.title.content));',
        '    form.body(processText(page.body.content));',
        '    for (const button of page.buttons) form.button(processText(button.text),button.iconPath);',
        '    return form.show(player);',
        '}'
    ].join('\n');
    class ActionFormData {
        title(m) { this.titleValue = m; }
        body(m) { this.description = m; }
        button(m,icon) { this.label = m; this.icon = icon; }
        show(p) { this.player = p; return this; }
    }
    const manifest = (type,n,listed=false) => JSON.stringify({format_version:2,modules:[{type}],
        header:{name:listed?'pack.name':'Sample',description:listed?'pack.description':type,uuid:'49800000-0000-4000-8000-00000000000'+n}});
    async function run(previous, english, opts = {}, book = guide, script = main, more = []) {
        const fs = new MemFS([
            ['BP/manifest.json', manifest('data',1)], ['RP/manifest.json',manifest('resources',2,opts.fillMissing===false)],
            ['BP/entities/petrel.json', JSON.stringify({'minecraft:entity':{description:{
                identifier:'harbor:petrel',is_spawnable:true,is_summonable:true},components:{}}})],
            [data, moduleText(book)], [reader, script], ...more
        ]);
        if (previous) fs.writeText(zh,previous);
        if (english) fs.writeText(en,english);
        const result = await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],processScripts:true,
            injectRuntime:true,placeholderNames:true,fillMissing:true,...opts});
        const source = fs.list().includes(en) ? await fs.readText(en) : '', raw = await fs.readText(zh);
        const a = await fs.readText(data), b = await fs.readText(reader);
        for (const js of [a,b]) acorn.parse(js,{ecmaVersion:'latest',sourceType:'module'});
        const player = {}, context = vm.createContext({ActionFormData});
        const evalModule = s => vm.runInContext('(() => {\n'+s+'\n})()',context,{timeout:1500});
        context.data = {default:evalModule(a.replace('export default ','return '))};
        const show = evalModule(b.replace(/^import .+$/gm,'') + '\nreturn showGuidebookPage;');
        const forms = Object.keys(book.pages).map(id=>show(player,id));
        const languages = fs.list().includes('RP/texts/languages.json') ? JSON.parse(await fs.readText('RP/texts/languages.json')) : [];
        return {fs, source, raw, languages, table:NS.parseLang(raw), original:NS.parseLang(source), player, forms,
            code:a, reader:b, warnings:result.ctx.warnings, verified:result.ctx.bookTables?.has(data)};
    }
    const first = await run();
    const texts = Object.values(pages).flatMap(p=>[p.title.content,p.body.content]);
    const keys = texts.map(s=>[...first.original].find(([k,v])=>k.startsWith('script.data.str') && v===s)?.[0]);
    const line = (raw,key,value) => raw.split(/(?<=\n)/).map(s=>s.startsWith(key+'=') ?
        value===null ? '' : key+'='+value+(s.match(/\r?\n$/)?.[0]||'') : s).join('');
    const one = m => m?.rawtext ? m.rawtext.map(one).join('') : m?.translate || m?.text || '';
    const translated = texts.map((_,i)=>'章节手译·'+i);
    const same = (r, labels, ids=keys) => r.forms.every((form,i)=>{
        const k = [i*2,i*2+1,((i+1)%titles.length)*2];
        return [form.titleValue,form.description,form.label].every((val,j)=>{
            const id = one(val), pos = k[j];
            return id === ids[pos] && r.table.get(id) === labels[pos] && r.original.get(id) === texts[pos];
        }) && form.player===r.player && form.icon==='textures/ui/icon';
    });
    const test = (name,ok) => check('#498 '+name,!!ok);
    test('首次转换的书页、相邻按钮和同名实体分开登记', keys.every(Boolean) && same(first,texts) && first.table.get(entity)==='Petrel');
    const native = line(first.raw,entity,'实体手译');
    const marked = keys.reduce((s,k,i)=>line(s,k,translated[i]),native);
    const gap = 4;
    for (const bilingual of [true,false]) {
        const label = bilingual ? '双语' : '仅中文';
        let prev = marked, original = first.source;
        for (let n=0;n<3;n++) {
            const r = await run(prev,bilingual ? original : undefined);
            test(label+'第'+(n+1)+'次回填保留书页手译和实体名', same(r,translated) && r.table.get(entity)==='实体手译');
            prev = r.raw;
            original = r.source;
        }
        const only = await run(line(first.raw,keys[gap],translated[gap]),bilingual ? first.source : undefined);
        test(label+'只手改相邻一页，不归给同名实体',same(only,texts.map((t,i)=>i===gap?translated[i]:t)));
        const partial = await run(line(marked,keys[gap],null),bilingual?line(first.source,keys[gap],null):undefined);
        test(label+'缺一页时只回退这一页',same(partial,translated.map((t,i)=>i===gap?texts[i]:t)));
        const back = await run(partial.raw,bilingual?undefined:partial.source);
        test(label+'带缺行切换回填模式后，其他字段位置保持不变',same(back,translated.map((t,i)=>i===gap?texts[i]:t)));
    }
    const nativeOnly = await run(native,first.source);
    test('双语旧稿只译实体时仍能在书页上看到该译文，原有书页键保留',same(nativeOnly,
        texts.map(t=>t==='Petrel'?'实体手译':t),keys.map((k,i)=>texts[i]==='Petrel'?entity:k)) &&
        nativeOnly.table.get(keys[2])==='Petrel');
    const conflict = await run(marked,line(first.source,keys[0],'An older book'));
    test('旧稿英文原文冲突时不认领整表',!conflict.verified && conflict.original.get(keys[0])==='An older book');
    const shifted = await run(line(marked,keys[3],texts[7]));
    test('只放回中文时，残留的另一页原文也能否决错误布局',!shifted.verified);
    const ambiguous = await run(native+'entity.harbor:other.name=另一个实体\n',first.source+'entity.harbor:other.name=Petrel\n');
    test('两个同名实体不替未译书页作主',same(ambiguous,texts));
    const sparse = await run(keys.slice(0,4).reduce((s,k)=>line(s,k,null),marked));
    test('零散残稿不足以确认整表时不强行按位置回填',!sparse.verified);
    const noRuntime = await run(marked,first.source,{injectRuntime:false});
    test('关闭注入保留原显示调用',!noRuntime.verified && !noRuntime.reader.includes('__i18n.M('));
    const invalid = {...guide,home_page:'missing'};
    const other = await run(marked,first.source,{},invalid);
    const broken = await run(marked,first.source,{},guide,main.replace('form.body(processText(page.body.content))','form.body(page.body.content)'));
    const collision = await run(marked,first.source,{},guide,main,[['BP/scripts/other/data.js','export const amount = 5;']]);
    const another = await run(marked,first.source,{},guide,main,[['More/manifest.json',manifest('resources',3)]]);
    const orphan = JSON.parse(JSON.stringify(guide));
    orphan.pages.p1.buttons[0].destination='absent';
    const dangling = await run(marked,first.source,{},orphan);
    test('多个资源包或跳转目标缺失时不采用书页专用规则',!another.verified && !dangling.verified);
    test('没有首页、缺正文调用或有重名脚本时沿用常规处理', !other.verified && !broken.verified && !collision.verified);
    const unmarked = await run(marked.replace(/^## ==== addon-i18n ====.*$/gm,''));
    const warning = r => r.warnings.find(s=>s.includes('指南书旧稿'));
    test('没有工具标记时提示检查原稿，不把作者键当作旧稿', !unmarked.verified && warning(unmarked) &&
        keys.every((k,i) => unmarked.table.get(k)===translated[i]));
    test('标记或英文有冲突时的提示跟随界面语言',warning(conflict) &&
        ['en_US','ja_JP','ko_KR','ru_RU'].every(l=>{
            const msg=NS.LogI18n.tr(warning(conflict),l);
            return msg.includes(data) && !msg.includes('指南书旧稿');
        }) && !warning(nativeOnly));
    const multibook = JSON.parse(JSON.stringify(guide));
    for(const p of Object.values(multibook.pages)) p.body.content = p.title.content+'\nView on the map';
    const multi = (prev,source) => run(prev,source,{},multibook);
    const fresh = await multi();
    const rows = [...fresh.original].filter(([k])=>k.startsWith('script.data.str'));
    const values = new Map(rows.map(([k,s],i)=>[k,'书稿'+i+(s.includes('\\n')?'\\n见地图':'')]));
    const note = (condensed,drop) => rows.reduce((raw,[k,s])=>line(raw,k,drop.includes(s)?null:
        condensed?values.get(k).split('\\n')[0]:values.get(k)),fresh.raw);
    const shortened = await multi(note(true,[]));
    const fullMatch = (r,condensed,drop) => r.forms.every((f,i) => {
        const title = titles[i], body = multibook.pages['p'+i].body.content.replace(/\n/g,'\\n');
        return [[f.titleValue,title],[f.description,body],[f.label,titles[(i+1)%titles.length]]].every(([v,s])=>{
            const k=one(v), expected=values.get(k);
            return expected && r.original.get(k)===s && r.table.get(k)===(drop.includes(s)?s:condensed?expected.split('\\n')[0]:expected);
        });
    });
    test('完整旧稿的每段均已改成单句，排除拆行版后保留手译',shortened.verified && fullMatch(shortened,true,[]));
    const gaps = titles.slice(0,3), holes = await multi(note(false,gaps));
    test('保留全书各段的换行特征时，可以单独补回多处缺失的标题',holes.verified && fullMatch(holes,false,gaps));
    const weak = await multi(note(true,gaps));
    test('同样的缺行稿缺乏分段证据时不应用位置对齐',!weak.verified && warning(weak));
    const indexPath = 'RP/texts/languages.json';
    const header = 'pack.name=Guide\npack.description=Guide books\n';
    const listed = await run(header+marked, header+first.source, {fillMissing:false}, guide, main, [[indexPath,'["en_US","en_GB"]']]);
    test('关闭补全且完整认领旧稿时仍在语言清单登记中文，保留已有顺序',same(listed,translated) &&
        JSON.stringify(listed.languages) === '["en_US","en_GB","zh_CN"]');
    const already = await run(listed.raw,listed.source,{fillMissing:false},guide,main,[[indexPath,JSON.stringify(listed.languages)]]);
    test('再回填不重复登记语言',same(already,translated) && already.languages.filter(k=>k==='zh_CN').length===1);
    const own = await run(header+native,undefined,{fillMissing:false},guide,main,[[indexPath,'["en_US"]']]);
    test('仅中文关闭补全时，已认领的英文仍按脚本原文显示',same(own,texts) && own.table.get(entity)==='实体手译');
    const absent = await run(header+line(marked,keys[gap],null),header+first.source+'custom.author=Leave this alone\n',
        {fillMissing:false},guide,main,[[indexPath,'["en_US"]']]);
    test('缺译的书页回退脚本本身，未指定的作者键不从英语复制',
        same(absent,translated.map((t,i)=>i===gap?texts[i]:t)) && !absent.table.has('custom.author'));
    // 两种语言只翻了各自负责的行，未翻译处仍保留原文。先读到哪一份都不应污染英文列。
    const fr = 'RP/texts/fr_FR.lang';
    const drafts = keys.map((k,i)=>i%2?'稿件'+i:'Note '+i);
    const work = odd=>keys.reduce((s,k,i)=>!!(i%2)===odd?line(s,k,drafts[i]+'\t#keep '+i):s,first.raw);
    const partials = [false,true].map(odd=>texts.map((s,i)=>!!(i%2)===odd?drafts[i]:s));
    for (const french of [true,false]) {
        const opt = {targetLangs:['zh_CN','en_US','fr_FR']}, label = french?'法文先读':'中文先读';
        const pair = [[fr,work(false)],[zh,work(true)]];
        let previous = french?pair:pair.slice().reverse();
        for (let i=0;i<3;i++) {
            const result = await run(undefined,undefined,{...opt,fillMissing:i!==1},guide,main,previous);
            const other = await result.fs.readText(fr), table = NS.parseLang(other);
            test(label+'第'+(i+1)+'轮保留各自手译、行尾注释及脚本英文',same(result,partials[1]) &&
                keys.every((k,n)=>table.get(k)===partials[0][n] &&
                    (n%2?result.raw:other).includes(k+'='+drafts[n]+'\t#keep '+n)));
            previous = [[zh,result.raw],[en,result.source],[fr,other]];
        }
    }
};
