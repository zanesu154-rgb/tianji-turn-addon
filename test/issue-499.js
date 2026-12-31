'use strict';

const vm = require('node:vm');

module.exports = async function guideLines(NS, MemFS, check) {
    const data = 'BP/scripts/GearGuideBook/data.js', main = data.replace(/data\.js$/, 'main.js');
    const en = 'RP/texts/en_US.lang', zh = 'RP/texts/zh_CN.lang';
    const coast = '§6Stay close to the coast;', reef = 'Keep away from the reef;', wind = 'Watch the wind';
    const text = '\n'+coast+'\n\n  '+reef+'  \r\n'+wind+'\n', technical = 'return some.value;\nconst speed = 5;\n/execute as @s run say bye;\ntextures/ui/red.png;';
    const spaced = wind+'\n\n§eSailing directions:§6\nWait for a clear day\n\n§aCheck the radio§r\n';
    const reader = [
        'import * as source from "./data.js";',
        'import { ActionFormData } from "@minecraft/server-ui";',
        'const content = source.default, pages = content.pages;',
        'let calls = 0;',
        'const processText = text => {',
        '    calls++;',
        '    const list = {rawtext:[{text:""}]};',
        '    for (const part of text.split("#")) {',
        '        if (part === "sea") list.rawtext.push({translate:"native.sea",with:["\\n"]});',
        '        else list.rawtext.push({text:part});',
        '    }',
        '    return list;',
        '};',
        'function showGuidebookPage(id) {',
        '    const page = pages[id], form = new ActionFormData();',
        '    form.title(processText(page.title.content));',
        '    form.body(processText(page.body.content));',
        '    for(const button of page.buttons) form.button(processText(button.text),button.icon);',
        '    return [form,calls];',
        '}'
    ].join('\n');
    const page = (id,content) => ({id, title:{content:'Navigation charts'},body:{content},
        buttons:[{text:'Return to port',destination:'home',icon:'textures/ui/anchor'}]});
    const book = {pack_id:'coast', home_page:'home', pages:{home:page('home',text),
        tide:page('tide',wind+'\n#sea#\n'+reef), code:page('code',technical),list:page('list',spaced)}};
    const manifest = (type,n) => JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Example',description:type,uuid:'49900000-0000-4000-8000-00000000000'+n}});
    class ActionFormData {
        title(v) { this.heading=v; }
        body(v) { this.value=v; }
        button(v,icon) { this.option=v; this.icon=icon; }
    }
    async function run(history={}, opts={}, js=reader, inputBook=book) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [data, 'export default '+JSON.stringify(inputBook)+';'],[main,js],...Object.entries(history)]);
        const result = await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,targetLangs:['en_US','zh_CN'],splitNewlines:true,...opts});
        const input = await fs.readText(data), code = await fs.readText(main);
        for (const s of [input,code]) acorn.parse(s,{ecmaVersion:'latest',sourceType:'module'});
        const ctx = vm.createContext({ActionFormData});
        const evaluate = s => vm.runInContext('(() => {\n'+s+'\n})()',ctx,{timeout:1000});
        ctx.source = {default:evaluate(input.replace('export default ','return '))};
        const show = evaluate(code.replace(/^import .+$/gm,'')+'\nreturn showGuidebookPage;');
        const a = await fs.readText(en), b = await fs.readText(zh);
        const [home,calls]=show('home'), [tide,total]=show('tide');
        return {warnings:result.ctx.warnings,home,calls,tide,total,list:show('list')[0],a,b,original:NS.parseLang(a),target:NS.parseLang(b),code};
    }
    const test = (name,ok) => check('#499 '+name,!!ok);
    const read = (m,table) => m.rawtext ? m.rawtext.map(x=>read(x,table)).join('') : m.translate ? table.get(m.translate) ?? '?' : m.text;
    const first = await run();
    const key = s => [...first.original].find(([k,v])=>k.startsWith('script.data.str')&&v===s)?.[0];
    const k1=key(coast), k2=key(reef), k3=key(wind);
    test('两个分号结尾的正文行有独立的键', k1 && k2 && k1!==k2 && k3);
    test('作者空行、缩进、回车和行末换行在实际正文中不变', read(first.home.value,first.original)===text);
    test('段首段尾有颜色码时不重复重置，不吞掉段间的空行',read(first.list.value,first.original)===spaced);
    test('不会把命令、语句或资源路径补成正文', technical.split('\n').every(s=>!key(s)));
    test('每处只求值一次，标题、按钮与图标不变',first.calls===3 && first.total===6 &&
        read(first.home.heading,first.original)==='Navigation charts' && read(first.home.option,first.original)==='Return to port' &&
        first.home.icon==='textures/ui/anchor');
    const sea = first.tide.value.rawtext.find(x=>x.translate==='native.sea');
    test('原生翻译和参数位置保留',sea && sea.with.length===1 && sea.with[0]==='\n' &&
        read(first.tide.value,new Map([...first.original,['native.sea','海面']]))===wind+'\n海面\n'+reef);
    const edit = (s,key,v) => s.split(/(?<=\n)/).map(t=>t.startsWith(key+'=')?v===null?'':key+'='+v+'\n':t).join('');
    const prior = s => edit(edit(s,k1,null),k2,null);
    const marked = edit(edit(edit(first.b,k1,'§6靠岸；'),k2,'避开礁石；'),k3,'观察风向');
    const expected = text.replace(coast,'§6靠岸；').replace(reef,'避开礁石；').replace(wind,'观察风向');
    for(const bi of [true,false]) {
        const label = bi?'双语':'仅中文';
        let prev={[zh]:marked};
        if(bi)prev[en]=first.a;
        for(let n=0;n<3;n++) {
            const r=await run(prev);
            test(label+'拆行回填第'+(n+1)+'轮保留正文和格式',read(r.home.value,r.target)===expected &&
                read(r.home.value,r.original)===text && r.target.get(k2)==='避开礁石；');
            prev={[zh]:r.b}; if(bi)prev[en]=r.a;
        }
        const old = await run(bi?{[zh]:prior(marked),[en]:prior(first.a)}:{[zh]:prior(marked)});
        test(label+'旧稿保留原行，只补缺少的两句',old.target.get(k3)==='观察风向' &&
            old.target.get(k1)===coast && old.target.get(k2)===reef && read(old.home.value,old.target)===text.replace(wind,'观察风向'));
    }
    const full = await run({},{splitNewlines:false}), off = await run({},{injectRuntime:false});
    const warn = r=>r.warnings.find(s=>s.includes('沿用指南书旧稿'));
    for (const bi of [true,false]) {
        const label = bi?'双语':'仅中文';
        const input = bi?{[zh]:marked,[en]:first.a}:{[zh]:marked};
        const keep = await run(input,{splitNewlines:false});
        test(label+'整段选项遇到旧拆行稿时，保留全部旧行并提示',
            warn(keep) && read(keep.home.value,keep.target)===expected && read(keep.home.value,keep.original)===text);
        const next = await run(bi?{[zh]:keep.b,[en]:keep.a}:{[zh]:keep.b},{fillMissing:false});
        test(label+'关闭补全后按行再回填，原文和手译不丢失',
            !warn(next) && read(next.home.value,next.target)===expected && read(next.home.value,next.original)===text);
        const head = [...full.original].find(([k,v])=>k.startsWith('script.data.str') && v==='Navigation charts')?.[0];
        const hand = edit(full.b,head,'导航图志');
        const switched = await run(bi?{[zh]:hand,[en]:full.a}:{[zh]:hand});
        test(label+'拆行选项遇到整段旧稿时保留书页原来的键和标题',
            warn(switched) && read(switched.home.heading,switched.target)==='导航图志' &&
            switched.original.get(head)==='Navigation charts' && ![...switched.original.values()].includes(reef));
        if (bi) test('保留旧稿布局的提示随界面语言切换',!!warn(keep) &&
            ['en_US','ja_JP','ko_KR','ru_RU'].every(locale=>{
                const msg=NS.LogI18n.tr(warn(keep),locale);
                return msg.includes(data) && !msg.includes('沿用指南书旧稿');
            }));
    }
    const other = await run({},{},reader.replace('form.body(processText(page.body.content))','form.body(page.body.content)'));
    const added = r=>[...r.original.values()].some(v=>v===coast || v===reef);
    test('关闭拆行、关闭注入或缺少对应调用时，沿用原提取逻辑', !added(full) && !added(off) && !added(other));
    // 同一本书的说明行会在不同段落重复出现，拆行版可能比整段版短。
    const lines = ['Follow the wind','Stay near the rocks','Watch the tide','Follow the coast','Keep sailing north',
        'Slow down near the inlet','Head for the lighthouse','Return to shelter'];
    const pairs = [[0,1],[2,3],[4],[5],[6],[7],[1],[2],[3],[7]];
    const ids = ['home','tide','list','port','wind','coast','sail','lake','sand','sea'];
    const journal = {...book,pages:Object.fromEntries(ids.map((id,i) => [id,page(id,pairs[i].map(j=>lines[j]).join('\n'))]))};
    const issue = (history,splitNewlines) => run(history,{splitNewlines},reader,journal);
    const split = await issue({},true), paragraphs = await issue({},false);
    const slots = m => [...m].filter(([k])=>k.startsWith('script.data.str'));
    const old = slots(split.original), whole = slots(paragraphs.original);
    const label = new Map(old.map(([k,s],i)=>[s,'航海笔记'+i+(s===lines[0]?'\\n补充说明':'')]));
    const paper = old.reduce((s,[k,v])=>edit(s,k,label.get(v)),split.b);
    const wanted = pairs[0].map(i=>label.get(lines[i])).join('\n');
    const expectedSlots = r=>old.every(([k,s])=>r.original.get(k)===s && r.target.get(k)===label.get(s));
    test('短表与长表部分重合，手动换行的说明和整段键位置相同',
        old.length<whole.length && old.length>=whole.length*.8 && old.some(([k,s])=>s===lines[0]&&paragraphs.original.get(k)?.includes('\\n')));
    let manuscript=paper;
    for(const [i,split] of [false,true,false].entries()) {
        const r=await issue({[zh]:manuscript},split);
        test('仅中文拆行译文手动换行后仍按行回填第'+(i+1)+'轮',expectedSlots(r) && read(r.home.value,r.target)===wanted &&
            slots(r.original).length===old.length && !!warn(r)===!split);
        manuscript=r.b;
    }
    const preserved=await issue({[zh]:paper,[en]:split.a},false);
    test('双语稿里手动换行仍正确保留',expectedSlots(preserved) && read(preserved.home.value,preserved.target)===wanted);
    const gap = old[old.length-1][0];
    const missing = await issue({[zh]:edit(paper,gap,null)},false);
    test('手动换行的拆行稿缺末行，保留其余译文并单独补齐', read(missing.home.value,missing.target)===wanted &&
        old.every(([k,s])=>missing.original.get(k)===s && missing.target.get(k)===(k===gap?s:label.get(s))));
    const fullNotes = whole.map(([k,s],i)=>[k,'整段笔记'+i+(s.includes('\\n')?'\\n附言':'')]);
    const sheet = fullNotes.reduce((s,[k,v])=>edit(s,k,v),paragraphs.b);
    const trimmed = fullNotes.slice(-2).reduce((s,[k])=>edit(s,k,null),sheet);
    const valid = await issue({[zh]:trimmed},false);
    test('原本按段翻译的稿件缺两行，分段证据充分时保留整段键',!warn(valid) &&
        slots(valid.original).length===whole.length && fullNotes.slice(0,-2).every(([k,v])=>valid.target.get(k)===v) &&
        read(valid.home.value,valid.target)===fullNotes[1][1]);
};
