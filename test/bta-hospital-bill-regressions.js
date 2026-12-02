const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS, MemFS } = require('./load');

async function checkBtaHospitalBill() {
    const root = 'BP/scripts/bta/';
    const enPath = 'RP/texts/en_US.lang', zhPath = 'RP/texts/zh_CN.lang';
    const en = 'script.i18n.str_821', es = 'script.i18n.str_1715';
    const pack = (type, id) => JSON.stringify({
        format_version: 2,
        header: { name: type, description: type, uuid: `55555555-1111-4111-8111-11111111111${id}`, version: [2, 7, 0] },
        modules: [{ type, uuid: `55555555-2222-4222-8222-22222222222${id}`, version: [2, 7, 0] }],
    });
    const dictionary = `
const EN = { "death.fee": "Hospital bill: {0}", "death.dropped": "Your items dropped where you died." };
const ES = { "death.fee": "Factura del hospital: {0}", "death.dropped": "Tus objetos cayeron donde moriste." };
export function getLang(p) { return p.lang === "es" ? "es" : "en"; }
export function t(p, key, value) { return (getLang(p) === "es" ? ES : EN)[key].replace("{0}", value); }
`;
    const index = `
import { t, getLang } from "./i18n.js";
on("playerRespawned", (p) => {
  const fee = pget(p, "deathFee", 0);
  const keep = world.gameRules.keepInventory;
  const paid = keep && fee > 0 ? collect(p, fee, "hospital") : 0;
  pset(p, "deathFee", 0);
  title(p, "§4§lWASTED", paid ? t(p, "death.fee", fmt(paid)) : keep ? "" : t(p, "death.dropped"), 60);
});
`;
    const original = new Map([
        ['BP/manifest.json', pack('data', 1)], ['RP/manifest.json', pack('resources', 2)],
        [root + 'index.js', index], [root + 'i18n.js', dictionary],
        [enPath, `## ==== addon-i18n ====\n${en}=Hospital bill: {0}\n${es}=Factura del hospital: {0}\n`],
    ]);
    const convert = async feedback => {
        const mem = new MemFS([...original, ...feedback]);
        await NS.runPipeline(mem, { targetLangs: ['en_US', 'zh_CN'] });
        return mem.files;
    };
    const replay = (files, lang, locale, keep, collected) => {
        const titles = [], calls = [];
        let fee = 1200, respawn;
        const p = { lang };
        if (locale) p.clientSystemInfo = { locale };
        const box = vm.createContext({
            p, world: { gameRules: { keepInventory: keep } },
            on: (_, fn) => { respawn = fn; },
            pget: () => fee, pset: (_, key, value) => { assert.equal(key, 'deathFee'); fee = value; },
            collect: (_, amount, reason) => { calls.push([amount, reason]); return collected; },
            fmt: amount => '$' + amount.toLocaleString('en-US'),
            title: (_, main, subtitle, stay) => titles.push(JSON.parse(JSON.stringify({ main, subtitle, stay }))),
        });
        for (const [name, tail] of [['i18n.js', 'Object.assign(globalThis, { getLang, t });'], ['index.js', '']]) {
            const source = files.get(root + name);
            const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
            const body = ast.body.filter(n => n.type !== 'ImportDeclaration')
                .map(n => source.slice(n.declaration?.start ?? n.start, n.end)).join('\n');
            vm.runInContext('{\n' + body + '\n' + tail + '\n}', box, { timeout: 1000 });
        }
        respawn(p);
        respawn(p);
        assert.equal(fee, 0);
        for (const { main, stay } of titles) assert.deepEqual([main, stay], ['§4§lWASTED', 60]);
        assert.deepEqual(calls, keep ? [[1200, 'hospital']] : []);
        return titles.map(result => result.subtitle);
    };

    const fresh = await convert([]);
    assert.deepEqual(replay(fresh, undefined, 'zh_CN', true, 1200), ['Hospital bill: $1,200', '']);
    const historical = `unrelated.label=序号 {0}\n${en}=医疗账单：{0}\n${es}=医疗账单：%1$s\n`;
    const translated = await convert([[zhPath, historical]]);
    const verify = files => {
        const table = NS.parseLang(files.get(zhPath));
        assert.deepEqual([table.get(en), table.get(es), table.get('unrelated.label')], ['医疗账单：%1$s', '医疗账单：%1$s', '序号 {0}']);
        assert.deepEqual(replay(files, 'en', 'zh-CN', true, 1200), [{ translate: en, with: ['$1,200'] }, '']);
        assert.deepEqual(replay(files, 'es', undefined, true, 42), [{ translate: es, with: ['$42'] }, '']);
        assert.deepEqual(replay(files, undefined, 'zh_CN', true, 0), ['', '']);
        assert.deepEqual(replay(files, 'es', 'en_US', true, 42), ['Factura del hospital: $42', '']);
        assert.deepEqual(replay(files, 'en', 'zh_CN', false, 0), Array(2).fill('Your items dropped where you died.'));
    };
    verify(translated);
    for (const locales of [[enPath, zhPath], [zhPath]]) {
        let previous = translated;
        for (let round = 0; round < 2; round++) {
            previous = await convert(locales.map(path => [path, previous.get(path)]));
            verify(previous);
            assert.deepEqual([...NS.parseLang(previous.get(zhPath))], [...NS.parseLang(translated.get(zhPath))]);
        }
    }
}

module.exports = { checkBtaHospitalBill };
