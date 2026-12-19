const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function coloredTitles(NS, MemFS, check) {
    const root='BP/scripts/bta/', texts='RP/texts/';
    const manifest = (type,n,version=[2,7,0]) => JSON.stringify({format_version:2,
        header:{name:type, description:type, uuid:'84140000-1111-4111-8111-11111111111'+n, version},
        modules:[{type,uuid:'84140000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const dict = `const EN = {"mis.current": "Active: {0}", "mis.locked": "locked", "mis.taxi.t": "Taxi Ride"};
const ES = {"mis.current": "Activa: {0}", "mis.locked": "bloqueada", "mis.taxi.t": "Viaje en taxi"};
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
    const key=i=>'script.i18n.str_'+i;
    const edited=['§a甲车 70%% $1','§6乙车'];
    const zh=marker+row(588,'当前 {0}')+row(653,edited[0])+row(1509,'任务 {0}')+row(1573,edited[1]);
    async function convert({source=dict,body=menu,history=zh,english='',spanish='',version,injectRuntime=true}={}) {
        const fs = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],
            [root+'i18n.js',source],[root+'missions.js',body],[texts+'en_US.lang',english],[texts+'zh_CN.lang',history],[texts+'es_ES.lang',spanish]]);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        const get = name=>fs.files.get(name), result = get(texts+'zh_CN.lang');
        return {menu:get(root+'missions.js'),dict:get(root+'i18n.js'),zh:result,values:NS.parseLang(result)};
    }
    async function play(out,lang,id='taxi') {
        class ActionFormData {
            body(m){ this.text=m;return this; }
            button(m){ this.option=m;return this; }
        }
        const strip = code=>code.replace(/^import .*$/gm,'').replace(/^export /gm,'');
        const body='(()=>{'+strip(out.dict)+';Object.assign(globalThis,{t,__lfmcBtaMissionLang:getLang})})();\n'+strip(out.menu)+'\nmissionsMenu';
        const open=vm.runInNewContext(body,{ActionFormData},{timeout:1500});
        const f=await open({lang,mission:id?{id}:null,available:false,amount:230,note:'memo'},[id]);
        return JSON.parse(JSON.stringify(f));
    }
    const first=await convert(),second=await convert({history:first.zh});
    for(const out of [first,second])for(const [n,lang] of ['en','es'].entries()){
        const title=key(n?1573:653), f=await play(out,lang);
        assert.equal(out.values.get(title),edited[n]);
        assert.ok(JSON.stringify(f.option).includes(title));
        assert.ok(JSON.stringify(f.option).includes('mis_locked_'+lang));
        assert.deepEqual(f.text.rawtext[0].with.rawtext,[f.option.rawtext[1]]);
    }
    check('#414 colored titles keep their keys in the list and current task across two imports',
        second.values.get(key(1573))===edited[1]);
    const role='entity.bta:bodyguard.name';
    const paired=dict.replace('"mis.taxi.t": "Taxi Ride"', '"mis.protect.t": "Bodyguard", "role.bodyguard": "Bodyguard", "mis.capture.t": "Manhunt"')
        .replace('"mis.taxi.t": "Viaje en taxi"', '"mis.protect.t": "Guardaespaldas", "role.bodyguard": "Guardaespaldas", "mis.capture.t": "Cacería"');
    const old={source:paired,english:role+'=Bodyguard\n',spanish:role+'=Guardaespaldas\n',
        history:role+'=护卫\n'+marker+row(588,'当前 {0}')+row(1509,'任务 {0}')+row(679,'Manhunt')+
            row(1599,'Cacería')+row(683,'抓捕 1')+row(1603,'抓捕 2')};
    const recovered=await convert(old);
    for(const [n,lang] of ['en','es'].entries()){
        const protect=await play(recovered,lang,'protect'), capture=await play(recovered,lang,'capture');
        assert.ok(JSON.stringify(protect.option).includes(role));
        assert.equal(recovered.values.get('script.i18n.mis_current_protect_'+lang),'护卫');
        assert.ok(JSON.stringify(capture.option).includes(key(n?1603:683)));
        assert.equal(recovered.values.get(key(n?1603:683)),'抓捕 '+(n+1));
    }
    const custom=await convert({...old,history:old.history.replace('=Cacería','=私人护卫')});
    assert.equal(custom.values.get('script.i18n.mis_protect_es'),'私人护卫');
    check('#414 only a matching pair of displaced capture names can fall back to the NPC',
        custom.values.get('script.i18n.mis_protect_en')==='Manhunt');
    let retained=0;
    for(const [gap,lang,other] of [[653,'es',1573],[1573,'en',653]]){
        const history=zh.split('\n').filter(line=>!line.startsWith(key(gap)+'=')).join('\n');
        const out=await convert({history}), f=await play(out,lang);
        assert.ok(JSON.stringify(f.option).includes(key(other)));
        assert.equal(out.values.get(key(other)),edited[lang==='en'?0:1]);
        retained++;
    }
    check('#414 either title can be retained on its own',retained===2);
    const fields=(src=dict,history=zh,en)=>NS.btaEditedMissionNames(
        acorn.parse(src,{ecmaVersion:'latest',sourceType:'module'}),NS.parseLang(history),en,history);
    const numbered=zh.replace(edited[0],'线路 1').replace(edited[1],'线路 2');
    const numberedOut=await convert({history:numbered});
    assert.deepEqual(fields(dict,numbered),[[key(653),'Taxi Ride'],[key(1573),'Viaje en taxi']]);
    check('#414 numbered mission titles keep their independent owners',
        numberedOut.values.get(key(653))==='线路 1'&&numberedOut.values.get(key(1573))==='线路 2');
    const esOnly=[[key(1573),'Viaje en taxi']];
    for(const rows of [fields(dict.replace('Taxi Ride','Another name')),
        fields(dict.replace('mis.taxi.t','mis.other.t')),fields(dict,zh+row(653,'§d重复')),
        fields(dict,zh.replace(edited[0],'甲车')),fields(dict,zh.replace(edited[0],'§e{0}')),
        fields(dict,zh.replace(edited[0],'§c另一个 %1$s')),fields(dict,zh.replace(edited[0],'Taxi 1')),
        fields(dict,zh,new Map([[key(653),'Different source']]))])assert.deepEqual(rows,esOnly);
    check('#414 changed fields, duplicates and bilingual slots are not pinned by color',
        fields(dict,zh,new Map([[key(653),'Taxi Ride'],[key(1573),'Viaje en taxi']])).length===0);
};
