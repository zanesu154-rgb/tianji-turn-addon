const assert = require('node:assert/strict');
const vm = require('node:vm');
const {makeMenuHistory} = require('./issue-316');

module.exports = async function dropdownOptions(NS, MemFS, check) {
    const {en,es,labels,key,run} = makeMenuHistory(NS,MemFS);
    const dict = 'BP/scripts/casino/lang.js', game = 'BP/scripts/casino/games/shared.js';
    const groups = [['red','black'],['even','odd'],['low','high'],['dozen1','dozen2','dozen3'],['col1','col2','col3']];
    const ids = [[312,758],[108,574],[313,759],[314,760],null,null,[315,761],[316,762],[317,763],[318,764],[319,765],[320,766]];
    for (const [j,code] of groups.flat().entries()) {
        for (const [i,lang] of [en,es].entries()) {
            const field = 'rl.t.'+code;
            lang[field] ??= !ids[j] ? (j===4?'1-18':'19-36') : (i?'Opción ':'Label ')+code;
            if (ids[j]) labels.set(ids[j][i],lang[field]);
        }
    }
    for (const lang of [en,es]) lang['color.black'] = lang['col.black'] = lang['rl.t.black'];
    const script = `import {ModalFormData} from '@minecraft/server-ui';
import {t} from '../core.js';
const R_GROUPS = ${JSON.stringify(groups.map((types,i)=>['row.'+i,types]))};
export function playRoulette(pp,v) {
    const f = new ModalFormData();
    R_GROUPS.forEach(([key, types], i) => {
        f.dropdown(t(pp, key), [t(pp, 'none'), ...types.map(k => t(pp, 'rl.t.' + k))], { defaultValueIndex: v[i * 2] });
    });
    return f;
}
export function plain(pp,k) { return t(pp, 'rl.t.' + k); }`;
    const convert = (opts={},code=script) => run({...opts,extra:[[game,code]]});
    function invoke(res,lang) {
        const rows = [],calls = [];
        const box = vm.createContext({
            ModalFormData:class { dropdown(label,options,settings) { rows.push({options,settings});return this; } },
            t:(p,k)=>{calls.push(k);return box.L[p.lang][k] ?? k;},
        });
        for (const [f,binding] of [[dict,'L'],[game,'playRoulette,plain']]) {
            const src = res.files.get(f),ast = acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
            const body = ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>src.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+body+'\nObject.assign(globalThis,{'+binding+'});\n}',box,{timeout:1000});
        }
        const p = {lang};
        box.playRoulette(p,[1,0,2,0,0,0,3,0,1]);
        assert.deepEqual(calls,groups.flatMap((codes,i)=>['row.'+i,'none',...codes.map(c=>'rl.t.'+c)]));
        assert.deepEqual(rows.map(r=>r.settings.defaultValueIndex),[1,2,0,3,1]);
        assert.equal(box.plain(p,'red'),lang==='es'?'Rojo':'Red');
        return rows.flatMap(r=>r.options.slice(1));
    }
    for (const omit of [undefined,108,758,313]) {
        const a = await convert({omit,zhOnly:!!omit});
        const b = await convert({feedback:a.raw,zhOnly:true});
        for (const [round,r] of [a,b].entries()) {
            check('#318 mapped dropdown keeps both languages, numeric ranges and defaults '+(omit||'full')+' / '+round,
                ['en','es'].every((lang,i)=>invoke(r,lang).every((x,j)=>{
                    if (!ids[j]) return x===(j===4?'1-18':'19-36');
                    const id=ids[j][i],k=x?.rawtext?.[0]?.translate;
                    return k===key(id) && r.zh.get(k)===(id===omit?labels.get(id):'标题'+id);
                })));
        }
    }
    const opaque = [
        await convert({runtime:false}),await convert({version:1}),
        await convert({},script.replace('../core.js','../alternate.js')),
        await convert({},script.replace('playRoulette','otherForm')),
        await convert({},script.replace('R_GROUPS.forEach','other.forEach')),
        await convert({},script.replace('new ModalFormData()','new CustomForm()')),
        await convert({},script.replace('pp,v)','pp,v,t)')),
        await convert({},script.replace('pp,v)','pp,v,R_GROUPS)')),
        await convert({},script.replace('pp,v)','pp,v,ModalFormData)')),
        await convert({},script.replace('types], i','types], f')),
        await convert({},script.replace("'rl.t.' + k","'rl.t.' + other")),
    ];
    es['col.black'] = 'Another field';
    opaque.push(await convert());
    check('#318 leave unverified spreads alone',opaque.every(r=>!r.files.get(game).includes('.MA(types.map(')));
};
