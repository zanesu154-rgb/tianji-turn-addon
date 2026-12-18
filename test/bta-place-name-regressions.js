const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkBtaPlaceNames() {
    // The generator hooks are applied atomically to the BTA script shapes.
    const prelude = 'const __i18n = (() => { return { T: v => ({ translate: String(v) }) }; })();\n';
    const fixture = {
        dictionary: `
const EN = {"place.bank": "Bank", "place.police": "Police Station", "map.set": "§aGPS: {0}"};
const ES = {"place.bank": "Banco", "place.police": "Comisaría", "map.set": "§aGPS: {0}"};
const registered = [["Bank","script.i18n.str_393"],["Banco","script.i18n.str_1319"],["Police Station","script.i18n.str_989"],["Comisaría","script.i18n.str_1663"]];
`,
        phone: prelude + `
import { valid, send, sound, fmt, showForm, pget, pset, hdist, HOOKS, compass } from "./core.js";
function choose(p, all, r) {
  const z = all[r.selection]; setWaypoint(p, z); send(p, t(p, "map.set", z.name));
}
function other(p) { send(p, "Unrelated"); }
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
                phone: 'map, choose, other', hud: 'gpsRow, show', missions: 'destination, objective, MISSIONS',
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
    // Confirm selection once, after storing the original waypoint. A failed
    // send must never fall through to a second attempt.
    class Player {}
    const prefix = '§6[§cBTA§6]§r ';
    function confirm(zone, opts = {}) {
        const calls = [], messages = [], fallback = [];
        const chat = compile(() => !opts.missing, opts.fixture || fixture);
        const player = Object.assign(opts.nonPlayer ? {} : new Player(), p, {
            sendMessage(value) {
                calls.push('message');
                messages.push(JSON.parse(JSON.stringify(value)));
                if (opts.failed) throw Error('disconnected');
            },
        });
        const [wp] = chat.map(player, [zone], [])[0], original = JSON.stringify(wp);
        const valid = target => { calls.push(['valid', target]); return !opts.invalid; };
        Object.assign(chat, {
            __lfmcPlacePlayer:Player, __lfmcPlaceCore:{ PREFIX:prefix }, valid,
            setWaypoint(target, point) { calls.push(['waypoint', target, point]); },
            t(...args) { calls.push(args); return (opts.template || '§aGPS: ') + args[2]; },
            send(target, text) {
                fallback.push([target,text]);
                try { if (valid(target)) target.sendMessage(prefix + text); } catch { }
            },
        });
        chat.choose(player, [{ name:'Other' },wp], {selection:1});
        assert.equal(calls[0][2], wp);
        assert.equal(JSON.stringify(wp), original);
        assert.deepEqual(calls, [['waypoint',player,wp], [player,'map.set',zone.name], ['valid',player],
            ...(opts.invalid ? [] : ['message'])]);
        assert.deepEqual(fallback, opts.fallback ? [[player,(opts.template || '§aGPS: ') + zone.name]] : []);
        assert.deepEqual(messages, opts.invalid ? [] : opts.fallback ? [prefix + fallback[0][1]] :
            [{ rawtext:[{text:prefix},{text:'§aGPS: '},{translate:opts.key},{text:''}] }]);
        chat.other(player);
        assert.deepEqual(fallback.at(-1), [player,'Unrelated']);
    }
    blockKind = 'bta:place_police';
    confirm(police, {key:'script.i18n.str_1663'});
    confirm(bank, {fallback:true});
    blockKind = 'bta:place_bank';
    confirm(bank, {key:'script.i18n.str_1319'});
    confirm(bank, {key:'script.i18n.str_1319', failed:true});
    confirm(bank, {invalid:true});
    confirm({...bank, name:'My bank'}, {fallback:true});
    confirm({...bank, name:'Comisaría'}, {fallback:true});
    confirm(bank, {missing:true, fallback:true});
    confirm(bank, {nonPlayer:true, fallback:true});
    confirm(bank, {template:'Route: ', fallback:true});
    confirm(bank, {fixture:{...fixture, dictionary:fixture.dictionary.replace('GPS: {0}','Route: {0}')}, fallback:true});
    unavailable = true;
    confirm(bank, {fallback:true});
    unavailable = false;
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

    // #201. The persisted name follows the world's language, independently
    // of the player's UI language. The scoreboard also registers "Home".
    const extended = { ...fixture, dictionary: fixture.dictionary + `
const moreEn = {"place.stadium": "Stadium", "place.airport": "Airport", "place.hotel": "Hotel",
    "place.beach": "Beach", "place.downtown": "Downtown", "place.home": "Home"};
const moreEs = {"place.stadium": "Estadio", "place.airport": "Aeropuerto", "place.hotel": "Hotel",
    "place.beach": "Playa", "place.downtown": "Centro", "place.home": "Casa"};
const extra = [["Home","script.i18n.str_153"],["Stadium","script.i18n.str_752"],["Estadio","script.i18n.str_1667"],
    ["Airport","script.i18n.str_757"],["Aeropuerto","script.i18n.str_1672"],["Hotel","script.i18n.str_990"],
    ["Beach","script.i18n.str_992"],["Playa","script.i18n.str_1883"],["Downtown","script.i18n.str_993"],
    ["Centro","script.i18n.str_1884"],["Home","script.i18n.str_995"],["Casa","script.i18n.str_1407"]];` };
    const places = compile(() => true, extended, { en:{ key:'script.i18n.str_640', locales:['zh_cn'], legacy:true } });
    const stadium = { ...bank, type:'stadium', place:'stadium', name:'Estadio', id:'venue' };
    p.location.x = -120;
    for (const [place,type,name,n] of [
        ['stadium','stadium','Estadio',1667], ['stadium','stadium','Stadium',752],
        ['home','destination','Home',995], ['home','destination','Casa',1407],
        ['downtown','city','Centro',1884], ['airport','airport','Aeropuerto',1672],
        ['beach','destination','Playa',1883], ['hotel','destination','Hotel',990],
    ]) {
        blockKind = 'bta:place_' + place;
        const z = { ...stadium,place,type,name }, snapshot = JSON.stringify(z);
        const row = places.map(p,[z],[])[0], expected = { translate:'script.i18n.str_' + n };
        assert.deepEqual(namePayload(row),expected);
        const gps = places.gpsRow(p,new Map([[p.id,row[0]]]));
        assert.equal(gps.text,'§b↓ §f' + name + ' §7121m');
        assert.deepEqual(JSON.parse(JSON.stringify(gps[places.__lfmcPlaceLine][1])),expected);
        const dest = places.destination(p,z,{x:5,y:70,z:8});
        const m = { def:places.MISSIONS.escort, data:{dest}, marker:dest, limit:6000 };
        const capture = [], lines = [];
        places.show(places.objective(p,m),lines,capture);
        assert.equal(lines[0],'§6► §fEscort the VIP to ' + name + '  §b↓ §7125m  §e4:58');
        assert.deepEqual(JSON.parse(JSON.stringify(capture[0][1][1].with.rawtext)),[expected]);
        assert.deepEqual(JSON.parse(JSON.stringify(dest)),{x:5,y:70,z:8,name});
        assert.equal(JSON.stringify(z),snapshot);
    }
    blockKind = 'bta:place_stadium';
    for (const z of [{...stadium,place:'taxi'}, {...stadium,name:'Estadio norte'},
        {...stadium,type:'destination'}, {...stadium,block:undefined}, {...stadium,d:'other'}]) {
        assert.deepEqual(namePayload(places.map(p,[z],[])[0]),{text:z.name});
    }
    const missing = compile(k=>k!=='script.i18n.str_1667',extended);
    assert.deepEqual(namePayload(missing.map(p,[stadium],[])[0]),{text:'Estadio'});
    assert.equal(missing.__lfmcPlaceMatch(p,{...stadium,name:'Stadium'}),'script.i18n.str_752');
    unavailable = true;
    assert.deepEqual(namePayload(places.map(p,[stadium],[])[0]),{text:'Estadio'});
    unavailable = false;
    const unverified = compile(() => true,{...extended,dictionary:extended.dictionary.replace('"place.stadium": "Estadio"','"other": "Estadio"')});
    assert.equal(unverified.__lfmcPlaceMatch(p,stadium),null);
    blockKind = 'bta:place_bank';
    assert.equal(unverified.__lfmcPlaceMatch(p,bank),'script.i18n.str_1319');
}

module.exports = { checkBtaPlaceNames };
if (require.main === module) {
    checkBtaPlaceNames();
    console.log('BTA place names: PASS');
}
