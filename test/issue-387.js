const vm = require('node:vm');
const { dictionary, wanted, hud } = require('./bta-wanted-up-regressions');

module.exports = async function zoneEntry(NS, MemFS, check) {
    const base = 'BP/scripts/bta/', texts = 'RP/texts/';
    const manifest = (type, id) => JSON.stringify({ format_version: 2, header: {
        name: type, description: type, uuid: '80808080-1111-4111-8111-11111111111' + id, version: [2,7,0]
    }, modules: [{ type, uuid: '80808080-2222-4222-8222-22222222222' + id, version: [1,0,0] }] });
    const index = `
const header = ["§ePhone status", "§ePhone settings", "First screen", "Second screen", "§4§lWASTED"];
const ZONE_TAG = {
    casino: ["Apuesta fuerte y gana en grande", "Bet big, win big"],
    club: ["Baila y diviértete", "Dance and have fun"]
};
function enter(p,z) {
  if ((pget(p, "set", {}).tips ?? true) !== false) { const tg = ZONE_TAG[z.place ?? z.type]; notify(p, "§e" + z.name + (tg ? " §7· §f" + tg[getLang(p) === "es" ? 0 : 1] : ""), 3, 3); }
}`;
    const key = n => 'script.index.str_' + n;
    const name = 'Player $1 / 77';
    async function convert(zh, en, script = index, otherFile) {
        const disk = new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [base+'wanted.js',wanted],[base+'hud.js',hud],[base+'i18n.js',dictionary],[base+'index.js',script]]);
        if (otherFile) disk.writeText(base+otherFile, 'const TAGLINE = { casino: ["Apuesta fuerte y gana en grande", "Bet big, win big"] };');
        if (zh) disk.writeText(texts+'zh_CN.lang',zh);
        if (en) disk.writeText(texts+'en_US.lang',en);
        await NS.runPipeline(disk,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true});
        const code = file => disk.files.get(base+file+'.js').replace(/^export /gm,'');
        const box = { now: () => 0, pget: p => p, getLang: p => p.lang };
        vm.createContext(box);
        vm.runInContext('{\n'+code('hud')+'\nglobalThis.show = notify;\n}',box);
        box.notify = box.show;
        vm.runInContext('{\n'+code('index')+'\nglobalThis.visit = enter;\n}',box);
        function display(lang, locale, type = 'club', options = {}) {
            let value;
            box.visit({id:1,lang,clientSystemInfo:locale && {locale},...options,
                onScreenDisplay:{setActionBar:v => {value=v;}}}, {type,name});
            return value;
        }
        return { display, zh: disk.files.get(texts+'zh_CN.lang'), en: disk.files.get(texts+'en_US.lang') };
    }
    const fresh = await convert();
    const en = NS.parseLang(fresh.en);
    const prefix = '§e'+name+' §7· §f';
    const raw = (r,n) => r === prefix+en.get(key(n));
    const translated = (r,n) => r?.rawtext?.length === 2 && r.rawtext[0].text === prefix && r.rawtext[1].translate === key(n);
    check('#387 fresh keeps the literal notice', en.get(key(8)) === 'Dance and have fun' && raw(fresh.display('en','zh_CN'),8));
    const rows = new Map([[5,'西语下注'],[6,'英语下注'],[7,'西语舞池'],[8,'英语舞池']]);
    const history = gap => fresh.zh.split('\n').flatMap(line => {
        for (const [n,v] of rows) if (line.startsWith(key(n)+'=')) return gap === n ? [] : [key(n)+'='+v];
        return [line];
    }).join('\n');
    for (const bi of [false,true]) for (const gap of [-1,7,8]) {
        let zh = history(gap), en_US = fresh.en, ok = true;
        for (let i=0; i<3; i++) {
            const r = await convert(zh, bi ? en_US : null);
            const table = NS.parseLang(r.zh);
            for (const [n,v] of rows) {
                const lang = n%2 ? 'es' : 'en', type = n<7 ? 'casino' : 'club';
                ok &&= table.get(key(n)) === (n === gap ? en.get(key(n)) : v);
                for (const locale of ['zh-CN',null,'en_US','de_DE']) {
                    const expect = n === gap || locale === 'en_US' || locale === 'de_DE' ? raw : translated;
                    ok &&= expect(r.display(lang,locale,type),n);
                }
            }
            zh = r.zh; en_US = r.en;
        }
        check('#387 two reimports, bilingual='+bi+', missing='+gap,ok);
    }
    const on = await convert(history(),fresh.en);
    check('#387 tips off / unknown type',on.display('es','zh_CN','club',{tips:false}) === undefined &&
        on.display('en','zh_CN','custom') === '§e'+name);
    const old = history().replace(key(6)+'=英语下注',key(6)+'=§4§l旧提示').replace('§4§lWASTED','旧手机');
    check('#387 shifted history rejected',raw((await convert(old,fresh.en)).display('en','zh_CN'),8));
    const duplicate = await convert(history()+'\n'+key(8)+'=重复\n',fresh.en);
    check('#387 ambiguous row skipped independently',raw(duplicate.display('en','zh_CN'),8) &&
        translated(duplicate.display('es','zh_CN'),7));
    const tour = await convert(history(),fresh.en,index,'intro.js');
    const third = await convert(history(),fresh.en,index,'other.js');
    check('#387 only verified shared registrations allowed',translated(tour.display('en','zh_CN','casino'),6) &&
        raw(third.display('en','zh_CN','casino'),6) && translated(third.display('es','zh_CN','club'),7));
    const altered = await convert(history(),fresh.en,index.replace('Baila y diviértete','Another purpose'));
    check('#387 changed source does not consume old description',altered.display('es','zh_CN') === prefix+'Another purpose');
};
