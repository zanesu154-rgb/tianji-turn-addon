const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkBtaFieldHud() {
    const source = `
const registered = ["Welcome to town", "Your phone is in your inventory"];
globalThis.__btaTitle = (p, text, opts) => {
    try {
        if (text.startsWith("btam:")) return;
        if (!text.trim() && !opts?.subtitle) return clear();
        p.onScreenDisplay.setTitle(text, opts);
    } catch {}
};
`;
    const ctx = new NS.ExtractContext();
    const output = NS.processScript(source, 'BP/scripts/bta/hud.js', ctx, {}).content;
    const box = vm.createContext({ clear() { box.clears++; }, clears: 0 });
    acorn.parse(output, { sourceType: 'module', ecmaVersion: 'latest' });
    vm.runInContext(output, box);
    const calls = [];
    const p = { onScreenDisplay: { setTitle: (text, opts) => calls.push({ text, opts }) } };
    const options = { subtitle: 'Your phone is in your inventory', fadeInDuration: 5, stayDuration: 60, fadeOutDuration: 12 };
    box.__btaTitle(p, 'Welcome to town', options);
    assert.equal(options.subtitle, 'Your phone is in your inventory');
    const keyFor = value => [...ctx.entries].find(([, entry]) => entry.value === value)?.[0];
    assert.equal(calls[0].opts.subtitle.rawtext[0].translate, keyFor(options.subtitle));
    assert.deepEqual([calls[0].opts.fadeInDuration, calls[0].opts.stayDuration, calls[0].opts.fadeOutDuration], [5, 60, 12]);
    const noSubtitle = { stayDuration: 45 };
    box.__btaTitle(p, 'Welcome to town', noSubtitle);
    assert.equal(calls.at(-1).opts, noSubtitle);
    box.__btaTitle(p, 'btam:vehicle', options);
    box.__btaTitle(p, '', { subtitle: '' });
    assert.equal(calls.length, 2);
    assert.equal(box.clears, 1);

    const author = `
"feed.headshot": "§c✖ HEADSHOT"
"feed.kill": "§6☠ Kill confirmed"
"ammo": "Ammo: %1"
"ammo": "Munición: %1"
`;
    const hud = `
function barText(p, __i18n_barCapture) {
  const lines = ["Existing provider"];
  const ex = external.get(p.id);
  if (ex && ex.until > now() && ex.text.trim()) lines.push(ex.text);
  return lines;
}
`;
    const registrations = NS.btaCombatLabels.flatMap(([key, ...values]) => values.map(value => [value, key]));
    const combat = NS.patchBtaCombatHud(hud, author + JSON.stringify(registrations));
    assert.ok(combat);
    assert.equal(NS.patchBtaCombatHud(hud, ''), null);
    const text = 'Ammo: 19 / 30   §c✖ HEADSHOT §6☠ Kill confirmed';
    const external = new Map([['p', { text, until: 50 }]]);
    let tick = 40;
    const evaluate = code => vm.runInNewContext(code + '\nbarText', { external, now: () => tick });
    const fresh = evaluate(combat);
    const pending = [];
    assert.deepEqual(Array.from(fresh({id:'p'}, pending)), ['Existing provider', text]);
    assert.equal(pending.length, 0);

    const keys = [['ammo.en','ammo.es'], ['headshot.en','headshot.es'], ['kill.en','kill.es']];
    const stage = evaluate(combat.replace(NS.btaCombatMarker, 'const __lfmcBtaCombatKeys = ' + JSON.stringify(keys)));
    const anchor = { id: 'p' };
    for (const [lang, line] of [
        ['en', text],
        ['es', 'Munición: 19 / 30   §c✖ TIRO A LA CABEZA §6☠ Baja confirmada'],
    ]) {
        const expected = [{translate:'ammo.' + lang, with:['19 / 30']}, {text:'   '},
            {translate:'headshot.' + lang}, {text:' '}, {translate:'kill.' + lang}];
        external.get('p').text = line;
        const capture = [];
        assert.deepEqual(Array.from(stage(anchor, capture)), ['Existing provider', line]);
        assert.deepEqual(JSON.parse(JSON.stringify(capture)), [[1, expected]]);
        assert.equal(external.get('p').text, line);
    }
    external.get('p').text = 'Ammo: 19 / 30   unrecognized status';
    const capture = [];
    assert.deepEqual(Array.from(stage(anchor, capture)), ['Existing provider', external.get('p').text]);
    assert.equal(capture.length, 0);
    tick = 50;
    assert.deepEqual(Array.from(stage(anchor, capture)), ['Existing provider']);

    const mission = 'function row(p, av) { return i.T(av === true ? "" : "  §4(" + t(p, "mis.locked") + ")"); }';
    const patched = NS.patchBtaLockedLabel(mission, '"mis.locked": "locked"\n"mis.locked": "bloqueada"', locale => 'lock.' + locale);
    const patchedTree = acorn.parse(patched, { sourceType: 'module', ecmaVersion: 'latest' });
    const body = patched.slice(patchedTree.body[0].end);
    const row = vm.runInNewContext(body + '\nrow', { __lfmcBtaMissionLang: p => p.lang });
    assert.equal(row({ lang:'en' }, false).rawtext[1].translate, 'lock.en');
    assert.equal(row({ lang:'es' }, false).rawtext[1].translate, 'lock.es');
    assert.equal(row({ lang:'en' }, true).text, '');
}

module.exports = { checkBtaFieldHud };
if (require.main === module) { checkBtaFieldHud(); console.log('BTA field HUD: PASS'); }
