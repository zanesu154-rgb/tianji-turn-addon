const assert = require('node:assert/strict');

module.exports = async function cityHistory(NS, MemFS, check) {
    const file = 'BP/scripts/bta/city2.js', text = 'RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'19570000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'19570000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const code = `import { worldLang, send } from "./core.js";
export function sendTo(p, type, after) {
  send(p, "§e" + (worldLang() === "es" ? "Coloca un bloque place de " + (type === "police" ? "Policía" : "Hospital") + " en tu ciudad." : "Place a " + (type === "police" ? "Police" : "Hospital") + " place block in your city."));
  after?.();
}`;
    const key = i=>'script.city2.str'+(i?'_'+i:'');
    const fields = ['Coloca un bloque place de Policía en tu ciudad.', 'Coloca un bloque place de Hospital en tu ciudad.',
        'Policía', 'Hospital', 'Place a Police place block in your city.', 'Place a Hospital place block in your city.', 'Police'];
    const zh = ['西语分局提示','西语医院提示','分局甲 65%% $1','医院乙 78%% $2','英语分局提示','英语医院提示','分局丙'];
    const marker = '## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const input = gaps=>marker+zh.map((s,i)=>gaps.includes(i)?'':key(i)+'='+s+'\n').join('');
    const run = async (history,source=code,version) => {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [file,source],[text+'zh_CN.lang',history]]);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
        return {code:fs.files.get(file),zh:fs.files.get(text+'zh_CN.lang'),en:fs.files.get(text+'en_US.lang')};
    };
    let passes=0;
    for (const gaps of [[2],[3],[6],[2,3],[2,3,6],[0],[1],[4],[5]]) {
        let history = input(gaps);
        for(let n=0;n<2;n++){
            const out=await run(history);
            const actual=NS.parseLang(out.zh),en=NS.parseLang(out.en);
            for (const [i,s] of fields.entries()) {
                assert.ok(out.code.includes(JSON.stringify([s,key(i)])),s+' '+key(i));
                assert.equal(en.get(key(i)),s);
                assert.equal(actual.get(key(i)),gaps.includes(i)?s:zh[i]);
            }
            history=out.zh;passes++;
        }
    }
    check('#399 city destinations and instructions keep independent history on reimport',passes===18);
    const rows=(source,old=input([2]),en)=>NS.btaCityHistory(NS.collectScriptInfo(source).ast,NS.parseLang(old),en);
    const plan=rows(code);
    assert.equal(plan.length,7);
    assert.equal(rows(code,input([2]),new Map([[key(2),'Another site']])).length,0);
    assert.equal(rows(code,input([2]),new Map(fields.map((s,i)=>[key(i),s]))).length,0);
    for(const source of [code.replace('sendTo','sendOther'),code.replace('worldLang()','setting()'),
        code.replace('Policía','Station'),code.replace('type ===','branch ==='),code.replace('./core.js','./user.js')]){
        assert.equal(rows(source).length,0);
    }
    check('#399 incompatible city scripts and conflicting source tables do not reserve keys',plan.every(([k,s],i)=>k===key(i)&&s===fields[i]));
};
