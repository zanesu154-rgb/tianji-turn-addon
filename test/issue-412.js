const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function protectMission(NS, MemFS, check) {
    const root='BP/scripts/bta/', texts='RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type, description:type, uuid:'84120000-1111-4111-8111-11111111111'+n, version},
        modules:[{type,uuid:'84120000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const dict = `const EN = {"mis.protect.t": "Bodyguard", "role.bodyguard": "Bodyguard", "mis.locked": "locked"};
const ES = {"mis.protect.t": "Guardaespaldas", "role.bodyguard": "Guardaespaldas", "mis.locked": "bloqueada"};
export function getLang(p) { return p.lang; }
export function t(p,k){return (getLang(p)==="es"?ES:EN)[k];}`;
    const script = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'import { t } from "./i18n.js";',
        'export async function missionsMenu(p, cat) {',
        '    const f = new ActionFormData();',
        '    for (const id of cat) {',
        '        const av = p.available;',
        '        f.button(`§l${t(p, "mis." + id + ".t")}  §r§2${p.amount}${av === true ? "" : "  §4(" + t(p, "mis.locked") + ")"}\\n§8${p.note}`);',
        '    }',
        '    return f;',
        '}'
    ].join('\n');
    const identity='entity.bta:bodyguard.name', key=i=>'script.i18n.str_'+i, alias=l=>'script.i18n.mis_protect_'+l;
    const marker='## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const fields=[[678,'Before A'],[679,'Bodyguard'],[680,'After A'],[1598,'Before B'],[1599,'Guardaespaldas'],[1600,'After B']];
    const input=(zh,missing=[])=>identity+'='+(zh?'实体名':'Bodyguard')+'\n'+marker+fields.map(([i,s])=>
        missing.includes(i)?'':key(i)+'='+(zh?'独立任务 '+i:s)+'\n').join('');
    async function run({src=dict,code=script,zh=input(true),en=input(false),es='Guardaespaldas',version,injectRuntime=true,splitNewlines=false}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [root+'i18n.js',src],[root+'missions.js',code],[texts+'en_US.lang',en],[texts+'es_ES.lang',identity+'='+es+'\n'],
            [texts+'zh_CN.lang',zh]]);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime,splitNewlines});
        const get = file => fs.files.get(file), chinese = get(texts+'zh_CN.lang');
        return {code:get(root+'missions.js'),dict:get(root+'i18n.js'),zh:chinese,values:NS.parseLang(chinese)};
    }
    async function show(out,lang,available=true) {
        const label = lang==='es'?'Guardaespaldas':'Bodyguard';
        class ActionFormData {
            constructor(){ this.rows=[]; }
            button(m){ this.rows.push(JSON.parse(JSON.stringify(m))); }
        }
        const strip = source=>source.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const body = '(()=>{'+strip(out.dict)+'})();\n'+strip(out.code)+'\nmissionsMenu';
        const open = vm.runInNewContext(body,{ActionFormData,t:()=>label,__lfmcBtaMissionLang:p=>p.lang},{timeout:1500});
        const form = await open({lang,available,amount:500,note:'memo'},['protect','other']);
        assert.equal(form.rows.length,2);
        return form.rows.map(row=>JSON.stringify(row));
    }
    const first = await run();
    for (const [lang,i] of [['en',679],['es',1599]]) {
        const [title,other] = await show(first,lang,false);
        assert.ok(title.includes(alias(lang)),title);
        assert.equal(first.values.get(alias(lang)),'独立任务 '+i);
        assert.ok(other.includes(identity) && !other.includes(alias(lang)));
        assert.ok(title.includes('mis_locked_'+lang) && title.includes('500'));
    }
    check('#412 the mission title and a same-name mob keep different keys and values',first.values.get(identity)==='实体名');
    const manual=first.zh.replace('独立任务 679','任务甲 75%% $1').replace('独立任务 1599','任务乙');
    const plain=identity+'=Bodyguard\n';
    const second=await run({zh:manual,en:plain,splitNewlines:true});
    const third=await run({zh:second.zh,en:plain});
    for (const out of [second,third]) for (const [lang,expected] of [['en','任务甲 75%% $1'],['es','任务乙']]) {
        assert.equal(out.values.get(alias(lang)),expected);
        assert.ok((await show(out,lang))[0].includes(alias(lang)));
    }
    check('#412 separate edits survive both split and unsplit Chinese-only imports',third.values.get(identity)==='实体名');
    // Split -> Chinese-only -> bilingual can put the other language in
    // the former numbered slot while keeping a proven display key.
    const displaced = input(false).replace('str_679=Bodyguard','str_679=Guardaespaldas') +
        alias('en')+'=Bodyguard\n'+alias('es')+'=Guardaespaldas\n';
    const rejoined = await run({zh:manual,en:displaced});
    assert.ok((await show(rejoined,'en'))[0].includes(alias('en')));
    assert.equal(rejoined.values.get(alias('en')),'任务甲 75%% $1');
    check('#412 a dedicated mission title survives bilingual reuse of its previous number',
        rejoined.values.get(alias('es'))==='任务乙');
    const old=input(true,[679,1599]);
    const recovered=await run({zh:old,en:plain});
    for (const lang of ['en','es']) assert.ok((await show(recovered,lang))[0].includes(identity));
    const conflict=await run({zh:old,en:plain,es:'Other name'});
    check('#412 missing titles only reuse a verified entity row',!(await show(conflict,'es'))[0].includes(identity));
    const ast = acorn.parse(dict,{ecmaVersion:'latest',sourceType:'module'});
    const untranslated = NS.parseLang(input(false));
    const resources = new Map([['zh_CN',{map:untranslated}],['en_US',{map:NS.parseLang(plain)}],
        ['es_ES',{map:new Map([[identity,'Guardaespaldas']])}]]);
    const rows = NS.btaProtectTitles(ast,untranslated,resources);
    check('#412 an untranslated resource fallback cannot override the other language',rows.length===0);
    const busy = await run({src:dict.replace('const EN = {','const EN = {"other.title": "Another ride", '),
        zh:input(true).replace('独立任务 679','Another ride'),en:plain});
    const otherTitle = (await show(busy,'en'))[0];
    assert.ok(!otherTitle.includes(alias('en')),otherTitle);
    check('#412 a different source registered in the vacant slot is not a mission translation',
        otherTitle.includes(identity) && !busy.values.has(alias('en')));
    const wrong = await run({en:input(false).replace('str_679=Bodyguard','str_679=Other job')});
    const author = await run({zh:alias('en')+'=作者名称\n'+input(true)});
    assert.ok(!wrong.code.includes(alias('en')) && wrong.code.includes(alias('es')));
    assert.ok(!author.code.includes(alias('en')) && author.values.get(alias('en'))==='作者名称');
    let controls=0;
    for (const result of [await run({version:[2,6,0]}),await run({injectRuntime:false}),
        await run({src:dict.replaceAll('role.bodyguard','role.other')}),await run({code:script.replace('missionsMenu','anotherMenu')})]) {
        assert.ok(!result.code.includes('__lfmcBtaMissionTitle') && !result.zh.includes(alias('en')));
        controls++;
    }
    check('#412 changes to source identity or script shape keep ordinary handling',controls===4);
};
