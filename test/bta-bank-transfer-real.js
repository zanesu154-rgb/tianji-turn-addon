// node test/bta-bank-transfer-real.js Original.BTA.mcworld zh_CN.lang
// The lang argument is the original-byte RP export from #250's Chinese-only conversion.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { NS, MemFS } = require('./load');
const Zip = require('../vendor/jszip.min');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const bp = 'behavior_packs/B/scripts/bta/';
const zhPath = 'resource_packs/R/texts/zh_CN.lang';
const keys = new Map([
    ['script.i18n.str_501', '§aSent {0} to {1}.'],
    ['script.i18n.str_502', '§aYou received {0} from {1}.'],
    ['script.i18n.str_1423', '§aEnviaste {0} a {1}.'],
    ['script.i18n.str_1424', '§aRecibiste {0} de {1}.'],
]);
const missing = 'script.i18n.str_1424';
const parse = content => acorn.parse(content, { sourceType: 'module', ecmaVersion: 'latest' });

async function replay(files, sources) {
    const events = [];
    const player = (id, name, language) => ({
        id, name, clientSystemInfo: { locale: 'zh_CN' },
        getDynamicProperty: key => key === 'sando:lang' ? language : undefined,
        sendMessage: value => events.push(['chat', id, JSON.parse(JSON.stringify(value))]),
    });
    const from = player('from', 'Deposit', 'en'), to = player('to', 'Banco', 'es');
    const box = vm.createContext({
        ModalFormData: class { title() { return this; } dropdown() { return this; } textField() { return this; } },
        players: () => [from, to],
        showForm: async () => ({ formValues: [0, '1,234'] }),
        withLock: async (_, fn) => fn(),
        transfer: (_, __, amount) => { events.push(['transfer', amount]); return 'ok'; },
        sound: (p, name) => events.push(['sound', p.id, name]),
        valid: p => p === from || p === to,
        send: (p, text) => p.sendMessage('§6[§cBTA§6]§r ' + text),
    });
    const declare = (name, bindings, exports = '') => {
        const script = sources.get(bp + name);
        const start = script.indexOf('// ---- i18n runtime (auto-generated) ----');
        const end = script.indexOf('// ---- end i18n runtime ----', start);
        const runtime = start >= 0 ? script.slice(start, end) : '';
        const nodes = parse(script).body.map(node => node.declaration ?? node)
            .filter(node => bindings.includes(node.id?.name) || node.declarations?.some(d => bindings.includes(d.id.name)));
        vm.runInContext(`{\n${runtime}\n${nodes.map(node => script.slice(node.start, node.end)).join('\n')}\n${exports}\n}`, box, { timeout: 2000 });
    };
    declare('i18n.js', ['EN', 'ES', 'STRINGS', 'getLang', 't'],
        'Object.assign(globalThis, { t, __lfmcBtaTransferLang: getLang });');
    declare('core.js', ['fmt', 'PREFIX'],
        'Object.assign(globalThis, { fmt, __lfmcBtaTransferPrefix: PREFIX });');
    declare('bank.js', ['transferMenu'], 'globalThis.transferMenu = transferMenu;');
    await box.transferMenu(from);
    const prefix = '§6[§cBTA§6]§r ';
    assert.deepEqual(events, [
        ['transfer', 1234], ['sound', 'from', 'sando.coin'],
        ['chat', 'from', { rawtext: [{ text: prefix }, { translate: 'script.i18n.str_501',
            with: { rawtext: [{ text: '$1,234' }, { text: 'Banco' }] } }] }],
        ['chat', 'to', prefix + '§aRecibiste $1,234 de Deposit.'], ['sound', 'to', 'sando.coin'],
    ]);
    const table = NS.parseLang(String(files.get(zhPath)));
    assert.equal(table.get('script.i18n.str_501').replace('%2$s', 'Banco').replace('%1$s', '$1,234'),
        '§a已向 Banco 转账 $1,234。');
}

async function check(originalPath, languagePath) {
    const originalBytes = fs.readFileSync(originalPath);
    const history = fs.readFileSync(languagePath);
    assert.equal(sha256(originalBytes), '355c13aa0129371b0eca3498ce2bcb4a548e3db5f459d828058841727536527f');
    const zip = await Zip.loadAsync(originalBytes);
    const original = new Map(await Promise.all(Object.values(zip.files).filter(entry => !entry.dir)
        .map(async entry => [entry.name, await entry.async('nodebuffer')])));
    const raw = history.toString('utf8');
    let chinese = raw.replace(/^script\.i18n\.str_1424=[^\n]*(?:\n|$)/m, '');
    assert.notEqual(chinese, raw);
    const translations = NS.parseLang(chinese);
    const wanted = [...translations].filter(([key]) => keys.has(key));
    assert.equal(wanted.length, 3);
    const options = { sourceLang: 'en_US', targetLangs: ['en_US', 'zh_CN'], splitNewlines: false,
        processScripts: true, injectRuntime: true, fillMissing: true, includeHiddenItems: false,
        bakeZh: false, removeJunkLang: true, scriptLangFields: '' };
    for (let round = 0; round < 3; round++) {
        const mem = new MemFS(original);
        mem.writeBytes(zhPath, Buffer.from(chinese));
        await NS.runWorldPipeline(mem, options);
        const sources = new Map([...mem.files].filter(([file]) => file.startsWith('behavior_packs/B/scripts/') && file.endsWith('.js'))
            .map(([file, value]) => [file, String(value)]));
        assert.equal(sources.size, 100);
        for (const source of sources.values()) parse(source);
        for (const [key, source] of keys) assert.ok(sources.get(bp + 'i18n.js').includes(JSON.stringify([source, key])), key);
        chinese = String(mem.files.get(zhPath));
        const out = NS.parseLang(chinese);
        assert.deepEqual([...out].filter(([key]) => key !== missing && keys.has(key)),
            wanted.map(([key, text]) => [key, text.replace('{0}', '%1$s').replace('{1}', '%2$s')]));
        assert.equal(out.get(missing), keys.get(missing));
        await replay(mem.files, sources);
        console.log(`PASS Chinese-only transfer missing str_1424, round ${round + 1} (100 JS modules)`);
    }
    assert.equal(sha256(fs.readFileSync(originalPath)), sha256(originalBytes));
    assert.equal(sha256(fs.readFileSync(languagePath)), sha256(history));
}

check(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
