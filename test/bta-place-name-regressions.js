const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkBtaPlaceNames() {
    // The generator hooks are applied atomically to the BTA script shapes.
    const prelude = 'const __i18n = (() => { return { T: v => ({ translate: String(v) }) }; })();\n';
    const fixture = {
        dictionary: `
const EN = {"place.bank": "Bank", "place.police": "Police Station"};
const ES = {"place.bank": "Banco", "place.police": "Comisaría"};
const registered = [["Bank","script.i18n.str_393"],["Banco","script.i18n.str_1319"],["Police Station","script.i18n.str_989"],["Comisaría","script.i18n.str_1663"]];
`,
        phone: prelude + `
function map(p, zones, ms) {
  const list = zones.slice().sort((a, b) => hdist(p.location, a) - hdist(p.location, b)).slice(0, 30);
  const all = [...list.map((z) => ({ name: z.name, x: z.x, y: z.y, z: z.z, label: z.place })), ...ms];
  return all.map(z => [z, [__i18n.T(z.name),__i18n.T(z.label),__i18n.T(Math.round(hdist(p.location, z)))]]);
}
`,
        hud: prelude + `
const __i18n_dutyLine = Symbol("duty");
function show(r, lines, __i18n_barCapture) {
  if (__i18n_barCapture && r[__i18n_dutyLine]) __i18n_barCapture.push([lines.length, r[__i18n_dutyLine]]);
    lines.push(r.text);
}
function gpsRow(p, gps) {
  const wp = gps.get(p.id); if (!wp || !valid(p)) return undefined;
  const d = Math.round(hdist(p.location, wp));
  if (d < 6) { gps.delete(p.id); return { text: t(p, "hud.arrived", wp.name), prio: 2 }; }
  return { text: \`§b\${arrowFor(p, wp)} §f\${wp.name} §7\${d}m\`, prio: 2 };
}
`,
        missions: `
const MISSIONS = { escort: { obj: (p, m) => t(p, "mis.escort", m.data.dest.name) } };
function destination(p, z, g) {
  if (g) return { ...g, name: z.name };
  return { x: z.x, y: z.y, z: z.z, name: z.name };
}
function objective(p, m) {
  const left = 298;
  let s = "§6► §f" + m.def.obj(p, m);
  if (m.marker) s += \`  §b\${arrowFor(p, m.marker)} §7\${Math.round(hdist(p.location, m.marker))}m\`;
  if (m.limit < 20000) s += \`  §e\${Math.floor(left / 60)}:\${String(left % 60).padStart(2, "0")}\`;
  return { text: s, prio: 3 };
}
`,
    };
    assert.equal(NS.patchBtaPlaces({ ...fixture, hud: fixture.hud.replace('gps.get', 'other.get') }, () => true), null);
    const compile = (owns, source = fixture, routes) => {
        const output = NS.patchBtaPlaces(source, owns);
        assert.ok(output);
        if (routes) {
            const site = NS.btaSingleSlotSites.find(item => item.escort);
            [output.missions, output.hud] = NS.patchBtaEscort(output.missions, output.hud, site, routes);
        }
        const box = vm.createContext({
            hdist: (a, b) => Math.hypot(a.x - b.x, a.z - b.z),
            arrowFor: () => '↓', valid: () => true, __lfmcBtaEscortLang: () => 'en',
            t: (_p, id, arg) => {
                const template = id === 'mis.escort' ? 'Escort the VIP to {0}' : 'Arrived: {0}';
                return arg === undefined ? template : template.replace('{0}', () => arg);
            },
        });
        for (const [module, code] of Object.entries(output)) {
            const names = {
                dictionary: '__lfmcPlaceSource, __lfmcPlaceLine, __lfmcPlaceMapLabel, __lfmcPlaceMatch, __lfmcPlaceRow, __lfmcPlaceLabel',
                phone: 'map', hud: 'gpsRow, show', missions: 'destination, objective, MISSIONS',
            }[module];
            const ast = acorn.parse(code, { sourceType:'module', ecmaVersion:'latest' });
            const body = ast.body.filter(node => node.type !== 'ImportDeclaration')
                .map(node => code.slice(node.declaration?.start ?? node.start, node.end)).join('\n');
            vm.runInContext(`{\n${body}\nObject.assign(globalThis, {${names}});\n}`, box);
        }
        return box;
    };
    const box = compile(() => true);
    let blockKind = 'bta:place_bank', unavailable = false;
    const p = { id:'p', location:{x:-120, y:64, z:0}, dimension:{
        id:'minecraft:overworld',
        getBlock(at) {
            assert.deepEqual(JSON.parse(JSON.stringify(at)), {x:0, y:64, z:0});
            if (unavailable) throw new Error('unloaded');
            return { typeId:blockKind };
        },
    }};
    const bank = { place:'bank', type:'destination', name:'Banco', id:'bank',
        block:'minecraft:overworld|0|64|0', d:'minecraft:overworld', x:0.5, y:64, z:0.5 };
    const police = { ...bank, place:'police', type:'police', name:'Comisaría', id:'police' };
    for (const [z, block, expected] of [
        [bank, 'bta:place_bank', {translate:'script.i18n.str_1319'}],
        [police, 'bta:place_police', {translate:'script.i18n.str_1663'}],
        // An indistinguishable rename to the exact default keeps the same display.
        [{...bank, name:String('Banco')}, 'bta:place_bank', {translate:'script.i18n.str_1319'}],
        [{...bank, name:'Mi Banco Personal'}, 'bta:place_bank', {text:'Mi Banco Personal'}],
        [{...bank, place:undefined}, 'bta:place_bank', {text:'Banco'}],
        [{...bank, type:'garage'}, 'bta:place_bank', {text:'Banco'}],
        [{...bank, block:'minecraft:overworld|3|64|0'}, 'bta:place_bank', {text:'Banco'}],
        [bank, 'bta:place_police', {text:'Banco'}],
    ]) {
        blockKind = block;
        p.location = {x:-120,y:64,z:0};
        const snapshot = JSON.stringify(z);
        const [waypoint, parts] = box.map(p, [z], [])[0];
        const plain = value => JSON.parse(JSON.stringify(value));
        assert.deepEqual(plain(parts[0]), expected);
        assert.deepEqual([waypoint.x,waypoint.y,waypoint.z,waypoint.name], [z.x,z.y,z.z,z.name]);
        const gps = new Map([[p.id, waypoint]]);
        const line = box.gpsRow(p, gps);
        assert.equal(line.text, '§b↓ §f' + z.name + ' §7121m');
        assert.deepEqual(plain(line[box.__lfmcPlaceLine][1]), expected);
        p.location = {x:z.x,y:z.y,z:z.z};
        const arrived = box.gpsRow(p, gps);
        assert.equal(arrived.text, 'Arrived: ' + z.name);
        assert.deepEqual(plain(arrived[box.__lfmcPlaceLine][1]), expected);
        assert.equal(gps.size, 0);
        const dest = box.destination(p, z, {x:5,y:70,z:8});
        assert.deepEqual([dest.x,dest.y,dest.z,dest.name], [5,70,8,z.name]);
        const mission = box.objective(p, {def:box.MISSIONS.escort, data:{dest}, limit:6000});
        assert.equal(mission.text, '§6► §fEscort the VIP to ' + z.name + '  §e4:58');
        assert.deepEqual(plain(mission[box.__lfmcPlaceLine]), [
            {text:'§6► §fEscort the VIP to '}, expected, {text:'  §e4:58'},
        ]);
        const lines = ['Earlier'], captured = [];
        box.show(mission, lines, captured);
        assert.equal(captured[0][0], 1);
        assert.deepEqual(lines, ['Earlier', mission.text]);
        assert.equal(JSON.stringify(z), snapshot);
    }
    blockKind = 'bta:place_bank';
    const integrated = compile(() => true, fixture, { en: { key: 'script.i18n.str_640', locales: ['zh_cn'], legacy: true } });
    for (const [zone, label] of [[bank, { translate: 'script.i18n.str_1319' }],
        [{ ...bank, name: 'Mi Banco Personal' }, { text: 'Mi Banco Personal' }]]) {
        const dest = integrated.destination(p, zone, null);
        const mission = integrated.objective(p, { def: integrated.MISSIONS.escort, data: { dest }, limit: 6000 });
        const capture = [], lines = [];
        integrated.show(mission, lines, capture);
        assert.deepEqual(lines, [mission.text]);
        assert.deepEqual(JSON.parse(JSON.stringify(capture)), [[0, [
            { text: '§6► §f' }, { translate: 'script.i18n.str_640', with: { rawtext: [label] } }, { text: '  §e4:58' },
        ]]]);
    }
    const [existingWaypoint] = box.map(p, [bank], [])[0];
    blockKind = 'minecraft:stone';
    const changed = box.gpsRow(p, new Map([[p.id, existingWaypoint]]));
    assert.equal(changed[box.__lfmcPlaceLine][1].text, 'Banco');
    blockKind = 'bta:place_bank';
    // A mixed menu keeps legacy lookups for every unrelated location and merchant.
    const unrelated = ['Aeropuerto', 'Zoologico', 'Casino Emerald'].map((name, i) =>
        ({ ...bank, place: ['airport', undefined, 'casino'][i], name }));
    const conflicts = ['Bank', 'Banco', 'Police Station', 'Comisaría'].map(name =>
        ({ ...bank, place: undefined, name }));
    const merchant = { name: 'Banco', label: 'Shop', x: 5, y: 64, z: 5 };
    const menu = box.map(p, [...unrelated, bank, ...conflicts], [merchant]);
    const namePayload = ([, parts]) => JSON.parse(JSON.stringify(parts[0]));
    assert.deepEqual(Array.from(menu, namePayload), [
        ...unrelated.map(({ name }) => ({ translate: name })),
        { translate: 'script.i18n.str_1319' },
        ...conflicts.map(({ name }) => ({ text: name })),
        { translate: 'Banco' },
    ]);
    const fullMenu = [bank, police, ...Array.from({ length: 41 }, (_, i) => ({
        ...bank, place: undefined, x: i + 1, name: unrelated[i % unrelated.length].name,
    }))];
    for (const x of [0, 42]) {
        p.location.x = x;
        const rows = box.map(p, fullMenu, []);
        assert.equal(rows.length, 30);
        const ordinary = rows.filter(([waypoint]) => !waypoint[box.__lfmcPlaceSource].place);
        assert.ok(ordinary.length >= 28);
        for (const row of ordinary) assert.deepEqual(namePayload(row), { translate: row[0].name });
    }
    unavailable = true;
    assert.equal(box.__lfmcPlaceMatch(p, bank), null);
    unavailable = false;
    blockKind = 'bta:place_bank';
    assert.equal(compile(() => false).__lfmcPlaceMatch(p, bank), null);
}

module.exports = { checkBtaPlaceNames };
if (require.main === module) {
    checkBtaPlaceNames();
    console.log('BTA place names: PASS');
}
