const vm = require('node:vm');

module.exports = async function multilineHistory(NS, MemFS, check) {
    const original = '¿Comprar {0} por {1}?\nTipo: {2}\nIngreso diario: {3}';
    const english = 'Buy {0} for {1}?\nType: {2}\nDaily income: {3}';
    const title = '§lTutorial§r\nA second line with some instructions.';
    const page = title + ' Next page.';
    const custom = '定制 {1} 购买 {0}\\n类型 {2}\\n收入 {3}';
    const id = n => 'script.i18n.str_' + n;
    const dict = `const EN = {'prop.confirm':${JSON.stringify(english)},'tut.2':'Guide'};
const ES = {'prop.confirm':${JSON.stringify(original)},'tut.2':${JSON.stringify(page)}};
export function t(p,key){return ES[key] ?? EN[key]}`;
    const source = [english, original, page, title].map(NS.toLangValue);
    const translated = [custom.replace('定制','另一版'),custom,'§l帮助§r\\n页面全文','§l帮助§r\\n页面摘录'];
    const rows = [461,1383,1724,1725].map(id);
    const lang = values => '## ==== addon-i18n ====\n' + values.map((v,i) =>
        (rows[i] || id(2228)) + '=' + v + '\n').join('');
    const manifest = (type,i) => JSON.stringify({format_version:2,header:{version:[2,7,0],name:type,
        description:type,uuid:'211cc81a-b580-4980-8bbf-6b7d727ce21'+i},modules:[{type}]});
    async function run({js=dict,en=lang(source),zh=lang(translated),options={},folder='bta'}={}) {
        const script = 'BP/scripts/'+folder+'/i18n.js', path = 'RP/texts/';
        const files = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [script,js],[path+'en_US.lang',en],[path+'zh_CN.lang',zh]]);
        const {ctx} = await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],fillMissing:true,...options});
        return {ctx,pins:ctx.btaPinnedScriptKeys,code:await files.readText(script),
            en:await files.readText(path+'en_US.lang'),zh:await files.readText(path+'zh_CN.lang')};
    }
    function probe(output, raw) {
        const code = output.code.split('// ---- end i18n runtime ----')[0];
        const message = vm.runInNewContext(code + '\n__i18n.M(' + JSON.stringify(raw) + ')', {}, {timeout:1000});
        return message.rawtext?.[0]?.translate;
    }
    let result = await run();
    for (let i=1;i<=3;i++) {
        const zh = NS.parseLang(result.zh), en = NS.parseLang(result.en);
        const keys = [english,original,page,title].map(s => probe(result,s));
        check('#205 multiline source and separate page keys pass '+i, keys.every((k,n) => k === rows[n] &&
            en.get(k) === source[n] && zh.get(k) === translated[n]));
        if (i < 3) result = await run(result);
    }
    for (const [name,args] of Object.entries({
        'wrong script': {folder:'other'}, 'split lines': {options:{splitNewlines:true}},
        'no bilingual marker': {en:'pack.name=World\n'},
        'author ownership': {en:rows[1]+'=Custom\n'+lang(source)},
        'different field': {js:dict.replaceAll('prop.confirm','other.confirm')},
        'duplicate literal': {js:dict+'\nconst other='+JSON.stringify(original)+';'},
        'duplicate template': {js:dict+'\nconst other='+String.fromCharCode(96)+original+String.fromCharCode(96)+';'},
        'stray brace': {zh:lang(translated).replace('定制', '定制{')},
        'extra argument': {zh:lang(translated).replace('定制', '定制%s')},
        'duplicate history': {en:lang([...source,source[1]])},
        'duplicate key': {zh:lang(translated)+rows[1]+'='+custom+'\n'},
        'wrong slots': {zh:lang(translated).replace('定制 {1}', '定制 {0}')},
        'missing line': {zh:lang(translated).replaceAll('{0}\\n类型','{0} 类型')},
    })) check('#205 no pinned key for '+name, !(await run(args)).pins?.has(rows[1]));
    // #426: with injection off, the dictionary itself is not rewritten.
    // Its paragraphs and page fragments must still own the right CSV entries.
    const options = {injectRuntime:false};
    const omit = (s,i) => s.split('\n').filter(line=>!line.startsWith(rows[i]+'=')).join('\n');
    const paragraphs = [english,original,page,title];
    for (const skip of [-1,0,1,3]) {
        let en = lang(source), zh = skip < 0 ? lang(translated) : omit(lang(translated),skip);
        for (let round=0;round<3;round++) {
            const out = await run({en,zh,options});
            const us = NS.parseLang(out.en), cn = NS.parseLang(out.zh);
            const stable = rows.every((key,i) => us.get(key) === source[i] &&
                cn.get(key) === (i===skip ? source[i] : translated[i]) &&
                out.ctx.entries.get(key)?.value === paragraphs[i]);
            check('#426 关闭注入保留多行原文、译文与分页归属 '+(skip<0?'双语':('缺译 '+rows[skip]))+' / '+(round+1),
                stable && out.code===dict && !out.pins);
            en = out.en;
            zh = out.zh;
        }
    }
    const blank = await run({options,zh:lang(translated).replace(custom,'')});
    check('#426 保留显式空值和另一种语言的译文',
        NS.parseLang(blank.zh).get(rows[1]) === '' && NS.parseLang(blank.zh).get(rows[0]) === translated[0]);
    const late = dict + '\nconst Note = { newtip:"§eVisit {0} other galleries {1}" };';
    const follow = await run({options,js:late});
    check('#426 恢复多行段落不移动后续新词条',
        follow.code === late && follow.ctx.entries.get(id(14))?.value === '§eVisit {0} other galleries {1}' &&
        rows.every((key,i)=>follow.ctx.entries.get(key)?.value===paragraphs[i]));
    for (const [label,args] of [
        ['重复中文键',{zh:lang(translated)+rows[1]+'='+custom+'\n'}],
        ['重复原文',{en:lang([...source,source[1]])}],
        ['重复旧键',{en:lang(source)+rows[1]+'='+source[1]+'\n'}],
        ['缺少对应原文',{en:omit(lang(source),1)}],
        ['手写同名键',{en:rows[1]+'=Manual\n'+lang(source)}],
        ['译文参数不匹配',{zh:lang(translated).replace('定制 {1}', '定制 {0}')}],
    ]) {
        const out = await run({...args,options});
        const cn = NS.parseLang(out.zh);
        check('#426 关闭注入跳过不明确的西语旧键，保留相邻译文 '+label,
            !out.ctx.entries.has(rows[1]) && [0,2,3].every(i =>
                out.ctx.entries.get(rows[i])?.value===paragraphs[i] && cn.get(rows[i])===translated[i]));
    }
    for (const [label,args] of [
        ['其他目录',{folder:'other'}],
        ['其他字段',{js:dict.replaceAll('prop.confirm','other.confirm')}],
    ]) {
        const out = await run({...args,options});
        check('#426 关闭注入不绑定其他词典 '+label,
            out.code===(args.js||dict) && !out.ctx.entries.has(rows[1]) && !out.ctx.entries.has(rows[3]));
    }
};
