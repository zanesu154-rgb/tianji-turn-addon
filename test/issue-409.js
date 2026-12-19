const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function equipmentButton(NS, MemFS, check) {
    const scripts = 'BP/scripts/', texts = 'RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'94090000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'94090000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const code = `import { ActionFormData } from "@minecraft/server-ui";
const SHOP_KINDS = [["food","Golden Pear","Pera dorada"],["equipment","Equipment","Equipo"]];
const T = (a,b) => spanish ? b : a;
async function editMenu(p,b) {
    const type = b.type;
    if (type === "merchant" || type === "other") {
        const opts = type === "merchant" ? SHOP_KINDS.map((x) => [x[0], T(x[1], x[2])]) : b.items;
        const sf = new ActionFormData();
        for (const o of opts) sf.button(o[1]);
        const result = await sf.show(p);
        if (!result.canceled) return opts[result.selection][0];
    }
}`;
    async function convert({src=code,file='bta/npcpoints.js',version,injectRuntime=true,zh=''}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [scripts+file,src],[texts+'en_US.lang',''],[texts+'zh_CN.lang',zh]]);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        const js = fs.files.get(scripts+file), line = js.split('\n').find(s => s.startsWith('__i18n.reg('));
        const keys = new Map(line ? JSON.parse('['+line.slice(11,-2)+']')[0] : []);
        return {js,keys,zh:fs.files.get(texts+'zh_CN.lang')};
    }
    const team = 'test.football.team';
    async function play(out, spanish, first, type='merchant', selection=1) {
        const labels = [];
        class ActionFormData {
            button(value){ labels.push(value);return this; }
            async show(){ return selection==null ? {canceled:true} : {selection}; }
        }
        const reg = '__i18n.reg([["Equipo","'+team+'"]],[],[],[]);';
        let s = out.js.replace(/^import .*$/gm,'');
        s = first ? s.replace(/^__i18n.reg\(/m,reg+'\n__i18n.reg(') : s+'\n'+reg;
        const result = vm.runInNewContext(s+'\n[editMenu,__i18n.M("Equipo")]',{ActionFormData,spanish},{timeout:1000});
        const id = await result[0]({}, {type,items:[['food','Equipo'],['equipment','Equipo']]});
        const key = m => m?.rawtext?.[0]?.translate;
        return {id,keys:labels.map(key),global:key(result[1])};
    }
    const initial = await convert(), en = initial.keys.get('Equipment'), es = initial.keys.get('Equipo');
    assert.ok(es && en && es !== en);
    const edited = await convert({zh:initial.zh.replace(es+'=Equipo',es+'=独立商铺 75%% $1')});
    const again = await convert({zh:edited.zh});
    let cases=0;
    for (const out of [initial,edited,again]) for (const spanish of [true,false]) for (const first of [true,false]) {
        const r = await play(out,spanish,first);
        assert.equal(r.id,'equipment');
        assert.deepEqual(r.keys,[out.keys.get(spanish?'Pera dorada':'Golden Pear'),spanish?es:en]);
        assert.equal(r.global,first?team:es);
        cases++;
    }
    check('#409 English and Spanish equipment choices use their own keys in both registration orders',cases===12);
    check('#409 edited equipment names survive a second import',NS.parseLang(again.zh).get(es)==='独立商铺 75%% $1');
    const other = await play(initial,true,true,'other');
    assert.deepEqual(other.keys,[team,team]);
    const cancel = await play(initial,true,true,'merchant',null);
    check('#409 other lists, IDs and cancellation keep their original behavior',other.id==='equipment' &&
        cancel.id===undefined && (await play(initial,true,true,'merchant',0)).id==='food');
    for (const out of [await convert({version:[2,6,0]}),await convert({file:'demo/npcpoints.js'}),
        await convert({src:code.replace('"equipment"','"clothes"')}),await convert({src:code.replace('x[0], T','"other", T')})]) {
        assert.equal((await play(out,true,true)).keys[1],team);
    }
    const off = await convert({injectRuntime:false});
    check('#409 other versions, scripts, rows, mappings and disabled injection retain their global behavior',
        !off.js.includes('__i18n') && off.js.includes('sf.button(o[1])'));
};
