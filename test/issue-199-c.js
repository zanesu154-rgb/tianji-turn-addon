const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function citizenChat(NS, MemFS, check) {
    const dir = 'BP/scripts/bta/', prefix = '§6[§cBTA§6]§r ', line = 'It is cold, wear a coat. I love it!';
    const manifest = (type, i, version) => JSON.stringify({ format_version:2,
        header:{ name:type, description:type, version, uuid:'afe63fc4-0ee6-408a-8bc3-156a981492c'+i }, modules:[{type}] });
    const core = `import { world } from "@minecraft/server";
export const PREFIX = "${prefix}";
class Mock { sendMessage(text) {} }
function valid(p) { return p.valid; }
export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }`;
    const dictionary = `const EN = { "role.citizen": "Citizen", "role.vet": "Vet", "talk.1": "${line}", "talk.2": "I love it!", "talk.3": "Hey! Easy!" };
const ES = { "role.citizen": "Ciudadano", "role.vet": "Veterinario", "talk.1": "Hace frío, abrígate." };
export function t(p,k) { return EN[k]; }`;
    const life = `import { world } from "@minecraft/server";
import { send } from "./core.js";
import { lineFor } from "./dialogue.js";
import { t } from "./i18n.js";
export function notify(p) { p.sendMessage("Citizen nearby."); }
world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
    const p = ev.player, e = ev.target;
    const name = (e.nameTag || t(p, "role.citizen")).replace(/§./g, "");
    const line = level(p) >= 2 ? t(p, "talk.wanted") : (Math.random() < 0.15 ? t(p, "talk." + randInt(1, LINES)) : lineFor(p, e));
    send(p, "§e" + name + ": §f" + line); emit("talkedTo", p, e);
});`;
    const traffic = `import { world } from "@minecraft/server";
import { send, pick } from "./core.js";
export function notify(p) { p.sendMessage("Car nearby."); }
function hornReact(car, ob, rec) {
    const p = rec.player;
    if (p) { const l = p.getDynamicProperty("sando:lang") === "es" ? "es" : "en"; send(p, "§7" + (ob.nameTag || "") + ": §f" + pick(hornLines[l])); }
}`;
    const convert = async (talk=life, horn=traffic, injectRuntime=true, version=[2,7,0]) => {
        const mem = new MemFS([['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2,version)],
            [dir+'core.js',core],[dir+'life.js',talk],[dir+'traffic.js',horn],[dir+'i18n.js',dictionary]]);
        await NS.runPipeline(mem,{sourceLang:'en_US',targetLangs:['en_US','zh_CN'],fillMissing:true,injectRuntime});
        return mem.files;
    };
    const files = await convert();
    const en = NS.parseLang(files.get('RP/texts/en_US.lang'));
    const key = value => [...en].find(([,v]) => v === value)?.[0];
    const vet = key('Vet'), body = key(line), horn = key('Hey! Easy!');
    assert.ok(vet && body && horn);
    const zh = new Map([...en, [vet,'兽医'], [body,'完整句子'], [horn,'慢点！']]);
    const render = m => typeof m === 'string' ? m : m.rawtext ? m.rawtext.map(render).join('') : m.text ?? zh.get(m.translate);
    const views = [], events = [];
    let listener, next = line;
    class Player {
        valid = true;
        getDynamicProperty() { return 'en'; }
        sendMessage(value) { views.push(value); }
    }
    const player = new Player(), box = vm.createContext({
        __i18n_ChatPlayer:Player, world:{afterEvents:{playerInteractWithEntity:{subscribe:f=>{ listener=f; }}}},
        Math:{random:()=>{events.push('random');return 0.8;}}, level:()=>0, lineFor:()=>{events.push('line');return next;},
        emit:name=>events.push(name), pick:pool=>{events.push('pick');return pool[0];}, hornLines:{en:['Hey! Easy!']},
    });
    function run(file, expose) {
        const src = files.get(dir+file+'.js');
        const ast = acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
        const code = ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>src.slice(n.declaration?.start??n.start,n.end)).join('\n');
        vm.runInContext('{\n'+code+'\nObject.assign(globalThis,{'+expose+'})\n}',box,{timeout:1200});
    }
    run('core','send,rt:__i18n'); run('i18n','t'); run('life',''); run('traffic','hornReact');
    function play(name, beep=false, p=player) {
        views.length = events.length = 0;
        const target = {get nameTag(){events.push('name');return name;}};
        if (beep) box.hornReact(null,target,{player:p});
        else listener({player:p,target});
        assert.deepEqual(events,beep ? ['name','pick'] : ['name','random','line','talkedTo']);
        return views[0];
    }
    check('#199 civilian chat keeps the cross and uses the dictionary role and complete sentence',
        render(play('§a✚ Vet')) === prefix+'§e✚ 兽医: §f完整句子' && vet.startsWith('script.i18n.'));
    check('#199 horn keeps the original speaker color, cross and selected line',
        render(play('§a✚ Vet',true)) === prefix+'§7§a✚ 兽医: §f慢点！');
    box.rt.regIds({'demo:badge':'item.demo:badge.name'});
    box.rt.H('demo:badge','Vet');
    check('#199 a same-named item cannot replace the veterinarian role key',
        box.rt.M('Vet').rawtext[0].translate === 'item.demo:badge.name' &&
        render(play('§a✚ Vet',true)) === prefix+'§7§a✚ 兽医: §f慢点！');
    check('#199 unknown names keep punctuation and a partial sentence match does not win',
        render(play('§e¡Ayuda!')) === prefix+'§e¡Ayuda!: §f完整句子' &&
        render(play('§bNora: §fVale',true)) === prefix+'§7§bNora: §fVale: §f慢点！');
    check('#199 empty and similar speaker names retain the author fallback or literal text',
        render(play('')) === prefix+'§eCitizen: §f完整句子' && render(play('',true)) === prefix+'§7: §f慢点！' &&
        render(play('✚ Vet Nora')) === prefix+'§e✚ Vet Nora: §f完整句子');
    const fake = {valid:true,sendMessage:Player.prototype.sendMessage};
    check('#199 other recipients, invalid players and ordinary core messages retain the old contract',
        play('§a✚ Vet',false,fake) === prefix+'§e✚ Vet: §f'+line && play('Nora',false,{...fake,valid:false}) === undefined);
    next = 'A new unregistered sentence.';
    const absent = play('§bNora');
    box.send(player,'§eNora: §f'+next);
    box.send(player,'§eNora: §f'+line);
    check('#199 unregistered dialogue and unmarked sends do not manufacture a translation',
        absent === prefix+'§eNora: §f'+next && views[1] === absent && !JSON.stringify(views[2]).includes(JSON.stringify(body)));
    const shadow = await convert(life.replace('const p = ev.player','const send = ev.send; const p = ev.player'),
        traffic.replace('const p = rec.player','const pick = rec.pick; const p = rec.player'));
    const other = await convert(life.replace('./core.js','./other.js'),traffic.replace('hornLines[l]','other[l]'));
    const off = await convert(life,traffic,false), version = await convert(life,traffic,true,[2,8,0]);
    check('#199 changed imports, shadowed identifiers, other callbacks, version and disabled injection are untouched',
        [shadow,other,off,version].every(f=>['core','life','traffic'].every(id=>!f.get(dir+id+'.js').includes('lfmc:bta:npc'))));
    check('#199 chat adaptation leaves extraction unchanged',
        ['en_US','zh_CN'].every(lang=>files.get('RP/texts/'+lang+'.lang')===shadow.get('RP/texts/'+lang+'.lang')));
};
