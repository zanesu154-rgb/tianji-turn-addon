const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
// node test/bta-shop-real.js <original> <bilingual-history> <zh-history> [baseline checkout]
const [original, bilingual, chinese, baseline] = process.argv.slice(2);
const repo = baseline ? path.resolve(baseline) : path.join(__dirname, '..');
const { NS, MemFS } = require(path.join(repo, 'test/load'));
const Zip = require(path.join(repo, 'vendor/jszip.min'));
const rp = 'resource_packs/R/texts/', bp = 'behavior_packs/B/', scripts = bp + 'scripts/';
const manifestPath = bp + 'manifest.json';
const targets = [
    ['arms_dealer','sando:ammo_assault_rifle',['item.sando:ammo_assault_rifle']],
    ['arms_dealer','sando:rifle_m4a1',['script.i18n.str_2118','script.i18n.str_2119','item.sando:rifle_m4a1']],
    ['supermarket','minecraft:bread',['item.bread','item.bread.name']],
    ['cafe','sando:coffee',['item.sando:coffee']],
    ['sports','sando:corner_flag',['item.sando:corner_flag','item.sando:corner_flag.name']],
    ['furniture', 'bta:restaurant_chair', ['tile.bta:restaurant_chair.name']],
    ['furniture', 'bta:vending_machine', ['tile.bta:vending_machine.name']],
];
const opts = { sourceLang:'en_US', targetLangs:['en_US','zh_CN'], splitNewlines:false, processScripts:true,
    injectRuntime:true, fillMissing:true, includeHiddenItems:false, bakeZh:false, removeJunkLang:true, scriptLangFields:'' };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const parse = src => acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
const langSet = ['en_US','es_ES','zh_CN'];
async function readZip(file, history = false) {
    const bytes = fs.readFileSync(file);
    const zip = await Zip.loadAsync(bytes);
    const files = await Promise.all(Object.values(zip.files)
        .filter(entry => !entry.dir && (!history || /\.(?:lang|m?js)$/.test(entry.name)))
        .map(async entry => [entry.name, await entry.async('nodebuffer')]));
    return { sha: hash(bytes), files: new Map(files) };
}
function syntaxAndOrder(files) {
    const trees = new Map(), errors = [];
    let modules = 0;
    for (const [file,value] of files) {
        if (!/\.m?js$/i.test(file)) continue;
        modules++;
        const source = String(value);
        try { trees.set(file,{source,ast:parse(source)}); }
        catch (e) { errors.push([file,e.message]); }
    }
    const manifest = JSON.parse(String(files.get(manifestPath)));
    assert.deepEqual(manifest.header.version,[2,7,0]);
    const entry = bp + manifest.modules.find(m=>m.type==='script').entry;
    const order = [], seen = new Set();
    const visit = file => {
        if (seen.has(file) || !trees.has(file)) return;
        seen.add(file);
        const { ast } = trees.get(file);
        for (const node of ast.body) {
            const dependency = node.source?.value;
            if (dependency?.startsWith('.')) {
                const full = path.posix.join(path.posix.dirname(file),dependency);
                visit(trees.has(full) ? full : full+'.js');
            }
        }
        order.push(file);
    };
    visit(entry);
    return {trees,order,errors,modules};
}
function declarations(tree, keep, extra = ()=>false) {
    return tree.ast.body.flatMap(node => {
        const decl = node.declaration ?? node;
        const src = tree.source.slice(decl.start,decl.end);
        return keep.includes(decl.id?.name)||decl.declarations?.some(x=>keep.includes(x.id.name))||extra(decl,src) ? [src] : [];
    }).join('\n');
}
function prelude(src) {
    const at = src.indexOf('// ---- i18n runtime (auto-generated) ----');
    return at < 0 ? '' : src.slice(at,src.indexOf('// ---- end i18n runtime ----',at));
}
function render(v, lang, keys) {
    if (typeof v === 'string') return v;
    if (typeof v?.text === 'string') return v.text;
    if (Array.isArray(v?.rawtext)) return v.rawtext.map(x=>render(x,lang,keys)).join('');
    if (!v?.translate) return '';
    keys.push(v.translate);
    const s = lang.get(v.translate);
    const args = v.with?.rawtext ?? v.with ?? [];
    let i = 0;
    return s == null ? '['+v.translate+']' : s.replace(/%(?:(\d+)\$)?s|%%/g,(_,n)=>_==='%%'?'%':render(args[n?Number(n)-1:i++],lang,keys));
}
const clone = v => JSON.parse(JSON.stringify(v));
async function replay(files, includeAx50 = false) {
    const {trees,order,errors,modules} = syntaxAndOrder(files);
    const packLangs = new Map(langSet.map(locale => [locale, NS.parseLang(String(files.get(rp + locale + '.lang') || ''))]));
    const vanilla = { en_US: NS.VANILLA.en, es_ES: NS.VANILLA.intl.es_ES, zh_CN: NS.VANILLA.zh };
    const gameLangs = new Map(langSet.map(locale => [locale, new Map([
        ...Object.entries(vanilla[locale]), ...packLangs.get(locale),
    ])]));
    const pending = [], events =[], commits =[], messages =[];
    let form, selection, actor, subscriber;
    class ActionFormData {
        buttons = [];
        title(value){this.heading=value;return this;}
        body(value){this.description=value;return this;}
        button(text,icon){this.buttons.push({text,icon});return this;}
        async show(player){assert.equal(player,actor);form=this;return {canceled:false,selection};}
    }
    const sandbox = vm.createContext({
        ActionFormData, system:{run(f){pending.push(f);}},
        world:{afterEvents:{playerInteractWithEntity:{subscribe(f){subscriber=f;}}}},
        faceTo(){}, logErr(name,error){throw error || Error(name);}, HOOKS:{},
        cash:()=>10000, bank:()=>500, addRep(){}, emit(...a){events.push([a[0],...a.slice(2)]);}, sound(){},
        send(p,m){messages.push(m);},
        buy(p,total,items,method,note){commits.push({total,items:clone(items),method,note});return 'ok';},
        FormCancelationReason:{UserBusy:'UserBusy'},
    });
    for (const file of order) {
        const group=prelude(trees.get(file).source);
        if (!group) continue;
        const rt = /^const (\S+) =/m.exec(group)?.[1];
        assert.ok(rt,file);
        vm.runInContext('{'+group+'\nglobalThis.i18n = globalThis['+JSON.stringify(rt)+'] = '+rt+';}',sandbox,{timeout:3000});
    }
    const load=(file,names,special)=>declarations(trees.get(scripts+'bta/'+file+'.js'),names,special);
    vm.runInContext([
        load('i18n',['EN','ES','STRINGS','NAMES','SNACK_ES','getLang','t','itemName','pretty']),
        load('core',['fmt','valid','showForm','lastClick','debounce','busy','withLock','readChunked','pget']),
        load('factions',['rep','priceMul']), load('itemicons',['ITEM_ICONS']),
        load('shops',['MERCHANT','SHOPS','robbedFlag','openShop','doBuy','__i18n_shopRows','__i18n_shopRoutes','__i18n_shopButton'],
            (n,s)=>n.type==='ExpressionStatement'&&s.startsWith('world.afterEvents.playerInteractWithEntity.subscribe(')),
        'Object.assign(globalThis,{SHOPS,NAMES,SNACK_ES,itemName,fmt,priceMul});',
    ].join('\n'),sandbox,{timeout:3000});
    assert.ok(subscriber);
    const out=[];
    const casesToReplay = includeAx50 ? [...targets,
        ['arms_dealer', 'sando:ax50', ['script.i18n.str_2122', 'script.i18n.str_2123', 'item.sando:ax50']]
    ] : targets;
    for(const [shop,id,declarations] of casesToReplay) {
        const catalog=sandbox.SHOPS[shop].items;
        selection=catalog.findIndex(row=>row[0]===id);
        assert.ok(selection>=0);
        const cases=[];
        for (const [author, rep] of [['en',0],['es',0],['en',60]]) {
            const props={'sando:lang':author,'bta:rep':JSON.stringify({crime:rep,merchants:rep})};
            actor={id:shop+':'+id+':'+author+':'+rep,isValid:true,location:{},getDynamicProperty:k=>props[k]};
            const npc={typeId:'bta:merchant',id:'npc',getDynamicProperty:k=>k==='bta:shop'?shop:undefined};
            subscriber({player:actor,target:npc});
            assert.equal(pending.length,1);
            await pending.shift()();
            const [{total,items,method,note}]=commits.splice(0);
            const button=clone(form.buttons[selection]);
            assert.deepEqual(items,[[id,1]]);
            const itemName=sandbox.itemName(actor,id);
            const solo=clone(sandbox.i18n?.M(itemName)??itemName);
            const price=sandbox.fmt(total);
            const formatted=itemName+'  -  '+price;
            const combined=clone(sandbox.i18n?.M(formatted)??formatted);
            const display = (value, locale) => {const keys=[]; const text=render(value,gameLangs.get(locale),keys);return {text,keys};};
            cases.push({author,rep,itemName,price,formatted,button,solo,combined,purchase:{total,items,method,note},events:events.splice(0),message:messages.pop(),
                locales:Object.fromEntries(langSet.map(loc=>[loc,{button:display(button.text,loc),solo:display(solo,loc),formatted:display(combined,loc)}]))});
        }
        const keys = new Set([...declarations,...cases.flatMap(c=>Object.values(c.locales).flatMap(v=>[...v.button.keys,...v.solo.keys,...v.formatted.keys]))]);
        out.push({shop,id,index:selection,listed:clone(catalog[selection]),names:clone(sandbox.NAMES[id]??null),snackEs:sandbox.SNACK_ES[id.split(':')[1]],
            cases,values:Object.fromEntries([...keys].map(k=>[k,Object.fromEntries(langSet.map(loc=>[loc,packLangs.get(loc).get(k) ?? vanilla[loc][k] ?? null]))]))});
    }
    const shop = trees.get(scripts + 'bta/shops.js').source;
    return { modules, errors, targets: out, call: shop.split('\n').find(line => line.includes('const txt =')) };
}

const aliasSuffix = '.lfmc_shop_name';
const manualAmmo = '§b用户定制的突击步枪弹药§r';
const historyModes = ['bilingual', 'zh-only', 'bilingual export', 'zh export', 'bilingual round 2', 'zh round 2'];
function signatures(files) {
    const language = [], shopAliases = [], nonTarget = [];
    // The world exporter allocates fresh UUIDs. Check the registry reference before normalizing them.
    const generatedPack = 'resource_packs/Block_Theft_Auto_BTA_SANDO_texts/manifest.json';
    const registryFile = 'world_resource_packs.json';
    const manifest = JSON.parse(String(files.get(generatedPack)));
    const registry = JSON.parse(String(files.get(registryFile)));
    const worldTexts = registry.filter(entry => entry.pack_id === manifest.header.uuid);
    assert.equal(worldTexts.length, 1);
    worldTexts[0].pack_id = 'world-texts-pack';
    manifest.header.uuid = 'world-texts-pack';
    for (const module of manifest.modules) module.uuid = 'world-texts-module';
    const normalized = new Map([[generatedPack, JSON.stringify(manifest)], [registryFile, JSON.stringify(registry)]]);
    for (const [file, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
        if (file === scripts + 'bta/shops.js') continue;
        if (file.endsWith('.lang')) {
            // Preserve the exact order and raw values of all pre-existing language rows.
            const lines = String(bytes).split(/\r?\n/).filter(line => line.includes('=') && !line.startsWith('##'));
            const isAlias = line => line.split('=')[0].trim().endsWith(aliasSuffix);
            language.push([file, hash(lines.filter(line => !isAlias(line)).join('\n'))]);
            shopAliases.push([file, lines.filter(isAlias)]);
        } else {
            nonTarget.push([file, hash(normalized.get(file) ?? bytes)]);
        }
    }
    return { language, shopAliases, nonTarget };
}

function verify(label, result, orig) {
    assert.equal(result.modules, orig.modules);
    assert.deepEqual(result.errors, []);
    const [ammo, rifle, bread, coffee, flag, chair, vending, ax50] = result.targets;
    assert.equal(ammo.names, null);
    assert.deepEqual(rifle.names, ['M4A1 rifle', 'Rifle M4A1']);
    for (let i = 0; i < 3; i++) {
        const a = ammo.cases[i], r = rifle.cases[i], b = bread.cases[i];
        const { author } = a;
        const en = author === 'en';
        const priceA = i === 2 ? '$68' : '$80';
        const priceR = i === 2 ? '$3,825' : '$4,500';
        for (const [index, target] of result.targets.entries()) {
            const sample = target.cases[i], before = orig.targets[index].cases[i];
            assert.equal(target.index, orig.targets[index].index);
            assert.deepEqual(target.listed, orig.targets[index].listed);
            assert.equal(sample.price, before.price);
            assert.equal(sample.itemName, before.itemName);
            assert.equal(sample.button.icon, before.button.icon);
            assert.deepEqual(sample.purchase, before.purchase);
            assert.deepEqual(sample.events, before.events);
            const price = before.price;
            if (typeof sample.button.text !== 'string') {
                assert.deepEqual(sample.button.text.rawtext[1], { text: '  -  ' + price });
            }
        }
        const manual = label.startsWith('manual alias');
        const historical = historyModes.includes(label) || /^repeat (?:bilingual|zh) output$/.test(label) ||
            manual || label === 'missing author translation';
        const ammoKey = 'item.sando:ammo_assault_rifle' + aliasSuffix;
        const rifleKey = 'script.i18n.str_' + (en ? '2118' : '2119');
        assert.deepEqual(a.locales.zh_CN.button, {
            keys: [ammoKey], text: (manual ? manualAmmo : historical ? '§a突击步枪弹药§r' : a.itemName) + '  -  ' + priceA,
        });
        assert.deepEqual(a.locales.es_ES.button, { keys: [ammoKey], text: '§aMunición de Rifle de Asalto§r  -  ' + priceA });
        const itemRifleKey = 'item.sando:rifle_m4a1';
        if (historical) assert.equal(rifle.values[rifleKey].zh_CN, 'M4A1 步枪');
        const rifleZH = r.locales.zh_CN.button;
        if (historical) {
            assert.deepEqual(rifleZH, { keys: [rifleKey + aliasSuffix], text: 'M4A1 步枪  -  ' + priceR });
        } else {
            assert.equal(rifleZH.text, r.itemName + '  -  ' + priceR);
        }
        if (ax50) {
            const sample = ax50.cases[i];
            const authorKey = en ? 'script.i18n.str_2122' : 'script.i18n.str_2123';
            const itemKey = 'item.sando:ax50';
            assert.equal(ax50.values[authorKey].zh_CN, en ? 'AX-50 狙击枪' : '');
            assert.equal(ax50.values[itemKey].zh_CN, 'AX-50 重型狙击步枪');
            assert.deepEqual(sample.locales.zh_CN.button, {
                keys: [(en ? authorKey : itemKey) + aliasSuffix],
                text: (en ? 'AX-50 狙击枪' : 'AX-50 重型狙击步枪') + '  -  ' + sample.price,
            });
        }
        assert.equal(r.locales.en_US.button.text, rifle.values[itemRifleKey].en_US + '  -  ' + priceR);
        const cup = coffee.cases[i], flagCase = flag.cases[i];
        const coffeePrice = i === 2 ? '$7' : '$8';
        assert.equal(cup.price, coffeePrice);
        assert.equal(cup.itemName, en ? 'Coffee' : 'Café');
        assert.equal(cup.locales.zh_CN.button.text, (historical ? '咖啡' : cup.itemName) + '  -  ' + coffeePrice);
        if (historical) assert.equal(cup.locales.zh_CN.button.keys.at(-1), 'item.sando:coffee' + aliasSuffix);
        for (const [product, translation, basePrice] of [[chair, '餐厅椅', '$40'], [vending, '自动售货机', '$1,200']]) {
            const sample = product.cases[i], button = sample.locales.zh_CN.button;
            const key = `tile.${product.id}.name`;
            if (i < 2) assert.equal(sample.price, basePrice);
            assert.equal(button.text, (historical ? translation : sample.itemName) + '  -  ' + sample.price);
            if (historical) assert.equal(product.values[key].zh_CN, translation);
            if (!en && historical && (product === vending || !['zh-only', 'zh export', 'zh round 2', 'repeat zh output'].includes(label))) {
                assert.equal(button.keys.at(-1), key + aliasSuffix);
            }
        }
        assert.equal(flagCase.locales.zh_CN.button.text, flagCase.formatted);
        assert.deepEqual(flagCase.locales.zh_CN.button.keys, []);
        assert.deepEqual(b.locales.zh_CN.button, { keys: ['item.bread.name'], text: '面包  -  $4' });
        assert.equal(b.locales.es_ES.button.text, 'Pan  -  $4');
    }
}

async function main() {
    assert.ok(original && bilingual && chinese, 'Provide original, bilingual and Chinese-only BTA6 2.7.0 worlds');
    const [raw, duo, single] = await Promise.all([readZip(original), readZip(bilingual, true), readZip(chinese, true)]);
    const manifest = file => JSON.parse(String(raw.files.get(file)));
    for (const file of [manifestPath, 'resource_packs/R/manifest.json']) {
        assert.deepEqual(manifest(file).header.version, [2, 7, 0]);
    }
    for (const [file, bytes] of raw.files) {
        if (!/\.m?js$/.test(file)) continue;
        for (const sample of [duo, single]) assert.deepEqual(sample.files.get(file), bytes, file);
    }
    for (const name of ['restaurant_chair', 'vending_machine']) {
        const block = NS.parseJsonLenient(String(raw.files.get(bp + `blocks/bta/${name}.json`)))['minecraft:block'];
        assert.equal(block.description.identifier, `bta:${name}`);
        assert.equal(block.components['minecraft:display_name'], `tile.bta:${name}.name`);
    }
    const output = { original: raw.sha, bilingual: duo.sha, chinese: single.sha, opts, groups: {} };
    const orig = await replay(raw.files, !baseline);
    assert.deepEqual(orig.errors, []);
    const failures = [];
    const convert = async (label, files, locales = [], previous = null) => {
        const mem = new MemFS(files);
        for (const locale of locales) for (const root of [bp + 'texts/', rp]) {
            const file = root + locale + '.lang';
            if (!previous.has(file)) continue;
            const bytes = Buffer.from(previous.get(file));
            mem.writeBytes(file, bytes);
            assert.deepEqual(mem.files.get(file), bytes);
        }
        await NS.runWorldPipeline(mem, opts);
        const result = await replay(mem.files, label === 'missing author translation');
        if (!baseline) {
            try { verify(label, result, orig); }
            catch (error) { failures.push(label); console.error(label, error); }
        }
        output.groups[label] = { ...result, ...signatures(mem.files) };
        console.error(`${label}: ${result.modules - result.errors.length}/${result.modules} JavaScript modules parsed`);
        return mem.files;
    };
    const zh = ['zh_CN'], both = ['en_US', ...zh];
    const [fresh, history, only] = await Promise.all([
        convert('fresh', raw.files),
        convert('bilingual', raw.files, both, duo.files),
        convert('zh-only', raw.files, zh, single.files),
    ]);
    await convert('fresh export', raw.files, both, fresh);
    const [refed, refedZh] = await Promise.all([
        convert('bilingual export', raw.files, both, history),
        convert('zh export', raw.files, zh, only),
    ]);
    await Promise.all([
        convert('bilingual round 2', raw.files, both, refed),
        convert('zh round 2', raw.files, zh, refedZh),
        convert('repeat output', fresh),
        convert('repeat bilingual output', history),
        convert('repeat zh output', only),
    ]);
    // Modify a copy of the exported lang only. The fixtures and original scripts remain read-only.
    const zhPath = rp + 'zh_CN.lang';
    const withLangValue = (files, key, value) => {
        const edited = new Map(files), source = String(files.get(zhPath));
        let found = false;
        const text = source.split('\n').map(line => {
            if (!line.startsWith(key + '=')) return line;
            assert.equal(found, false, key);
            found = true;
            const comment = line.indexOf('\t#');
            return key + '=' + value + (comment < 0 ? '' : line.slice(comment));
        }).join('\n');
        assert.equal(found, true, key);
        edited.set(zhPath, Buffer.from(text));
        return edited;
    };
    if (!baseline) {
        const ammoAlias = 'item.sando:ammo_assault_rifle' + aliasSuffix;
        const [edited] = await Promise.all([
            convert('manual alias', raw.files, both, withLangValue(history, ammoAlias, manualAmmo)),
            convert('missing author translation', raw.files, both, withLangValue(history, 'script.i18n.str_2123', '')),
        ]);
        const editAgain = await convert('manual alias round 2', raw.files, both, edited);
        assert.equal(NS.parseLang(String(editAgain.get(zhPath))).get(ammoAlias), manualAmmo);
        assert.deepEqual(signatures(edited).language, output.groups['bilingual export'].language);
        assert.deepEqual(signatures(editAgain).language, output.groups['bilingual round 2'].language);
    }
    if (!baseline) {
        const purchased = group => group.targets.map(target => target.cases.map(test =>
            [test.button, test.locales.zh_CN.button, test.purchase]));
        for (const [base, ...rounds] of [['fresh', 'fresh export', 'repeat output'],
            ['bilingual', 'bilingual export', 'bilingual round 2', 'repeat bilingual output'],
            ['zh-only', 'zh export', 'zh round 2', 'repeat zh output']]) {
            const initial = output.groups[base];
            for (const mode of rounds) {
                const next = output.groups[mode];
                assert.deepEqual(next.shopAliases, initial.shopAliases, mode);
                assert.deepEqual(purchased(next), purchased(initial), mode);
            }
        }
    }
    for (const [file, sample] of [[original, raw], [bilingual, duo], [chinese, single]]) {
        assert.equal(hash(fs.readFileSync(file)), sample.sha);
    }
    console.log(JSON.stringify(output, null, 2));
    assert.deepEqual(failures, [], 'purchase replay assertions');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
