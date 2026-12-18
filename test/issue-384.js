const vm = require('node:vm');

module.exports = async function casinoRound(NS, MemFS, check) {
    const base = 'BP/scripts/casino/', texts = 'RP/texts/', mark = '## ==== addon-i18n ====\n';
    const ids = ['script.lang.round_in.en','script.lang.round_in.es'];
    const old = ['script.lang.str_177','script.lang.str_637'];
    const source = ['Round starts in §e{0}s','La ronda empieza en §e{0}s'];
    const translated = ['英场还有 §e{0}秒§r','西场剩余 §e{0}秒§r'];
    const edited = ['自订英场 §e%1$s 秒','自订西场 §e%1$s 秒'];
    const manifest = (type, id) => JSON.stringify({format_version:2,header:{
        name:'Rounds '+id,description:'Timer',version:[2,7,0],uuid:id+'abcd-abcd-4321-aaaa-0123456789ab'
    },modules:type === 'resources' ? [{type}] : [{type},{type:'script',language:'javascript',entry:'scripts/casino/core.js'}]});
    const dict = [
        'const en = {before:"Choose a game",round_in:"'+source[0]+'",after:"No bets."};',
        'const es = {before:"Elegir un juego",round_in:"'+source[1]+'",after:"Sin apuestas."};',
        'export const L = { en, es };'
    ].join('\n');
    const shared = [
        "import { t, bar, playersNear } from '../core.js';",
        'function startRound(ent, s, betTime, run) {',
        '  const left = Math.ceil((s.endAt - system.currentTick) / 20);',
        "  for (const pl of playersNear(ent, 16)) bar(pl, t(pl, 'round_in', left));",
        '}',
        'export function start(p) { p.sendMessage("Place a bet first."); }'
    ].join('\n');
    async function convert(history = {}, opts = {}) {
        const disk = new MemFS([['BP/manifest.json',manifest('data','1144')],['RP/manifest.json',manifest('resources','2244')],
            [base+'core.js','export function bar(p, text) { p.onScreenDisplay.setActionBar(text); }'],
            [base+'games/shared.js',opts.caller || shared],[base+'lang.js',opts.dictionary || dict]]);
        for (const [locale,data] of Object.entries(history)) disk.writeText(texts+locale+'.lang',data);
        if (opts.foreign) {
            disk.writeText('Other/manifest.json',manifest('resources','3344'));
            disk.writeText('Other/texts/zh_CN.lang',mark+ids[0]+'=别包 §e%1$s 秒');
        }
        if (opts.other) disk.writeText(base+'other.js','const other = "'+source[0]+'";');
        await NS.runPipeline(disk,{targetLangs:['en_US','zh_CN'],injectRuntime:opts.runtime !== false});
        const code = disk.files.get(base+'lang.js');
        const raw = l => disk.files.get(texts+l+'.lang'), en = NS.parseLang(raw('en_US')), zh = NS.parseLang(raw('zh_CN'));
        const map = line => {
            const box = {line};
            vm.runInNewContext(code.replace('export const L','const L')+'\nresult = __i18n.M(line);',box);
            return box.result;
        };
        return {en,zh,code,raw,map};
    }
    const rows = (keys,values,skip=-1) => keys.flatMap((k,i) => i===skip ? [] : [k+'='+values[i]]).join('\n')+'\n';
    const fresh = await convert(), normalize = v => v.replace('{0}','%1$s');
    check('#384 both live numeric lines use separate templates and preserve the author dictionary',
        ids.every((k,i) => {
            const slot = fresh.map(source[i].replace('{0}','25'))?.rawtext?.[0];
            return fresh.en.get(k) === normalize(source[i]) && fresh.zh.get(k) === normalize(source[i]) &&
                fresh.code.includes('round_in:"'+source[i]+'"') && slot?.translate === k && slot.with.rawtext[0].text === '25';
        }) && fresh.map('Round starts in §eXs') === 'Round starts in §eXs');
    for (const bilingual of [false,true]) {
        for (const gap of [-1,0,1]) {
            let en_US = mark+rows(old,source), zh_CN = mark+rows(old,translated,gap), ok = true;
            for (let i=0; i<3; i++) {
                const r = await convert(bilingual ? {en_US,zh_CN} : {zh_CN});
                ok &&= ids.every((k,j) => r.zh.get(k) === normalize(j === gap ? source[j] : translated[j]));
                zh_CN = r.raw('zh_CN'); en_US = r.raw('en_US');
            }
            check('#384 three imports, bilingual='+bilingual+', missing row='+gap,ok);
        }
        let zh_CN = fresh.raw('zh_CN'), en_US = fresh.raw('en_US'), ok = true;
        for (const [i,k] of ids.entries()) zh_CN = zh_CN.replace(k+'='+fresh.zh.get(k),() => k+'='+edited[i]);
        for (let i=0; i<3; i++) {
            const r = await convert(bilingual ? {en_US,zh_CN} : {zh_CN});
            ok &&= ids.every((k,j) => r.zh.get(k) === edited[j]);
            zh_CN = r.raw('zh_CN'); en_US = r.raw('en_US');
        }
        check('#384 edits to fresh display keys survive, bilingual='+bilingual,ok);
    }
    const clash = await convert({zh_CN:mark+rows(old,translated)+rows(ids,edited)});
    check('#384 direct display edits win over older translations',ids.every((k,i) => clash.zh.get(k) === edited[i]));
    const original = source.map(s => [...fresh.en].find(([,v]) => v === s)?.[0]);
    const copy = fresh.raw('zh_CN')
        .replace(original[0]+'='+source[0],() => original[0]+'='+translated[0])
        .replace(original[1]+'='+source[1],() => original[1]+'='+translated[1])
        .replace(ids[1]+'='+normalize(source[1]),() => ids[1]+'='+edited[1]);
    const revised = await convert({en_US:fresh.raw('en_US'),zh_CN:copy});
    check('#384 refresh only an unedited fallback after translating the original bilingual row',
        revised.zh.get(ids[0]) === normalize(translated[0]) && revised.zh.get(ids[1]) === edited[1] &&
        ids.every((k,i) => revised.en.get(k) === normalize(source[i])));
    const odds = ['Balance: %1$s %2$s','Balance owed: %1$s'];
    const broken = await convert({en_US:mark+rows(ids,odds),zh_CN:mark+rows(ids,edited)});
    check('#384 conflicting sources and broken placeholders disable lookup without losing other languages',
        ids.every((k,i) => !broken.code.includes(k) && broken.zh.get(k) === edited[i] && broken.en.get(k) === odds[i]));
    const orphan = await convert({en_US:mark+rows(['script.lang.str_900','script.lang.str_901'],source),
        zh_CN:mark+rows(old,translated)});
    check('#384 moved sources take no translation from orphaned ordinals',
        ids.every((k,i) => orphan.zh.get(k) === normalize(source[i])));
    const authored = await convert({zh_CN:rows(ids,edited)+mark});
    const other = await convert({}, {other:true}), foreign = await convert({}, {foreign:true});
    const repeated = await convert({}, {dictionary:dict.replace('before:"Choose a game"','before:"'+source[0]+'"')});
    check('#384 skip authored, cross-pack, shared and duplicate literals',
        [authored,other,foreign,repeated].every(r => !r.code.includes(ids[0])));
    check('#384 skip an altered timer and a disabled runtime',
        !(await convert({},{caller:shared.replace('Math.ceil','Math.floor')})).code.includes(ids[0]) &&
        !(await convert({},{runtime:false})).code.includes(ids[0]));
};
