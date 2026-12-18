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
        return {pins:ctx.btaPinnedScriptKeys,code:await files.readText(script),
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
};
