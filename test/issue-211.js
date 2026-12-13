const assert = require('node:assert/strict');

module.exports = async function languageSubpacks(NS, MemFS, check) {
    const root='Outer/Pack/', folders=['blue','gold','custom','old','bad','image','foreign','../wrong','./aa','red/nested','blue'];
    const manifest = name => JSON.stringify({format_version:2,
        header:{name:'pack.name',description:'pack.description',version:[1,0,0],uuid:'bccd1000-1111-2222-3333-444444444444'},
        modules:[{type:'resources'}],subpacks:folders.map(folder_name=>({name,folder_name,memory_tier:0}))});
    const sub = name=>root+'subpacks/'+name+'/texts/';
    const en = 'menu=Open menu\nstatus=§aReady %1$s\n';
    const alt = 'menu=Abrir menú\nstatus=§aListo %1$s\n';
    const src = name => name==='gold'?alt:en;
    const base = [
        [root+'manifest.json',manifest('Settings')],
        [root+'texts/en_US.lang',en+'only.main=Shared message\n'],
        [root+'texts/es_ES.lang',alt+'only.main=Mensaje\n'],
        [root+'texts/languages.json','["en_US","es_ES"]'],
        ...['blue','gold','custom','loose','../wrong','red/nested'].flatMap(s=>[
            [sub(s)+'en_US.lang',s==='custom'?'menu=Custom control\nonly.local=Local note\ncontentKey=private\n':src(s)],
            [sub(s)+'languages.json','["en_US"]'],
        ]),
        [sub('old')+'es_ES.lang',alt],
        [sub('bad')+'languages.json','{}'],
        [sub('bad')+'en_US.lang',en],
        [sub('image')+'languages.json','["en_US"]'],
        [root+'subpacks/image/textures/frame.png','data'],
    ];
    const run = async (other=[],options={})=>{
        const mem = new MemFS([...base,...other]);
        const result = await NS.runPipeline(mem,{sourceLang:'en_US',targetLangs:['en_US','zh_CN'],...options});
        const read = k=>mem.files.get(k);
        const get = (s,l='zh_CN')=>NS.parseLang(read(sub(s)+l+'.lang'));
        const list = s=>JSON.parse(read(sub(s)+'languages.json'));
        const collect = ()=>mem.list().filter(p=>p.startsWith(root+'subpacks/')&&p.endsWith('.lang')).map(p=>[p,read(p)]);
        return {mem,result,read,get,list,collect};
    };
    const a = await run();
    const translated = [root+'texts/zh_CN.lang','menu=打开菜单\nstatus=§a已准备好 %1$s\nonly.main=共用文字\n'];
    for (const [s,v] of [['blue','Open menu'],['gold','Abrir menú'],['old','Abrir menú']]) {
        check('#211 own source and complete target declaration '+s,
            a.get(s).get('menu')===v && a.get(s).get('only.main')==='Shared message' &&
            a.list(s).filter(x=>x==='zh_CN').length===1 && a.list(s).includes(s==='old'?'es_ES':'en_US'));
    }
    check('#211 only declared language folders of this RP are eligible',
        ['bad','image','loose','../wrong','red/nested','foreign'].every(s=>!a.read(sub(s)+'zh_CN.lang')));
    const b = await run([...a.collect(),translated]);
    check('#211 parent translations reach unedited subpack fallbacks',
        ['blue','gold','old'].every(s=>b.get(s).get('menu')==='打开菜单' && b.get(s).get('status')==='§a已准备好 %1$s'));
    check('#211 keep overlay-specific labels and never copy a content key',
        b.get('custom').get('menu')==='Custom control' && b.get('custom').get('only.local')==='Local note' &&
        !b.get('custom').has('contentKey') && b.get('custom').get('only.main')==='共用文字');
    const old = '## My overrides\r\nmenu=Abrir menú\t# owner\r\nstatus=§a独立 %1$s\r\n';
    const c = await run([translated,[sub('gold')+'zh_CN.lang',old]]);
    const d = await run([translated,...c.collect()]);
    check('#211 existing rows, notes, ordering and local translations survive feedback',
        c.read(sub('gold')+'zh_CN.lang').startsWith(old) && d.read(sub('gold')+'zh_CN.lang')===c.read(sub('gold')+'zh_CN.lang') &&
        c.get('blue').get('status')==='§a已准备好 %1$s' && c.get('gold').get('status')==='§a独立 %1$s');
    assert.deepEqual(d.get('gold'),c.get('gold'));
    const note = '## Keep ## ==== addon-i18n ==== subpack\r\nmenu=Open menu\r\n';
    const annotated = await run([translated,[sub('blue')+'zh_CN.lang',note],[sub('blue')+'fr_FR.lang',en]]);
    check('#211 ignore inline markers and do not opt into unrelated existing language files',
        annotated.read(sub('blue')+'zh_CN.lang').startsWith(note) && annotated.list('blue').join(',')==='en_US,zh_CN');
    const off = await run([],{fillMissing:false}), one = await run([],{targetLangs:['ja_JP']});
    check('#211 respect fillMissing and configured targets',
        !off.read(sub('blue')+'zh_CN.lang') && off.read(sub('blue')+'en_US.lang')===en &&
        !one.read(sub('blue')+'zh_CN.lang') && one.get('blue','ja_JP').get('menu')==='Open menu');
};
