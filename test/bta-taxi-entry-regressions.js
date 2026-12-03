const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkBtaTaxiEntry() {
    const es = 'script.index.str_27', en = 'script.index.str_28';
    const source = `
const ZONE_TAG = { taxi: ["Viaja rápido", "Travel fast"], bank: ["Guarda tu dinero", "Keep your money safe"] };
function enter(p, z) {
  if ((pget(p, "set", {}).tips ?? true) !== false) { const tg = ZONE_TAG[z.place ?? z.type]; notify(p, "§e" + z.name + (tg ? " §7· §f" + tg[getLang(p) === "es" ? 0 : 1] : ""), 3, 3); }
}
`;
    const index = `// ---- i18n runtime (auto-generated) ----
const __i18n = globalThis.runtime;
__i18n.reg([["Viaja rápido","${es}"],["Travel fast","${en}"]], []);
// ---- end i18n runtime ----
` + source;
    const hud = `
const __i18n_wantedLine = Symbol.for("lfmc.bta.wanted.up");
const notes = new Map();
function current(p, captured) {
  const n = notes.get(p.id);
  const lines = [];
  if (n && n.until > now()) {
    if (n[__i18n_wantedLine]) captured.push([lines.length, n[__i18n_wantedLine]]);
    lines.push(n.text);
  }
  return lines;
}
function render(p) {
  const captured = [];
  const lines = current(p, captured);
  if (p.gps) lines.push("GPS");
  const result = captured.length ? { rawtext: [...captured[0][1], ...lines.slice(1).map(text => ({ text: "\\n" + text }))] } : runtime.M(lines.join("\\n"));
  p.onScreenDisplay.setActionBar(result);
}
export function notify(p, text, seconds = 3, prio = 5, __i18n_wantedPayload) {
  const cur = notes.get(p.id);
  if (cur && cur.until > now() && cur.prio > prio) return;
  notes.set(p.id, { text, until: now() + seconds * 20, prio, [__i18n_wantedLine]: __i18n_wantedPayload });
  render(p);
}
`;
    const ast = acorn.parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
    assert.deepEqual(NS.btaTaxiEntryLabels(index, hud, ast), [
        ['es', es, 'Viaja rápido'], ['en', en, 'Travel fast'],
    ]);
    assert.deepEqual(NS.btaTaxiEntryLabels(index, hud.replace('n[__i18n_wantedLine]]);', 'null]);'), ast), []);
    const localized = NS.patchBtaTaxiEntry(index, {
        es: { key: es, locales: ['zh_cn'], legacy: true },
        en: { key: en, locales: ['zh_cn'], legacy: true },
    });

    const run = (name, { lang = 'en', locale = 'zh_CN', place = 'taxi', tips = true, priority = 0, gps = false } = {}) => {
        let tick = 40;
        const calls = [];
        const runtime = {
            reg() {},
            M(text) {
                if (/Disco Club|Banco/.test(text)) {
                    return { rawtext: [{ translate: 'existing.' + (text.includes('Banco') ? 'bank' : 'club') }] };
                }
                if (text.includes('Existing whole row')) return { rawtext: [{ translate: 'existing.row' }] };
                return text;
            },
        };
        const box = vm.createContext({ runtime, now: () => tick, pget: () => ({ tips }), getLang: () => lang });
        const p = { id: 'p', clientSystemInfo: locale && { locale }, gps,
            onScreenDisplay: { setActionBar: value => calls.push(JSON.parse(JSON.stringify(value))) } };
        vm.runInContext(hud.replace('export function', 'function') + localized +
            '\nObject.assign(globalThis,{enter,render,notify});', box, { timeout: 1000 });
        if (priority) box.notify(p, 'Existing notice', 5, priority);
        box.enter(p, { name, place });
        tick = 99;
        box.render(p);
        tick = 100;
        box.render(p);
        return calls;
    };
    const custom = 'Mi parada personal 9';
    const payload = key => ({ rawtext: [{ text: '§e' + custom + ' §7· §f' }, { translate: key }] });
    assert.deepEqual(run(custom), [payload(en), payload(en), '']);
    assert.deepEqual(run(custom, { lang: 'es', locale: null }), [payload(es), payload(es), '']);
    assert.deepEqual(run(custom, { locale: 'en_US' }), ['§e' + custom + ' §7· §fTravel fast', '§e' + custom + ' §7· §fTravel fast', '']);
    for (const [name, key] of [['Disco Club', 'club'], ['Banco', 'bank'], ['Existing whole row', 'row']]) {
        assert.deepEqual(run(name)[0], { rawtext: [{ translate: 'existing.' + key }] });
    }
    assert.deepEqual(run(custom, { priority: 9 }), ['Existing notice', 'Existing notice', 'Existing notice']);
    assert.deepEqual(run(custom, { priority: 3 }), ['Existing notice', payload(en), payload(en), '']);
    assert.deepEqual(run(custom, { tips: false }), ['', '']);
    assert.deepEqual(run(custom, { gps: true }), [
        { rawtext: [...payload(en).rawtext, { text: '\nGPS' }] },
        { rawtext: [...payload(en).rawtext, { text: '\nGPS' }] }, 'GPS',
    ]);
    assert.equal(run(custom, { place: 'bank' })[0], '§e' + custom + ' §7· §fKeep your money safe');
}

module.exports = { checkBtaTaxiEntry };
if (require.main === module) {
    checkBtaTaxiEntry();
    console.log('BTA taxi entry: PASS');
}
