const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function activeMission(NS, MemFS, check) {
    const root='BP/scripts/bta/', texts='RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type, description:type, uuid:'84130000-1111-4111-8111-11111111111'+n, version},
        modules:[{type,uuid:'84130000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const dict = `const EN = {"mis.current": "Active: {0}", "mis.locked": "locked", "mis.demo.t": "Sample Ride"};
const ES = {"mis.current": "Activa: {0}", "mis.locked": "bloqueada", "mis.demo.t": "Viaje de prueba"};
export function getLang(p){ return p.lang; }
export function t(p,k,arg){return ((p.lang==="en"?EN:ES)[k]||k).replace("{0}",arg);}`;
    const menu = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'import { t } from "./i18n.js";',
        'export async function missionsMenu(p, cat) {',
        '    const m = p.mission;',
        '    const f = new ActionFormData().body(m ? t(p, "mis.current", t(p, "mis." + m.id + ".t")) : t(p, "mis.pick_cat"));',
        '    for (const id of cat) {',
        '        const av = p.available;',
        '        f.button(`§l${t(p, "mis." + id + ".t")}  §r§2${p.amount}${av === true ? "" : "  §4(" + t(p, "mis.locked") + ")"}\\n§8${p.note}`);',
        '    }',
        '    return f;',
        '}'
    ].join('\n');
    const marker='## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const row=(i,value)=>'script.i18n.str_'+i+'='+value+'\n';
    const en=marker+row(588,'Active: {0}')+row(1509,'Activa: {0}');
    const zh=marker+row(588,'§a当前 {0} 60%% $1')+row(1509,'{0} 进行中');
    const alias=lang=>'script.i18n.mis_current_'+lang;
    async function convert({source=dict,body=menu,history=zh,english=en,spanish="",version,injectRuntime=true}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [root+'i18n.js',source],[root+'missions.js',body],[texts+'en_US.lang',english],[texts+'zh_CN.lang',history],[texts+'es_ES.lang',spanish]]);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        const get = name=>fs.files.get(name), result = get(texts+'zh_CN.lang');
        return {menu:get(root+'missions.js'),dict:get(root+'i18n.js'),zh:result,values:NS.parseLang(result),en:NS.parseLang(get(texts+'en_US.lang')),es:NS.parseLang(get(texts+'es_ES.lang'))};
    }
    async function play(out,lang,id='demo') {
        class ActionFormData {
            body(m){ this.text=m;return this; }
            button(m){ this.option=m;return this; }
        }
        const strip = code=>code.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const body='(()=>{'+strip(out.dict)+';Object.assign(globalThis,{t,__lfmcBtaMissionLang:getLang})})();\n'+strip(out.menu)+'\nmissionsMenu';
        const open=vm.runInNewContext(body,{ActionFormData},{timeout:1500});
        const f=await open({lang,mission:id?{id}:null,available:true,amount:230,note:'memo'},['demo']);
        return JSON.parse(JSON.stringify(f));
    }
    const first=await convert(), second=await convert({english:'',history:first.zh});
    for (const out of [first,second]) for (const lang of ['en','es']) {
        const f=await play(out,lang);
        assert.ok(f.text?.rawtext?.[0],JSON.stringify(f.text));
        const node=f.text.rawtext[0];
        assert.equal(node.translate,alias(lang));
        assert.deepEqual(node.with.rawtext,[f.option.rawtext[1]]);
        assert.equal(out.values.get(alias(lang)),lang==='en'?'§a当前 %1$s 60%% $1':'%1$s 进行中');
        assert.ok(!JSON.stringify((await play(out,lang,null)).text).includes(alias(lang)));
    }
    check('#413 the current task uses the same title as its list button and keeps one slot',first.values.has(alias('es')));
    const manual=await convert({english:'', history:first.zh.replace('§a当前 %1$s 60%% $1','§b%1$s 已接')});
    check('#413 a separately edited display template survives a second import',manual.values.get(alias('en'))==='§b%1$s 已接');
    for (const value of ['缺少位置','错误 {1}','重复 {0}{0}','多余 {0} %2$s','字面 %%1$s']) {
        const out=await convert({history:marker+row(588,value)+row(1509,'{0} 正在进行')});
        assert.ok(!JSON.stringify((await play(out,'en')).text).includes(alias('en')));
        assert.equal((await play(out,'es')).text.rawtext[0].translate,alias('es'));
    }
    const gap=await convert({history:marker+row(588,'正在进行 {0}')});
    check('#413 gaps and malformed placeholders fall back independently by language',!gap.values.has(alias('es')));
    const name=alias('en'), english=en+name+'=Active: %1$s\n';
    const edit=name+'=当前 %1$s\n';
    const other=await convert({english:english.replace('588=Active: {0}','588=Something else'),history:zh+edit});
    assert.equal(other.values.get(name),'当前 %1$s');
    assert.equal((await play(other,'en')).text.rawtext[0].translate,name);
    check('#413 the display key survives reuse of a numbered slot',other.menu.includes(name));
    for (const out of [await convert({history:zh+edit+edit}),
        await convert({history:edit+zh}),await convert({history:zh+edit,english:english.replace('=Active: %1$s','=Another: %1$s')}),
        await convert({english:en.replace('588=Active: {0}','588=Another: {0}')})]) {
        assert.ok(!JSON.stringify((await play(out,'en')).text).includes(name));
        assert.equal((await play(out,'es')).text.rawtext[0].translate,alias('es'));
    }
    check('#413 duplicates, author entries and conflicting sources stay out of the prompt',
        !(await convert({history:zh+edit+edit})).menu.includes(name));
    // The legacy list can borrow the shared NPC name. A client that uses
    // another language should still see a consistent, single-language line.
    const role='entity.bta:bodyguard.name=';
    const src=dict.replace('"mis.demo.t": "Sample Ride"', '"mis.protect.t": "Bodyguard", "role.bodyguard": "Bodyguard"')
        .replace('"mis.demo.t": "Viaje de prueba"', '"mis.protect.t": "Guardaespaldas", "role.bodyguard": "Guardaespaldas"');
    const old={source:src,english:role+'Bodyguard\n'+en,spanish:role+'Guardaespaldas\n',
        history:role+'护卫\n'+zh+row(678,'甲')+row(680,'乙')+row(1598,'丙')+row(1600,'丁')};
    const shared=await convert(old);
    for (const [lang,title] of [['en','Bodyguard'],['es','Guardaespaldas']]) {
        const k='script.i18n.mis_current_protect_'+lang;
        const f=await play(shared, lang, 'protect');
        assert.equal(f.text.rawtext[0].with.rawtext[0].translate,k);
        assert.equal(shared.values.get(k),'护卫');
        assert.equal(shared.en.get(k),title);
        assert.equal(shared.es.get(k),title);
    }
    check('#413 a translated NPC fallback keeps the author language outside Chinese',shared.es.get(role.slice(0,-1))==='Guardaespaldas');
    let controls=0;
    for(const out of [await convert({version:[2,6,0]}),await convert({injectRuntime:false}),
        await convert({body:menu.replaceAll('mis.current','mis.extra')}),await convert({source:dict.replaceAll('mis.current','mis.extra')})]) {
        assert.ok(!out.menu.includes('__lfmcBtaCurrentMission')&&!out.values.has(alias('en')));
        controls++;
    }
    check('#413 unrelated callers, fields, other versions and disabled injection keep their behavior',controls===4);
};
