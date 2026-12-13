const vm = require('node:vm');

module.exports = async function languageMenuHistory(NS, MemFS, check) {
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:'Menu '+type,description:'Translations',version:[1,0,0],
        uuid:(type==='resources'?'1111':'2222')+'aaaa-cccc-4444-aaaa-ffffffffffff'
    },modules:type==='resources'?[{type}]:[{type},{type:'script',language:'javascript',entry:'scripts/gh/settings.js'}]});
    const folder='BP/scripts/gh/', file=folder+'i18n.js';
    const source=[
        'export const IDIOMAS=["de","en"];',
        'export const NOME_DO_IDIOMA={de:"Deutsch",en:"English"};',
        'const TEXTOS={',
        ' "unrelated":{en:"§7Choose a region",de:"§7Region wählen"},',
        ' "idioma.titulo":{en:"§lSettings",de:"§lOptionen"},',
        ' "idioma.corpo":{en:"§7Choose a language.\\n§7Each user can change it.\\n§7Return later to edit.",de:"§7Sprache auswählen.\\n§7Jeder Benutzer kann sie ändern.\\n§7Später bearbeiten."},',
        ' "idioma.trocado":{en:"§aSettings: §f{idioma}",de:"§aOptionen: §f{idioma}"},',
        ' "idioma.boas_vindas":{en:"§b§lWelcome\\n§r§7Use the menu.",de:"§b§lWillkommen\\n§r§7Menü öffnen."},',
        ' "another":{en:"§7Try again",de:"§7Noch einmal"}',
        '};',
        'export function t(p,k){return TEXTOS[k][p.lang];}',
    ].join('\n');
    const settings='import {t} from "./i18n.js";\nexport function paint(p){new ActionFormData().title(t(p,"idioma.titulo")).body(t(p,"idioma.corpo"));}';
    const run=async(zh,en,opts={},code=source,foreign=false)=>{
        const mem=new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [file,code],[folder+'settings.js',settings]]);
        if(zh)mem.writeText('RP/texts/zh_CN.lang',zh);
        if(en)mem.writeText('RP/texts/en_US.lang',en);
        if(foreign){
            mem.writeText('Sibling/manifest.json',manifest('resources').replace('1111aaaa','3333aaaa'));
            mem.writeText('Sibling/texts/zh_CN.lang',zh);
        }
        const res=await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN'],...opts});
        const raw=l=>mem.files.get('RP/texts/'+l+'.lang'), env={};
        const calls=[];
        env.ActionFormData=class{
            title(){return this;}
            body(x){calls.push(x);return this;}
        };
        const lib=mem.files.get(file).replace(/^export /gm,'');
        const view=mem.files.get(folder+'settings.js').replace(/^import .* from "\.\/i18n\.js";/m,'').replace(/^export /gm,'');
        vm.runInNewContext('{\n'+lib+'\nglobalThis.getText=t;\n}\n{\nconst t=getText;\n'+view+'\npaint({lang:"en"});paint({lang:"de"});\n}',env);
        const keys=calls.map(b=>b?.rawtext?.find(x=>x.translate)?.translate);
        return {keys,zh:raw('zh_CN'),en:raw('en_US'),map:NS.parseLang(raw('zh_CN')),pin:res.ctx.btaPinnedScriptKeys};
    };
    const fresh=await run(), body=fresh.keys[0];
    const original=fresh.map.get(body);
    const label='§7可以在此修改语言。';
    const short=s=>fresh.zh.replace(body+'='+original,body+'='+s);
    const translated=short(label).replace('=§lSettings','=§l设置').replace('=§aSettings: §f{idioma}','=§a设置：§f{idioma}');
    const known=new Map(fresh.map);
    check('#325 synthetic form calls the same dictionary field in both author languages',
        !!body && fresh.keys[1]===body && original?.split('\\n').length===3);
    for(const dual of [false,true])for(const lines of [1,2]){
        const value=label+(lines===2?'\\n§7可以稍后更改。':'');
        let zh=translated.replace(label,value),en=dual?fresh.en:null,ok=true;
        for(let i=0;i<3;i++){
            const out=await run(zh,en);
            ok &&= out.keys.every(k=>k===body) && out.map.get(body)===value && out.map.size===known.size &&
                [...known].filter(([,v])=>/region|Try again/.test(v)).every(([k,v])=>out.map.get(k)===v);
            zh=out.zh;
            if(dual)en=out.en;
        }
        check('#325 keep '+lines+'-line menu help through three '+(dual?'bilingual':'Chinese-only')+' conversions',ok);
    }
    const gap=await run(translated.split('\n').filter(s=>!s.startsWith(body+'=')).join('\n'));
    check('#325 a missing paragraph falls back independently',gap.keys.every(k=>gap.map.get(k)===original) &&
        [...gap.map.values()].includes('§l设置') && [...gap.map.values()].includes('§a设置：§f{idioma}'));
    for(const drop of ['=§l设置','=§a设置：§f{idioma}']){
        let zh=translated.split('\n').filter(s=>!s.endsWith(drop)).join('\n'),stable=true;
        for(let i=0;i<3;i++){
            const out=await run(zh);
            stable &&= out.keys.every(k=>k===body) && out.map.get(body)===label && out.map.size===known.size;
            zh=out.zh;
        }
        check('#325 retain help when another menu row is absent '+drop,stable);
    }
    const moved='script.i18n.str_358';
    let shifted=await run(translated.replace(body+'=',moved+'='),fresh.en),ok=true;
    for(let i=0;i<2;i++){
        shifted=await run(shifted.zh,shifted.en);
        ok &&= shifted.keys.every(k=>k===moved) && shifted.map.get(moved)===label && !shifted.map.has(body);
    }
    check('#325 the exported English row confirms the correct identity even after renumbering',ok);
    const plain=await run(short('§7显示价格 $ 和标签'));
    const colored=await run(short('§7别处的§c警告'));
    check('#325 a literal dollar sign is ordinary text, a different color pattern is ambiguous',
        plain.keys.every(k=>k===body) && plain.map.get(body)==='§7显示价格 $ 和标签' && !colored.pin?.has(body));
    for(const token of ['{idioma}','%1$s']){
        const hint=await run(translated.replace('§f{idioma}','§f当前 '+token));
        check('#325 retain shortened help beside a localized confirmation '+token, hint.map.get(body)===label);
    }
    const cases=[
        [translated.replace('§a设置：','§a其他：')],
        [translated,fresh.en.replace(original,'Unrelated paragraph')],
        [translated.replace(label,'§7自定义 %1$s')],
        [translated.replace('## ==== addon-i18n ====','## author file')],
        [translated,null,{scriptLangFields:'de=de_DE,en=en_US'}],
        [translated,null,{},source.replace('idioma.trocado','other.status')],
        [translated,null,{},source,true],
    ];
    let guards=true;
    for(const args of cases)guards &&= !(await run(...args)).pin?.has(body);
    check('#325 no binding for foreign, unmarked, incompatible or explicitly configured rows',guards);
};
