// 端到端测试：node test/run-tests.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { NS, MemFS, readDir } = require('./load');

let failed = 0, passed = 0, skippedPrivate = 0;
function check(name, cond, extra) {
    if (cond) { passed++; console.log('  ✓ ' + name); }
    else { failed++; console.log('  ✗ ' + name + (extra ? '\n      ' + extra : '')); }
}

// ---------------------------------------------------------------
//  RawMessage 渲染（模拟游戏显示）
// ---------------------------------------------------------------
function render(msg, lang) {
    if (msg == null) return '';
    if (typeof msg === 'string') return msg;
    if (Array.isArray(msg.rawtext)) return msg.rawtext.map(n => render(n, lang)).join('');
    if ('text' in msg) return msg.text;
    if (msg.translate) {
        let v = lang.get(msg.translate);
        if (v === undefined) return `<<缺失 ${msg.translate}>>`;
        v = v.replace(/\\n/g, '\n');
        const args = msg.with ? (Array.isArray(msg.with) ? msg.with : msg.with.rawtext.map(a => render(a, lang))) : [];
        return v.replace(/%(\d+)\$s/g, (_, i) => args[i - 1] ?? '').replace(/%%/g, '%');
    }
    if (msg.score || msg.selector) return `<${Object.keys(msg)[0]}>`;
    return JSON.stringify(msg);
}

// 公开测试用的合成存档。生成后立即删除临时目录，并复制字节，避免各测试互相改到同一份缓冲。
let syntheticWorldCache = null;
function readSyntheticWorld() {
    if (!syntheticWorldCache) {
        const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfmc-world-'));
        try {
            execFileSync(process.execPath, [path.join(__dirname, 'make-world.js'), wdir], { stdio: 'pipe' });
            syntheticWorldCache = readDir(wdir);
        } finally {
            fs.rmSync(wdir, { recursive: true, force: true });
        }
    }
    return new Map([...syntheticWorldCache].map(([k, v]) => [k, Buffer.from(v)]));
}

function renderCommand(cmd, lang) {
    const start = NS.findCommandStart(cmd);
    const head = cmd.slice(0, start);
    const m = /^(titleraw|tellraw|title)\s+(@\w+|"[^"]*"|\S+)\s+(?:(title|subtitle|actionbar)\s+)?([\s\S]*)$/.exec(cmd.slice(start));
    if (!m) return cmd;
    const [, kw, target, sub, rest] = m;
    let text = rest;
    if (kw !== 'title') { try { text = render(JSON.parse(rest), lang); } catch (e) { text = '<<JSON错误>>' + rest; } }
    return `${head}${kw === 'tellraw' ? 'tellraw' : 'title'} ${target} ${sub ? sub + ' ' : ''}${text}`;
}

// ---------------------------------------------------------------
(async () => {
    const fixture = path.join(__dirname, 'fixture');
    const mem = new MemFS(readDir(fixture));
    const before = new Map(mem.files);
    const logs = [];
    const res = await NS.runPipeline(mem, { baseName: 'fixture' }, m => logs.push(m));
    const out = (p) => mem.files.get(p).toString();
    const out_ = out;
    const changed = [...mem.files.keys()].filter(p => before.get(p) !== mem.files.get(p));

    console.log('\n[1] 输出文件合法性');
    for (const p of changed) {
        if (p.endsWith('.json')) {
            let ok = true; try { JSON.parse(out(p)); } catch (e) { ok = false; }
            check(`JSON 合法: ${p}`, ok);
        } else if (p.endsWith('.js')) {
            let ok = true, err = '';
            try { globalThis.acorn.parse(out(p), { ecmaVersion: 'latest', sourceType: 'module' }); } catch (e) { ok = false; err = e.message; }
            check(`JS 可解析: ${p}`, ok, err);
        }
    }

    const zh = NS.parseLang(out('RP/texts/zh_CN.lang'));
    const en = NS.parseLang(out('RP/texts/en_US.lang'));

    console.log('\n[2] 所有引用的键都存在于 lang');
    const refKeys = new Set();
    for (const p of changed) {
        const c = out(p);
        for (const m of c.matchAll(/"translate"\s*:\s*"([^"]+)"/g)) refKeys.add(m[1]);
        for (const m of c.matchAll(/\\"translate\\":\\"([^"\\]+)\\"/g)) refKeys.add(m[1]);
        for (const m of c.matchAll(/"(?:value|display_name|interact_text|table_name|interact_button)"\s*:\s*"([^"]+)"/g)) refKeys.add(m[1]);
        if (p.endsWith('.js')) {
            const reg = /\.reg\((\[.*?\]), (\[.*?\])\);/.exec(c);
            if (reg) { JSON.parse(reg[1]).forEach(([, k]) => refKeys.add(k)); JSON.parse(reg[2]).forEach(([k]) => refKeys.add(k)); }
        }
    }
    const vanilla = /^(item\.apple\.name|action\.interact\.shear|my\.existing\.key)$/;
    const missing = [...refKeys].filter(k => !vanilla.test(k) && !zh.has(k));
    check(`引用键 ${refKeys.size} 个，zh_CN 全部覆盖`, missing.length === 0, missing.join(', '));
    const missingEn = [...refKeys].filter(k => !vanilla.test(k) && !en.has(k));
    check('en_US 全部覆盖（回退语言）', missingEn.length === 0, missingEn.join(', '));

    console.log('\n[3] 不该改的没有被改');
    const ui = JSON.parse(out('RP/ui/hud_screen.json'));
    check('UI 绑定 #hud_title_text_string 未动', ui.bind_label.text === '#hud_title_text_string');
    check('UI 已有键 gui.ok 未动', ui.key_label.text === 'gui.ok');
    check('UI 表达式中用到的 $flag_text 未动', ui.flag_panel.$flag_text === '天机表单');
    check('UI 格式码标记 $flag 未动', ui.flag_panel.$flag === '§t§j');
    check('UI $pressed_button_name 未动', ui['btn@common.button'].$pressed_button_name === 'button.menu_play');
    check('UI 文本用纯键（不是 rawtext 对象）', typeof ui.my_label.text === 'string' && zh.get(ui.my_label.text) === '欢迎来到天机');
    check('UI 两字中文“确定”也被提取', zh.get(ui.short_label.text) === '确定');
    check('UI 作为 text 使用的 $my_text 被提取', zh.get(ui['custom@hud.templ'].$my_text) === '自定义文本');
    const fn = out('BP/functions/start.mcfunction');
    check('mcfunction 注释行未动', fn.includes('# 注释 title @a title 不要动\r\n'));
    check('mcfunction tag … title 未动', fn.includes('tag @s add title\r\n'));
    check('mcfunction title times 未动', fn.includes('title @a times 10 20 10\r\n'));
    {
        // 老式 Mac 换行（只有 \r）的 mcfunction：不报错，按行转换并保留 \r
        const om = out('BP/functions/old_mac.mcfunction');
        check('只用 \\r 换行的 mcfunction 也能处理', om && !om.includes('\n') && om.split('\r').length === 4 && /^tellraw /m.test(om.split('\r')[1]) && /^titleraw @a title /.test(om.split('\r')[2]), om);
    }
    check('mcfunction 缩进与 CRLF 保留', fn.includes('\r\n  execute as @a[tag=vip,scores={x=1..}] at @s run titleraw @s subtitle '));
    {
        const j = [...fn.matchAll(/^tellraw @a (\{.*\})\r$/gm)].map(x => JSON.parse(x[1])).find(x => x.rawtext[0].text === '[');
        check('say → tellraw（默认）：保留 [发送者] 前缀，正文为翻译键', !fn.includes('say 游戏开始了') && j && j.rawtext[1].selector === '@s' && zh.get(j.rawtext[3].translate) === '游戏开始了');
        const ck = new NS.ExtractContext({}); ck.sayMode = 'keep';
        check('say 不转换模式：原样保留并记入报告', NS.translateCommand('say 游戏开始了', ck, 'k', 'f').changed === false && ck.untranslatable.some(u => u.text === '游戏开始了'));
        const ct = new NS.ExtractContext({}); ct.sayMode = 'titleraw';
        const t1 = NS.translateCommand('say 欢迎 @p 来到村庄', ct, 'k', 'f').cmd;
        check('say → titleraw：选择器变成 %1$s 参数', /^titleraw @a title /.test(t1) && [...ct.entries.values()][0].value === '欢迎 %1$s 来到村庄');
        {
            // 只有标点的句子（"???"、"..."）：显示位置照样翻译，各语言写法不同；分隔线之类不算
            const cp = new NS.ExtractContext({}); cp.sayMode = 'tellraw';
            const p1 = NS.translateCommand('tellraw @a {"rawtext":[{"text":"§f[Player] "},{"text":"§c???"}]}', cp, 'k', 'f').cmd;
            const p2 = NS.translateCommand('say ...', cp, 'k2', 'f').cmd;
            const p3 = NS.translateCommand('tellraw @a {"rawtext":[{"text":"======"}]}', cp, 'k3', 'f');
            const vals = [...cp.entries.values()].map(e => e.value);
            check('只有标点的句子（???、...）也提取，分隔线不提取', vals.includes('???') && vals.includes('...') && /"translate"/.test(p1) && /"translate"/.test(p2) && !p3.changed, vals);
        }
        {
            // 作者用下划线连词（"§eSpawnpoint_Save"）：命令显示位置照样提取；tag / 计分板名不动
            const cu = new NS.ExtractContext({});
            const u1 = NS.translateCommand('title @a actionbar §eSpawnpoint_Save', cu, 'k', 'f');
            const u2 = NS.translateCommand('tag @a add Spawnpoint_Save', cu, 'k2', 'f');
            check('下划线连起来的词在 title 里也提取', u1.changed && [...cu.entries.values()].some(e => e.value === 'Spawnpoint_Save') && !u2.changed && !NS.isUnderscoreWords('abc_123') && !NS.isUnderscoreWords('minecraft:stone'), u1.cmd);
        }
        {
            // title 文字里的 @s 会被换成实体名：转换后作为 selector 参数，不写死进 lang；邮箱不算选择器
            const cs = new NS.ExtractContext({});
            const t1 = NS.translateCommand('execute as @a run title @s actionbar §3The Deku Tree wants to talk to you! @s, get up!', cs, 'k', 'f').cmd;
            const t2 = NS.translateCommand('title @a title Mail me at me@pack.com please', cs, 'k2', 'f').cmd;
            const vals = [...cs.entries.values()].map(e => e.value);
            check('title 文字里的选择器转成 selector 参数', /"with":\{"rawtext":\[\{"selector":"@s"\}\]\}/.test(t1) && vals.includes('§3The Deku Tree wants to talk to you! %1$s, get up!') && !/selector/.test(t2) && vals.includes('Mail me at me@pack.com please'), [t1, vals]);
        }
        const ca = new NS.ExtractContext({}); ca.sayMode = 'actionbar';
        check('tell @p → titleraw @p actionbar', /^titleraw @p actionbar /.test(NS.translateCommand('tell @p 小心背后', ca, 'k', 'f').cmd));
        check('say 100% / say @a 不转换', !NS.translateCommand('say 100%', ct, 'k', 'f').changed && !NS.translateCommand('say @a', ct, 'k', 'f').changed);
    }
    check('计分板显示名记入报告', res.ctx.untranslatable.some(u => u.text === '击杀数'));
    check('战利品表 set_name 未改（游戏不翻译自定义名称）', !changed.includes('BP/loot_tables/chest.json') && res.ctx.untranslatable.some(u => u.text === '传说宝箱'));
    const ent = JSON.parse(out('BP/entities/merchant.json'))['minecraft:entity'];
    check('实体 nameable.name_filter 未动', ent.components['minecraft:nameable'].name_actions[0].name_filter === 'Toast');
    check('实体 boss 血条名 → 翻译键（游戏内实测有效）', zh.get(ent.components['minecraft:boss'].name) === '神秘商人BOSS' && !res.ctx.untranslatable.some(u => u.text === '神秘商人BOSS'));
    check('已有键 action.interact.shear 未动', ent.components['minecraft:interact'].interactions[1].interact_text === 'action.interact.shear');
    const ac = JSON.parse(out('BP/animation_controllers/ac.json'));
    const onEntry = ac.animation_controllers['controller.animation.tianji.fight'].states.fight.on_entry;
    check('动画控制器事件/Molang 未动', onEntry[1] === '@s tianji:event' && onEntry[2] === 'v.x = 1;');
    check('textField 的 defaultValue 未登记', ![...zh.values()].includes('Steve'));
    check('图片路径未登记', ![...zh.values()].some(v => v.includes('textures/')));

    const st = JSON.parse(out('RP/ui/starter.json'));
    check('localize:false 的标签：直接文本被翻译并改为 localize:true', zh.get(st.title_label.text) === '就决定是你了！' && st.title_label.localize === true);
    check('localize:false 的标签：通过 $变量 传入的文本 → 显示它的标签改为 true', zh.get(st.frame.controls[0]['bulbasaur@starter.state'].$name) === '妙蛙种子' && st.state.controls[0].name_label.localize === true);
    check('localize:false 继承自 @模板 → 在子控件上覆盖为 true', st.state.controls[1]['desc@starter.desc_tpl'].localize === true);
    check('单个字母 "X" 不提取', st.x_btn.text === 'X');

    {
        const cp = new NS.ExtractContext({});
        const blk = { format_version: '1.21.0', 'minecraft:block': { description: { identifier: 'nico:spawner' }, components: { 'minecraft:display_name': '%tile.nico.spawner.name' } } };
        const chg = NS.processBlock(blk, 'BP/blocks/s.json', cp, { defs: { blocks: [], items: [], entities: [] } });
        check('"%键名" 视为已有键：不改、不新建键，引用记为去掉 % 的键', !chg && blk['minecraft:block'].components['minecraft:display_name'] === '%tile.nico.spawner.name' && cp.entries.size === 0 && cp.referenced.has('tile.nico.spawner.name'));
        check('"%1$s 来了" / "100%" 不当作键', !cp.isKey('%1$s 来了') && !cp.isKey('100%'));
    }
    {
        // 多行模板带代码缩进，显示前先 trim 每行（DLCraft 的 Simple Waystone 帮助文本）
        const src = 'export function help(player){\n        const message = `§a<Waystone Commands>\n                o /scriptevent sw:delete - Deletes all waystones.\n                `;\n        player.sendMessage(message.split("\\n").map(l => l.trim()).join("\\n"));\n}';
        for (const split of [false, true]) {
            const cw = new NS.ExtractContext({ splitNewlines: split });
            const r = NS.processScript(src, 'scripts/w.js', cw, { injectRuntime: true });
            const sent = [];
            require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nhelp(player);', { globalThis: {}, player: { sendMessage: (m) => sent.push(m) } });
            const vals = [...cw.entries.values()].map(e => e.value);
            check(`带缩进的多行文本：lang 去掉代码缩进，trim 后仍能翻译（${split ? '拆键' : '一个键'}）`,
                vals.every(v => !/\n /.test(v) && !/^ /.test(v)) && sent[0].rawtext.filter(x => x.translate).length === (split ? 2 : 1) && !sent[0].rawtext.some(x => x.text && /Deletes/.test(x.text)));
        }
    }
    {
        check('占位符混用：%3$s + %s %s → %3$s + %1$s %2$s', NS.fixMixedPlaceholders('使用 %3$s 需要 §9%s %s §f的知识') === '使用 %3$s 需要 §9%1$s %2$s §f的知识'
            && NS.fixMixedPlaceholders('%s 和 %s') === null && NS.fixMixedPlaceholders('%1$s 100%% %s') === '%1$s 100%% %2$s');
        const fm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        fm.files.set('RP/texts/zh_CN.lang', Buffer.from('## 注释 %s %1$s\nmix.test=使用 %2$s 需要 %s 的知识\nok.test=%s 和 %s\n'));
        await NS.runPipeline(fm, { baseName: 'fixture' }, () => {});
        const zl = NS.parseLang(fm.files.get('RP/texts/zh_CN.lang').toString());
        check('  └ 转换时自动修正已有译文中的混用占位符', zl.get('mix.test') === '使用 %2$s 需要 %1$s 的知识' && zl.get('ok.test') === '%s 和 %s' && fm.files.get('RP/texts/zh_CN.lang').toString().startsWith('## 注释 %s %1$s'));
        {
            // 补全到其他语言时带上源语言的注释：所在分节、行尾说明
            const cm = new MemFS(new Map([
                ['RP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"rp","uuid":"11111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"resources","uuid":"11111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['RP/texts/languages.json', Buffer.from('["en_US","zh_CN"]')],
                ['RP/texts/en_US.lang', Buffer.from('## Items\nitem.t:sword.name=Ruby Sword\t# shown in inventory\n\n## Blocks\ntile.t:ore.name=Ruby Ore\n')],
                ['RP/texts/zh_CN.lang', Buffer.from('## 物品\n')],
            ]));
            await NS.runPipeline(cm, { baseName: 'x' }, () => {});
            const z = cm.files.get('RP/texts/zh_CN.lang').toString();
            const fill = z.slice(z.indexOf('从其他语言补全'));
            check('补全的键带上源语言的分节注释和行尾说明', /\n## Items\nitem\.t:sword\.name=Ruby Sword\t# shown in inventory\n## Blocks\ntile\.t:ore\.name=Ruby Ore/.test(fill) && NS.parseLang(z).get('item.t:sword.name') === 'Ruby Sword', fill);
        }
        {
            // manifest 写的是文字、lang 里另有 pack.name：以 manifest 为准，删掉原来的 pack.name（其他语言列为待翻译）
            const pm = new MemFS(new Map([
                ['BP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"Ruby BP","description":"Adds ruby","uuid":"21111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"data","uuid":"21111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['BP/texts/languages.json', Buffer.from('["en_US","zh_CN"]')],
                ['BP/texts/en_US.lang', Buffer.from('pack.name=Old Name\nitem.t:a.name=A\n')],
                ['BP/texts/zh_CN.lang', Buffer.from('pack.name=旧名字\nitem.t:a.name=甲\n')],
            ]));
            await NS.runPipeline(pm, { baseName: 'x' }, () => {});
            const pe = pm.files.get('BP/texts/en_US.lang').toString(), pz = pm.files.get('BP/texts/zh_CN.lang').toString();
            check('manifest 写死的包名优先，lang 里原来的 pack.name 删掉', NS.parseLang(pe).get('pack.name') === 'Ruby BP' && (pe.match(/^pack\.name=/mg) || []).length === 1 && (pz.match(/^pack\.name=/mg) || []).length === 1 && NS.parseLang(pz).get('pack.name') === 'Ruby BP' && /pack\.name/.test(JSON.parse(pm.files.get('BP/manifest.json').toString()).header.name), pz);
        }
        {
            // manifest 末尾多写了一个 }：游戏照样能读，之前整个行为包被跳过
            const tm = new MemFS(new Map([
                ['BP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"61111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"data","uuid":"61111111-1111-1111-1111-111111111112","version":[1,0,0]}]\n}\n}\n')],
                ['BP/items/book.json', Buffer.from('{"format_version":"1.21.50","minecraft:item":{"description":{"identifier":"t:book"},"components":{"minecraft:display_name":{"value":"Old book"}}}}')],
            ]));
            await NS.runPipeline(tm, { baseName: 'x' }, () => {});
            const bk = JSON.parse(tm.files.get('BP/items/book.json').toString());
            check('manifest 末尾多了 } 也能识别成包', bk['minecraft:item'].components['minecraft:display_name'].value === 'item.t:book.name' && NS.parseJsonLenient('{"a":"}{"}\n}').a === '}{' && NS.parseJsonLenient('{"a":1') === undefined, bk);
        }
        {
            // 写回 JSON 时保留 1.0 这类小数写法：实体 float 属性写成整数时游戏判定定义无效
            const fm = new MemFS(new Map([
                ['BP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"96111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"data","uuid":"96111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['BP/entities/d.json', Buffer.from('{"format_version":"1.21.70","minecraft:entity":{"description":{"identifier":"t:d","properties":{"t:scale":{"type":"float","range":[0.0,4.0],"default":1.0,"client_sync":true},"t:n":{"type":"int","range":[0,3],"default":0}}},"components":{"minecraft:interact":{"interactions":[{"interact_text":"Interact now"}]},"minecraft:health":{"value":1}}}}')],
            ]));
            await NS.runPipeline(fm, { baseName: 'x' }, () => {});
            const ft = fm.files.get('BP/entities/d.json').toString();
            check('写回 JSON 时保留 1.0 这类小数写法', /"range": \[\s*0\.0,\s*4\.0\s*\]/.test(ft) && /"default": 1\.0/.test(ft) && /"range": \[\s*0,\s*3\s*\]/.test(ft) && /"value": 1\s/.test(ft) && /action\.interact/.test(ft), ft);
        }
        {
            // 标题当数据发给自定义界面（界面按 'Hp:' 前缀判断、按字符位置截取）：原样保留；普通标题照常翻译
            const hm = new MemFS(new Map([
                ['RP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"91111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"resources","uuid":"91111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['RP/ui/hud_screen.json', Buffer.from('{"namespace":"hud","t":{"bindings":[{"binding_name":"#hud_title_text_string"},{"binding_type":"view","source_property_name":"((#hud_title_text_string - \'Hp:\') = #hud_title_text_string)","target_property_name":"#visible"},{"binding_type":"view","source_property_name":"(#hud_title_text_string - (\'%.13s\' * #hud_title_text_string))","target_property_name":"#text"}]}}')],
                ['BP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"92111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"script","language":"javascript","entry":"scripts/main.js","uuid":"92111111-1111-1111-1111-111111111112","version":[1,0,0]}],"dependencies":[{"module_name":"@minecraft/server","version":"1.19.0"}]}')],
                ['BP/scripts/main.js', Buffer.from('import { world } from "@minecraft/server";\nexport function hud(p) {\n p.onScreenDisplay.setTitle(`Hp:${p.hp}HpImage:${p.img}Armor:${p.armor}`);\n p.onScreenDisplay.setTitle(`Welcome back ${p.name}`);\n}\n')],
            ]));
            await NS.runPipeline(hm, { baseName: 'x' }, () => {});
            const hs = hm.files.get('BP/scripts/main.js').toString();
            check('发给自定义界面的标题数据原样保留', hs.includes('p.onScreenDisplay.setTitle(`Hp:${p.hp}HpImage:${p.img}Armor:${p.armor}`)') && /setTitle\(\{"rawtext":\[\{"translate"/.test(hs), hs.slice(hs.indexOf('export')));
        }
        {
            // 界面用 $变量 比较容器标题（chest_screen："($temp_container_title = 'dorios trinkets')"）：脚本里的名字保持原文
            const dm = new MemFS(new Map([
                ['RP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"93111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"resources","uuid":"93111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['RP/ui/chest_screen.json', Buffer.from('{"namespace":"chest","small_chest_screen":{"$screen_content":"chest.small_chest_panel","variables":[{"requires":"($temp_container_title = \'dorios trinkets\')","$screen_content":"trinkets.panel"}]}}')],
                ['BP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"94111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"script","language":"javascript","entry":"scripts/main.js","uuid":"94111111-1111-1111-1111-111111111112","version":[1,0,0]}],"dependencies":[{"module_name":"@minecraft/server","version":"1.19.0"}]}')],
                ['BP/scripts/main.js', Buffer.from('import { world } from "@minecraft/server";\nexport function inv(e) { e.nameTag = "dorios trinkets"; }\n')],
            ]));
            await NS.runPipeline(dm, { baseName: 'x', bakeZh: true, bakeLang: new Map([['script.main.str', '多里奥的饰品']]) }, () => {});
            const ds = dm.files.get('BP/scripts/main.js').toString();
            check('界面用 $变量 比较的容器标题保持原文', ds.includes('e.nameTag = "dorios trinkets"'), ds.slice(ds.indexOf('export')));
        }
        {
            // "$slot_txt" 放进 property_bag 再显示成悬停提示：不支持翻译键，列进需人工翻译（不改原文）
            const bm = new MemFS(new Map([
                ['RP/manifest.json', Buffer.from('{"format_version":2,"header":{"name":"pack.name","description":"pack.description","uuid":"95111111-1111-1111-1111-111111111111","version":[1,0,0]},"modules":[{"type":"resources","uuid":"95111111-1111-1111-1111-111111111112","version":[1,0,0]}]}')],
                ['RP/ui/trinkets_menu.json', Buffer.from('{"namespace":"trinkets","grid":{"type":"grid","controls":[{"s1@trinkets.item":{"$slot_txt":"§eFace Slot"}}]},"item":{"type":"panel","controls":[{"hover_text":{"type":"custom","renderer":"hover_text_renderer","property_bag":{"#text1":"$slot_txt"}}}]}}')],
            ]));
            const br = await NS.runPipeline(bm, { baseName: 'x' }, () => {});
            const bj = bm.files.get('RP/ui/trinkets_menu.json').toString();
            check('property_bag 里显示的界面变量列进需人工翻译', bj.includes('"$slot_txt":"§eFace Slot"') && br.ctx.untranslatable.some(u => u.text === '§eFace Slot'), br.ctx.untranslatable.map(u => u.text));
        }
    }
    {
        // DLCraft：cancelEvent(..., sourceName = 'item') 把参数拼进提示文字，调用处传 'block'
        const pm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        pm.files.set('BP/scripts/req_utils.js', Buffer.from("import { system } from '@minecraft/server';\nexport const cancelEvent = (source, player, e, sourceName = 'item') => {\n  system.run(() => player.onScreenDisplay.setActionBar(`§4Required §9Knowledge of ${source.skill} ${source.level} §fto use the ${sourceName}`));\n};\n"));
        pm.files.set('BP/scripts/req_events.js', Buffer.from("import { cancelEvent } from './req_utils.js';\nexport function f(block, player, e) { cancelEvent(block, player, e, 'block'); cancelEvent(block, player, e, 'minecraft:stone'); }\n"));
        const pr = await NS.runPipeline(pm, { baseName: 'fixture', splitNewlines: false }, () => {});
        const vals = [...pr.ctx.entries.values()].filter(e => /req_utils/.test(e.file)).map(e => e.value);
        const js = pm.files.get('BP/scripts/req_utils.js').toString();
        check('函数参数拼进提示文字：默认值 item 和调用处传入的 block 也登记翻译', vals.includes('item') && vals.includes('block') && !vals.includes('minecraft:stone') && /\["item","script\.req_utils\.word/.test(js));
    }
    {
        // 创造物品栏隐藏的物品 / 方块、不显示的刷怪蛋：默认不提取、不补全；勾选后照常
        const mk = () => {
            const m = new MemFS(readDir(path.join(__dirname, 'fixture')));
            m.files.set('BP/items/adv.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:item': { description: { identifier: 'mm:alyadvancement_big_shot', menu_category: { category: 'none', is_hidden_in_commands: true } }, components: { 'minecraft:icon': 'stick', 'minecraft:display_name': { value: 'item.mm:alyadvancement_big_shot.name' } } } })));
            m.files.set('BP/items/tech.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:item': { description: { identifier: 'mm:tech_marker', menu_category: { category: 'none' } }, components: { 'minecraft:display_name': { value: 'Technical Marker' } } } })));
            m.files.set('BP/items/hulk.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:item': { description: { identifier: 'mm:hulk_calm', menu_category: { category: 'none', is_hidden_in_commands: true } }, components: { 'minecraft:display_name': { value: '§a§lHulk · §r§fCalm Down' } } } })));
            m.files.set('BP/items/sword.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:item': { description: { identifier: 'mm:real_sword', menu_category: { category: 'equipment' } }, components: { 'minecraft:display_name': { value: 'Real Sword' } } } })));
            m.files.set('BP/blocks/hb.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:block': { description: { identifier: 'mm:hidden_block', menu_category: { category: 'none' } }, components: { 'minecraft:display_name': 'Hidden Block' } } })));
            m.files.set('BP/entities/dummy.json', Buffer.from(JSON.stringify({ format_version: '1.21.50', 'minecraft:entity': { description: { identifier: 'mm:dummy', is_spawnable: false }, components: {} } })));
            m.files.set('RP/entity/dummy.json', Buffer.from(JSON.stringify({ format_version: '1.10.0', 'minecraft:client_entity': { description: { identifier: 'mm:dummy', spawn_egg: { base_color: '#ff0000', overlay_color: '#00ff00' } } } })));
            const en = m.files.get('RP/texts/en_US.lang');
            m.files.set('RP/texts/en_US.lang', Buffer.from((en ? en.toString() : '') + '\nitem.mm:alyadvancement_big_shot.name=Big Shot\nitem.spawn_egg.entity.mm:dummy.name=Spawn Dummy\n'));
            return m;
        };
        const m1 = mk();
        const r1 = await NS.runPipeline(m1, { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN'] }, () => {});
        const v1 = [...r1.ctx.entries.values()].map(e => e.value);
        const zh1 = m1.files.get('RP/texts/zh_CN.lang').toString();
        check('隐藏物品：默认不提取创造栏隐藏的物品 / 方块名，不补全它们和不显示刷怪蛋的已有键',
            v1.includes('Real Sword') && v1.includes('§a§lHulk · §r§fCalm Down') && !v1.includes('Technical Marker') && !v1.includes('Hidden Block') && !/alyadvancement_big_shot|spawn_egg\.entity\.mm:dummy/.test(zh1)
            && /"Technical Marker"/.test(m1.files.get('BP/items/tech.json').toString())
            && !/"§a§lHulk/.test(m1.files.get('BP/items/hulk.json').toString()), JSON.stringify(v1));
        const m2 = mk();
        const r2 = await NS.runPipeline(m2, { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN'], includeHiddenItems: true }, () => {});
        const v2 = [...r2.ctx.entries.values()].map(e => e.value);
        const zh2 = m2.files.get('RP/texts/zh_CN.lang').toString();
        check('  └ 勾选后照常提取和补全', v2.includes('Technical Marker') && v2.includes('Hidden Block') && /item\.mm:alyadvancement_big_shot\.name=Big Shot/.test(zh2) && /spawn_egg\.entity\.mm:dummy/.test(zh2));
    }
    {
        // 句式按 ASCII 化写法匹配（· 被换成 -），前面带序号的标题
        const cz = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nexport const P = (a, n) => `${a} · Practice ${n}`;\nexport function g(p, n) { p.sendMessage(n); }\nexport function f(p) { p.sendMessage("Unstable Sneeze"); }\n';
        const r = NS.processScript(src, 'scripts/z.js', cz, { injectRuntime: true });
        const out = [];
        require('vm').runInNewContext(r.content.replace(/^import .*$/mg, '').replace(/export /g, '') + '\ng(p, "01  Unstable Sneeze - Practice 1"); g(p, "Rage - not a pattern here");', { p: { sendMessage: (m) => out.push(JSON.stringify(m)) } });
        check('ASCII 化的句式和带序号的标题也能找到', /^\{"rawtext":\[\{"text":"01  "\},\{"translate":"script\.z\.fmt"/.test(out[0]) && out[1] === '"Rage - not a pattern here"', out);
    }
    {
        // 整页正文：单行句式的占位符不跨行（不吞别的行）；ASCII 化的文字（— · → 被替换）也能找到；升级说明冒号前半段单独登记
        const cq = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nconst U = ["Release radius: 2 → 3 blocks"];\nexport function f(p, a, b) {\n p.sendMessage("Rage — burns hotter · fast");\n p.sendMessage(U[0]);\n}\nexport const S = (a, b) => `${a} / ${b} challenges done`;\nexport const A = (a) => `Applies to: ${a}.`;\nexport function g(p, n) { p.sendMessage(n); }\nconst cut = (l) => l.slice(0, l.indexOf(":"));\n';
        const r = NS.processScript(src, 'scripts/q.js', cq, { injectRuntime: true, colonPrefix: true });
        const out = [];
        require('vm').runInNewContext(r.content.replace(/^import .*$/mg, '').replace(/export /g, '') + '\ng(p, S(1, 4) + "\\nSome other line"); g(p, "Rage - burns hotter - fast"); g(p, A(cut(U[0])));', { p: { sendMessage: (m) => out.push(JSON.stringify(m)) } });
        const vals = [...cq.entries.values()].map(e => e.value);
        check('整页正文：占位符不跨行、ASCII 化文字、升级说明前半段', /"text":"Some other line"/.test(out[0]) && !/Some other line"\}\]\}\}/.test(out[0]) && /"translate":"script\.q\./.test(out[1]) && vals.includes('Release radius') && /"with":\{"rawtext":\[\{"rawtext":\[\{"translate"/.test(out[2]), out);
    }
    {
        // 运行时：几段拼成一页（标题 + 多段说明 + 结尾）、全大写标题、"标签: 数值"、"->" 代替 "→"
        const cm = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nconst D = { name: "Explosive Sneezes", details: "Pressure builds slowly.\\n\\nRelease spends it all.", up: "Release radius: 2 → 3 blocks" };\nconst L = ["Hit radius"];\nexport function f(p, n) {\n p.sendMessage(D.details);\n p.sendMessage(D.name);\n p.sendMessage(D.up);\n p.sendMessage(L[0]);\n p.sendMessage("Hello there friend");\n}\nexport function g(p, n) { p.sendMessage(n); }\n';
        const r = NS.processScript(src, 'scripts/m.js', cm, { injectRuntime: true });
        const out = [];
        const code = r.content.replace(/^import .*$/mg, '').replace(/export /g, '') + '\ng(p, "§lBig Title§r\\n\\nPressure builds slowly.\\n\\nRelease spends it all.\\n\\nHello there friend"); g(p, "EXPLOSIVE SNEEZES"); g(p, "Hit radius: 1.25 blocks"); g(p, "Release radius: 2 -> 3 blocks");';
        require('vm').runInNewContext(code, { p: { sendMessage: (m) => out.push(JSON.stringify(m)) } });
        check('运行时：拼成一页的多段说明、全大写、标签: 数值、-> 箭头都能找到', /script\.m\.[a-z_0-9]+"\}.*script\.m\./.test(out[0]) && !/Pressure builds/.test(out[0]) && /"translate":"script\.m\./.test(out[1]) && /"translate":"script\.m\.[^"]*"\},\{"text":": "\}/.test(out[2]) && /"translate":"script\.m\./.test(out[3]), out);
    }
    {
        // 作者自己拼的 RawMessage：with 里的文字参数按登记表换成译文；显示的槽位 ID 登记成可翻译的词
        const cr = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nconst MODES = [{ id: "wall", label: "Wall" }];\nconst slots = [{ slot: "head", index: 0 }, { slot: "ring", index: 1 }, { slot: "charm", index: 2 }];\nfunction t(k, ...a) { return { translate: k, with: a.map(String) }; }\nexport function f(p, slot) {\n p.onScreenDisplay.setActionBar(t("eb.bar.mode", MODES[0].label));\n p.onScreenDisplay.setActionBar(`§fSlot: ${slot}`);\n p.addTag(`x_${slot}`);\n}\n';
        const r = NS.processScript(src, 'scripts/r.js', cr, { injectRuntime: true });
        const out = [], tags = [];
        require('vm').runInNewContext(r.content.replace(/^import .*$/mg, '').replace(/export /g, '') + '\nf(p, "ring");', { p: { onScreenDisplay: { setActionBar: (m) => out.push(m) }, addTag: (x) => tags.push(x) } });
        const vals = [...cr.entries.values()].map(e => e.value);
        check('RawMessage 参数和显示的槽位 ID 也能翻译', /"with":\{"rawtext":\[\{"rawtext":\[\{"translate":"script\.r\./.test(JSON.stringify(out[0])) && /"translate":"script\.r\.slot/.test(JSON.stringify(out[1])) && vals.includes('ring') && tags[0] === 'x_ring', JSON.stringify(out));
    }
    {
        // "%stats.total" 这类键引用：游戏按键翻译，不能写进 lang（% 会被转义成 %%）
        const ck = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nexport function f(p, n) {\n p.sendMessage(`§a%potion.emptyPotion.name §7x${n}`);\n p.sendMessage(`§7%item.runecraft: §e${n} §7(%stats.total)`);\n p.sendMessage(`§7Total items: %item.runecraft ${n}`);\n p.sendMessage(`Hello ${n}`);\n}\n';
        const out = NS.processScript(src, 'scripts/k.js', ck, { injectRuntime: true }).content;
        const vals = [...ck.entries.values()].map(e => e.value);
        check('含 %键 引用的消息不提取、保持原样', out.includes('p.sendMessage(`§a%potion.emptyPotion.name §7x${n}`)') && out.includes('p.sendMessage(`§7%item.runecraft: §e${n} §7(%stats.total)`)') && !vals.some(v => /%%/.test(v)) && vals.some(v => /^Hello/.test(v)) && ck.untranslatable.some(u => /Total items/.test(u.text)), vals);
    }
    {
        // PalCraft 小地图：每 tick 把字形画传给 setActionBar，运行时模糊匹配不能回溯卡死（Watchdog hang）
        const cx = new NS.ExtractContext({});
        const out = NS.processScript('import { world } from "@minecraft/server";\nexport function f(p, a) { p.onScreenDisplay.setActionBar(a); }\n', 'scripts/x.js', cx, { injectRuntime: true }).content;
        const rt = new Function(out.slice(0, out.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const pats = [];
        for (let i = 0; i < 300; i++) pats.push(['k.p' + i, ['Player ', ' dealt ', ' damage number ' + i + ' to ', ''], null]);
        pats.push(['k.adj', ['', '', '', ' took damage'], null], ['k.sp', ['', ' ', ' ', ''], null]);
        rt.reg([['Hello there friend', 'k.hello']], pats, []);
        const t0 = Date.now();
        for (let f = 0; f < 20; f++) {
            const rows = [];
            for (let r = 0; r < 12; r++) { let l = ''; for (let c = 0; c < 60; c++) l += (c % 5 ? '' : '§' + 'abcdef'[c % 6]) + String.fromCharCode(0xe000 + ((f * 7 + r * 13 + c) % 200)); rows.push(l); }
            rt.M(rows.join('\n'));
        }
        rt.M('§a' + 'x'.repeat(3000) + ' took damage');
        const dt = Date.now() - t0;
        const hit = JSON.stringify(rt.M('Player Steve dealt 5 damage number 7 to Zombie'));
        check('运行时：字形画 / 超长字符串不做模糊匹配，不会卡死；句式照常匹配', dt < 300 && /"k\.p7"/.test(hit) && /k\.hello/.test(JSON.stringify(rt.M('§aHello there friend§r'))), dt + 'ms');
    }
    {
        // 短按钮缺少句式末尾时，重复分隔词不能让分段匹配回溯。
        const cx = new NS.ExtractContext({});
        const out = NS.processScript('export function f(p, a) { p.sendMessage(a); }', 'scripts/cover.js', cx, { injectRuntime: true }).content;
        const prelude = out.slice(0, out.indexOf('// ---- end i18n runtime ----'));
        const inputs = {
            exact: [['Challenge title', 'k.title']],
            pats: [
                ['k.missing', ['Rank ', ...Array(6).fill('x '), 'FINISH'], null],
                ['k.points', ['Points ', ''], null],
            ],
            missing: 'Rank ' + 'x '.repeat(100) + 'Unknown',
            combined: '§bPoints 7 §8• §fChallenge title',
        };
        let result, error;
        try {
            result = require('vm').runInNewContext(prelude + '\n__i18n.reg(exact, pats); [__i18n.M(missing), __i18n.M(combined)];',
                inputs, { timeout: 1000 });
        } catch (e) { error = e.message; }
        check('运行时：短句缺少后缀时不回溯，带颜色和数字的拼接文字仍按段翻译',
            result && result[0] === inputs.missing && /k\.points.*k\.title/.test(JSON.stringify(result[1])),
            error || JSON.stringify(result));
    }
    {
        // 已转换的附加包再转换：脚本不重复处理，但运行时换成当前版本
        const conv = NS.processScript('import { world } from "@minecraft/server";\nconst NAMES = { a: "Punch Flurry" };\nexport function f(p, k) { p.sendMessage(NAMES[k]); }\n', 'scripts/old.js', new NS.ExtractContext({}), { injectRuntime: true, runtimeKey: '__ADDON_I18N_old' }).content;
        const old = conv.replace(', FUZZY_MAX = 600', '');   // 模拟旧版运行时
        if (old === conv) throw new Error('测试数据没有构造出旧运行时');
        const pm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        pm.files.set('BP/scripts/old.js', Buffer.from(old));
        const pr = await NS.runPipeline(pm, { baseName: 'fixture' }, () => {});
        const now = pm.files.get('BP/scripts/old.js').toString();
        check('已转换脚本：运行时更新到当前版本，登记和代码不变', now.includes('FUZZY_MAX') && now.split('// ---- end i18n runtime ----')[1] === old.split('// ---- end i18n runtime ----')[1]
            && (now.match(/__i18n\.reg\(/g) || []).length === 1 && pr.ctx.warnings.some(w => /运行时已更新/.test(w)));
    }
    {
        // PalCraft：HUD 字段拼成固定长度纯 ASCII 字符串，界面按位置截取 → 流进去的文字无法本地化
        const pm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        pm.files.set('BP/scripts/hud/protocol.js', Buffer.from("export const FIELDS = [['name', 20], ['status', 18], ['hint', 28], ['baseTitle', 16], ['baseNeeds', 32]];\nexport function encode(values) { return FIELDS.map(([k, w]) => String(values[k] ?? '').replace(/[^\\x20-\\x7e]|[~|:]/g, '?').padEnd(w, '~')).join(''); }\n"));
        pm.files.set('BP/scripts/hud/party.js', Buffer.from("import { translateText } from '../i18n.js';\nfunction nameOf(player, pal) { if (!pal) return translateText(player, 'Sin companero'); return pal.name; }\nexport function partyFields(player, pal) { return { name: nameOf(player, pal), status: translateText(player, 'EQUIPO 0/5'), hint: translateText(player, pal ? 'Listo para luchar' : 'BUSCA UN PAL SALVAJE') }; }\nexport function warn(player) { player.sendMessage('Your team is full right now'); }\n"));
        pm.files.set('BP/scripts/hud/presentation.js', Buffer.from("import { translateText } from '../i18n.js';\nconst plain = (t, n) => String(t ?? '').replace(/[^\\x20-\\x7e]/g, ' ').slice(0, n);\nexport function baseFields(player) { return { baseAction: plain(translateText(player, 'Parcela lista'), 36) }; }\n"));
        pm.files.set('BP/scripts/i18n/hud.js', Buffer.from("export default [\n ['Sin companero', 'No partner'],\n ['EQUIPO 0/5', 'TEAM 0/5'],\n ['BUSCA UN PAL SALVAJE', 'FIND A WILD PAL'],\n ['Parcela lista', 'Plot ready'],\n ['El equipo esta lleno ahora', 'Your team is full right now'],\n];\n"));
        const pr = await NS.runPipeline(pm, { baseName: 'fixture' }, () => {});
        const vals = [...pr.ctx.entries.values()].map(e => e.value);
        const un = pr.ctx.untranslatable.filter(u => /ASCII/.test(u.reason)).map(u => u.text);
        check('ASCII 数据包 HUD：流进字段的文字及对照表同一行不提取，不列入需人工翻译（改了会坏），日志说明；聊天文字照常',
            !['Sin companero', 'No partner', 'EQUIPO 0/5', 'TEAM 0/5', 'FIND A WILD PAL', 'Parcela lista', 'Plot ready', 'Listo para luchar'].some(t => vals.includes(t))
            && vals.includes('Your team is full right now') && !un.length && pr.ctx.warnings.some(w => /ASCII HUD/.test(w)), JSON.stringify(vals.filter(v => /[A-Za-z]/.test(v)).slice(-12)));
    }
    {
        // 语言文件黑名单：模板残留条目删除；包里定义了实体 / 引用了键 / 值改过的保留
        const mk = (extra) => {
            const m = new MemFS(readDir(path.join(__dirname, 'fixture')));
            const en = (m.files.get('RP/texts/en_US.lang') || '').toString();
            m.files.set('RP/texts/en_US.lang', Buffer.from(en + '\nitem.spawn_egg.entity.pa:crab.name=Spawn Crab\nentity.animal:bear.name=Bear\naccessibility.disableTTS=Text To Speech disabled\nitem.spawn_egg.entity.pa:shark.name=Spawn Shark\nentity.animal:duck.name=Pato\naction.interact.sit = Sit\t#\naction.interact.rotar=Rotate\t#\n'));
            m.files.set('RP/texts/zh_CN.lang', Buffer.from('item.spawn_egg.entity.pa:crab.name=生成螃蟹\nentity.animal:bear.name=熊\n'));
            m.files.set('BP/entities/shark.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:entity': { description: { identifier: 'pa:shark', is_spawnable: true }, components: { 'minecraft:interact': { interactions: [{ interact_text: 'action.interact.sit' }] } } } })));
            return m;
        };
        const m1 = mk();
        await NS.runPipeline(m1, { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN', 'ja_JP'] }, () => {});
        const en1 = m1.files.get('RP/texts/en_US.lang').toString(), zh1 = m1.files.get('RP/texts/zh_CN.lang').toString(), ja1 = (m1.files.get('RP/texts/ja_JP.lang') || '').toString();
        check('语言黑名单：模板残留条目从所有语言删除且不补全；定义了的实体、被引用的键、改过的值保留',
            !/pa:crab|animal:bear|disableTTS|interact\.rotar/.test(en1 + zh1 + ja1) && /pa:shark\.name=Spawn Shark/.test(en1) && /animal:duck\.name=Pato/.test(en1) && /action\.interact\.sit/.test(en1), en1.slice(-300));
        const m2 = mk();
        await NS.runPipeline(m2, { baseName: 'fixture', removeJunkLang: false }, () => {});
        check('  └ 关闭选项后不删除', /pa:crab/.test(m2.files.get('RP/texts/en_US.lang').toString()));
    }
    {
        // 最低可用版本
        const MV = NS.MinVersion;
        check('最低版本：脚本 API 对照（稳定版 / 新编号 / 测试版）',
            MV.label(MV.serverModuleGame('2.0.0').game) === '1.21.90' && MV.label(MV.serverModuleGame('2.6.0').game) === '26.10'
            && MV.serverModuleGame('2.1.0-beta').beta && MV.label(MV.serverModuleGame('2.1.0-beta').game) === '1.21.90' && MV.serverModuleGame('2.30.0').newer);
        const pm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const man = NS.parseJsonLenient(pm.files.get('BP/manifest.json').toString());
        man.header.min_engine_version = [1, 20, 0];
        man.dependencies = (man.dependencies || []).filter(d => d.module_name !== '@minecraft/server').concat([{ module_name: '@minecraft/server', version: '1.16.0' }]);
        pm.files.set('BP/manifest.json', Buffer.from(JSON.stringify(man)));
        pm.files.set('BP/items/newer.json', Buffer.from('{"format_version": "1.21.60", "minecraft:item": {"description": {"identifier": "t:newer"}, "components": {}}}'));
        const pr = await NS.runPipeline(pm, { baseName: 'fixture' }, () => {});
        const mv = pr.summary.minVersion;
        check('最低版本：附加包取 min_engine_version / 脚本 API / format_version 中最高的', mv && mv.label === '1.21.60' && mv.basis.some(b => b.k === 'script' && b.v === '1.21.50') && mv.basis.some(b => b.k === 'engine'), JSON.stringify(mv));
        const T = NS.NBT.T;
        const lvl = [{ t: T.LIST, n: 'MinimumCompatibleClientVersion', v: { et: T.INT, items: [1, 21, 50, 0, 0] } }, { t: T.LIST, n: 'lastOpenedWithVersion', v: { et: T.INT, items: [1, 21, 80, 3, 0] } }];
        const w = MV.estimateWorld(lvl);
        const merged = MV.mergeWorld(w, { version: [1, 21, 90], label: '1.21.90', basis: [], beta: null });
        check('最低版本：存档读 level.dat，自带包要求更高时取更高', w.label === '1.21.50' && w.lastOpened === '1.21.80' && merged.label === '1.21.90' && merged.basis.some(b => b.k === 'packs'));
    }
    check('只有 %键名 引用的文本不提取（JSON UI 常见）', !NS.looksLikeText('§z(%deesse.caseSensitive)') && !NS.looksLikeText('<%menu.serverGenericName> %progressScreen.saving')
        && NS.looksLikeText('欢迎 %1$s') && NS.looksLikeText('Saving %menu.world now') && NS.looksLikeText('打开 %gui.done'));
    check('带重音字母的键名（déesse.extPacks.title）视为已有键', NS.isLikelyKey('déesse.extPacks.title') && NS.isLikelyKey('déesse.compability.gamepad.desc_1') && !NS.isLikelyKey('Déesse CORE (core)') && !NS.isLikelyKey('é.1'));
    {
        // Déesse UI：别的模板把 $text 拼进表达式，不应影响只把 $text 当标签文字的模板
        const vm2 = new MemFS(readDir(path.join(__dirname, 'fixture')));
        vm2.files.set('RP/ui/v_common.json', Buffer.from(JSON.stringify({ namespace: 'vc',
            text_desc: { type: 'label', text: '$text' },
            hash_label: { type: 'label', text: "('§z#' + $text)" },
            wrapper: { type: 'panel', controls: [{ 'inner@vc.hash_label': {} }] } })));
        vm2.files.set('RP/ui/v_page.json', Buffer.from(JSON.stringify({ namespace: 'vp',
            a: { type: 'panel', controls: [{ 'list@vc.text_desc': { $text: '- Quick Container' } }, { 'h@vc.hash_label': { $text: 'Color Code' } }, { 'w@vc.wrapper': { $text: 'Wrapped Hash' } }] } })));
        await NS.runPipeline(vm2, { baseName: 'fixture' }, () => {});
        const vp = JSON.parse(vm2.files.get('RP/ui/v_page.json').toString()).a.controls;
        check('UI 变量按模板判断：只当标签文字的提取，拼进表达式的（含子控件模板里）不提取',
            vp[0]['list@vc.text_desc'].$text !== '- Quick Container' && vp[1]['h@vc.hash_label'].$text === 'Color Code' && vp[2]['w@vc.wrapper'].$text === 'Wrapped Hash');
    }
    {
        // 大型整合包：每种语言一个字典，Ns("en_US", a, b) 登记；u(lang, key, ...args) 用 {0} 填参数
        const src = `var a,b,c,d,X;a={"ui.play":"How to Play","ui.lang":"§aLanguage set to {0}","ui.only":"Back"};
c={"ui.play":"遊び方","ui.lang":"§a言語を {0} に設定しました"};
d={"ui.play":"Как играть","ui.lang":"§aЯзык: {0}","ui.extra":"Секвойный олень","ui.old_ring":"Кольцо обжорства"};
function Ns(e,...t){let m=X.get(e);m||(m=new Map,X.set(e,m));for(let i of t)for(let n in i)m.set(n,i[n])}
X=new Map;Ns("en_US",a);Ns("ja_JP",c);Ns("ru_RU",d);
function u(e,t,...r){let n=X.get(e)?.get(t)??X.get("en_US").get(t);for(let i=0;i<r.length;i++)n=n.replaceAll("{"+i+"}",String(r[i]));return n}
export function show(p, lang){ p.sendMessage(u(lang,"ui.play")); p.sendMessage(u(lang,"ui.lang","日本語")); }
function extra(p, lang){ p.sendMessage(u(lang,"ui.extra")); }`;
        const cd = new NS.ExtractContext({});
        const r = NS.processScript(src, 'scripts/imports.js', cd, { injectRuntime: true });
        const byVal = (v) => [...cd.entries].find(([, e]) => e.value === v);
        const play = byVal('How to Play'), lang = byVal('§aLanguage set to %1$s'), extra = byVal('Секвойный олень');
        const tr = (k, l) => cd.translations.get(k) && cd.translations.get(k).get(l);
        const sent = [];
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nshow(p,"ja_JP");show(p,"ru_RU");', { globalThis: {}, p: { sendMessage: (m) => sent.push(m) } });
        check('按语言登记的字典（Ns("en_US", 字典)）：各语言共用一个键，{0} → %1$s',
            play && lang && tr(play[0], 'ja_JP') === '遊び方' && tr(play[0], 'ru_RU') === 'Как играть' && tr(lang[0], 'ja_JP') === '§a言語を %1$s に設定しました'
            && extra && tr(extra[0], 'ru_RU') === 'Секвойный олень' && !byVal('遊び方') && !byVal('Как играть'));
        check('  └ 只在俄文字典里、代码没用到的残留键（改名前的旧键）不提取', !byVal('Кольцо обжорства') && cd.warnings.some(w => /残留/.test(w)));
        check('  └ 运行时：脚本按自己的语言取出的日文/俄文也能对应到同一个键（含参数）',
            sent.length === 4 && sent[0].rawtext[0].translate === play[0] && sent[2].rawtext[0].translate === play[0]
            && sent[1].rawtext[0].translate === lang[0] && sent[3].rawtext[0].translate === lang[0] && sent[1].rawtext[0].with.rawtext.length === 1);
    }
    {
        // 调试输出不提取（Alylica's Dungeon 的 debug 标签、DEBUG 开关、调试函数）
        const src = [
            'import { world, system } from "@minecraft/server";',
            'world.afterEvents.entityHurt.subscribe((e) => {',
            '  const hurt = e.hurtEntity, d = 1;',
            '  if (hurt.hasTag("dungeons:debug_damage")) hurt.sendMessage(`§eYou§7 took: ${d}§7 Damage`);',
            '  for (const p of world.getPlayers({ tags: ["dungeons:debug_damage"] })) p.sendMessage(`Dealt: ${d} Damage`);',
            '  hurt.sendMessage("You were hurt badly");',
            '});',
            'system.runInterval(() => { for (const p of world.getAllPlayers()) {',
            '  if (!p.hasTag("dungeons:debug_showstates")) continue;',
            '  p.onScreenDisplay.setActionBar(`Block: ${p.name}, Face: up`);',
            '} });',
            'const DEBUG = false;',
            'function debugLog(p, m) { p.sendMessage("Debug note: " + m); }',
            'export function f(p) {',
            '  if (DEBUG) p.sendMessage("Cooldown state dump");',
            '  if (!DEBUG) p.sendMessage("Welcome to the dungeon");',
            '  debugLog(p, "Spawner tick happened");',
            '  p.sendMessage(DEBUG ? "debug mode text" : "Normal mode text");',
            '}',
            'const names = [{ username: "Alylicara", printName: "§dAlylicara" }];',
        ].join('\n');
        const cd = new NS.ExtractContext({});
        NS.processScript(src, 'scripts/combat.js', cd, { injectRuntime: true });
        const vals = [...cd.entries.values()].map(e => e.value).sort();
        check('调试输出：调试标签 / 开关 / 调试函数里的文本、玩家名单不提取，正常文本照常', JSON.stringify(vals) === JSON.stringify(['Normal mode text', 'Welcome to the dungeon', 'You were hurt badly']), JSON.stringify(vals));
        const cf = new NS.ExtractContext({});
        NS.processScript('export function f(p){ p.sendMessage("Took some damage now"); }', 'scripts/utils/debug.js', cf, { injectRuntime: true });
        check('调试输出：debug.js 整个文件不提取', cf.entries.size === 0);
        // PalCraft 生成的数据表：开发备注、内部标识不提取，显示名照常
        const data = 'export const A = {"x":{"label":"Punch Flurry","stat":"MeleeAttack","retailId":"WaterGun","partnerKey":"Toboggan","phase":"Ready",' +
            '"adaptation":"Existing reviewed Bedrock signature retained; power added.","nativePresentation":{"timingBasis":{"releaseGesture":"reviewed own-Pal Action pose +0.2 source seconds"},"pulseTiming":"bounded dispatch inside Process"},' +
            '"preview":{"displayName":"Fuack · Aqua Gun","chargeLabel":"High pressure water"}}};';
        const cp = new NS.ExtractContext({});
        NS.processScript(data, 'scripts/data.js', cp, { injectRuntime: true });
        const pv = [...cp.entries.values()].map(e => e.value).sort();
        check('数据表：开发备注字段、*Id / *Key / 驼峰标识符不提取', JSON.stringify(pv) === JSON.stringify(['Fuack · Aqua Gun', 'High pressure water', 'Punch Flurry']), JSON.stringify(pv));
    }
    {
        const cr = new NS.ExtractContext({});
        NS.processScript('const o = {}; o.hasOwnProperty("Rotation"); o.toString("Hello there"); item.setLore(["Sharp blade"]);', 'scripts/x.js', cr, {});
        check('报告：hasOwnProperty / toString 等原型方法名不误报', !cr.untranslatable.some(u => /hasOwnProperty|toString|native/.test(u.where + u.reason)) && cr.untranslatable.some(u => u.text === 'Sharp blade'));
        const c2 = new NS.ExtractContext({});
        ['§u', '0', 'ui:§burn0', 'demo:jungle_barrel.name', 'Maple Barrel'].forEach(t => c2.report('f', '实体名字标签', t, 'x'));
        check('报告：格式码、数字、技术 ID、已有键不列入', c2.untranslatable.length === 1 && c2.untranslatable[0].text === 'Maple Barrel');
        const dm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        dm.files.set('BP/scripts/dup.js', Buffer.from('item.setLore(["Dup lore"]); item.setLore(["Dup lore"]);'));
        const dr = await NS.runPipeline(dm, { baseName: 'fixture' }, () => {});
        const dl = dr.ctx.untranslatable.filter(u => u.text === 'Dup lore');
        check('报告：同一文件同一位置同一文字合并，记录次数', dl.length === 1 && dl[0].count === 2 && dr.workbook['untranslatable.csv'].split('\n')[0].includes('count'));
    }
    {
        const ce = new NS.ExtractContext({});
        NS.processScript('e.runCommand("event entity @s[tag=demo:death] demo:death"); const x = "event entity @s demo:death"; d.runCommandAsync(x); p.runCommand("Some odd text here");', 'scripts/c.js', ce, {});
        check('命令：event entity … / runCommand 里原样执行的字符串不当作文本', ce.entries.size === 0 && NS.looksLikeCommand('time set 1000') && !NS.looksLikeCommand('event entity gets angry'));
    }
    {
        // 技能树类包：三元分支里的文字、join(", ") 拼起来的名称列表
        const src = 'const PROF={combat:{name:"Combat"},miner:{name:"Miner"}};\nexport function f(p,m,kit,mine){ p.sendMessage(`§aYour path: §f${m}§a.${kit ? " Starter kit added to your pack." : ""}§r`); p.sendMessage(`§6Branch ${m} ${mine ? "mastered" : "complete"}.`); p.sendMessage(["combat","miner"].map(x=>"§f"+PROF[x].name).join("§7, ")); }';
        const cy = new NS.ExtractContext({});
        const r = NS.processScript(src, 'scripts/ui/picker.js', cy, { injectRuntime: true });
        const vals = [...cy.entries.values()].map(e => e.value);
        const out = [];
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nf(p,"Mage",true,false);', { globalThis: {}, p: { sendMessage: (x) => out.push(x) } });
        check('模板 ${} 里三元分支的文字也登记（" Starter kit added…"、mastered / complete）', vals.includes('Starter kit added to your pack.') && vals.includes('mastered') && vals.includes('complete'));
        check('  └ 运行时：join(", ") 拼起来的名称列表逐项翻译', JSON.stringify(out[0]).split('"translate"').length === 3 && out[2].rawtext && out[2].rawtext.filter(x => x.translate).length === 2);
    }
    {
        // 技能树类包：onLight 换颜色码、"§c" + reason、"+2.5 skill xp"、const kind = 条件 ? " only" : …
        const src = `const META={xp:["skill xp","%"]};
function onLight(t){ return String(t).replace(/§7/g,"§8"); }
function reason(c){ return { ok:false, reason: \`Needs \${c} skill point\${c > 1 ? "s" : ""}.\` }; }
function side(where, node, off){ const kind = node.ex ? " only" : node.gate ? " · gate" : " · shared"; return \`§7\${where}\${kind}§r\`; }
function stat(v){ return \`+\${v} \${META.xp[0]}\`; }
export function f(p, b){ b.button(onLight("§7Quick buy: §8OFF")); p.sendMessage("§c" + reason(2).reason); b.body(side("Archer", { ex: true })); b.body("§a" + stat(2.5) + "§r"); }`;
        const cz = new NS.ExtractContext({});
        const r = NS.processScript(src, 'scripts/ui/tree.js', cz, { injectRuntime: true });
        const vals = [...cz.entries.values()].map(e => e.value);
        const out = [];
        const sink = { sendMessage: (x) => out.push(x), button: (x) => out.push(x), body: (x) => out.push(x) };
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nf(sink, sink);', { globalThis: {}, sink });
        const tr = (x) => x && typeof x === 'object' && JSON.stringify(x).includes('"translate"');
        check('条件常量展开成完整句式（%1$s only / · gate / · shared）', vals.includes('§7%1$s only') || vals.some(v => /%1\$s only/.test(v)) && vals.some(v => /%1\$s · gate/.test(v)));
        check('  └ 运行时：换过颜色码、前面加了颜色码的句式、数值 + 名称 都能翻译', out.length === 4 && out.every(tr), JSON.stringify(out));
    }
    {
        // 技能树类包：属性表名称列 + 常量标签 "§8[flat]" + 运行时按颜色分段
        const src = `const FLAT = "§8[flat]";
const TREE = { stats: { mel: ["melee damage","flat",3,"added to every melee hit"], hp: ["max health","flat",20,"more hearts for you"], arm: ["armor","flat",10,"less damage taken from hits"] } };
function fmt(k, v){ const [label] = TREE.stats[k]; return \`+\${v} \${label} \${FLAT}\`; }
export function f(b, n){ b.body(\`§a\${fmt("hp", 2)}§r\`); b.body("§a" + fmt("arm", 2).replace(" " + FLAT, "") + "§r"); b.body(\`entit\${n > 1 ? "ies" : "y"} removed\`); }`;
        const cs = new NS.ExtractContext({});
        const r = NS.processScript(src, 'scripts/ui/tree.js', cs, { injectRuntime: true });
        const vals = [...cs.entries.values()].map(e => e.value);
        const out = [];
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nf(b, 2);', { globalThis: {}, b: { body: (x) => out.push(x) } });
        check('属性表名称列（armor / max health）和常量标签 [flat] 登记翻译；词尾 ies 不登记', ['armor', 'max health', 'melee damage', '[flat]'].every(v => vals.includes(v)) && !vals.includes('ies') && !vals.includes('flat'));
        const js = JSON.stringify(out[0]);
        check('  └ 运行时：“§a+2 max health §8[flat]§r” 按颜色分段逐段翻译', (js.match(/"translate"/g) || []).length >= 2 && js.includes('+2 '), js);
    }
    {
        const src = 'const N={a:{name:"Tanker"},b:{name:"Demolitionist"}};\nexport function f(p){ const next=["a","b"].map(x=>N[x].name); p.sendMessage(`§7You may now start: §f${next.join("§7 or §f")}§7.§r`); }';
        const cj = new NS.ExtractContext({});
        const r = NS.processScript(src, 'scripts/ui/tree.js', cj, { injectRuntime: true });
        const out = [];
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nf(p);', { globalThis: {}, p: { sendMessage: (x) => out.push(x) } });
        const js = JSON.stringify(out[0]);
        check('join("§7 or §f") 拼接的列表：分隔词 or 登记，运行时逐项翻译', [...cj.entries.values()].some(e => e.value === 'or') && (js.match(/"translate"/g) || []).length === 4, js);
    }
    {
        const ck = new NS.ExtractContext({});
        NS.processScript('export function f(p,id,ns){ const a=`potion.${id}.splash.name`; const b=`item.${ns}:${id}.name`; const c=`textures/items/${id}`; const d=`${ns}:${id}`; return [a,b,c,d,`Potion of ${id}`]; }', 'scripts/potions.js', ck, {});
        const kv = [...ck.entries.values()].map(e => e.value);
        check('拼出翻译键 / ID / 路径的模板（potion.${id}.splash.name）不提取', kv.length === 1 && kv[0] === 'Potion of %1$s');
    }
    {
        // 多个附加包放在一起：每个包的文字写进自己的资源包
        const files = new Map();
        for (const [n, b] of readDir(path.join(__dirname, 'fixture'))) files.set('Fixture/' + n, b);
        const man = (name, uuid, type, deps) => Buffer.from(JSON.stringify({ format_version: 2, header: { name, uuid, version: [1, 0, 0], min_engine_version: [1, 20, 0] }, modules: [{ type, uuid: uuid.replace(/^./, 'f'), version: [1, 0, 0], entry: 'scripts/main.js' }], dependencies: deps }));
        files.set('Other [BP]/manifest.json', man('Other BP', 'a0000000-0000-4000-8000-000000000001', 'script', [{ uuid: 'a0000000-0000-4000-8000-000000000002', version: [1, 0, 0] }]));
        files.set('Other [BP]/scripts/main.js', Buffer.from('import { world } from "@minecraft/server"; world.sendMessage("Hello from the other pack!");'));
        files.set('Other [RP]/manifest.json', man('Other RP', 'a0000000-0000-4000-8000-000000000002', 'resources'));
        files.set('Lone_BP/manifest.json', man('Lone', 'b0000000-0000-4000-8000-000000000001', 'script'));
        files.set('Lone_BP/scripts/main.js', Buffer.from('import { world } from "@minecraft/server"; world.sendMessage("Lonely message here!");'));
        const mm = new MemFS(files);
        await NS.runPipeline(mm, { baseName: 'mix' }, () => {});
        const vals = (p) => mm.files.has(p) ? [...NS.parseLang(mm.files.get(p).toString()).values()] : [];
        const fx = vals('Fixture/RP/texts/en_US.lang'), ot = vals('Other [RP]/texts/en_US.lang');
        const lone = [...mm.files.keys()].find(p => /Lone_BP_texts_RP\/texts\/en_US\.lang$/.test(p));
        const lv = lone ? vals(lone) : [];
        check('多个附加包：各自的文字写进各自的资源包，不混在一起',
            ot.includes('Hello from the other pack!') && !fx.includes('Hello from the other pack!') && !ot.includes('Lonely message here!')
            && lv.includes('Lonely message here!') && !fx.includes('Lonely message here!') && fx.length > 10 && ot.length < 5);
    }
    {
        // 附加包里的 .mcstructure：需人工翻译的条目可用翻译表导入并写回
        const sm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const res = await NS.runPipeline(sm, { baseName: 'fixture' }, () => {});
        const ss = res.manualSession;
        const csv = res.workbook['untranslatable.csv'];
        const rows = NS.worldParseCsv(csv.replace(/^\ufeff/, ''));
        const h = rows[0];
        const sRows = rows.slice(1).filter(r => r[h.indexOf('ref')]);
        for (const r of sRows) r[h.indexOf('translation')] = '已翻译：' + r[h.indexOf('text')];
        const imp = ss ? ss.importCsv(rows.map(r => r.map(x => /[",\n;]/.test(x) ? `"${String(x).replace(/"/g, '""')}"` : x).join(',')).join('\n')) : { applied: 0 };
        const ap = ss ? await ss.applyTo(sm) : { structures: 0 };
        const n = ap.structures;
        const st = await NS.openStructure('village.mcstructure', sm.files.get('BP/structures/village.mcstructure'), {}, () => {});
        const hits = st.search('已翻译：');
        const fileRows = sRows.filter(r => r[h.indexOf('ref')].startsWith('F|'));
        const fileOk = fileRows.every(r => { const f = sm.files.get(r[h.indexOf('file')]); return f && f.toString().includes('已翻译：'); });
        check('附加包：文件里的需人工翻译（set_name / nameTag / setLore…）也能导入翻译表写回', fileRows.length >= 3 && ap.files >= 2 && ap.missed === 0 && fileOk, JSON.stringify({ fileRows: fileRows.length, ap }));
        const srows = sRows.filter(r => !r[h.indexOf('ref')].startsWith('F|'));
        sRows.length = 0; sRows.push(...srows);
        check('附加包内结构：翻译表带 ref，可导入并写回 .mcstructure', !!ss && sRows.length > 0 && h.includes('translation') && imp.applied >= sRows.length && n === 1 && hits.length >= sRows.length, JSON.stringify({ rows: sRows.length, imp, n, hits: hits.length }));
    }
    {
        // 只有结构的单个 .mcpack（包在根目录，转换时移入子文件夹）：手动修改写回移动后的位置
        const files = new Map();
        files.set('manifest.json', Buffer.from(JSON.stringify({ format_version: 2, header: { name: 'MyStructures', uuid: 'c0000000-0000-4000-8000-000000000001', version: [1, 0, 0], min_engine_version: [1, 20, 0] }, modules: [{ type: 'data', uuid: 'c0000000-0000-4000-8000-000000000002', version: [1, 0, 0] }] })));
        files.set('structures/village.mcstructure', readDir(path.join(__dirname, 'fixture')).get('BP/structures/village.mcstructure'));
        const rm = new MemFS(files);
        const rr = await NS.runPipeline(rm, { baseName: 'sp' }, () => {});
        const ss = rr.structureSession;
        if (ss) ss.setValue(ss.ctx.untranslatable[0].ref, '根目录改名');
        const n = ss ? ss.applyTo(rm) : 0;
        const moved = rm.files.get('sp_BP/structures/village.mcstructure');
        const st = moved && await NS.openStructure('v.mcstructure', moved, {}, () => {});
        check('根目录结构包：移入子文件夹后，手动修改写回新位置（不在根目录多出文件）', n === 1 && !rm.files.has('structures/village.mcstructure') && st && st.search('根目录改名').length === 1);
    }
    {
        // 把已经转换过的附加包再转换一次：脚本不能重复注入，不应产生新键
        const rm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        await NS.runPipeline(rm, { baseName: 'fixture' }, () => {});
        const snap = new Map([...rm.files].map(([k, v]) => [k, Buffer.from(v).toString('base64')]));
        const r2 = await NS.runPipeline(rm, { baseName: 'fixture' }, () => {});
        const changed = [...rm.files].filter(([k, v]) => snap.get(k) !== Buffer.from(v).toString('base64'));
        check('再次转换已转换的附加包：脚本跳过、不产生新键、文件不变', r2.ctx.entries.size === 0 && changed.length === 0 && r2.ctx.warnings.some(w => /已经转换过/.test(w)) && (rm.files.get('BP/scripts/main.js').toString().match(/end i18n runtime/g) || []).length === 1);
    }
    {
        const lv = 'tellraw @a {"rawtext": [{"selector":"@s"}, {"text":"§cWarning: §bBoth Levers were detected being used, the map may or may not have broken due to this. If the map fails to function, restart with a new copy."}]}';
        const cl = new NS.ExtractContext({});
        check('英文里的 function / return 不当成代码（“fails to function”、“[Info] … [x]”）', NS.translateCommand(lv, cl, 'k', 'f').changed && NS.looksLikeText('Press to return to the lobby.') && NS.looksLikeText('[Info] Welcome back [VIP]')
            && !NS.looksLikeText('function f() { return 1 }') && !NS.looksLikeText('{"a":1}') && !NS.looksLikeText('x => x + 1'));
    }
    {
        // B-FP-03：只断言直接传给装备 API 的栏位参数。不在这些调用里的六个槽位值不在本条范围内。
        const src = 'export function f(e, stack) {\n'
            + '  e.getEquipmentSlot("Mainhand");\n'
            + '  e.getEquipment("Offhand");\n'
            + '  e.setEquipment("Head", stack);\n'
            + '  e.setEquipment("Chest", stack);\n'
            + '  e.setEquipment("Legs", stack);\n'
            + '  e.setEquipment("Feet", stack);\n'
            + '  e.sendMessage("Equip a shield");\n'
            + '}\n';
        const ctx = new NS.ExtractContext({});
        const out = NS.processScript(src, 'scripts/gear.js', ctx, {});
        const vals = [...ctx.entries.values()].map(e => e.value);
        const slots = ['Mainhand', 'Offhand', 'Head', 'Chest', 'Legs', 'Feet'];
        check('B-FP-03：装备 API 的直接栏位参数不提取，旁边的句子照常提取',
            slots.every(s => !vals.includes(s)) && vals.includes('Equip a shield')
            && out.content.includes('getEquipmentSlot("Mainhand")') && out.content.includes('setEquipment("Feet", stack)'),
            JSON.stringify(vals));
    }
    {
        // B-FP-05：COMMAND 唯一且名字够长，交给 runCommand 的 "function flamethrower" 不提取。
        // r 在两个函数里各声明一次，n 只用于显示；正常短句不能被命令变量规则一起跳过。
        const src = 'const COMMAND = "function flamethrower";\n'
            + 'export function show(p) { const r = "Bring a bucket"; p.sendMessage(r); const n = "Gate is open"; p.onScreenDisplay.setActionBar(n); }\n'
            + 'export function go(p) { const r = "tp @s ~~~"; p.runCommand(r); p.runCommand(COMMAND); }\n';
        const ctx = new NS.ExtractContext({});
        const out = NS.processScript(src, 'scripts/flamethrower.js', ctx, {});
        const vals = [...ctx.entries.values()].map(e => e.value);
        check('B-FP-05：function flamethrower 不提取；复用的短变量上的正常句子仍提取',
            !vals.includes('function flamethrower') && !vals.includes('tp @s ~~~')
            && vals.includes('Bring a bucket') && vals.includes('Gate is open')
            && out.content.includes('const COMMAND = "function flamethrower"'),
            JSON.stringify(vals));
    }
    {
        // B-FP-08：command 数组里的 function 路径是命令
        const src = 'export const spec = { command: ["function ants_spawner1", "function quests/start"], label: "Spawn the ants" };\n'
            + 'export function f(p) { p.sendMessage("The nest is ready"); }\n';
        const ctx = new NS.ExtractContext({});
        const out = NS.processScript(src, 'scripts/ants.js', ctx, {});
        const vals = [...ctx.entries.values()].map(e => e.value);
        check('B-FP-08：命令列表里的 function ants_spawner1 不提取，旁边的句子照常提取',
            !vals.includes('function ants_spawner1') && !vals.includes('function quests/start')
            && vals.includes('Spawn the ants') && vals.includes('The nest is ready')
            && out.content.includes('function ants_spawner1'),
            JSON.stringify(vals));
    }
    {
        // 存档再次转换：之前生成的翻译资源包保留（含已填译文），新键追加，不重复登记
        // 依赖合成存档里的 /say：keep 不生成键，tellraw 才追加新键。不读取私人 world-fixture。
        const wm = new MemFS(readSyntheticWorld());
        await NS.runWorldPipeline(wm, { sayMode: 'keep' }, () => {});
        const packZh = [...wm.files.keys()].find(p => /resource_packs\/[^/]+_texts\/texts\/zh_CN\.lang$/.test(p));
        const zh0 = NS.parseLang(wm.files.get(packZh).toString());
        const k0 = [...zh0.keys()].find(k => k.startsWith('world.'));
        wm.files.set(packZh, Buffer.from(wm.files.get(packZh).toString().replace(new RegExp('^' + k0.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=.*$', 'm'), k0 + '=【已翻译】')));
        const r2 = await NS.runWorldPipeline(wm, { sayMode: 'tellraw' }, () => {});
        const zh1 = NS.parseLang(wm.files.get(packZh).toString());
        const packs = [...wm.files.keys()].filter(p => /resource_packs\/[^/]+\/manifest\.json$/.test(p));
        const wrp = JSON.parse(wm.files.get([...wm.files.keys()].find(p => p.endsWith('world_resource_packs.json'))).toString());
        check('存档再次转换：已有翻译资源包保留译文，新键追加，不重复登记', zh1.get(k0) === '【已翻译】' && r2.ctx.entries.size > 0 && [...r2.ctx.entries.keys()].every(k => zh1.has(k) && !zh0.has(k)) && packs.length === 1 && wrp.length === new Set(wrp.map(p => p.pack_id)).size);
    }
    {
        // 存档自带的行为包 / 资源包：对话、脚本等按附加包流程提取；无资源包的行为包在 resource_packs/ 新建并登记
        // 只需要能打开的存档外壳，包内容由本测试写入。使用合成存档。
        const files = readSyntheticWorld();
        for (const [n, b] of readDir(path.join(__dirname, 'fixture'))) {
            if (n.startsWith('BP/')) files.set('behavior_packs/Fx_BP/' + n.slice(3), b);
            else if (n.startsWith('RP/')) files.set('resource_packs/Fx_RP/' + n.slice(3), b);
        }
        files.set('behavior_packs/Lone/manifest.json', Buffer.from(JSON.stringify({ format_version: 2, header: { name: 'Lone', uuid: 'd0000000-0000-4000-8000-000000000001', version: [1, 0, 0], min_engine_version: [1, 20, 0] }, modules: [{ type: 'data', uuid: 'd0000000-0000-4000-8000-000000000002', version: [1, 0, 0] }] })));
        files.set('behavior_packs/Lone/dialogue/raymond.json', Buffer.from(JSON.stringify({ format_version: '1.17', 'minecraft:npc_dialogue': { scenes: [{ scene_tag: 'raymond', npc_name: '§6Raymond', text: 'Huh? Hello', buttons: [{ name: 'Who are you?', commands: [] }] }] } })));
        // 登记成已启用（没登记的包游戏不加载，不提取）
        for (const t of ['behavior', 'resource']) {
            const reg = [];
            for (const [n, b] of files) if (new RegExp(`^${t}_packs\\/[^/]+\\/manifest\\.json$`).test(n)) { const h = NS.parseJsonLenient(b.toString()).header; reg.push({ pack_id: h.uuid, version: h.version }); }
            files.set(`world_${t}_packs.json`, Buffer.from(JSON.stringify(reg)));
        }
        const em = new MemFS(files);
        const er = await NS.runWorldPipeline(em, {}, () => {});
        const prefix = [...em.files.keys()].find(k => k.endsWith('behavior_packs/Lone/manifest.json')).replace('behavior_packs/Lone/manifest.json', '');
        const dlg = em.files.get(prefix + 'behavior_packs/Lone/dialogue/raymond.json').toString();
        const loneLang = em.files.get(prefix + 'resource_packs/Lone_texts/texts/en_US.lang');
        const wrp = JSON.parse(em.files.get(prefix + 'world_resource_packs.json').toString());
        const loneUuid = JSON.parse(em.files.get(prefix + 'resource_packs/Lone_texts/manifest.json').toString()).header.uuid;
        check('存档自带的包：对话按附加包流程转换，新资源包放进 resource_packs/ 并登记；同名 BP/RP 正确配对',
            /"translate"/.test(dlg) && loneLang && /Huh\? Hello/.test(loneLang.toString()) && wrp.some(p => p.pack_id === loneUuid)
            && !em.files.has(prefix + 'resource_packs/Fx_BP_texts/manifest.json') && 'packs_strings.csv' in er.workbook);
    }
    {
        // 自定义 NPC 实体（low:npc）：按 NPC 数据字段识别
        const { T, NbtString, writeAll } = NS.NBT;
        const S = (n, v) => ({ t: T.STRING, n, v: new NbtString(v, null) });
        const L = (n, et, items) => ({ t: T.LIST, n, v: { et, items } });
        const C = (n, v) => ({ t: T.COMPOUND, n, v });
        const npc = [S('identifier', 'low:npc'), S('CustomName', 'NPC'), S('RawtextName', '§6Raymond'), S('InterativeText', 'Huh? Hello'), L('Pos', T.FLOAT, [0.5, 1, 0.5]), { t: T.LONG, n: 'UniqueID', v: -7n }];
        const root = [{ t: T.INT, n: 'format_version', v: 1 }, L('size', T.INT, [1, 1, 1]), C('structure', [L('block_indices', T.LIST, [{ et: T.INT, items: [-1] }, { et: T.INT, items: [-1] }]), L('entities', T.COMPOUND, [npc]), C('palette', [C('default', [L('block_palette', T.COMPOUND, []), C('block_position_data', [])])])]), L('structure_world_origin', T.INT, [0, 0, 0])];
        const st = await NS.openStructure('bro.mcstructure', writeAll([{ t: T.COMPOUND, n: '', v: root }]), {}, () => {});
        const vals = [...st.ctx.entries.values()].map(e => e.value);
        check('自定义 NPC 实体（low:npc）的对话和名字也提取，CustomName 不误报', vals.includes('Huh? Hello') && vals.includes('Raymond') && !st.ctx.untranslatable.some(u => u.text === 'NPC'), JSON.stringify(vals));
    }
    {
        // 展示框 / 荧光展示框里的物品、掉落物、营火上的物品
        const { T, NbtString, writeAll } = NS.NBT;
        const S = (n, v) => ({ t: T.STRING, n, v: new NbtString(v, null) });
        const I = (n, v) => ({ t: T.INT, n, v });
        const B = (n, v) => ({ t: T.BYTE, n, v });
        const L = (n, et, items) => ({ t: T.LIST, n, v: { et, items } });
        const C = (n, v) => ({ t: T.COMPOUND, n, v });
        const named = (n, id, name, lore) => C(n, [B('Count', 1), S('Name', id), C('tag', [C('display', [S('Name', name), L('Lore', T.STRING, [new NbtString(lore, null)])])])]);
        const frame = [S('id', 'ItemFrame'), I('x', 0), I('y', 0), I('z', 0), named('Item', 'minecraft:diamond_sword', 'Frame Sword', 'Hung on the wall')];
        const glow = [S('id', 'GlowItemFrame'), I('x', 1), I('y', 0), I('z', 0), named('Item', 'minecraft:apple', 'Glow Apple', 'Shiny fruit')];
        const camp = [S('id', 'Campfire'), I('x', 2), I('y', 0), I('z', 0), named('Item1', 'minecraft:beef', 'Camp Beef', 'Slowly cooking')];
        const drop = [S('identifier', 'minecraft:item'), named('Item', 'minecraft:book', 'Dropped Book', 'Lying on the ground'), L('Pos', T.FLOAT, [0.5, 1, 0.5]), { t: T.LONG, n: 'UniqueID', v: -9n }];
        const st0 = (name) => [S('name', name), C('states', []), I('version', 18168865)];
        const root = [I('format_version', 1), L('size', T.INT, [3, 1, 1]), C('structure', [L('block_indices', T.LIST, [{ et: T.INT, items: [0, 1, 2] }, { et: T.INT, items: [-1, -1, -1] }]), L('entities', T.COMPOUND, [drop]),
            C('palette', [C('default', [L('block_palette', T.COMPOUND, [st0('minecraft:frame'), st0('minecraft:glow_frame'), st0('minecraft:campfire')]),
                C('block_position_data', [C('0', [C('block_entity_data', frame)]), C('1', [C('block_entity_data', glow)]), C('2', [C('block_entity_data', camp)])])])])]), L('structure_world_origin', T.INT, [0, 0, 0])];
        const st = await NS.openStructure('frames.mcstructure', writeAll([{ t: T.COMPOUND, n: '', v: root }]), {}, () => {});
        const un = st.ctx.untranslatable.map(u => u.text);
        check('展示框 / 荧光展示框 / 营火上的物品、掉落物的名称和描述列入需人工翻译',
            ['Frame Sword', 'Hung on the wall', 'Glow Apple', 'Shiny fruit', 'Camp Beef', 'Dropped Book', 'Lying on the ground'].every(t => un.includes(t)), JSON.stringify(un));
        const ref = st.ctx.untranslatable.find(u => u.text === 'Glow Apple').ref;
        st.setValue(ref, '发光苹果');
        const built = await st.build();
        const st2 = await NS.openStructure('frames.mcstructure', built.structure, {}, () => {});
        check('  └ 手动修改后写回展示框物品', st2.ctx.untranslatable.some(u => u.text === '发光苹果') && !st2.ctx.untranslatable.some(u => u.text === 'Glow Apple'));
    }
    {
        // Myths and Magic：手写 rawtext 里 { text: 变量 }（聊天消息做的弹出提示）
        const src = 'const spells=[{id:"a",lore:"Summon a wall of fire."}];\nfunction getLore(id){ return spells.find(s=>s.id===id).lore; }\nfunction notify(player, message, image){ player.sendMessage({ rawtext: [ { text: `toast.${image}` }, { text: message } ] }); }\nexport function f(p){ notify(p, `§dNew Recipe\\n§r${getLore("a")}`, "textures/ui/x"); }';
        const cm = new NS.ExtractContext({ splitNewlines: false });
        const r = NS.processScript(src, 'scripts/main.js', cm, { injectRuntime: true });
        const out = [];
        require('vm').runInNewContext(r.content.replace(/export /g, '') + '\nf(p);', { globalThis: {}, p: { sendMessage: (x) => out.push(x) } });
        const js = JSON.stringify(out[0]);
        check('手写 rawtext 里的 { text: 变量 } 运行时翻译（New Recipe 提示）', (js.match(/"translate"/g) || []).length === 2 && js.includes('toast.textures/ui/x'), js);

        // 创造栏隐藏的物品不生成占位名
        const hm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const mk = (id, cat) => Buffer.from(JSON.stringify({ format_version: '1.20.80', 'minecraft:item': { description: { identifier: id, menu_category: cat }, components: { 'minecraft:icon': 'x' } } }));
        hm.files.set('BP/items/hidden_icon.json', mk('tianji:hidden_icon', { category: 'none' }));
        hm.files.set('BP/items/shown_thing.json', mk('tianji:shown_thing', { category: 'items' }));
        const hr = await NS.runPipeline(hm, { baseName: 'fixture' }, () => {});
        check('创造物品栏隐藏的物品（category: none）不生成占位名', !hr.ctx.entries.has('item.tianji:hidden_icon.name') && hr.ctx.entries.has('item.tianji:shown_thing.name'));
        const cr2 = new NS.ExtractContext({});
        cr2.report('f', 'set_name', 'PONDERING_BOOK_tether', 'x'); cr2.report('f', 'set_name', 'Pondering Book', 'x');
        check('带下划线的标识符（PONDERING_BOOK_tether）不列入报告', cr2.untranslatable.length === 1);
    }
    {
        // 存档：作者已写成 rawtext 的物品描述不列入需人工翻译；自带资源包里已有的键不再提取
        const { T, NbtString, writeAll } = NS.NBT;
        const S = (n, v) => ({ t: T.STRING, n, v: new NbtString(v, null) });
        const L = (n, et, items) => ({ t: T.LIST, n, v: { et, items } });
        const C = (n, v) => ({ t: T.COMPOUND, n, v });
        const chest = [S('id', 'Chest'), { t: T.INT, n: 'x', v: 0 }, { t: T.INT, n: 'y', v: 0 }, { t: T.INT, n: 'z', v: 0 },
            L('Items', T.COMPOUND, [[{ t: T.BYTE, n: 'Count', v: 1 }, S('Name', 'mm:ancient_texts'), { t: T.BYTE, n: 'Slot', v: 0 }, C('tag', [C('display', [L('Lore', T.STRING, [new NbtString('{"rawtext":[{"translate":"desc.ancient_texts"}]}', null), new NbtString('Plain old lore', null)])])])]])];
        const root = [{ t: T.INT, n: 'format_version', v: 1 }, L('size', T.INT, [1, 1, 1]), C('structure', [L('block_indices', T.LIST, [{ et: T.INT, items: [0] }, { et: T.INT, items: [-1] }]), L('entities', T.COMPOUND, []), C('palette', [C('default', [L('block_palette', T.COMPOUND, [[S('name', 'minecraft:chest'), C('states', []), { t: T.INT, n: 'version', v: 1 }]]), C('block_position_data', [C('0', [C('block_entity_data', chest)])])])])]), L('structure_world_origin', T.INT, [0, 0, 0])];
        const st = await NS.openStructure('b.mcstructure', writeAll([{ t: T.COMPOUND, n: '', v: root }]), {}, () => {});
        const texts = st.ctx.untranslatable.map(u => u.text);
        const ku = st.ctx.untranslatable.find(u => /rawtext/.test(u.text));
        check('存档 / 结构：作者写成翻译键的物品描述仍列入（游戏实测不支持），并说明原因', texts.includes('Plain old lore') && ku && /不支持/.test(ku.reason), JSON.stringify(texts));
    }
    {
        const ca = new NS.ExtractContext({});
        NS.processScript('export function f(p,id,v){ p.sendMessage(`@attributes.${id}.name: ${v}%%`); p.sendMessage(`Mana boost: ${v}%`); }', 'scripts/magicOrbStand.js', ca, {});
        const va = [...ca.entries.values()].map(e => e.value);
        check('拼出键引用的模板（@attributes.${id}.name: ${v}%）不提取', !va.some(v => /@attributes/.test(v)) && va.some(v => /Mana boost/.test(v)), JSON.stringify(va));
    }
    {
        // RPG：content/langs/en.js / ru.js 各导出一个字典，同路径共用键；%1$s 句式
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const dict = (o) => Buffer.from('export { Dictionary };\nconst Dictionary = ' + JSON.stringify(o, null, 2) + ';\n');
        xm.files.set('BP/scripts/langs/en.js', dict({ goods: { apple: 'Apple', axo: 'Adult %1$s Axolotl', blue: 'Blue', bread: 'Bread', bow: 'Bow' }, ui: { open: 'Open the menu' } }));
        xm.files.set('BP/scripts/langs/ru.js', dict({ goods: { apple: 'Яблоко', axo: '%1$s взрослого аксолотля', blue: 'Синий', bread: 'Хлеб', bow: 'Лук' }, ui: { open: 'Открыть меню' } }));
        xm.files.set('BP/scripts/langs/uk.js', dict({ goods: { apple: 'Яблуко', axo: 'Доросла %1$s аксолотль', blue: 'Синя', bread: 'Хліб', bow: 'Лук' }, ui: { open: 'Відкрити меню' } }));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const en = NS.parseLang(xm.files.get('RP/texts/en_US.lang').toString());
        const ru = NS.parseLang(xm.files.get('RP/texts/ru_RU.lang').toString());
        const uk = xm.files.get('RP/texts/uk_UA.lang') && NS.parseLang(xm.files.get('RP/texts/uk_UA.lang').toString());
        const k = [...en.keys()].find(x => /langs\.goods\.apple$/.test(x));
        const ka = [...en.keys()].find(x => /langs\.goods\.axo$/.test(x));
        check('按语言分文件的字典（langs/en.js、ru.js、uk.js）：同路径共用一个键，各语言写进各自 lang', k && en.get(k) === 'Apple' && ru.get(k) === 'Яблоко' && uk && uk.get(k) === 'Яблуко' && en.get(ka) === 'Adult %1$s Axolotl' && ru.get(ka) === '%1$s взрослого аксолотля'
            && ![...xr.ctx.entries.values()].some(e => /[\u0400-\u04ff]/.test(e.value)));
    }
    {
        // RPG：字典值里的 @引用 / $变量 由作者的 translate() 解析，lang 里改成 %n$s，运行时按解析后的整句匹配
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const dict = (o) => Buffer.from('export { Dictionary };\nconst Dictionary = ' + JSON.stringify(o, null, 2) + ';\n');
        xm.files.set('BP/scripts/langs/en.js', dict({ tile: { 'sert:press': 'Press', 'sert:bowl': 'Grinding Bowl' }, common: { exp: 'Experience' }, hints: { press: 'Craft @tile.sert:press to view your skills', need: 'Not enough items (Required: $requiredAmount# )', alias: '@common.exp', both: '@tile.sert:press & @tile.sert:bowl' } }));
        xm.files.set('BP/scripts/langs/ru.js', dict({ tile: { 'sert:press': 'Пресс', 'sert:bowl': 'Ступка' }, common: { exp: 'Опыт' }, hints: { press: 'Создайте @tile.sert:press, чтобы увидеть навыки', need: 'Недостаточно предметов (нужно: $requiredAmount# )', alias: '@common.exp', both: '@tile.sert:press & @tile.sert:bowl' } }));
        xm.files.set('BP/scripts/xp.js', Buffer.from('import { world } from "@minecraft/server";\nimport { translate } from "./t.js";\nexport function show(p, a, b) { p.sendMessage(translate("@common.exp: §g" + a + "/" + b, p)); p.sendMessage(translate("/give @s apple", p)); }\n'));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const en = NS.parseLang(xm.files.get('RP/texts/en_US.lang').toString());
        const ru = NS.parseLang(xm.files.get('RP/texts/ru_RU.lang').toString());
        const kp = [...en.keys()].find(x => /langs\.hints\.press$/.test(x)), kn = [...en.keys()].find(x => /langs\.hints\.need$/.test(x));
        const vals = [...xr.ctx.entries.values()].map(e => e.value);
        check('字典 @引用 / $变量：lang 里改成 %n$s，各语言对应；纯引用条目不提取；代码里的 "@common.exp: " 也当占位',
            en.get(kp) === 'Craft %1$s to view your skills' && ru.get(kp) === 'Создайте %1$s, чтобы увидеть навыки' && en.get(kn) === 'Not enough items (Required: %1$s)'
            && ![...en.keys()].some(x => /hints\.(alias|both)$/.test(x)) && !vals.some(v => /@/.test(v)) && vals.includes('%1$s: §g%2$s/%3$s'), JSON.stringify(vals.filter(v => /%|@/.test(v))));
    }
    {
        // RPG：作者把字典也导出到了资源包 lang（同路径键、或 entity.<id>.name 这类游戏命名）→ 直接沿用，不新建重复键
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const dict = (o) => Buffer.from('export { Dictionary };\nconst Dictionary = ' + JSON.stringify(o, null, 2) + ';\n');
        xm.files.set('BP/scripts/langs/en.js', dict({ achievements: { wood: { name: 'Chop some wood' } }, mobs: { 'sert:bear': 'Brown Bear' }, tile: { 'sert:press': 'Press' }, ui: { open: 'Open the menu', close: 'Close the menu', back: 'Go back' } }));
        xm.files.set('BP/scripts/langs/ru.js', dict({ achievements: { wood: { name: 'Добыть дерево' } }, mobs: { 'sert:bear': 'Бурый медведь' }, tile: { 'sert:press': 'Пресс' }, ui: { open: 'Открыть меню', close: 'Закрыть меню', back: 'Назад' } }));
        const en0 = (xm.files.get('RP/texts/en_US.lang') || '').toString();
        xm.files.set('RP/texts/en_US.lang', Buffer.from(en0 + '\nachievements.wood.name=Chop some wood\nentity.sert:bear.name=Brown Bear\ntile.sert:press.name=Press\n'));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const ks = [...xr.ctx.entries.keys()];
        const en = NS.parseLang(xm.files.get('RP/texts/en_US.lang').toString());
        check('字典条目与资源包 lang 已有键（同路径 / entity.<id>.name / tile.<id>.name）同内容时沿用，不新建重复键',
            !ks.some(k => /achievements\.wood|sert:bear|sert:press/.test(k)) && ks.some(k => /langs\.ui\.open$/.test(k)) && ![...en.keys()].some(k => /^script\..*(achievements\.wood|sert:bear|sert:press)/.test(k)), JSON.stringify(ks));
    }
    {
        // 原版物品 / 生物名：改用游戏自带的翻译键（英文一致才用）
        const V = NS.vanillaKeyFor;
        check('原版名称对照：ID / 旧式写法 → 游戏自带键，英文不一致不替换',
            V('minecraft:iron_sword', 'item', 'Iron Sword') === 'item.iron_sword.name' && V('appleEnchanted', 'item', 'Enchanted Golden Apple') === 'item.appleEnchanted.name'
            && V('minecraft:zombie', 'entity', 'Zombie') === 'entity.zombie.name' && V('minecraft:iron_sword', 'item', 'Super Sword') === null && V('sert:press', 'item', 'Press') === null);
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const dict = (o) => Buffer.from('export { Dictionary };\nconst Dictionary = ' + JSON.stringify(o, null, 2) + ';\n');
        xm.files.set('BP/scripts/langs/en.js', dict({ items: { 'minecraft:apple': 'Apple', 'minecraft:iron_sword': 'Old Blade' }, mobs: { 'minecraft:zombie': 'Zombie' }, ui: { open: 'Open the menu', close: 'Close the menu', back: 'Go back' } }));
        xm.files.set('BP/scripts/langs/ru.js', dict({ items: { 'minecraft:apple': 'Яблоко', 'minecraft:iron_sword': 'Старый клинок' }, mobs: { 'minecraft:zombie': 'Зомби' }, ui: { open: 'Открыть меню', close: 'Закрыть меню', back: 'Назад' } }));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const ks = [...xr.ctx.entries.keys()];
        const reg = [...xm.files.entries()].filter(([p2]) => /langs\/en\.js$/.test(p2)).map(([, b]) => b.toString()).join('');
        check('  └ 字典里的原版名称不新建键，运行时映射到 item.apple.name / entity.zombie.name；改过名的照常提取',
            !ks.some(k => /minecraft:(apple|zombie)/.test(k)) && ks.some(k => /minecraft:iron_sword/.test(k)) && /"item\.apple\.name"/.test(reg) && /"entity\.zombie\.name"/.test(reg));
    }
    {
        // 大型整合包：om(id) 把 ID 拼成英文名（"minecraft:iron_sword" → "Iron Sword"），运行时按 ID 映射翻译键
        const src = 'import { world } from "@minecraft/server";\nfunction om(e){return(e.split(":").pop()??e).split("_").filter(Boolean).map(a=>a.charAt(0).toUpperCase()+a.slice(1)).join(" ")}\nconst nm = (id) => id.replace("x:", "").split("_").map(w => w[0].toUpperCase() + w.slice(1)).join(" ");\nexport function f(p, id) { p.sendMessage(`Added ${om(id)} to the filter.`); p.sendMessage(nm(id)); }\n';
        const ch = new NS.ExtractContext({});
        const out = NS.processScript(src, 'scripts/h.js', ch, { injectRuntime: true, runtimeKey: '__ADDON_I18N_h', idKeys: () => new Map([['x:ruby_gem', 'item.x:ruby_gem.name']]) }).content;
        const rt = new Function(out.slice(0, out.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const body = out.slice(out.indexOf('// ---- end i18n runtime ----'));
        const nameOf = new Function('__i18n', body.split('\n').find(l => l.startsWith('function om')) + '\nreturn om;')(rt);
        const n1 = nameOf('minecraft:iron_sword');
        rt.H('x:ruby_gem', 'Ruby Gem');
        check('把 ID 拼成英文名的函数：返回值套 H(id, …)，运行时原版 ID → 游戏自带键、自定义 ID → 包里的键',
            n1 === 'Iron Sword' && JSON.stringify(rt.M('Iron Sword')) === '{"rawtext":[{"translate":"item.iron_sword.name"}]}' && /"translate":"item\.x:ruby_gem\.name"/.test(JSON.stringify(rt.M('Ruby Gem')))
            && (out.match(/__i18n\.H\(/g) || []).length === 2 && /return __i18n\.H\(e,/.test(out));
        check('  └ 运行时升级时保留 regIds 登记', NS.upgradeRuntime(out.replace(', FUZZY_MAX = 600', '')).includes('__i18n.regIds('));
    }
    {
        // RPG：作者自己的 ActionFormData 包装类（本地导入），内部拼字符串再调原生表单 → 只在原生调用处翻译，避免 [object Object]
        const ui = 'import * as uiDef from "@minecraft/server-ui";\nexport class ActionFormData {\n  constructor() { this.#form = new uiDef.ActionFormData(); }\n  #form\n  title(text) { this.#form.title("§r" + text + "§c§u§s§f§o§r§m"); return this; }\n  body(text) { this.#form.body(text); return this; }\n  button(text, icon) { this.#form.button("§p§a§s§s§r" + text, icon); return this; }\n}\n';
        const use = 'import { ActionFormData } from "./ui.js";\nimport * as f from "./functions.js";\nexport function open(p) { const menu = new ActionFormData(); menu.title(f.translate("@quest.title", p)); menu.body("Choose the category you like"); menu.button("Back to the menu"); }\n';
        const nat = 'import { ActionFormData } from "@minecraft/server-ui";\nexport function w(p) { const menu = new ActionFormData().title("Welcome to the addon"); menu.body("Thank you for downloading"); menu.button("Already played"); }\n';
        const cw = new NS.ExtractContext({});
        const oUi = NS.processScript(ui, 'scripts/ui.js', cw, { injectRuntime: true, collidingMethods: new Set(['title', 'body', 'button']) }).content;
        const oUse = NS.processScript(use, 'scripts/use.js', cw, { injectRuntime: true, collidingMethods: new Set(['title', 'body', 'button']) }).content;
        const oNat = NS.processScript(nat, 'scripts/nat.js', cw, { injectRuntime: true, runtimeKey: '__ADDON_I18N_wrap', collidingMethods: new Set(['title', 'body', 'button']) }).content;
        check('作者的同名表单包装类：调用处不包 M（避免 [object Object]），包装类内部的原生 this.#form 调用照常翻译',
            /this\.#form\.title\(\{"rawtext"|this\.#form\.title\(__i18n/.test(oUi) && /this\.#form\.body\(__i18n\.M/.test(oUi) && /this\.#form\.button\(\{"rawtext"|this\.#form\.button\(__i18n/.test(oUi)
            && !/menu\.(title|body|button)\(__i18n/.test(oUse) && /menu\.body\(\{"rawtext"|menu\.body\(__i18n/.test(oNat) && /menu\.button\(\{"rawtext"|menu\.button\(__i18n/.test(oNat), oUse + '\n' + oNat);
        // 运行时：作者按宽度自动换行、多条动作栏用 "§r\n" 拼在一起
        const rt = new Function(oNat.slice(0, oNat.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        rt.reg([['To select bait, take it in your hand and click on a block. Then select the desired fishing rod', 'k.bait'], ['I am new here', 'k.new']], []);
        const wrapped = 'To select bait, take it in your hand and click on a block. Then select the\ndesired fishing rod';
        check('运行时：自动换行过的文字还原换行再匹配；"§r\\n" 分隔的多条逐条翻译', JSON.stringify(rt.M(wrapped)) === '{"rawtext":[{"translate":"k.bait"}]}'
            && JSON.stringify(rt.M(wrapped + '§r\nI am new here')) === '{"rawtext":[{"translate":"k.bait"},{"text":"§r\\n"},{"translate":"k.new"}]}');
    }
    {
        // RPG 第二轮：两个类都有 #form（一个原生、一个作者包装类）；setLore 在 2.2.0+ 可用 RawMessage；运行时排版 / 颜色 / 句点
        const ui = 'import * as uiDef from "@minecraft/server-ui";\nclass Base { constructor() { this.#form = new uiDef.ActionFormData(); } #form\n  button(t) { this.#form.button("§r" + t); } }\nexport class ActionFormData { constructor() { this.#form = new Base(); } #form\n  button(t) { this.#form.button(t); return this; } }\nexport function lore(item, lines) { item.setLore(lines); item.setLore(["Sharp blade of the north"]); }\n';
        const cx = new NS.ExtractContext({});
        const o1 = NS.processScript(ui, 'scripts/ui.js', cx, { injectRuntime: true, runtimeKey: '__ADDON_I18N_r2', rawLore: true, collidingMethods: new Set(['button']) }).content;
        const o2 = NS.processScript(ui, 'scripts/ui2.js', new NS.ExtractContext({}), { injectRuntime: true, runtimeKey: '__ADDON_I18N_r2b', collidingMethods: new Set(['button']) }).content;
        check('同名私有字段 #form 按类区分：只有原生表单那个类的调用翻译；setLore 在 2.2.0+ 走 RawMessage，旧版本仍列入无法本地化',
            /class Base[^]*this\.#form\.button\(\{"rawtext"|class Base[^]*this\.#form\.button\(__i18n/.test(o1) && /return this; \}/.test(o1) && /class ActionFormData[^}]*\{[^}]*\}[^]*button\(t\) \{ this\.#form\.button\(t\); return this;/.test(o1)
            && /setLore\(__i18n\.MA\(lines\)\)/.test(o1) && /setLore\(\[\{"rawtext"/.test(o1) && !/setLore\(__i18n/.test(o2));
        const rt = new Function(o1.slice(0, o1.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        rt.reg([['Guidebook To Magic', 'k.g'], ['§eMagic connector', 'k.c']], [['k.d', ['You will receive: ', ''], null]]);
        const body = 'textures/ui/bar.png'.padEnd(100, '\t') + '0/14'.padEnd(100, '\t') + 'You will receive: Guidebook To Magic, §eMagic connector';
        const r = JSON.stringify(rt.M(body));
        check('运行时：制表符排版的正文只翻最后一段；列表里被分隔符吃掉的颜色码补回再找',
            r.startsWith('{"rawtext":[{"text":"textures/ui/bar.png\\t') && /"translate":"k\.d"/.test(r) && /"translate":"k\.g"/.test(r) && /\{"text":", "\},\{"translate":"k\.c"\}/.test(r), r.slice(-300));
    }
    {
        // 包里原有、目标语言还没有译文的键（item.sert:hogweed）也要进翻译表；"A & B" 按列表逐项翻译
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const en0 = (xm.files.get('RP/texts/en_US.lang') || '').toString();
        xm.files.set('RP/texts/en_US.lang', Buffer.from(en0 + '\nitem.sert:hogweed=Hogweed\n'));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN'] }, () => {});
        const csv = String(xr.workbook['strings.csv']), src = String(Object.entries(xr.workbook).find(([n]) => /^source_/.test(n))[1]);
        check('翻译表包含包里原有、目标语言还没有译文的键', /item\.sert:hogweed,Hogweed,[^,]*,existing/.test(csv) && /item\.sert:hogweed=Hogweed/.test(src));
        const cl = new NS.ExtractContext({});
        const o = NS.processScript('import { world } from "@minecraft/server";\nexport function f(p, a) { p.sendMessage(a); }\n', 'scripts/amp.js', cl, { injectRuntime: true, runtimeKey: '__ADDON_I18N_amp' }).content;
        const rt = new Function(o.slice(0, o.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        rt.reg([['Press', 'k.p'], ['Grinding Bowl', 'k.g']], []);
        check('运行时：“A & B” 两项都认识时逐项翻译', JSON.stringify(rt.M('Press & Grinding Bowl')) === '{"rawtext":[{"translate":"k.p"},{"text":" & "},{"translate":"k.g"}]}' && rt.M('Tom & Jerry') === 'Tom & Jerry');
    }
    {
        // 方块藏在创造栏，但有可见物品通过 block_placer + replace_block_item 代替它出现（RPG 的 sert:pink_lotus_waterlily）
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        xm.files.set('BP/blocks/lily.json', Buffer.from(JSON.stringify({ format_version: '1.21.90', 'minecraft:block': { description: { identifier: 'sert:lily', menu_category: { category: 'none' } }, components: { 'minecraft:display_name': 'Lily pad with lotus' } } })));
        xm.files.set('BP/blocks/ghost.json', Buffer.from(JSON.stringify({ format_version: '1.21.90', 'minecraft:block': { description: { identifier: 'sert:ghost', menu_category: { category: 'none' } }, components: { 'minecraft:display_name': 'Ghost Block' } } })));
        xm.files.set('BP/items/lily.json', Buffer.from(JSON.stringify({ format_version: '1.21.90', 'minecraft:item': { description: { identifier: 'sert:lily_item', menu_category: { category: 'nature' } }, components: { 'minecraft:block_placer': { block: 'sert:lily', replace_block_item: true } } } })));
        const en0 = (xm.files.get('RP/texts/en_US.lang') || '').toString();
        xm.files.set('RP/texts/en_US.lang', Buffer.from(en0 + '\nitem.sert:lily_item=Lily pad\n'));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN'] }, () => {});
        const vals = [...xr.ctx.entries.values()].map(e => e.value);
        const zh = xm.files.get('RP/texts/zh_CN.lang').toString();
        check('隐藏方块有可见物品代替出现时：方块名照常提取、物品键照常补全；真正隐藏的仍跳过',
            vals.includes('Lily pad with lotus') && !vals.includes('Ghost Block') && /item\.sert:lily_item=Lily pad/.test(zh), JSON.stringify(vals.slice(-5)));
    }
    {
        const cm = new NS.ExtractContext({}); cm.sayMode = 'tellraw';
        const me = NS.translateCommand('/me waves at @p warmly', cm, 'cmd.me', 'f', { sender: { text: 'Guide' } }).cmd;
        check('/me → tellraw，保留 “* 发送者 消息” 格式', me === '/tellraw @a {"rawtext":[{"text":"* "},{"text":"Guide"},{"text":" "},{"translate":"cmd.me","with":{"rawtext":[{"selector":"@p"}]}}]}' && [...cm.entries.values()][0].value === 'waves at %1$s warmly', me);
    }
    {
        // 大型整合包：名称里引用了别的键（%tile.x.name、%potion.wither），只把自己的文字换成 %新键
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        xm.files.set('BP/blocks/spikes.json', Buffer.from(JSON.stringify({ format_version: '1.21.90', 'minecraft:block': { description: { identifier: 'demo:spikes' }, components: { 'minecraft:display_name': '%tile.demo.spikes.name\n§7§c%potion.wither II (0:05)§r\n§9Pack Name' } } })));
        xm.files.set('BP/blocks/only.json', Buffer.from(JSON.stringify({ format_version: '1.21.90', 'minecraft:block': { description: { identifier: 'demo:only' }, components: { 'minecraft:display_name': '%tile.demo.only.name\n§7%potion.wither II' } } })));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const dn = JSON.parse(xm.files.get('BP/blocks/spikes.json').toString())['minecraft:block'].components['minecraft:display_name'];
        const d2 = JSON.parse(xm.files.get('BP/blocks/only.json').toString())['minecraft:block'].components['minecraft:display_name'];
        const vals = [...xr.ctx.entries.values()].map(e => e.value);
        check('名称里引用了别的 %键：引用原样保留，只把自己的文字换成 %新键；只有引用的不动',
            dn === '%tile.demo.spikes.name\n§7§c%potion.wither II (0:05)§r\n§9%tile.demo.spikes.name.text' && vals.includes('Pack Name') && !vals.some(v => /%tile|%potion/.test(v)) && d2 === '%tile.demo.only.name\n§7%potion.wither II', JSON.stringify(dn));
    }
    {
        // 百分号：带参数的值 % → %%、已有的 %% 不再翻倍；不带参数的值 %% → %
        const cp = new NS.ExtractContext({});
        NS.processScript('import { world } from "@minecraft/server";\nexport function f(p, a) { p.sendMessage("Full 100% safe now"); p.sendMessage("Chance: " + a + "% to win"); p.sendMessage("Rate 50%% done here"); p.sendMessage(`Bonus ${a}%% extra power`); p.sendMessage("Keep %%s as written"); p.sendMessage("Special chance: " + a + "% (train 20% → 80%)."); }\n', 'scripts/pct.js', cp, { injectRuntime: true, runtimeKey: '__ADDON_I18N_pct' });
        const pv = [...cp.entries.values()].map(e => e.value);
        check('百分号：插值后面的 % 留在参数里；句子里其余的 % 不再写成 %%；已转义的 %% 不翻倍', JSON.stringify(pv) === JSON.stringify(['Full 100% safe now', 'Chance: %1$s to win', 'Rate 50% done here', 'Bonus %1$s%% extra power', 'Keep %%s as written', 'Special chance: %1$s (train 20% → 80%).']), JSON.stringify(pv));
    }
    {
        // 大型整合包：界面用 (#title_text = 'Magic') 判断显示哪个自定义界面；manifest 的包设置 / 子包名称
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        xm.files.set('RP/ui/server_form.json', Buffer.from(JSON.stringify({ namespace: 'server_form', panel: { type: 'panel', bindings: [{ binding_name: '#title_text' }, { binding_type: 'view', source_property_name: "((#title_text = 'Magic Quests') or (#title_text = 'The End'))", target_property_name: '#visible' }], controls: [{ lbl: { type: 'label', text: 'Magic Quests' } }, { lbl2: { type: 'label', text: 'Choose your path wisely' } }] } })));
        xm.files.set('BP/scripts/q.js', Buffer.from('import { ActionFormData } from "@minecraft/server-ui";\nexport function q(p, t) { new ActionFormData().title("Magic Quests").body("Pick a quest to start").button("The End").show(p); new ActionFormData().title(t).show(p); }\n'));
        const man = NS.parseJsonLenient(xm.files.get('RP/manifest.json').toString());
        man.settings = [{ type: 'label', text: 'Health bar settings' }, { type: 'dropdown', name: 'x:health', text: 'Show health bars', options: [{ name: 'off', text: 'Never shown' }, { name: 'on', text: 'Always shown' }], default: 'off' }, { type: 'toggle', name: 'x:keyed', text: 'br.settings.keyed', default: true }];
        man.subpacks = [{ folder_name: 'a', name: 'Custom Visuals (Default)', memory_performance_tier: 0 }];
        xm.files.set('RP/manifest.json', Buffer.from(JSON.stringify(man)));
        const xr = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const ui = JSON.parse(xm.files.get('RP/ui/server_form.json').toString());
        const js = xm.files.get('BP/scripts/q.js').toString();
        const m2 = JSON.parse(xm.files.get('RP/manifest.json').toString());
        const rpEn = NS.parseLang(xm.files.get('RP/texts/en_US.lang').toString());
        check('界面里拿来比较的文字：脚本标题、按钮保持原文（界面里只显示的标签照常翻译），其他照常翻译',
            ui.panel.controls[0].lbl.text !== 'Magic Quests' && ui.panel.controls[1].lbl2.text !== 'Choose your path wisely' && /\.title\("Magic Quests"\)/.test(js) && /\.button\("The End"\)/.test(js) && /\.body\(\{"rawtext"/.test(js) && /__i18n\.keep\(\[/.test(js));
        check('manifest：包设置 text 换成本包键（选项也是），已是键的不动；子包名称列入需人工处理',
            m2.settings[0].text === 'pack.settings.0' && m2.settings[1].text === 'pack.settings.health' && m2.settings[1].options[1].text === 'pack.settings.health.on' && m2.settings[2].text === 'br.settings.keyed'
            && rpEn.get('pack.settings.health') === 'Show health bars' && xr.ctx.untranslatable.some(u => u.text === 'Custom Visuals (Default)' && /子包/.test(u.where)), JSON.stringify(m2.settings));
        const rt = new Function(js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        rt.reg([['The End', 'k.end'], ['Some text here', 'k.s']], []);
        check('  └ 运行时 keep：比较用的文字不翻译', rt.M('The End') === 'The End' && rt.M('§lThe End§r') === '§lThe End§r' && JSON.stringify(rt.M('Some text here')) === '{"rawtext":[{"translate":"k.s"}]}');
    }
    {
        // 大型整合包：准星方块名（WAILA）"inspecting:" 前缀 + gy() 拼的英文名；界面悬停提示 #hover_text
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        xm.files.set('RP/ui/waila.json', Buffer.from(JSON.stringify({ namespace: 'waila', w: { type: 'label', text: '#t', bindings: [{ binding_type: 'view', source_property_name: "(#title_text - 'inspecting:')", target_property_name: '#t' }] }, lock: { 'hover@common.hover_text': { property_bag: { '#hover_text': 'Upgrade Accessory Bag to Unlock' } } } })));
        xm.files.set('BP/scripts/w.js', Buffer.from('import { world } from "@minecraft/server";\nfunction WN(w){return w.charAt(0).toUpperCase()+w.slice(1)}\nfunction gy(e){if(!e)return"";return String(e).replace(/^[^:]+:/,"").replace(/[._\\-]+/g," ").trim().split(/\\s+/).filter(Boolean).map(WN).join(" ")}\nexport function show(p, b) { p.runCommand(`titleraw @s title ${JSON.stringify({rawtext:[{text:"inspecting:§e§n§t" + gy(b) + "\\n§9§oMinecraft"}]})}`); }\n'));
        const xres = await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const js = xm.files.get('BP/scripts/w.js').toString();
        const ui = JSON.parse(xm.files.get('RP/ui/waila.json').toString());
        check('界面悬停提示 #hover_text 保持原文、列进需人工翻译（游戏不翻译它，写键会显示键名）', ui.lock['hover@common.hover_text'].property_bag['#hover_text'] === 'Upgrade Accessory Bag to Unlock'
            && xres.ctx.untranslatable.some(u => u.text === 'Upgrade Accessory Bag to Unlock'));
        const head = js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '');
        const rt = new Function(head + '\nreturn __i18n;')();
        const body = js.slice(js.indexOf('// ---- end i18n runtime ----'));
        const gy = new Function('__i18n', body.split('\n').filter(l => /^function (WN|gy)/.test(l)).join('\n') + '\nreturn gy;')(rt);
        const r = JSON.stringify(rt.T('inspecting:§e§n§t' + gy('minecraft:allium')));
        check('拼英文名的函数（replace(/[._-]+/g," ") + map(WN)）也套 H；"inspecting:" 前缀保留、后面的名字翻译成游戏键', /__i18n\.H\(e,/.test(js) && /"text":"inspecting:"/.test(r) && /"translate":"tile\.red_flower\.allium\.name"/.test(r), r);
    }
    {
        // 固定写入简体中文：掉落物名字标签 = k5e(itemStack)（拼英文名）→ 运行时按 ID 找键，再用中文译文拼成纯文字
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        xm.files.set('BP/scripts/drop.js', Buffer.from('import { world } from "@minecraft/server";\nfunction k5e(e){let t=e.typeId.replace(/^[^:]+:/,"");return t.split(/[_ ]+/).map(i=>i.charAt(0).toUpperCase()+i.slice(1)).join(" ")}\nexport function label(ent, st, n) { ent.nameTag = `${k5e(st)} §6x${n}`; ent.nameTag = k5e(st); }\nexport function hi(p) { p.sendMessage("Your bag is now full"); }\n'));
        const run = async (o) => { const m = new MemFS([...xm.files]); await NS.runPipeline(m, { baseName: 'fixture', ...o }, () => {}); return m.files.get('BP/scripts/drop.js').toString(); };
        const off = await run({});
        const on = await run({ bakeZh: true, bakeLang: new Map([['script.drop.sendmessage', '你的背包满了']]) });
        check('固定写入简体中文：默认不改名字标签；开启后名字标签套 B()，写入用到的键的中文', !/__i18n\.B\(/.test(off) && /nameTag = __i18n\.B\(/.test(on) && /__i18n\.bake\(/.test(on) && /"item\.iron_sword\.name":"铁剑"/.test(on) && /"script\.drop\.sendmessage":"你的背包满了"/.test(on));
        const rt = new Function(on.slice(0, on.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const k5e = new Function('__i18n', on.split('\n').find(l => l.startsWith('function k5e')) + '\nreturn k5e;')(rt);
        const nm = k5e({ typeId: 'minecraft:iron_sword' });
        check('  └ 运行时：拼出的 “Iron Sword” 写成 “铁剑”，“Iron Sword §6x3” 里的名字也换掉；没有译文的保持原文', rt.B(nm) === '铁剑' && rt.B(`${nm} §6x3`) === '铁剑 §6x3' && rt.B('Unknown Thing') === 'Unknown Thing', rt.B(`${nm} §6x3`));
    }
    for (const [t, isCmd] of [['fill -20 64 -20 20 64 20 stone', true], ['setblock 0 69 -20 stone', true], ['tp ~ ~10 ~', true],
        ['Fill the bucket with water', false], ['Time is up!', false], ['list of items: 3 swords', false]]) {
        check(`命令识别：${t} → ${isCmd ? '命令' : '文本'}`, NS.looksLikeCommand(t) === isCmd);
    }
    {
        const c2 = new NS.ExtractContext({});
        NS.processScript('export function f(p, x) { p.runCommand(`setblock ${x} 69 -20 stone`); const a = ["fill -20 65 -20 20 67 20 dirt"]; const b = `setblock ${x} 69 20 stone`; return [a, b]; }', 'scripts/d.js', c2, {});
        check('脚本中的 fill / setblock 命令（含模板字符串）不登记为文本', c2.entries.size === 0, [...c2.entries.values()].map(e => e.value).join(' / '));
    }

    console.log('\n[4] 该提取的都提取了');
    const item = JSON.parse(out('BP/items/sword.json'))['minecraft:item'].components;
    check('物品名', zh.get(item['minecraft:display_name'].value) === '§6烈焰之剑');
    check('物品 interact_button', zh.get(item['minecraft:interact_button']) === '挥动');
    const gem = JSON.parse(out('BP/items/gem.json'))['minecraft:item'].components;
    check('无名物品补 display_name + 占位名', gem['minecraft:display_name'].value === 'item.tianji:spirit_gem.name' && zh.get('item.tianji:spirit_gem.name') === 'Spirit Gem');
    const blk = JSON.parse(out('BP/blocks/altar.json'))['minecraft:block'];
    check('方块名复用已有键 tile.tianji:altar.name', blk.components['minecraft:display_name'] === 'tile.tianji:altar.name');
    check('  └ zh_CN 写入原文“祭坛”，en_US 保留 “Altar”', zh.get('tile.tianji:altar.name') === '祭坛' && en.get('tile.tianji:altar.name') === 'Altar');
    check('方块 permutations 名称', zh.get(blk.permutations[0].components['minecraft:display_name']) === '激活的祭坛');
    check('合成台 table_name', zh.get(blk.components['minecraft:crafting_table'].table_name) === '合成祭坛');
    check('实体新格式 interact.interactions', zh.get(ent.components['minecraft:interact'].interactions[0].interact_text) === '交易');
    check('component_groups 里的交易界面名', zh.get(ent.component_groups.trader['minecraft:economy_trade_table'].display_name) === '神秘商人');
    check('出生蛋名称占位', zh.has('item.spawn_egg.entity.tianji:merchant.name'));
    const cmds = ent.events.e.queue_command.command;
    check('实体事件 title → titleraw', renderCommand(cmds[0], zh) === 'title @a actionbar 商人出现了！');
    check('实体事件 tellraw 保留 selector', renderCommand(cmds[2], zh) === 'tellraw @a §a欢迎 <selector>');
    const dlg = JSON.parse(out('BP/dialogue/npc.json'))['minecraft:npc_dialogue'].scenes[0];
    check('对话正文（换行拆键）', render(dlg.text, zh) === '你好，旅行者！\n欢迎来到村庄。');
    check('对话 rawtext 按钮', render(dlg.buttons[1].name, zh) === '询问');
    check('对话命令', renderCommand(dlg.buttons[0].commands[0], zh) === '/title @initiator title 再见');
    const fnLines = fn.split('\r\n');
    check('mcfunction title', renderCommand(fnLines[1], zh) === 'title @a title §l游戏开始');
    check('mcfunction execute … run title', renderCommand(fnLines[2].trim(), zh) === 'execute as @a[tag=vip,scores={x=1..}] at @s run title @s subtitle VIP 玩家');
    check('mcfunction tellraw + score', renderCommand(fnLines[3], zh) === 'tellraw @a 倒计时 <score>');
    check('mcfunction 带引号的玩家名目标', renderCommand(fnLines[7], zh) === 'title "Steve Jobs" actionbar Hello there');
    check('动画控制器命令', renderCommand(onEntry[0], zh) === '/title @s actionbar 进入战斗');
    const bpMan = JSON.parse(out('BP/manifest.json'));
    const bpZh = NS.parseLang(out('BP/texts/zh_CN.lang'));
    check('行为包名写入行为包自己的 texts', bpMan.header.name === 'pack.name' && bpZh.get('pack.name') === '天机转盘');
    check('资源包名写入资源包自己的 texts', zh.get('pack.name') === '天机转盘资源包');
    check('languages.json 更新', JSON.parse(out('RP/texts/languages.json')).includes('zh_CN'));
    check('lang 中没有真换行导致的残行', !out('RP/texts/zh_CN.lang').split('\n').some(l => l && !l.startsWith('#') && !l.includes('=')));

    // -----------------------------------------------------------
    console.log('\n[4b] 脚本自带的多语言表');
    const vi = mem.files.has('RP/texts/vi_VN.lang') ? NS.parseLang(out('RP/texts/vi_VN.lang')) : new Map();
    const keyOf = (lang, text) => [...lang].find(([, v]) => v === text)?.[0];
    const kS = keyOf(en, 'Light is electromagnetic radiation visible to the human eye.');
    check('s/v 平行字段：英文进 en_US，越南文进 vi_VN，共用同一个键', kS && vi.get(kS) === 'Ánh sáng là bức xạ điện từ mà mắt người nhìn thấy được.');
    check('  └ 越南文没有作为独立的新键出现在 zh_CN / en_US', ![...zh.values()].includes('Ánh sáng là bức xạ điện từ mà mắt người nhìn thấy được.') && ![...en.values()].includes('Ánh sáng là bức xạ điện từ mà mắt người nhìn thấy được.'));
    check('  └ languages.json 加入 vi_VN', JSON.parse(out('RP/texts/languages.json')).includes('vi_VN'));
    const kW = keyOf(zh, '欢迎来到实验室');
    check('按语言代码分组的字典：zh_CN / en_US 共用键', kW && en.get(kW) === 'Welcome to the lab');
    const kD = keyOf(zh, '一把锋利的剑'), kN = keyOf(zh, 'The sword of the king');
    check('name / desc 语言不同但不是翻译：不合并', kD && kN && kD !== kN && en.get(kD) === '一把锋利的剑');
    check('  └ 给出提示而不是自动合并', res.ctx.warnings.some(w => w.includes('name→en_US') && w.includes('未自动合并')));
    {
        const lore = out('BP/scripts/lore.js');
        const reg = JSON.parse(/\.reg\((\[.*?\]), \[/.exec(lore)[1]);
        const m = new Map(reg);
        check('运行时：英文原文和越南文都能查到同一个键', m.get('Water flows downhill when you place it.') === m.get('Nước chảy xuống dốc khi bạn đặt nó.'));
    }

    const es = mem.files.has('RP/texts/es_ES.lang') ? NS.parseLang(out('RP/texts/es_ES.lang')) : new Map();
    const kL = keyOf(en, 'Light is electromagnetic radiation visible to the human eye.');
    check('不同文件都用 s/v 但语言不同：西语进 es_ES、越南语进 vi_VN，同一个键', es.get(kL) === 'La luz es radiación electromagnética visible para el ojo humano.' && vi.get(kL) === 'Ánh sáng là bức xạ điện từ mà mắt người nhìn thấy được.');
    check('  └ 西语原文没有变成独立的新键', ![...zh.values()].some(v => v.startsWith('La luz es')));
    check('输入归一化表 [/正则/, "how many players"] 不提取', ![...zh.values()].includes('how many players'));
    check('关键词判定的回答文本被提取', [...zh.values()].some(v => v.startsWith('The Protestant Reformation')));
    {
        const csv = res.workbook['input_aliases.csv'] || '';
        const rows = csv.replace(/^\ufeff/, '').split('\r\n').map(l => l.split(','));
        const norm = rows.find(r => r[1] === 'how many players');
        check('导出玩家输入匹配表 input_aliases.csv', !!csv && rows.length === 4);
        check('  └ 归一化：拆出正则里的各个说法，识别出已有 es/fr/en', norm && csv.includes('cuántos jugadores | cuantos jugadores') && /es_ES/.test(norm[5]) && /fr_FR/.test(norm[5]) && /en_US/.test(norm[5]));
        check('  └ 列出缺少的语言并留出补充列', norm && /zh_CN/.test(norm[6]) && rows[0].includes('add_zh_CN'));
        const trig = rows.find(r => r[1].startsWith('The Protestant'));
        check('  └ 触发条目关联到回答的翻译键', trig && trig[2] && zh.get(trig[2]) && zh.get(trig[2]).startsWith('The Protestant'));
        check('  └ chatbot.js 中的正则和关键词保持原样', out('BP/scripts/chatbot.js').includes('/\\b(?:cuántos jugadores|cuantos jugadores|hay alguien más|hay alguien mas|estoy solo)\\b/gi, "how many players"') && out('BP/scripts/chatbot.js').includes('keywords: ["reformation", "luther", "protestant", "church"]'));
    }
    {
        const c4 = new NS.ExtractContext({});
        NS.processScript(`export const D = { es: [{ s: "Light is visible to the human eye.", v: "La luz es visible para el ojo humano." }, { s: "Water flows downhill when you place it.", v: "El agua fluye cuesta abajo cuando la colocas." }],
          vi: [{ s: "Light is visible to the human eye.", v: "Ánh sáng là thứ mắt người nhìn thấy được." }, { s: "Water flows downhill when you place it.", v: "Nước chảy xuống dốc khi bạn đặt nó." }] };`, 'scripts/n.js', c4, {});
        const t = c4.translations.get([...c4.entries.keys()][0]);
        check('外层按语言分组、里面仍是 s/v：英文不会被当成西语/越南语译文', c4.entries.size === 2 && t && t.get('en_US') === 'Light is visible to the human eye.' && t.get('es_ES').startsWith('La luz') && t.get('vi_VN').startsWith('Ánh sáng'));
    }
    {
        // 单句常用词很少的英文（逐句判断会失败），且只有两行
        const c5 = new NS.ExtractContext({});
        NS.processScript(`const DIALOGUE_DATA = [
          {"s":"Sound is vibration traveling through matter as pressure waves.","v":"Le son est une vibration qui voyage à travers la matière sous forme d'ondes de pression.","d":false},
          {"s":"Magnetism is force from moving electric charge.","v":"Le magnétisme est la force générée par une charge électrique en mouvement.","d":false}];`, 'scripts/french.js', c5, {});
        const t5 = c5.translations.get([...c5.entries.keys()][0]);
        check('整列判断语言：常用词很少的英文句子也能识别（s→en_US, v→fr_FR）', c5.entries.size === 2 && t5 && t5.get('fr_FR') && t5.get('fr_FR').startsWith('Le son'));
    }
    {
        // 聊天机器人类包的 locale 文件
        const esL = NS.parseLang(out('RP/texts/es_ES.lang'));
        const kv = (t) => [...en].find(([, v]) => v === t)?.[0];
        check('聊天机器人类包：${name} 占位符 → 句式键（%1$s），西语对应', esL.get(kv('Good afternoon, %1$s.')) === 'Buenas tardes, %1$s.');
        check('聊天机器人类包：短句成对数组（"Ouch!" → "¡Ay!"）', esL.get(kv('Ouch!')) === '¡Ay!');
        check('聊天机器人类包：逐条 .set("英文", "西语")', esL.get(kv('Evening. I\'m listening.')) === 'Buenas noches. Te escucho.');
        check('聊天机器人类包：名称字典（键为英文）', esL.get(kv('ocean monument')) === 'monumento oceánico');
        check('聊天机器人类包：句式规则 正则 → 模板', esL.get(kv('%1$s out of %2$s hearts.')) === '%1$s de %2$s corazones.');
        check('聊天机器人类包：输入归一化表 INPUT_TERMS 不合并、不登记', ![...zh.values()].includes('aldea') && ![...zh.values()].includes('portal del end') && !esL.get(kv('village')));
    }
    {
        const lf = { mode: 'manual', map: new Map(), fileMaps: [['x_lang.js', new Map([['s', 'en_US'], ['v', 'fr_FR']])]] };
        const c3 = new NS.ExtractContext({});
        NS.processScript('export const D = [{ s: "Hello there friend", v: "Salut l\'ami" }];', 'scripts/x_lang.js', c3, { langFields: lf });
        const k = [...c3.entries.keys()][0];
        check('按文件手动指定：x_lang.js:v=fr_FR', c3.translations.get(k)?.get('fr_FR') === "Salut l'ami");
    }
    {
        const src = [
            'function register() {}',
            'const en = { "ui.rate.normal": "Normal", "ui.size.normal": "Normal", "ui.rate.slow": "Slow" };',
            'const ru = { "ui.rate.normal": "Обычная", "ui.size.normal": "Обычный", "ui.rate.slow": "Медленно" };',
            'register("en_US", en);',
            'register("ru_RU", ru);',
            'const first = { en_US: { menu: { open: "Open" } }, ru_RU: { menu: { open: "Открыть" } } };',
            'const second = { en_US: { menu: { open: "Open" } }, ru_RU: { menu: { open: "Открыть меню" } } };',
            'const note = "Keep this sentence visible.";',
        ].join('\n');
        const ctx = new NS.ExtractContext({});
        const file = 'scripts/dict_paths.js';
        NS.processScript(src, file, ctx, {});
        const before = ctx.entries.size;
        NS.processScript(src, file, ctx, {});
        const rows = [...ctx.translations.entries()].map(([key, langs]) => ({ key, en: langs.get('en_US'), ru: langs.get('ru_RU') }));
        const rate = rows.find(row => row.ru === 'Обычная');
        const size = rows.find(row => row.ru === 'Обычный');
        const openMenu = rows.find(row => row.ru === 'Открыть');
        const openOther = rows.find(row => row.ru === 'Открыть меню');
        const slow = rows.filter(row => row.en === 'Slow' && row.ru === 'Медленно');
        check('不同路径的相同英文各自成键', !!(rate && size && rate.key !== size.key && rate.en === 'Normal' && size.en === 'Normal'));
        check('  └ 同一字典条目的各语言共用一个键', slow.length === 1 && rate.ru === 'Обычная' && size.ru === 'Обычный');
        check('  └ 相同属性路径位于不同对象时也分开', !!(openMenu && openOther && openMenu.key !== openOther.key && openMenu.en === 'Open' && openOther.en === 'Open'));
        check('  └ 同一条目再处理一次不另开键', ctx.entries.size === before);
        check('  └ 字典外的普通句子仍只提取一次', [...ctx.entries.values()].filter(entry => entry.value === 'Keep this sentence visible.').length === 1);
    }

    console.log('\n[5] 脚本运行时对比（原脚本 vs 改写后，模拟 @minecraft/server）');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-'));
    const mockServer = `
export const calls = [];
const H = {};
export const world = {
  afterEvents: { playerSpawn: { subscribe: f => (H.spawn = f) } },
  beforeEvents: { chatSend: { subscribe: f => { const prev = H.chat; H.chat = prev ? (e) => { prev(e); f(e); } : f; } } },
  sendMessage: m => calls.push(['world.sendMessage', m]),
  getAllPlayers: () => world.players,
  getDimension: () => ({ runCommand: c => calls.push(['dim.runCommand', c]) }),
  players: [],
};
export const system = { runInterval: f => (H.tick = f), run: f => f() };
export const __H = H;
export function makePlayer(name, money) {
  return {
    name, nameTag: '',
    getDynamicProperty: () => money,
    sendMessage: m => calls.push(['sendMessage', m]),
    runCommand: c => calls.push(['runCommand', c]),
    hasTag: () => true, isOp: () => false,
    onScreenDisplay: { setTitle: (t, o) => calls.push(['setTitle', t, o && o.subtitle]), setActionBar: t => calls.push(['setActionBar', t]) },
  };
}`;
    const mockUi = `
import { calls } from '@minecraft/server';
class Base {
  constructor(kind) { this.kind = kind; }
  _r(m, ...a) { calls.push([this.kind + '.' + m, ...a]); return this; }
  title(t) { return this._r('title', t); } body(t) { return this._r('body', t); }
  button(t) { return this._r('button', t); } button1(t) { return this._r('button1', t); } button2(t) { return this._r('button2', t); }
  toggle(t, o) { return this._r('toggle', t, o && o.tooltip); } slider(t) { return this._r('slider', t); }
  dropdown(t, opts) { return this._r('dropdown', t, ...opts); } textField(t, p, o) { return this._r('textField', t, p, o && o.defaultValue); }
  show() { return Promise.resolve(globalThis.__resp || { canceled: true }); }
}
export class ActionFormData extends Base { constructor() { super('Action'); } }
export class ModalFormData extends Base { constructor() { super('Modal'); } }
export class MessageFormData extends Base { constructor() { super('Message'); } }`;
    const driver = `
import { calls, world, __H, makePlayer } from '@minecraft/server';
const main = await import('./scripts/main.js');
await import('./scripts/chatbot.js');
const p = makePlayer('Alex', 120);
world.players = [p];
__H.spawn({ player: p, initialSpawn: true });
globalThis.__resp = { canceled: false, selection: 0 };
await main.openShop(p);
globalThis.__resp = { canceled: false, selection: 1 };
await main.openShop(makePlayer('Bob', 10));
await main.settings(p);
await main.confirm(p);
await main.menu(p);
__H.tick();
main.broadcast();
__H.chat({ message: '¿Cuántos jugadores hay?', sender: p });
__H.chat({ message: 'what was the reformation', sender: p });
console.log(JSON.stringify(calls));`;
    const setup = (name, files) => {
        const d = path.join(tmp, name);
        for (const [rel, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
            fs.writeFileSync(path.join(d, rel), content);
        }
        fs.mkdirSync(path.join(d, 'node_modules/@minecraft/server'), { recursive: true });
        fs.mkdirSync(path.join(d, 'node_modules/@minecraft/server-ui'), { recursive: true });
        fs.writeFileSync(path.join(d, 'node_modules/@minecraft/server/package.json'), '{"type":"module","main":"index.js"}');
        fs.writeFileSync(path.join(d, 'node_modules/@minecraft/server-ui/package.json'), '{"type":"module","main":"index.js"}');
        fs.writeFileSync(path.join(d, 'node_modules/@minecraft/server/index.js'), mockServer);
        fs.writeFileSync(path.join(d, 'node_modules/@minecraft/server-ui/index.js'), mockUi);
        fs.writeFileSync(path.join(d, 'package.json'), '{"type":"module"}');
        fs.writeFileSync(path.join(d, 'driver.js'), driver);
        return JSON.parse(execFileSync('node', [path.join(d, 'driver.js')], { cwd: d }).toString());
    };
    const scripts = (get) => Object.fromEntries(['main', 'data', 'menu', 'chatbot'].map(n => [`scripts/${n}.js`, get(`BP/scripts/${n}.js`)]));
    const origCalls = setup('orig', scripts(p => before.get(p).toString()));
    const newCalls = setup('new', scripts(out));

    const show = (c, lang) => c.map((x, i) => {
        if (i === 0) return x;
        if (/runCommand/.test(c[0]) && typeof x === 'string') return renderCommand(x, lang);
        return render(x, lang);
    }).join(' | ');
    check(`调用次数一致（${origCalls.length}）`, origCalls.length === newCalls.length);
    let same = 0;
    const diffs = [];
    origCalls.forEach((c, i) => {
        const a = show(c, zh), b = show(newCalls[i] || [], zh);
        if (a === b) same++; else diffs.push(`原: ${a}\n      新: ${b}`);
    });
    check(`改写后用 zh_CN 渲染与原脚本显示完全一致（${same}/${origCalls.length}）`, diffs.length === 0, diffs.join('\n      '));
    const raw = newCalls.filter(c => !/runCommand/.test(c[0])).flatMap(c => c.slice(1)).filter(x => typeof x === 'string' && NS.hasCJK(x));
    check('没有残留未翻译的中文纯字符串参数', raw.length === 0, raw.join(' / '));

    // 模拟一份“英文翻译”：所有值包上 EN(...)，确认动态数据也走翻译
    const fake = new Map([...zh].map(([k, v]) => [k, v.startsWith('%1$s') && v.length < 6 ? v : `EN(${v})`]));
    console.log('\n  模拟翻译后的玩家视角（节选）：');
    newCalls.slice(0, 40).forEach(c => {
        const s = show(c, fake);
        if (/EN\(/.test(s)) console.log('    ' + s.replace(/\n/g, '⏎'));
    });
    const buy = newCalls.find(c => c[0] === 'sendMessage' && JSON.stringify(c[1]).includes('sendmessage_1'));
    check('动态数据（商店商品名）在句式中也被翻译', buy && render(buy[1], fake) === '§aEN(购买成功：EN(钻石剑) ×1)', buy && render(buy[1], fake));
    const welcome = newCalls.find(c => c[0] === 'world.sendMessage');
    check('变量传递的拼接句式通过运行时匹配翻译', welcome && render(welcome[1], fake) === 'EN(欢迎 Alex 加入服务器)', welcome && render(welcome[1], fake));
    const menuTitle = newCalls.find(c => c[0] === 'Action.title' && JSON.stringify(c[1]).includes('script.main.str'));
    check('自定义 Menu 类经 this.form.title() 也被翻译（§l 前缀剥离）', menuTitle && render(menuTitle[1], fake) === '§lEN(自定义菜单)', menuTitle && JSON.stringify(menuTitle[1]));
    const bc = newCalls.find(c => c[0] === 'dim.runCommand');
    check('数组里的命令在运行时转换为 titleraw', bc && renderCommand(bc[1], fake) === 'title @a title EN(服务器即将重启)', bc && bc[1]);

    const botReplies = newCalls.filter(c => c[0] === 'sendMessage').slice(-2).map(c => render(c[1], zh));
    check('聊天机器人类包：西语提问经正则归一化后仍触发正确回答（已翻译）', botReplies[0] === 'There are a few players online right now.' && botReplies[1].startsWith('The Protestant Reformation'), botReplies.join(' / '));
    fs.rmSync(tmp, { recursive: true, force: true });

    // -----------------------------------------------------------
    console.log('\n[6] 世界存档（test/world-fixture，含个人 Xbox ID，不提交到仓库；不存在时跳过）');
    if (fs.existsSync(path.join(__dirname, 'world-fixture', 'db', 'CURRENT'))) {
        const wm = new MemFS(readDir(path.join(__dirname, 'world-fixture')));
        const wr = await NS.runWorldPipeline(wm, { baseName: 'test', listCommandBlockNames: true }, () => {});
        const dbf = new Map([...wm.files].filter(([p]) => p.startsWith('db/')).map(([p, v]) => [p.slice(3), new Uint8Array(v)]));
        const db = await NS.LevelDB.openDb(dbf);
        const tags = db.entries().flatMap(e => {
            const k = e.key;
            const nb = ((k.length === 9 || k.length === 13) && k[k.length - 1] === 49) || String.fromCharCode(...k.subarray(0, 11)) === 'actorprefix';
            return nb ? NS.NBT.readAll(e.value).map(t => t.v) : [];
        });
        const G = NS.NBT.getStr, C = NS.NBT.child;
        const wl = NS.parseLang(wm.files.get('resource_packs/world_texts/texts/zh_CN.lang'));
        const rr = (s) => render(JSON.parse(s), wl);
        const sign = tags.find(c => G(c, 'id') === 'Sign');
        check('告示牌正反面 → rawtext 翻译键', rr(G(C(sign, 'FrontText').v, 'Text')) === '这是一条测试文本' && rr(G(C(sign, 'BackText').v, 'Text')) === '这也是一条测试文本');
        const hang = tags.find(c => G(c, 'id') === 'HangingSign');
        check('悬挂告示牌（含小写单词 hello）', rr(G(C(hang, 'FrontText').v, 'Text')) === '你好' && rr(G(C(hang, 'BackText').v, 'Text')) === 'hello');
        const cmds = tags.filter(c => G(c, 'id') === 'CommandBlock').map(c => G(c, 'Command'));
        check('命令方块 title / titleraw → 翻译键', cmds.filter(c => c.startsWith('/titleraw') && c.includes('"translate"')).length === 2);
        const tr = cmds.filter(c => /^\/?tellraw @a /.test(c)).map(c => JSON.parse(c.slice(c.indexOf('{'))));
        check('命令方块 say / tell → tellraw，发送者用方块名（名字也换成翻译键）', tr.length === 2 && tr.every(j => rr(JSON.stringify({ rawtext: [j.rawtext[3]] })) === '这是一条测试文本') && tr.some(j => (j.rawtext[1].translate && rr(JSON.stringify({ rawtext: [j.rawtext[1]] })) === 'say') || j.rawtext[1].text === '@') && !cmds.some(c => /^\/?(say|tell) /.test(c)));
        const npc = tags.find(c => G(c, 'identifier') === 'minecraft:npc');
        const acts = JSON.parse(G(npc, 'Actions'));
        check('NPC 名字、正文、按钮 → 翻译键', rr(G(npc, 'RawtextName')) === '你好,claude' && rr(G(npc, 'InterativeText')) === '这是一条测试文本' && rr(acts[0].button_name) === '这是一条测试文本');
        check('NPC 按钮命令保持不变', acts[0].data[0].cmd_line === '/give @a command_block');
        {
            // 世界名称：列在需人工处理最前面，修改后写回 level.dat 的 LevelName 和 levelname.txt
            const nm = new MemFS(readDir(path.join(__dirname, 'world-fixture')));
            const ns = await NS.openWorld(nm, {}, () => {});
            const u0 = ns.ctx.untranslatable[0];
            ns.setValue(u0.ref, '我的测试世界');
            await ns.build(nm, () => {});
            const lvb = nm.files.get('level.dat');
            const lt = NS.NBT.readAll(new Uint8Array(lvb).subarray(8));
            check('世界名称可修改：写回 level.dat 的 LevelName 和 levelname.txt', /世界名称/.test(u0.where) && NS.NBT.getStr(lt[0].v, 'LevelName') === '我的测试世界' && String(nm.files.get('levelname.txt')) === '我的测试世界');
        }
        {
            const sx = await NS.openWorld(new MemFS(readDir(path.join(__dirname, 'world-fixture'))), { listCommandBlockNames: true }, () => {});
            const sd = await NS.openWorld(new MemFS(readDir(path.join(__dirname, 'world-fixture'))), {}, () => {});
            check('默认不列出命令方块名称（转换前选项可开启）', !sd.ctx.untranslatable.some(u => u.where === '命令方块名称') && sd.ctx.untranslatable.filter(u => u.where === '方块名称').length === sx.ctx.untranslatable.filter(u => u.where === '方块名称').length && sx.ctx.untranslatable.some(u => u.where === '命令方块名称'));
            const n0 = sx.workbook()['untranslatable.csv'].split('\n').filter(l => l.includes('命令方块名称')).length;
            sx.hiddenCats.add('命令方块名称');
            const csv1 = sx.workbook()['untranslatable.csv'];
            check('取消勾选“命令方块名称”后不进入导出的待翻译表', n0 === 2 && !csv1.includes('命令方块名称') && csv1.includes('方块名称') && NS.worldCategoryOf({ where: '命令方块名称' }) === '命令方块名称');
        }
        check('命名的命令方块：名称列入需人工翻译', wr.ctx.untranslatable.filter(u => u.where === '命令方块名称').map(u => u.text).sort().join() === 'say,titleraw');
        check('箱子名、物品名、书名、盔甲架名记入报告', ['也许能修改这个名字', '也许你能改变这个物品的名字', '你能改书名吗？', '能改nametag吗？'].every(t => wr.ctx.untranslatable.some(u => u.text === t)));
        const chest = tags.find(c => G(c, 'id') === 'Chest');
        const pg = NS.NBT.toPlain(10, chest).Items[1].tag.pages[0].text;
        check('成书正文 → 翻译键（游戏内实测有效）', rr(pg) === '当然，这也是一条测试文本' && pg.length <= 256 && !wr.ctx.untranslatable.some(u => u.text === '当然，这也是一条测试文本'));
        check('存档登记了新资源包', JSON.parse(wm.files.get('world_resource_packs.json'))[0].pack_id === JSON.parse(wm.files.get('resource_packs/world_texts/manifest.json')).header.uuid);
        check('数据库其它键不受影响', db.info.keys === 24);

        // NBT 编辑器：人工修改 + 导入翻译表 + 改世界名 + 类型校验
        const em = new MemFS(readDir(path.join(__dirname, 'world-fixture')));
        const ss = await NS.openWorld(em, { listCommandBlockNames: true }, () => {});
        const refOf = (where) => ss.ctx.untranslatable.find(u => u.where === where).ref;
        ss.setValue(refOf('方块名称'), 'Mystery Chest');
        const rows = NS.worldParseCsv(ss.workbook()['untranslatable.csv'].slice(1));
        const h = rows[0];
        for (const r of rows.slice(1)) if (r[h.indexOf('where')] === '实体名字标签') r[h.indexOf('translation')] = 'Can I rename it?';
        const imp = ss.importCsv(rows.map(r => r.map(x => /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x).join(',')).join('\n'));
        ss.setValue(ss.search('LevelName')[0].ref, 'My World (EN)');
        let typeErr = '';
        try { ss.setValue(ss.search('TickDelay')[0].ref, 'abc'); } catch (e) { typeErr = e.message; }
        await ss.build(em, () => {}); await ss.build(em, () => {});
        const db3 = await NS.LevelDB.openDb(new Map([...em.files].filter(([p]) => p.startsWith('db/')).map(([p, v]) => [p.slice(3), new Uint8Array(v)])));
        const plain = db3.entries().flatMap(e => { const k = e.key; return (((k.length === 9 || k.length === 13) && k[k.length - 1] === 49) || String.fromCharCode(...k.subarray(0, 11)) === 'actorprefix') ? NS.NBT.readAll(e.value).map(t => NS.NBT.toPlain(t.t, t.v)) : []; });
        check('编辑器：人工修改箱子名写回存档', plain.find(p => p.id === 'Chest').CustomName === 'Mystery Chest');
        check('编辑器：导入翻译表批量写回', imp.applied === 2 && plain.find(p => p.identifier === 'minecraft:armor_stand').CustomName === 'Can I rename it?');
        const ld = new Uint8Array(em.files.get('level.dat'));
        check('编辑器：改世界名（level.dat + levelname.txt）', NS.NBT.getStr(NS.NBT.readAll(ld.subarray(8))[0].v, 'LevelName') === 'My World (EN)' && em.files.get('levelname.txt') === 'My World (EN)' && new DataView(ld.buffer, ld.byteOffset).getInt32(4, true) === ld.length - 8);
        check('编辑器：数字字段类型校验', typeErr === '需要整数');
        check('编辑器：多次生成不会重复登记资源包', JSON.parse(em.files.get('world_resource_packs.json')).length === 1);
    } else {
        skippedPrivate = 19;
        console.log('  跳过 19 项私人存档断言：test/world-fixture/db/CURRENT 不存在');
    }

    // -----------------------------------------------------------
    console.log('\n[6b] 玩家数据（脚本生成的测试存档，不含个人信息）');
    {
        const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-'));
        execFileSync(process.execPath, [path.join(__dirname, 'make-world.js'), wdir]);
        const pm = new MemFS(readDir(wdir));
        const ss = await NS.openWorld(pm, {}, () => {});
        const texts = ss.ctx.untranslatable.map(u => u.text);
        check('玩家背包、盔甲栏、末影箱（含潜影盒内）的物品名、书名列出', ['冒险日志', '勇者之剑', '守卫头盔', '秘密笔记'].every(t => texts.includes(t)));
        check('玩家身上的成书正文（含末影箱潜影盒内）自动转为翻译键', !texts.includes('第一天：我来到了这片大陆。') && !texts.includes('宝藏在出生点下面。') &&
            ['第一天：我来到了这片大陆。', '宝藏在出生点下面。'].every(t => [...ss.ctx.entries.values()].some(e => e.value === t)));
        check('书与笔（未签名）保持原样，列入需人工翻译', texts.includes('草稿：还没写完。'));
        ss.setValue(ss.ctx.untranslatable.find(u => u.text === '冒险日志').ref, 'Journal');
        await ss.build(pm, () => {});
        const db = await NS.LevelDB.openDb(new Map([...pm.files].filter(([p]) => p.startsWith('db/')).map(([p, v]) => [p.slice(3), new Uint8Array(v)])));
        const pl = NS.NBT.toPlain(10, NS.NBT.readAll(db.get(new TextEncoder().encode('~local_player')))[0].v);
        const wl = NS.parseLang([...pm.files].find(([p]) => p.endsWith('zh_CN.lang'))[1]);
        check('写回后：成书页为翻译键、书名为手动修改值、书与笔不变', render(JSON.parse(pl.EnderChestInventory[0].tag.Items[0].tag.pages[0].text), wl) === '宝藏在出生点下面。' &&
            pl.Inventory[0].tag.title === 'Journal' && pl.Inventory[2].tag.pages[0].text === '草稿：还没写完。');

        // 超长自动分页（书与笔、手动修改的页面；每页 ≤256 字符、≤14 行，整本 ≤50 页）
        const ss2 = await NS.openWorld(new MemFS(readDir(wdir)), {}, () => {});
        const long = 'I walked across the endless plains, past villages and rivers, looking for the old tower. '.repeat(6).trim();
        const bref = ss2.ctx.untranslatable.find(u => u.text === '草稿：还没写完。').ref;
        ss2.setValue(bref, long);
        const pagesNode = NS.worldNodeAt(ss2.resolve(bref).rec, JSON.parse(bref.slice(bref.indexOf('|') + 1)).slice(0, -2)).v;
        const texts2 = pagesNode.items.map(p => NS.NBT.getStr(p, 'text'));
        check('超长自动分页：每页 ≤256 字符，拼回与原文一致', texts2.length === 3 && texts2.every(t => t.length <= 256) && texts2.join(' ').replace(/\s+/g, ' ') === long);
        check('  └ 新页列入需人工翻译，位置引用正确', ss2.ctx.untranslatable.filter(u => /自动分页/.test(u.where)).every(u => ss2.getText(u.ref) === u.text) && ss2.ctx.untranslatable.filter(u => /自动分页/.test(u.where)).length === 2);
        check('  └ 书名超过 16 字给出提醒', (ss2.setValue(ss2.ctx.untranslatable.find(u => u.text === '冒险日志').ref, "An Adventurer's Journal"), /16/.test(ss2.notice)));
        check('从零生成的存档也能正常读写（告示牌转换）', [...ss.ctx.entries.values()].some(e => e.value === '欢迎'));
        fs.rmSync(wdir, { recursive: true, force: true });
    }

    // -----------------------------------------------------------
    console.log('\n[7] 结构文件 .mcstructure');
    {
        const sb = fs.readFileSync(path.join(__dirname, 'fixture', 'BP', 'structures', 'village.mcstructure'));
        const ss = await NS.openStructure('village.mcstructure', new Uint8Array(sb), {}, () => {});
        const keys = [...ss.ctx.entries.keys()];
        check('结构：告示牌（多行）、命令方块、NPC 名字/正文/按钮 → 翻译键', ['sign.0_0_0.front', 'sign.0_0_0.back', 'command.1_0_0', 'npc.n12345.name', 'npc.n12345.text', 'npc.n12345.button_0'].every(k => keys.includes('structure.village.' + k)));
        check('结构：箱子名、物品名、物品描述列为需人工处理', ['村长的箱子', '村长的剑', '传家之宝'].every(t => ss.ctx.untranslatable.some(u => u.text === t && u.ref)));
        const hits = ss.search('CustomName', 1e6);
        const rows = [['ref', 'translation'], ...hits.map(h => [h.ref, h.value === '村长的箱子' ? "Elder's Chest" : h.value === 'NPC' ? 'Elder' : ''])];
        const imp = ss.importCsv(rows.map(r => r.map(x => /[",\n']/.test(x) ? `"${x.replace(/"/g, '""')}"` : x).join(',')).join('\n'));
        const out = await ss.build();
        const back = NS.NBT.toPlain(10, NS.NBT.readAll(out.structure)[0].v);
        const bpd = back.structure.palette.default.block_position_data;
        check('结构：搜索结果导出 / 导入批量修改', imp.applied === 2 && bpd['4'].block_entity_data.CustomName === "Elder's Chest" && back.structure.entities[0].CustomName === 'Elder');
        check('结构：其余数据保持不变', back.size.join() === '3,2,1' && back.structure.block_indices[0].join() === '0,4,1,4,2,4' && back.structure.palette.default.block_palette.length === 5);
        check('结构：生成翻译资源包', out.pack && NS.parseLang(out.pack.get('texts/zh_CN.lang')).get('structure.village.npc.n12345.name') === '村长');
        const zhA = NS.parseLang(out_('RP/texts/zh_CN.lang'));
        check('附加包里的 structures/*.mcstructure 随附加包转换，翻译写进附加包资源包', zhA.get('structure.village.sign.0_0_0.back') === 'Welcome to the village');
    }

    {
        // 再次转换原包：放回翻译好的 lang（只放目标语言）→ 键名和上次一致，译文保留，不重复建键
        const fx = path.join(__dirname, 'fixture');
        const m1 = new MemFS(readDir(fx));
        await NS.runPipeline(m1, { baseName: 'fixture' }, () => {});
        const en1 = NS.parseLang(m1.files.get('RP/texts/en_US.lang').toString());
        const tr = m1.files.get('RP/texts/en_US.lang').toString().replace(/^([^#\s=][^=\n]*)=(.*)$/mg, (l, k, v) => `${k}=${/[\u4e00-\u9fff]/.test(v) ? v.replace(/[\u4e00-\u9fff]/g, 'e') : 'EN:' + v}`);
        const o = readDir(fx); o.set('RP/texts/en_US.lang', Buffer.from(tr + '\nscript.main.str_999=EN:old line that was removed\n'));
        const m2 = new MemFS(o);
        await NS.runPipeline(m2, { baseName: 'fixture' }, () => {});
        const en2 = NS.parseLang(m2.files.get('RP/texts/en_US.lang').toString());
        const lost = [...en2.keys()].filter(k => { const v = String(en2.get(k)); return !v.startsWith('EN:') && /[\u4e00-\u9fff]/.test(v); });
        check('再次转换：沿用放回的译文 lang，键名一致、不新建重复键', en2.size === en1.size && lost.length === 0, JSON.stringify({ n1: en1.size, n2: en2.size, lost: lost.slice(0, 5) }));
        const zh2 = NS.parseLang(m2.files.get('RP/texts/zh_CN.lang').toString());
        check('再次转换：放回的 lang 里已用不到的旧键被删除', !en2.has('script.main.str_999') && !zh2.has('script.main.str_999'));
    }
    {
        // 需人工翻译：下载后再改、改回原文都能写回；表格序号对不上时按原文找回
        const sm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const res = await NS.runPipeline(sm, { baseName: 'fixture' }, () => {});
        const ss = res.manualSession;
        const u = ss.ctx.untranslatable.filter(x => x.ref && x.ref.startsWith('F|'));
        for (const x of u) ss.setValue(x.ref, 'A' + x.text);
        await ss.applyTo(sm);
        for (const x of u) ss.setValue(x.ref, 'B' + x.text);
        const ap2 = await ss.applyTo(sm);
        const ok2 = u.every(x => sm.files.get(x.file).toString().includes('B'));
        ss.setValue(u[0].ref, u[0].text);
        const ap3 = await ss.applyTo(sm);
        check('需人工翻译：下载后再修改、改回原文也能写回', ap2.missed === 0 && ok2 && ap3.missed === 0 && ap3.files === 1, JSON.stringify({ ap2, ap3 }));
        const res2 = await NS.runPipeline(new MemFS(readDir(path.join(__dirname, 'fixture'))), { baseName: 'fixture' }, () => {});
        const csv = 'ref,file,where,text,translation\n' + res2.manualSession.ctx.untranslatable.filter(x => x.ref && x.ref.startsWith('F|'))
            .map((x, i, a) => [a[(i + 1) % a.length].ref, x.file, x.where, x.text, 'C'].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        const imp = res2.manualSession.importCsv(csv);
        const got = res2.manualSession.ctx.untranslatable.filter(x => x.ref && x.ref.startsWith('F|')).every(x => res2.manualSession.getText(x.ref) === 'C');
        check('导入翻译表：ref 序号对不上时按原文找回对应条目', got && imp.applied >= 4, JSON.stringify(imp));
    }
    {
        // BR：任务奖励 arr.push({translate:`- ${名字} (${a}-${b})`})、自定义效果名 + 等级时间、界面比较的标题以 s 结尾
        const ctx = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\n'
            + 'function $a(e){return kge(e?.replace(/\\w+:/,""))}function kge(e){return e?.replace(/[_.]/g," ")?.replace(/\\w\\S*/g,t=>t.charAt(0)?.toUpperCase()+t?.substr(1)?.toLowerCase())}\n'
            + 'function R_(e){let a=e.split(":").pop();let i=a.replace(/[_-]+/g," ").trim();return i.split(/\\s+/g).map(r=>r.charAt(0).toUpperCase()+r.slice(1)).join(" ")}\n'
            + 'var Sg="demo:illumination";we.registerEffect(Sg,{});\n'
            + 'const D={t:"Advancements"};\n'
            + 'export function f(p,n,r,s,f){const e=[];e.push({translate:`§8- §8${R_(n)} §5(${r}-${s}) `});p.sendMessage({rawtext:e});f.title(D.t);p.setActionBar(`${$a(n)} ${r}`);}\n';
        const out = NS.processScript(src, 'scripts/br.js', ctx, { injectRuntime: true, runtimeKey: '__br_q', uiCompared: new Set(['Advancements']), idKeys: () => [] }).content;
        const head = out.slice(0, out.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '');
        const rest = out.split('\n').filter(l => /^__i18n\.(reg|keep|regIds)\(/.test(l)).join('\n');
        const rt = new Function(head + rest + '\nreturn __i18n;')();
        rt.regIds({ 'minecraft:emerald': 'item.emerald.name' });
        rt.reg([['Advancements', 'k.adv']], []);
        check('push 进数组的 {translate:`- ${名字} (…)`} 换成文字 + 参数', !/translate:`/.test(out) && /e\.push\(\{"text":"§8- §8"\},__i18n\.T\(R_\(n\)\)/.test(out), out.slice(out.indexOf('export function f'), out.indexOf('export function f') + 200));
        rt.H('minecraft:emerald', 'Emerald');
        check('奖励里的原版物品名经 H 翻译', JSON.stringify(rt.T('Emerald')) === '{"rawtext":[{"translate":"item.emerald.name"}]}');
        const ill = JSON.stringify(rt.M('Illumination III (0:44)'));
        check('自定义效果名提取，"名字 + 等级 + 时间" 只翻译名字', [...ctx.entries.values()].some(e => e.value === 'Illumination') && /"translate":"script\.br\.effect\.illumination"\},\{"text":" III \(0:44\)"\}/.test(ill), ill);
        check('界面拿来比较的标题以 s 结尾也保持原文（运行时正则转义）', rt.M('Advancements') === 'Advancements' && rt.M('§lAdvancements ') === '§lAdvancements ');
    }
    {
        // 脚本读回 lore（getLore）按英文判断哪些行是自己加的再重写：lore 写成键后要还原成原文，否则每次再追加一遍
        const ctx = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\nconst B="§r§6Ancient Bark 0/3 Repairs Left";\nfunction A(e){return typeof e=="string"&&(e.includes("Ancient Bark")||e.startsWith("§r§7Durability: §f"))}\n'
            + 'export function f(a,m,d){let n=[];try{n=a.getComponent("x").getLore()??[]}catch{n=a.getLore?.()??[]}const r=[`§r§7Durability: §f${m} / ${d}`,B];a.setLore([...n.filter(x=>!A(x)),...r]);}\n'
            + 'export function c(a,b){b.setLore(a.getLore());}';
        const js = NS.processScript(src, 'scripts/lore.js', ctx, { injectRuntime: true, runtimeKey: '__lore_t', rawLore: true }).content;
        const head = js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '');
        const body = js.slice(js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '').replace(/export function/g, 'function');
        const fns = new Function(head + body + ';return { f, c };')();
        let stored = ['Custom'];
        const item = { getComponent() { return undefined; }, getLore() { return stored.map(x => typeof x === 'string' ? x : ''); }, getRawLore() { return stored.map(x => typeof x === 'string' ? { text: x } : x); }, setLore(v) { stored = v; } };
        for (let i = 0; i < 3; i++) fns.f(item, 2999 - i, 3000);
        let copied = null;
        fns.c(item, { setLore(v) { copied = v; } });
        check('读回 lore 还原成原文：反复更新不重复追加；复制 lore 仍是翻译键', stored.length === 3 && stored[0] === 'Custom' && JSON.stringify(stored[1]).includes('"2997"')
            && Array.isArray(copied) && copied.length === 3 && JSON.stringify(copied[1]).includes('translate'), JSON.stringify(stored).slice(0, 300));
    }
    {
        // 名字键带说明行（Name~LINEBREAK~~LINEBREAK~§9Mod）：脚本拼名字时用只有名字的键，不把说明行带进准星方块名
        const xm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const en = xm.files.get('RP/texts/en_US.lang').toString().replace(/^tile\.tianji:altar\.name=.*$/m, 'tile.tianji:altar.name=Altar~LINEBREAK~~LINEBREAK~§9Tianji');
        xm.files.set('RP/texts/en_US.lang', Buffer.from(en));
        xm.files.set('RP/texts/zh_CN.lang', Buffer.from('tile.tianji:altar.name=祭坛~LINEBREAK~~LINEBREAK~§9天机\n'));
        xm.files.set('BP/scripts/hn.js', Buffer.from('import { world } from "@minecraft/server";\nfunction gy(e){return String(e).replace(/^[^:]+:/,"").replace(/[._\\-]+/g," ").split(" ").map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(" ")}\nexport function show(p, b) { p.onScreenDisplay.setActionBar(gy(b)); }\n'));
        await NS.runPipeline(xm, { baseName: 'fixture' }, () => {});
        const js = xm.files.get('BP/scripts/hn.js').toString();
        const en2 = NS.parseLang(xm.files.get('RP/texts/en_US.lang').toString()), zh2 = NS.parseLang(xm.files.get('RP/texts/zh_CN.lang').toString());
        check('名字键带说明行：另建只有名字的键给拼名函数用（各语言取第一行）', /"tianji:altar":"tile\.tianji:altar\.name\.short"/.test(js)
            && en2.get('tile.tianji:altar.name.short') === 'Altar' && zh2.get('tile.tianji:altar.name.short') === '祭坛', JSON.stringify([en2.get('tile.tianji:altar.name.short'), zh2.get('tile.tianji:altar.name.short')]));
    }
    {
        // 存档里的包：没启用 / 同一个包多份 / 没有 manifest / 地图编辑工具
        // 只读取 level.dat 确定根目录，包由本测试写入。使用合成存档。
        const base = readSyntheticWorld();
        const root = [...base.keys()].find(k => /(^|\/)level\.dat$/.test(k)).replace(/level\.dat$/, '');
        const man = (uuid, ver, name) => JSON.stringify({ format_version: 2, header: { name, uuid, version: ver, min_engine_version: [1, 20, 0] }, modules: [{ type: 'data', uuid: uuid.replace(/.$/, 'f'), version: ver }] });
        const add = (m) => {
            m.set(root + 'behavior_packs/main_v1/manifest.json', man('11111111-1111-1111-1111-111111111111', [1, 0, 0], 'Main'));
            m.set(root + 'behavior_packs/main_v1/big.bin', Buffer.alloc(300000));
            m.set(root + 'behavior_packs/main_v2/manifest.json', man('11111111-1111-1111-1111-111111111111', [2, 0, 0], 'Main'));
            m.set(root + 'behavior_packs/old_unused/manifest.json', man('22222222-2222-2222-2222-222222222222', [1, 0, 0], 'Old Stuff'));
            m.set(root + 'behavior_packs/junk/readme.txt', 'nothing');
            m.set(root + 'behavior_packs/we/manifest.json', man('33333333-3333-3333-3333-333333333333', [1, 0, 0], 'WorldEdit for Bedrock'));
            m.set(root + 'world_behavior_packs.json', JSON.stringify([{ pack_id: '11111111-1111-1111-1111-111111111111', version: [2, 0, 0] }, { pack_id: '33333333-3333-3333-3333-333333333333', version: [1, 0, 0] }, { pack_id: '11111111-1111-1111-1111-111111111111', version: [1, 0, 0] }]));
        };
        const m0 = new Map(base); add(m0);
        const logs0 = [];
        const w0 = new MemFS(m0);
        await NS.runWorldPipeline(w0, { baseName: 'test' }, (s) => logs0.push(s));
        check('存档清理：默认不删，只在日志里列出', w0.files.has(root + 'behavior_packs/main_v1/manifest.json') && logs0.some(l => /3 个包游戏不会加载/.test(l)) && logs0.some(l => /地图编辑工具（已启用）/.test(l)), logs0.filter(l => /存档\]/.test(l)).join('\n'));
        const m1 = new Map(base); add(m1);
        const w1 = new MemFS(m1);
        await NS.runWorldPipeline(w1, { baseName: 'test', prunePacks: true, removeEditorTools: true }, () => {});
        const left = [...w1.files.keys()].filter(k => k.startsWith(root + 'behavior_packs/')).map(k => k.slice(root.length + 15).split('/')[0]);
        const reg = JSON.parse(w1.files.get(root + 'world_behavior_packs.json').toString());
        check('存档清理：同一 uuid 登记多个版本只留排最前的；删掉没启用、没有 manifest 的包和编辑工具，登记文件同步清理', [...new Set(left)].join(',') === 'main_v2' && reg.length === 1 && reg[0].pack_id.startsWith('1111'), JSON.stringify([...new Set(left)]));
    }
    {
        // 日志按界面语言翻译：真实转换的日志译成英文后，除了玩家原文、包名，不应再有中文
        const logs = [];
        const m = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const r = await NS.runPipeline(m, { baseName: 'fixture' }, (s) => logs.push(s));
        for (const w of r.summary.warnings) logs.push('⚠ ' + w);
        for (const l of NS.MinVersion.describe(r.summary.minVersion, r.summary.packVersions)) logs.push(l);
        for (const u of r.ctx.untranslatable) logs.push(`[无法本地化] ${u.file} ${u.where}: ${u.text}（${u.reason}）`);
        const left = [];
        for (const l of logs) for (const x of NS.LogI18n.tr(l, 'en_US').split('\n')) {
            if (/^\s*\[(Not localizable|Manual)\] .*?: /.test(x)) { const reason = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/.exec(x); if (reason && /[一-鿿]/.test(reason[1])) left.push(x); continue; }
            if (/^\[Pack\]/.test(x)) continue;
            if (/[一-鿿]/.test(x)) left.push(x);
        }
        check('日志译成英文后没有残留中文（玩家原文、包名除外）', left.length === 0, left.slice(0, 5).join('\n'));
        check('界面词语：原因、位置、类别按界面语言显示', NS.LogI18n.term('物品自定义名称不会被游戏翻译', 'en_US') === 'custom item names are not translated by the game' && NS.LogI18n.term('物品名（minecraft:diamond_sword）', 'en_US') === 'item name (minecraft:diamond_sword)' && NS.LogI18n.term('计分板', 'ko_KR') === '점수판' && NS.LogI18n.term('成书第 3 页（自动分页）', 'en_US') === 'written book page 3 (auto-paged)' && NS.LogI18n.term('计分板', 'zh_CN') === '计分板');
        check('注意事项：HUD 字段提示可翻译', !/[一-鿿]/.test(NS.LogI18n.tr('a.js: 3 段文字写进固定长度的 ASCII HUD 字段（界面按字符位置截取），无法翻译也不能改，保持原文', 'en_US')));
        check('日志繁体：按字转换且不改玩家原文', NS.LogI18n.tr('[需人工处理] world 物品名（x）: 这个书', 'zh_TW') === '[需人工處理] world 物品名（x）: 这个书' && NS.LogI18n.tr('[脚本] a.js（静态改写 1 处，运行时登记 2 条，合并自带多语言 5 条）', 'zh_TW').includes('合併'));
    }
    {
        // 资源包文件夹写成 Resource_packs：改成标准写法后正常配对，不另建资源包
        // 包由本测试写入，存档只作为可打开的外壳。使用合成存档。
        const files = readSyntheticWorld();
        for (const [n, b] of readDir(path.join(__dirname, 'fixture'))) {
            if (n.startsWith('BP/')) files.set('Behavior_Packs/Fx_BP/' + n.slice(3), b);
            else if (n.startsWith('RP/')) files.set('Resource_packs/Fx_RP/' + n.slice(3), b);
        }
        for (const [t, dir] of [['behavior', 'Behavior_Packs/Fx_BP'], ['resource', 'Resource_packs/Fx_RP']]) {
            const h = NS.parseJsonLenient(files.get(dir + '/manifest.json').toString()).header;
            files.set(`world_${t}_packs.json`, Buffer.from(JSON.stringify([{ pack_id: h.uuid, version: h.version }])));
        }
        const cm = new MemFS(files);
        const logs = [];
        await NS.runWorldPipeline(cm, {}, (s) => logs.push(s));
        const keys = [...cm.files.keys()];
        check('包文件夹名大小写不标准（Resource_packs）：改成标准写法，正常配对不另建资源包', !keys.some(k => /(^|\/)(Resource_packs|Behavior_Packs)\//.test(k)) && keys.some(k => /(^|\/)resource_packs\/Fx_RP\/manifest\.json$/.test(k))
            && !keys.some(k => /Fx_BP_texts/.test(k)) && logs.some(l => /大小写不标准/.test(l)), logs.filter(l => /配对|新建|大小写/.test(l)).join('\n'));
    }
    {
        // uuid 不同、但实体大多相同的两个包：疑似同一附加包的不同版本，勾选后只留登记排最前的
        // 只读取 level.dat 确定根目录，包由本测试写入。使用合成存档。
        const base = readSyntheticWorld();
        const root = [...base.keys()].find(k => /(^|\/)level\.dat$/.test(k)).replace(/level\.dat$/, '');
        const m = new Map(base);
        const mk = (dir, uuid, name, ids) => {
            m.set(root + `behavior_packs/${dir}/manifest.json`, JSON.stringify({ format_version: 2, header: { name, uuid, version: [1, 0, 0] }, modules: [{ type: 'data', uuid: uuid.replace(/.$/, 'f'), version: [1, 0, 0] }] }));
            ids.forEach((id, n) => m.set(root + `behavior_packs/${dir}/entities/e${n}.json`, JSON.stringify({ format_version: '1.20.0', 'minecraft:entity': { description: { identifier: id }, components: {} } })));
        };
        mk('Mod36', 'aaaaaaaa-0000-4000-8000-000000000001', 'Mod 3.6', ['m:a', 'm:b', 'm:c', 'm:d']);
        mk('Mod30', 'bbbbbbbb-0000-4000-8000-000000000001', 'Mod Update 3.0', ['m:a', 'm:b', 'm:c']);
        mk('Other', 'cccccccc-0000-4000-8000-000000000001', 'Other', ['o:x', 'o:y', 'o:z']);
        m.set(root + 'world_behavior_packs.json', JSON.stringify(['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map(u => ({ pack_id: u + '-0000-4000-8000-000000000001', version: [1, 0, 0] }))));
        const logs = [];
        const w0 = new MemFS(new Map(m));
        await NS.runWorldPipeline(w0, { baseName: 'test' }, (s) => logs.push(s));
        const w1 = new MemFS(new Map(m));
        await NS.runWorldPipeline(w1, { baseName: 'test', removeSameAddon: true }, () => {});
        const left = new Set([...w1.files.keys()].filter(k => k.startsWith(root + 'behavior_packs/')).map(k => k.slice(root.length + 15).split('/')[0]));
        const reg = JSON.parse(w1.files.get(root + 'world_behavior_packs.json').toString());
        check('疑似同一附加包的不同版本：默认只提示；勾选后只留登记排最前的并取消其余登记', logs.some(l => /Mod30.*和 Mod36 是同一个附加包的不同版本/.test(l)) && w0.files.has(root + 'behavior_packs/Mod30/manifest.json')
            && [...left].sort().join(',') === 'Mod36,Other' && reg.length === 2, JSON.stringify([...left]));
    }
    {
        // 存档二次转换：原始存档 + 放回翻译好的 lang（只放 texts/zh_CN.lang）→ 译文不被原文覆盖
        // 依赖合成存档能稳定生成 zh_CN.lang。每次从原始字节重新读取，不使用私人 world-fixture。
        const m1 = new MemFS(readSyntheticWorld());
        await NS.runWorldPipeline(m1, { baseName: 'w' }, () => {});
        const zhPath = [...m1.files.keys()].find(p => /resource_packs\/[^/]+\/texts\/zh_CN\.lang$/.test(p));
        const tr = m1.files.get(zhPath).toString().replace(/^([^#\s=][^=\n]*)=.*$/mg, (l, k) => `${k}=译:${k}`);
        const b = readSyntheticWorld(); b.set(zhPath, Buffer.from(tr));
        const m2 = new MemFS(b);
        await NS.runWorldPipeline(m2, { baseName: 'w' }, () => {});
        const L = NS.parseLang(m2.files.get(zhPath).toString());
        const lost = [...NS.parseLang(tr).keys()].filter(k => !String(L.get(k) || '').startsWith('译:'));
        const man = m2.files.get(zhPath.replace(/texts\/zh_CN\.lang$/, 'manifest.json'));
        const wrp = JSON.parse(m2.files.get([...m2.files.keys()].find(p => p.endsWith('world_resource_packs.json'))).toString());
        // 改了世界名再转换：仍找到上次的翻译包
        const c = readSyntheticWorld(); c.set(zhPath, Buffer.from(tr));
        const lnPath = [...c.keys()].find(p => p.endsWith('levelname.txt'));
        c.set(lnPath || 'levelname.txt', Buffer.from('Renamed World'));
        const m3 = new MemFS(c);
        await NS.runWorldPipeline(m3, { baseName: 'w' }, () => {});
        const L3 = NS.parseLang(m3.files.get(zhPath).toString());
        const lost3 = [...NS.parseLang(tr).keys()].filter(k => !String(L3.get(k) || '').startsWith('译:'));
        const newPacks = [...m3.files.keys()].filter(p => /resource_packs\/[^/]+\/manifest\.json$/.test(p));
        check('存档二次转换：改了世界名也沿用上次的翻译包，不另建', lost3.length === 0 && newPacks.length === 1, JSON.stringify(newPacks));
        check('存档二次转换：用原始存档 + 放回的译文 lang，译文保留、补上 manifest 并登记', lost.length === 0 && man && wrp.some(x => x.pack_id === JSON.parse(man.toString()).header.uuid), lost.slice(0, 3).join(','));
    }
    {
        // 旧版把 /say 转成的 tellraw 再次转换：发送者换成 world.sender 键，不会认领正文的键
        const k = 'world.command.41_-43_2';
        const ctx = new NS.ExtractContext({ knownKeys: new Set([k]), existingValues: new Map([[k, new Set(['你获得了成就'])]]), keyLangs: new Map([[k, new Set(['zh_CN', 'en_US'])]]), prevKeys: new Set([k]) });
        const r = NS.translateCommand(`tellraw @a {"rawtext":[{"text":"["},{"text":"§aAchievement!"},{"text":"] "},{"translate":"${k}"}]}`, ctx, k, 'f');
        const j = JSON.parse(r.cmd.slice(r.cmd.indexOf('{')));
        check('旧版转换的 say → tellraw 再次转换：发送者用 world.sender，不占用正文的键', j.rawtext[1].translate === 'world.sender' && j.rawtext[3].translate === k && !ctx.entries.has(k), r.cmd);
    }
    {
        // 战利品表 set_book_contents：页面换成 rawtext 翻译键，标题列进需人工翻译
        const lm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        lm.files.set('BP/loot_tables/guide.json', Buffer.from(JSON.stringify({ pools: [{ rolls: 1, entries: [{ type: 'item', name: 'minecraft:written_book', functions: [
            { function: 'set_name', name: 'Levitation Staff Guide' },
            { function: 'set_book_contents', title: 'Guide Book #123', author: 'Forsaken Odyssey', pages: ['§7Guide Book #123§r\n§lLevitation Staff§r\n•§lRarity§r: Uncommon', '§lCooldown§r: 4 sec'] }] }] }] })));
        const lr = await NS.runPipeline(lm, { baseName: 'fixture' }, () => {});
        const fn = JSON.parse(lm.files.get('BP/loot_tables/guide.json').toString()).pools[0].entries[0].functions[1];
        const en = NS.parseLang(lm.files.get('RP/texts/en_US.lang').toString());
        const p1 = JSON.parse(fn.pages[0]);
        check('战利品表成书：页面换成翻译键，标题 / 名称列进需人工翻译，作者不动', p1.rawtext.some(e => e.translate && en.has(e.translate)) && fn.author === 'Forsaken Odyssey'
            && lr.ctx.untranslatable.some(u => u.text === 'Guide Book #123') && lr.ctx.untranslatable.some(u => u.text === 'Levitation Staff Guide'), fn.pages[0]);
    }
    {
        // 打包库 / 状态机 / 枚举带来的字符串不登记成运行时条目
        const ctx = new NS.ExtractContext({});
        const src = 'import { world } from "@minecraft/server";\n'
            + 'var U=(l=>(l[l.NOOP=0]="NOOP",l[l.Crying=1]="Crying",l))(U||{}),C=(e=>(e.Consume="Consume",e))(C||{});\n'
            + 'var L="Copyright (c) 2017 Someone\\n\\nPermission is hereby granted, free of charge, to any person";\n'
            + 'var F={Idle:{onUpdate(e){e("Freeze")}},Freeze:{onEnter(e){}}};\n'
            + 'class V{toString(){return `Vector2<${this.x}, ${this.y}>`}}\n'
            + 'export function f(p,t,i){t.movement_fsm.transition("Attacking");console.log("[SPARK LOG]");p.sendMessage(["Welcome to the Aether","Idle"][i]);}';
        NS.processScript(src, 'scripts/main.js', ctx, { injectRuntime: true, runtimeKey: '__noise_t', splitNewlines: true });
        const vals = [...ctx.entries.values()].map(e => e.value);
        check('打包库 / 状态机 / 枚举的字符串不登记（许可证、TS 枚举、状态名、toString、日志标签）', vals.includes('Welcome to the Aether') && !vals.some(v => /Crying|Consume|Copyright|Permission|Freeze|Idle|Attacking|Vector2|SPARK/.test(v)), JSON.stringify(vals));
    }
    {
        // 一行行 push 进数组再 join 成消息：单词标签（Requires:）也登记；§r\n 分块时句尾 §r 补回再找
        const ctx = new NS.ExtractContext({});
        const src = 'import { world as W } from "@minecraft/server";\n'
            + 'function Wm(t,e){t.push(`- \\xA7e${e.name}\\xA7r`),e.required&&t.push(`  \\xA77Requires: \\xA7e${e.required}\\xA7r`)}\n'
            + 'function iE(t,e){let n=["\\xA7e[ Warning! ]",`\\xA77${t.name} has dependency problems.\\xA7r`];n.push("\\xA7cMissing:\\xA7r");for(let i of e.missing)Wm(n,i);return n.join(`\n`)}\n'
            + 'export function rE(t,e){W.sendMessage(iE(t,e))}';
        const js = NS.processScript(src, 'scripts/b.js', ctx, { injectRuntime: true, runtimeKey: '__push_t' }).content;
        const head = js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '');
        const rt = new Function(head + js.split('\n').filter(l => /^__i18n\.(reg|keep)\(/.test(l)).join('\n') + ';return __i18n')();
        const out = JSON.stringify(rt.M('§e[ Warning! ]\n§7UtilityCraft has dependency problems.§r\n§cMissing:§r\n- §eFoo§r\n  §7Requires: §e1.2.0§r'));
        check('push 进数组拼成的消息：标签行、带 §r 的句子都能找到', (out.match(/"translate"/g) || []).length === 4 && out.includes('"text":"UtilityCraft"') && out.includes('"text":"1.2.0"'), out);
    }
    {
        // 可能的版本上限：假日创作者功能、旧脚本模块名、旧格式生物群系
        const mf = [{ path: 'BP/manifest.json', manifest: { dependencies: [{ module_name: 'mojang-minecraft', version: '0.1.0' }] } }];
        const files = [
            { file: 'BP/items/a.json', kind: 'item', data: { 'minecraft:item': { components: { 'minecraft:on_use': { on_use: { event: 'x' } } }, events: { x: {} } } } },
            { file: 'BP/items/b.json', kind: 'item', data: { 'minecraft:item': { components: { 'minecraft:icon': 'b' } } } },
            { file: 'BP/biomes/c.json', kind: 'biome', data: { format_version: '1.20.60' } },
        ];
        const c = NS.MinVersion.checkCeiling({ manifests: mf, files });
        const lines = NS.MinVersion.describe({ version: null, ceiling: c }, []);
        check('可能的版本上限：假日创作者功能 / 旧模块名 / 旧生物群系格式，正常文件不报', c.length === 3 && c.find(x => /假日/.test(x.why)).files.join() === 'BP/items/a.json'
            && lines.length === 3 && lines.every(l => /可能的版本上限/.test(l)), lines.join('\n'));
    }
    {
        // 实体改名后，命令里的 @e[name=旧名] 同步修改
        const R = new Map([['Bob', '鲍勃'], ['Old Man', '老人']]);
        const a = NS.renameSelectorNames('execute as @e[type=npc,name=Bob] run tp @e[name="Old Man",r=5] ~ ~ ~', R);
        const b = NS.renameSelectorNames('tellraw @a {"rawtext":[{"selector":"@e[name=\\"Old Man\\"]"}]}', R);
        const c = NS.renameSelectorNames('say Bob; tag @e[name=Bobby] add x', R);
        check('实体改名：命令选择器 name= 同步（引号 / 转义 / !）且不误改普通文字', a.n === 2 && a.text.includes('name="鲍勃"') && a.text.includes('name="老人"') && b.n === 1 && b.text.includes('name=\\"老人\\"') && c.n === 0, JSON.stringify([a, b, c]));
    }
    {
        // summon 生成的实体名也要跟着改，不然 @e[name=新名] 找不到后来生成的实体（后室房间生成链断掉）
        const R = new Map([['room', '房间'], ['button', '按钮']]);
        const a = NS.renameSelectorNames('execute as @e[tag=use] at @s unless entity @e[name="房间",r=2] run summon armor_stand room ~9~~9', R);
        const b = NS.renameSelectorNames('summon chicken ~~1.5~ ~~ a button', R);
        const c = NS.renameSelectorNames('summon zombie ~ ~ ~ minecraft:as_baby', new Map([['minecraft:as_baby', 'x']]));
        const d = NS.renameSelectorNames('tellraw @a {"rawtext":[{"text":"summon armor_stand room"}]}', R);
        const e = NS.renameNamesInJsonText('{"on_entry":["/summon armor_stand room ~~~"]}', R);
        check('summon 的名字参数同步改名', a.text.endsWith('summon armor_stand "房间" ~9~~9') && b.text === 'summon chicken ~~1.5~ ~~ a "按钮"' && c.n === 0 && d.n === 0, [a.text, b.text, c.n, d.n]);
        check('JSON 文件里改名按 JSON 转义', JSON.parse(e.text).on_entry[0] === '/summon armor_stand "房间" ~~~', e.text);
    }
    {
        // 存档：编辑器里改实体名 → 生成时命令方块里的 name= 跟着改
        // 依赖合成存档里的盔甲架自定义名，以及含 @ 的命令方块。不读取私人 world-fixture。
        const wm = new MemFS(readSyntheticWorld());
        const ws = await NS.openWorld(wm, { baseName: 'w' }, () => {});
        const ent = ws.ctx.untranslatable.find(u => /实体名字标签/.test(u.where));
        const cmd = ws.search('@', 50).find(x => /Command/.test(x.pathText));
        if (ent && cmd) {
            ws.setValue(cmd.ref, `tp @e[name="${ent.text}"] ~ ~1 ~`);
            ws.setValue(ent.ref, 'Renamed One');
            const logs = [];
            const out = new MemFS(new Map(wm.files));
            await ws.build(out, (x) => logs.push(x));
            check('存档：改了实体名，命令方块里的 name= 同步', ws.getText(cmd.ref) === 'tp @e[name="Renamed One"] ~ ~1 ~' && logs.some(l => /按名字找实体的地方同步修改 1 处/.test(l)), ws.getText(cmd.ref));
        } else check('存档：改了实体名，命令方块里的 name= 同步（样例存档缺少实体名或命令）', false);
    }
    {
        // 物品自定义名称改了：掉落物实体就叫这个名字，@e[type=item,name=旧名] 要跟着改；同一旧名改成不同新名时提醒
        // 依赖合成存档里已有的两件自定义物品，以及含 @ 的命令方块。不读取私人 world-fixture。
        const wm = new MemFS(readSyntheticWorld());
        const ws = await NS.openWorld(wm, { baseName: 'w' }, () => {});
        const items = ws.ctx.untranslatable.filter(u => /物品名/.test(u.where) && /display/.test(u.ref));
        const cmd = ws.search('@', 50).find(x => /Command/.test(x.pathText));
        if (items.length >= 2 && cmd) {
            ws.setValue(cmd.ref, `kill @e[type=item,name="${items[1].text}"]`);
            ws.setValue(items[1].ref, '新名字');
            const logs = [];
            await ws.build(new MemFS(new Map(wm.files)), (x, l) => logs.push(x));
            check('存档：改了物品自定义名称，@e[type=item,name=] 同步', ws.getText(cmd.ref) === 'kill @e[type=item,name="新名字"]' && logs.some(l => /实体 \/ 物品的名字/.test(l)), ws.getText(cmd.ref));
        } else check('存档：改了物品自定义名称（样例存档缺少物品名或命令）', false);
    }
    {
        // 已有名称条目合并：display_name 和 lang 里的默认名称不同 → 沿用默认名称键并更新原文；大小写不同的键也认；
        // 脚本里写的物品名用现成的物品名称键；同 ID 的投掷物实体名沿用物品名的译文
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/items/rose.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:item': { description: { identifier: 'tz:Rose_Water' }, components: { 'minecraft:display_name': { value: 'Rose Water\n§2Healing' } } } })));
        mm.files.set('BP/items/disc.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:item': { description: { identifier: 'tz:disc' }, components: { 'minecraft:icon': 'disc' } } })));
        mm.files.set('BP/entities/rose.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:entity': { description: { identifier: 'tz:disc', is_spawnable: false, is_summonable: true }, components: {} } })));
        mm.files.set('BP/scripts/disc.js', Buffer.from('import { world } from "@minecraft/server";\nexport function f(p){ p.onScreenDisplay.setActionBar("§bCalm Disc Song"); }\n'));
        const en0 = mm.files.get('RP/texts/en_US.lang').toString();
        mm.files.set('RP/texts/en_US.lang', Buffer.from(en0 + '\nitem.tz:rose_water=Rose Water\nitem.tz:disc.name=§bCalm Disc Song\n'));
        mm.files.set('RP/texts/zh_CN.lang', Buffer.from((mm.files.get('RP/texts/zh_CN.lang') || '').toString() + '\nitem.tz:rose_water=玫瑰水\nitem.tz:disc.name=§b宁静唱片\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const en = NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString()), zh = NS.parseLang(mm.files.get('RP/texts/zh_CN.lang').toString());
        const rose = JSON.parse(mm.files.get('BP/items/rose.json').toString())['minecraft:item'].components['minecraft:display_name'].value;
        const js = mm.files.get('BP/scripts/disc.js').toString();
        check('已有名称合并：display_name 不同 → 沿用默认键更新原文（大小写不同也认）；脚本物品名用现成键；同 ID 实体名沿用物品译文',
            rose === 'item.tz:rose_water' && en.get('item.tz:rose_water') === 'Rose Water\\n§2Healing' && zh.get('item.tz:rose_water') === '玫瑰水' && ![...en.keys()].some(k => /Rose_Water/.test(k))
            && /"item\.tz:disc\.name"/.test(js) && ![...en.keys()].some(k => /^script\.disc\./.test(k))
            && zh.get('entity.tz:disc.name') === '§b宁静唱片', JSON.stringify([rose, en.get('item.tz:rose_water'), zh.get('item.tz:rose_water'), zh.get('entity.tz:disc.name'), [...en.keys()].filter(k => /tz:|script\.disc/.test(k))]));
    }
    {
        // 同一名称有两种写法的键（item.x 和 item.x.name）：合并成一个，译文保留，不再输出两遍
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const T = 'Deep Dark\n§8a land full of prosperity';
        mm.files.set('BP/items/dd.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:item': { description: { identifier: 'tz:deep_dark_lore' }, components: { 'minecraft:display_name': { value: T } } } })));
        mm.files.set('RP/texts/en_US.lang', Buffer.from(mm.files.get('RP/texts/en_US.lang').toString() + '\nitem.tz:deep_dark_lore=Deep Dark\\n§8a land full of prosperity\n'));
        mm.files.set('RP/texts/zh_CN.lang', Buffer.from((mm.files.get('RP/texts/zh_CN.lang') || '').toString() + '\nitem.tz:deep_dark_lore.name=深邃黑暗\\n§8一片繁荣的土地\n'));
        const logs = [];
        await NS.runPipeline(mm, { baseName: 'fixture' }, (x) => logs.push(x));
        const ks = (f) => mm.files.get(f).toString().split('\n').filter(l => /deep_dark_lore/.test(l));
        const en = ks('RP/texts/en_US.lang'), zh = ks('RP/texts/zh_CN.lang');
        check('重复名称键合并：item.x 与 item.x.name 只留一个，译文保留', en.length === 1 && zh.length === 1 && en[0].startsWith('item.tz:deep_dark_lore.name=Deep Dark') && zh[0] === 'item.tz:deep_dark_lore.name=深邃黑暗\\n§8一片繁荣的土地'
            && logs.some(l => /合并重复名称键 1/.test(l)), JSON.stringify([en, zh]));
    }
    {
        // 不能生成的弹射物不生成占位名；同 ID 物品有名称的照样沿用；勾选隐藏物品时仍生成
        const mk = async (hidden) => {
            const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
            const ent = (id, extra) => Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:entity': { description: { identifier: id, is_spawnable: false, is_summonable: true }, components: { 'minecraft:projectile': { power: 1 }, ...extra } } }));
            mm.files.set('BP/entities/p1.json', ent('tz:magic_bolt'));
            mm.files.set('BP/entities/p2.json', ent('tz:thrown_rose'));
            mm.files.set('BP/items/p2.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:item': { description: { identifier: 'tz:thrown_rose' }, components: { 'minecraft:display_name': { value: 'Thrown Rose' } } } })));
            const logs = [];
            await NS.runPipeline(mm, { baseName: 'fixture', includeHiddenItems: hidden }, (x) => logs.push(x));
            return { en: NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString()), logs };
        };
        const a = await mk(false), b = await mk(true);
        check('弹射物：默认不生成占位名，同 ID 物品名照样沿用，勾选隐藏物品时生成', !a.en.has('entity.tz:magic_bolt.name') && a.en.get('entity.tz:thrown_rose.name') === 'Thrown Rose'
            && a.logs.some(l => /跳过 1 个弹射物/.test(l)) && b.en.has('entity.tz:magic_bolt.name'), JSON.stringify([...a.en.keys()].filter(k => /tz:/.test(k))));
    }
    {
        // 脚本 nameTag 改名：本文件和其他文件里按名字找实体的地方同步（nameTag ===、getEntities({ name })、@e[name=]），普通提示文字不动
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/boss.js', Buffer.from('import { world } from "@minecraft/server";\nexport function spawn(e){ e.nameTag = "Old Guard"; }\n'));
        mm.files.set('BP/scripts/check.js', Buffer.from('import { world } from "@minecraft/server";\nexport function f(d, e){\n  if (e.nameTag === "Old Guard") d.runCommand("effect @e[name=\\"Old Guard\\"] glowing");\n  const xs = d.getEntities({ name: "Old Guard" });\n  world.sendMessage("Old Guard");\n}\n'));
        mm.files.set('BP/functions/g.mcfunction', Buffer.from('kill @e[name="Old Guard"]\n'));
        const res = await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ms = res.manualSession;
        const it = ms && ms.ctx.untranslatable.find(u => u.where === '.nameTag =' && u.text === 'Old Guard');
        let ok = false, dbg = '';
        if (it) {
            ms.setValue(it.ref, '老守卫');
            const r = await ms.applyTo(mm);
            const chk = mm.files.get('BP/scripts/check.js').toString(), fn = mm.files.get('BP/functions/g.mcfunction').toString();
            dbg = JSON.stringify([r, chk, fn]);
            ok = r.renamed === 4 && chk.includes('e.nameTag === "老守卫"') && chk.includes('name: "老守卫"') && chk.includes('@e[name=\\"老守卫\\"]')
                && chk.includes('["Old Guard","script.boss.str"]') && fn.includes('@e[name="老守卫"]');
            // 再改一次：从上次写进去的名字接着改
            ms.setValue(it.ref, '守卫');
            const r2 = await ms.applyTo(mm);
            ok = ok && r2.renamed === 4 && mm.files.get('BP/functions/g.mcfunction').toString().includes('@e[name="守卫"]');
        }
        check('脚本 nameTag 改名：其他文件里按名字找实体的地方同步，普通文字不动，可重复修改', ok, dbg || 'no item');
    }
    {
        // 界面表格：模板里 "text": "$c1" 同时 "text_tts": "$c1"，调用处的 $c1 照样提取；和物品名相同的直接用物品名称键
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('RP/ui/htp_test.json', Buffer.from(JSON.stringify({ namespace: 'htp_test',
            row: { type: 'panel', '$c1|default': '', controls: [{ col_1: { type: 'label', text: '$c1', text_tts: '$c1' } }] },
            sec: { type: 'panel', controls: [{ 'r1@htp_test.row': { $c1: 'Sand Handful' } }, { 'r2@htp_test.row': { $c1: 'Mud Ball' } }, { 'r3@htp_test.row': { $c1: '20%%' } }] } })));
        mm.files.set('RP/texts/en_US.lang', Buffer.from(mm.files.get('RP/texts/en_US.lang').toString() + '\nitem.tz:mud_ball.name=Mud Ball\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ui = JSON.parse(mm.files.get('RP/ui/htp_test.json').toString()).sec.controls;
        const en = NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString());
        check('界面：text_tts 同时引用的变量照样提取；和物品名相同的用物品名称键', en.get(ui[0]['r1@htp_test.row'].$c1) === 'Sand Handful' && ui[1]['r2@htp_test.row'].$c1 === 'item.tz:mud_ball.name' && ui[2]['r3@htp_test.row'].$c1 === '20%%', JSON.stringify(ui));
    }
    {
        // 命令字符串（time set night、music play x.y、function camelCase）不提取；界面标识前缀留在译文外
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/shipSystems.js', Buffer.from('import { world } from "@minecraft/server";\nconst run = (c) => world.getDimension("overworld").runCommand(c);\nexport function tick(days){\n  for (const c of ["music play music.stinger.all_players_dead", "time set night"]) run(c);\n  run("function playerInitialize");\n  world.getDimension("overworld").runCommand(`title @a actionbar dingUI:quota_blue§z距达成利润配额还剩${days}天`);\n}\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const en = NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString());
        const vals = [...en].filter(([k]) => /shipSystems/.test(k)).map(([, v]) => v);
        const js = mm.files.get('BP/scripts/shipSystems.js').toString();
        check('命令字符串不提取；界面标识前缀（dingUI:xxx§z）留在译文外', vals.length === 1 && vals[0] === '距达成利润配额还剩%1$s天' && js.includes('{"text":"dingUI:quota_blue§z"}'), JSON.stringify(vals));
    }
    {
        // 以前连同界面标识一起写进 lang 的：沿用键，各语言去掉开头的标识，译文保留
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/shipSystems.js', Buffer.from('import { world } from "@minecraft/server";\nexport function tick(days){ world.getDimension("overworld").runCommand(`title @a actionbar dingUI:quota_blue§z距达成利润配额还剩${days}天`); }\n'));
        const add = (f, t) => mm.files.set(f, Buffer.from(((mm.files.get(f) || '').toString()) + '\n' + t + '\n'));
        add('RP/texts/zh_CN.lang', 'script.shipSystems.command=dingUI:quota_blue§z距达成利润配额还剩%1$s天');
        add('RP/texts/en_US.lang', 'script.shipSystems.command=dingUI:quota_blue§zDays left: %1$s');
        const logs = [];
        await NS.runPipeline(mm, { baseName: 'fixture' }, (x) => logs.push(x));
        const g = (f) => mm.files.get(f).toString().split('\n').filter(x => /shipSystems/.test(x));
        check('旧值里的界面标识移出译文，沿用原键、译文保留', JSON.stringify(g('RP/texts/zh_CN.lang')) === JSON.stringify(['script.shipSystems.command=距达成利润配额还剩%1$s天'])
            && JSON.stringify(g('RP/texts/en_US.lang')) === JSON.stringify(['script.shipSystems.command=Days left: %1$s']) && logs.some(l => /界面标识移出译文/.test(l)), JSON.stringify([g('RP/texts/zh_CN.lang'), g('RP/texts/en_US.lang')]));
    }
    {
        // 参数只拿来拼 ID（`axe_throw_${side}_x`、`guide.item.${id}.desc`）：调用处传的 "right" / "chisel" 不提取；真正显示的照常
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/ids.js', Buffer.from('import { world } from "@minecraft/server";\nfunction throwAxe(e, side){ e.playAnimation(`axe_throw_${side}_h`); e.setProperty(`br:has_${side ? "right" : "left"}_skull`, false); }\nfunction showItem(p, id){ p.sendMessage(`guide.item.${id}.desc`); }\nfunction greet(p, who){ p.sendMessage(`Hello ${who}, welcome back`); }\nexport function f(e, p){ throwAxe(e, "right"); showItem(p, "chisel"); greet(p, "traveler"); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const vals = [...NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString())].filter(([k]) => /script\.ids\./.test(k)).map(([, v]) => v);
        check('只用来拼 ID 的参数值不提取', !vals.includes('right') && !vals.includes('left') && !vals.includes('chisel') && vals.includes('traveler'), JSON.stringify(vals));
    }
    {
        // 只放回译文 lang、新版本在前面多提取了几条：序号错开后按占位符 / 格式代码核对认领，不把译文错配到别的句子
        const body = (extra) => 'import { world } from "@minecraft/server";\nexport function f(p, a, b, c){\n' + extra
            + '  p.sendMessage(`Time: ${a} (${b}:${c} PM)`);\n  p.sendMessage(`§r§7Drinks Left: §b${a}§r`);\n  p.sendMessage(`§r§7Durability: §f${a} / ${b}`);\n  p.sendMessage(`Saving ${a} volcano tiles to disk...`);\n}\n';
        const m1 = new MemFS(readDir(path.join(__dirname, 'fixture')));
        m1.files.set('BP/scripts/shift.js', Buffer.from(body('')));
        await NS.runPipeline(m1, { baseName: 'fixture' }, () => {});
        const ZH = { 'Time: %1$s (%2$s:%3$s PM)': '时间：%1$s（%2$s:%3$s PM）', 'Drinks Left: §b%1$s§r': '剩余饮用次数：§b%1$s§r', 'Durability: §f%1$s / %2$s': '耐久度：§f%1$s / %2$s', 'Saving %1$s volcano tiles to disk...': '正在将%1$s个火山区块保存到磁盘……' };
        const en1 = NS.parseLang(m1.files.get('RP/texts/en_US.lang').toString());
        const zhLines = [...en1].filter(([k]) => /script\.shift\./.test(k)).map(([k, v]) => `${k}=${ZH[v]}`);
        const m2 = new MemFS(readDir(path.join(__dirname, 'fixture')));
        m2.files.set('BP/scripts/shift.js', Buffer.from(body('  p.sendMessage(`§r§7Health: ${a}`);\n  p.sendMessage(`UID: ${a}\\n`);\n')));
        m2.files.set('RP/texts/zh_CN.lang', Buffer.from(((m2.files.get('RP/texts/zh_CN.lang') || '').toString()) + '\n' + zhLines.join('\n') + '\n'));
        await NS.runPipeline(m2, { baseName: 'fixture' }, () => {});
        const en2 = NS.parseLang(m2.files.get('RP/texts/en_US.lang').toString()), zh2 = NS.parseLang(m2.files.get('RP/texts/zh_CN.lang').toString());
        const pairs = [...en2].filter(([k]) => /script\.shift\./.test(k)).map(([k, v]) => [v, zh2.get(k)]);
        const ok = Object.entries(ZH).every(([e, z]) => pairs.some(([v, t]) => v === e && t === z)) && pairs.every(([v, t]) => !ZH[v] || t === ZH[v]);
        check('只放回译文、前面新增了句子：按占位符 / 格式代码对齐，不错配', ok, JSON.stringify(pairs));
    }
    {
        // 只放回译文时，同一系列有几千条。认领必须按序号就近找，不能每条都扫完整串，否则大文件会停住。
        const n = 2500;
        const knownKeys = new Set(), existingValues = new Map(), keyLangs = new Map(), prevKeys = new Set();
        for (let i = 0; i < n; i++) {
            const k = i ? `script.big.str_${i}` : 'script.big.str';
            knownKeys.add(k); prevKeys.add(k);
            keyLangs.set(k, new Set(['zh_CN']));
            existingValues.set(k, new Set([i % 17 === 0 ? `时间：%1$s（${i}）` : `第${i}条任务说明`]));
        }
        const ctx = new NS.ExtractContext({ knownKeys, existingValues, keyLangs, prevKeys, splitNewlines: false });
        const t0 = Date.now();
        let bad = 0;
        for (let i = 0; i < n; i++) {
            const text = i % 17 === 0 ? `Time: %1$s (${i})` : `Quest note number ${i} stays here`;
            const k = ctx.alloc('script.big.str', text, { file: 'x', kind: 'script' });
            const want = i ? `script.big.str_${i}` : 'script.big.str';
            if (k !== want) bad++;
        }
        const shifted = new NS.ExtractContext({ knownKeys, existingValues, keyLangs, prevKeys, splitNewlines: false });
        shifted.alloc('script.big.str', 'Brand new line', { file: 'x', kind: 'script' });
        shifted.alloc('script.big.str', 'Another new line', { file: 'x', kind: 'script' });
        const moved = shifted.alloc('script.big.str', 'Time: %1$s (0)', { file: 'x', kind: 'script' });
        const dt = Date.now() - t0;
        check('只放回译文的大系列按序号认领，不会逐条扫完整串', bad === 0 && moved === 'script.big.str' && dt < 2000, JSON.stringify({ bad, moved, dt, reused: ctx.reusedPrev }));
        const cjk = new NS.ExtractContext({ knownKeys, existingValues: new Map([...existingValues].map(([k, vs]) => [k, new Set([...vs].map(v => '雷'.repeat(80) + v))])), keyLangs, prevKeys, splitNewlines: false, recordSeries: true });
        const t1 = Date.now();
        for (let i = 0; i < n; i++) {
            const text = i % 17 === 0 ? `Time: %1$s (${i})` : `Quest note number ${i} stays here`;
            cjk.alloc('script.big.str', text, { file: 'x', kind: 'script' });
        }
        NS.alignSeries(cjk);
        const alignDt = Date.now() - t1;
        check('长中文译文的大系列对齐不会逐格做词关联', alignDt < 8000, String(alignDt));
    }
    {
        // 相同英文按字典路径分成多条。只把译文 lang 放回原文件树时，译文前面的短记号不能让序号整体错位。
        const titles = ['The Last Gleam Falls', 'Where The Earth Glitters', 'The Sky Is Falling', 'Thrones To Dust', 'Sap And Circumstance'];
        const bodies = ['Summon one of every enchantable mob, all enchanted', 'Kill one of every hostile monster. Bosses not included', 'Discover the crystal canyons', 'Defeat the crystalline berserker', 'Must run as a player.'];
        const rows = [];
        for (let i = 0; i < 40; i++) {
            rows.push([`ui.q.${i}.title`, titles[i % titles.length]]);
            rows.push([`ui.q.${i}.body`, bodies[i % bodies.length]]);
        }
        rows.push(['ui.mode.off', 'Off'], ['ui.hud.title', 'WAILA HUD']);
        const enObj = Object.fromEntries(rows);
        const ruObj = Object.fromEntries(rows.map(([k, v]) => [k, v === 'Off' ? 'Выкл' : `текст ${v}`]));
        const src = 'function register() {}\nconst en = ' + JSON.stringify(enObj) + ';\nconst ru = ' + JSON.stringify(ruObj)
            + ';\nregister("en_US", en);\nregister("ru_RU", ru);\nexport function f(p){ p.getEquipment("Mainhand"); p.sendMessage("Keep this quest line."); }\n';
        const opt = { baseName: 'fixture', targetLangs: ['en_US', 'zh_CN'] };
        const m1 = new MemFS(readDir(path.join(__dirname, 'fixture')));
        m1.files.set('BP/scripts/questlines.js', Buffer.from(src));
        const r1 = await NS.runPipeline(m1, opt, () => {});
        const MARK = '## ==== addon-i18n ====';
        const orig = readDir(path.join(__dirname, 'fixture'));
        orig.set('BP/scripts/questlines.js', Buffer.from(src));
        const before = new Map();
        for (const [p, buf] of m1.files) {
            if (!/\/texts\/[a-z]{2}_[A-Z]{2}\.lang$/.test(p)) continue;
            const raw = buf.toString();
            const at = raw.indexOf(MARK);
            if (at < 0) continue;
            const prefixed = raw.slice(0, at) + raw.slice(at).replace(/^([^#\r\n=][^=\r\n]*)=(.*)$/gm, (line, key, value) => `${key}=译:${value}`);
            orig.set(p, Buffer.from(prefixed));
            for (const [k, v] of NS.parseLang(raw)) if (/^script\.questlines\./.test(k)) before.set(p + '\0' + k, v);
        }
        const m2 = new MemFS(orig);
        const r2 = await NS.runPipeline(m2, opt, () => {});
        const lost = [];
        for (const [id, v] of before) {
            const cut = id.indexOf('\0');
            const got = NS.parseLang(m2.files.get(id.slice(0, cut)).toString()).get(id.slice(cut + 1));
            if (got !== '译:' + v) lost.push(id.slice(cut + 1));
        }
        const firstKeys = new Map();
        for (const [k, e] of r1.ctx.entries) {
            if (!firstKeys.has(e.value)) firstKeys.set(e.value, new Set());
            firstKeys.get(e.value).add(k);
        }
        let reassigned = 0;
        for (const [k, e] of r2.ctx.entries) {
            const old = firstKeys.get(e.value);
            if (old && !old.has(k)) reassigned++;
        }
        const js = m2.files.get('BP/scripts/questlines.js').toString();
        check('只回填带短记号的译文：重复句子不丢键、不错位，装备参数仍是原文', lost.length === 0 && reassigned === 0 && js.includes('getEquipment("Mainhand")'), JSON.stringify({ lost: lost.slice(0, 5), reassigned }));
    }
    {
        // ID 列表经“拼英文名”函数做成下拉选项（new RegExp 存变量再 split 的写法）：拼好的 Public / Private 登记翻译
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/privacy.js', Buffer.from('import { ModalFormData } from "@minecraft/server-ui";\nconst C = {}; C.PRIVACY_MODES = ["public", "private", "whitelist"];\nclass U { static pretty(t){ let a = new RegExp("^[\\\\w]+:"), i = new RegExp("(?<=\\\\w)[\\\\s_.]+(?=\\\\w)"), n = t.replace(a, "").split(i); for (let r = 0; r < n.length; r++) n[r] = n[r].charAt(0).toUpperCase() + n[r].slice(1); return n.join(" "); } }\nexport function show(p){ new ModalFormData().dropdown("Mode", C.PRIVACY_MODES.map(r => U.pretty(r))).show(p); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const vals = [...NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString())].filter(([k]) => /script\.privacy\./.test(k)).map(([, v]) => v);
        check('ID 列表经拼名函数做成的选项（Public / Private / Whitelist）登记翻译', ['Public', 'Private', 'Whitelist'].every(v => vals.includes(v)), JSON.stringify(vals));
    }
    {
        // Molang 表达式、竖线分隔的数据记录、按键枚举不提取；带竖线的 HUD 文字照常
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/cv.js', Buffer.from('import { world } from "@minecraft/server";\n'
            + 'export const REWARDS = ["adaptive|Rapid Adaptation|p|duration|60", "adaptive|Rapid Adaptation|effect|speed"];\n'
            + 'const POSE_STOP = "!query.is_alive || (query.any_animation_finished && 1)";\n'
            + 'export function f(p, InputButton){ p.playAnimation("animation.x", { stopExpression: "(v.mode ?? 0) > 0 || (v.phase ?? 0) >= 9", controller: POSE_STOP });\n'
            + '  const buttons = [InputButton.Attack, "Attack", "Break", "Mine"]; for (const b of buttons) p.inputInfo.getButtonState(b);\n'
            + '  p.onScreenDisplay.setActionbar("§6Ground Zero §8| §fFlying"); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const vals = [...NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString())].filter(([k]) => /script\.cv\./.test(k)).map(([, v]) => v);
        check('Molang、竖线数据记录、按键枚举不提取；带竖线的 HUD 文字照常', vals.length === 1 && vals[0] === '§6Ground Zero §8| §fFlying', JSON.stringify(vals));
    }
    {
        // 直接在表达式里把 typeId 拼成名字 → 套 H；拼进括号里的固定小词（head / chest）登记并在运行时逐段翻译
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/ce.js',Buffer.from(`import { ActionFormData } from "@minecraft/server-ui";
const E = { frost: { name: "Frost Guard", types: ["head", "chest", "legs", "feet"] }, vit: { name: "Vitality", types: ["chest"] } };
function itemLabel(item) { if (!item) return "§7(nothing)"; return "§f" + (item.nameTag ?? item.typeId.replace(/^.*:/, "").replace(/_/g, " ")); }
export function show(player, item) {
  const form = new ActionFormData().title("§l§9Armor Enchants").body(\`Holding: \${itemLabel(item)}\\n§7§oGreen = usable on your held item\`);
  for (const id in E) { const e = E[id]; const slots = e.types.filter(t => ["head", "chest", "legs", "feet"].includes(t));
    const where = slots.length && slots.length < 4 ? \` §8(\${slots.join("/")})\` : "";
    form.button(\`§2§l\${e.name}§r\${where}\\n§7Max II\`); }
  form.show(player);
}`));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const js = mm.files.get('BP/scripts/ce.js').toString();
        const rt = new Function(js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const a = JSON.stringify(rt.T(' §8(head/legs)')), b = JSON.stringify(rt.T('§f' + rt.H('minecraft:netherite_boots', 'netherite boots')));
        check('表达式里拼的物品名套 H；括号里斜杠分隔的固定小词逐段翻译', js.includes('__i18n.H(item.typeId,') && /"translate":"script\.ce\.word[_\d]*"\},\{"text":"\/"\},\{"translate"/.test(a) && b.includes('item.netherite_boots.name'), a + ' ' + b);
    }
    {
        // 选中标记 "§a> 名字"、cap(choice) 的大写选项、附魔 ID 拼名、setLore（不支持 RawMessage 时按简体中文固定写入）
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/eb.js', Buffer.from('import { ActionFormData } from "@minecraft/server-ui";\n'
            + 'export const MODES = [{ id: "disable", label: "Disable" }, { id: "line", label: "Line" }];\n'
            + 'export const OPTS = { line: [{ key: "curve", label: "Curve", choices: ["straight", "bezier"] }] };\n'
            + 'export const LORE = ["§8> §7Right-click §8| §fOpen the guide"];\n'
            + 'function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\n'
            + 'export function show(p, stack, e, active) { const f = new ActionFormData();\n'
            + '  for (const m of MODES) f.button(`${active === m.id ? "§a> " : ""}${m.label}`);\n'
            + '  for (const o of OPTS.line) for (const c of o.choices) f.button(`${o.label}: ${cap(c)}`);\n'
            + '  f.button(e.type.id.replace("minecraft:", "").replace(/_/g, " "));\n'
            + '  stack.setLore(LORE); f.show(p); }\n'));
        mm.files.set('RP/texts/zh_CN.lang', Buffer.from(((mm.files.get('RP/texts/zh_CN.lang') || '').toString()) + '\n'));
        await NS.runPipeline(mm, { baseName: 'fixture', bakeZh: true, bakeLang: {} }, () => {});
        const js = mm.files.get('BP/scripts/eb.js').toString();
        const en = NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString());
        const vals = [...en].filter(([k]) => /script\.eb\./.test(k)).map(([, v]) => v);
        const rt = new Function(js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const sel = JSON.stringify(rt.T('§a> Disable'));
        const ench = JSON.stringify(rt.T(rt.H('minecraft:fire_protection', 'fire protection')));
        check('选中标记逐段翻译、大写选项登记、附魔 ID 拼名、setLore 固定写入', /"translate":"script\.eb\./.test(sel) && vals.includes('Straight') && vals.includes('Bezier')
            && ench.includes('enchantment.protect.fire') && js.includes('__i18n.BA(LORE)') && js.includes('__i18n.H(e.type.id,'), JSON.stringify([sel, ench, vals]));
    }
    {
        // 作者在目标语言里直接复制了英文原句：移到“待翻译”段并列入翻译表；单个词（名字等）不动
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        const add = (f, t) => mm.files.set(f, Buffer.from(((mm.files.get(f) || '').toString()) + '\n' + t + '\n'));
        add('RP/texts/en_US.lang', 'eb.body=What are you playing on?\neb.brand=Minecraft');
        add('RP/texts/ja_JP.lang', 'eb.body=What are you playing on?\neb.brand=Minecraft');
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ja = mm.files.get('RP/texts/ja_JP.lang').toString();
        const sec = ja.split('从其他语言补全（待翻译）')[1] || '';
        check('目标语言里和原文一字不差的句子移到待翻译段', sec.includes('eb.body=What are you playing on?') && (ja.match(/eb\.body=/g) || []).length === 1 && !sec.includes('eb.brand='), ja.slice(-300));
    }
    {
        // `${DOT} ${A}Settings${R}`：两头都是变量、中间一个词的句式不做模糊匹配，否则会吞掉整段正文
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/guide.js', Buffer.from('import { ActionFormData } from "@minecraft/server-ui";\nconst A = "§e", R = "§r", DOT = "•";\nexport const PAGES = [`${DOT} ${A}Settings${R}`, "Keep the defaults. Settings has this again later."];\nexport function show(p, body) { new ActionFormData().body(body).show(p); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const js = mm.files.get('BP/scripts/guide.js').toString();
        const rt = new Function(js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const r = JSON.stringify(rt.M('Keep the defaults. Settings has this again later.'));
        const d = JSON.stringify(rt.M('• §eSettings§r'));
        check('一个词的开放句式不吞整句；单独的词逐段翻译', /^\{"rawtext":\[\{"translate":"script\.guide\.str[_\d]*"\}\]\}$/.test(r) && /translate/.test(d), r + ' ' + d);
    }
    {
        // 对象键名当下拉选项：Object.entries(C.ICON_TEXTURES).map(([s]) => s) → 键名登记翻译，原版名字用游戏自带的键
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/wp.js', Buffer.from('import { ModalFormData } from "@minecraft/server-ui";\nconst C = {}; C.ICON_TEXTURES = { "No Icon": "", "Oak Sapling": "textures/blocks/sapling_oak", "Redwood Sapling": "textures/blocks/redwood" };\nexport function show(p) { const i = Object.entries(C.ICON_TEXTURES); new ModalFormData().dropdown("Icon", i.map(([s]) => s)).show(p); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const js = mm.files.get('BP/scripts/wp.js').toString();
        const rt = new Function(js.slice(0, js.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const a = JSON.stringify(rt.T('Oak Sapling')), b = JSON.stringify(rt.T('Redwood Sapling'));
        check('对象键名当下拉选项登记翻译；原版名字用游戏自带键', a.includes('tile.sapling.oak.name') && /script\.wp\./.test(b), a + ' ' + b);
    }
    {
        // 以前生成的 %item.ntk:x.name.text（冒号处游戏断开，显示成键名）：换成不带冒号的键，各语言的值照抄
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/items/club.json', Buffer.from(JSON.stringify({ format_version: '1.21.0', 'minecraft:item': { description: { identifier: 'ntk:magma_club' }, components: { 'minecraft:display_name': { value: '%item.ntk.magma_club.name\n§7%enchantment.knockback §o%item.ntk:magma_club.name.text§r' } } } })));
        const add = (f, t) => mm.files.set(f, Buffer.from(((mm.files.get(f) || '').toString()) + '\n' + t + '\n'));
        add('RP/texts/en_US.lang', 'item.ntk.magma_club.name=Magma Club\nitem.ntk:magma_club.name.text=(15%% chance)');
        add('RP/texts/zh_CN.lang', 'item.ntk.magma_club.name=岩浆棒\nitem.ntk:magma_club.name.text=（15%%概率）');
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const dn = JSON.parse(mm.files.get('BP/items/club.json').toString())['minecraft:item'].components['minecraft:display_name'].value;
        const zh = NS.parseLang(mm.files.get('RP/texts/zh_CN.lang').toString());
        check('带冒号的 %键 换成不带冒号的键，译文照抄', dn.endsWith('§o%item.ntk.magma_club.name.text§r') && zh.get('item.ntk.magma_club.name.text') === '（15%%概率）', dn + ' ' + zh.get('item.ntk.magma_club.name.text'));
    }
    {
        // 作者自己的 localizeText(player, text)（只认葡 / 西）：调用处套 BL，中文玩家按放回的 zh_CN 译文显示；%s 行登记成句式
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/i18n/catalog.js', Buffer.from('export const translationCatalog = [\n  ["Tournament Announcer", "Locutor do Torneio", "Locutor del Torneo"],\n  ["Power: %s", "Poder: %s", "Poder: %s"],\n  ["Lower your fighting power", "Diminua seu poder de luta", "Reduce tu poder de pelea"],\n  ["You are not in a party yet.", "Você ainda não faz parte de um time.", "Todavía no estás en un equipo."],\n  ["Benefits", "Benefícios", "Beneficios"],\n];\n'));
        mm.files.set('BP/scripts/i18n/index.js', Buffer.from('import { translationCatalog } from "./catalog.js";\nconst pt = new Map(translationCatalog.map(([e, p]) => [e, p]));\nfunction languageForPlayer(player) { const l = String(player?.clientSystemInfo?.locale ?? ""); return l.startsWith("pt") ? "pt" : "en"; }\nexport function localizeText(player, value) { return languageForPlayer(player) === "pt" ? (pt.get(value) ?? value) : value; }\n'));
        mm.files.set('BP/scripts/hud.js', Buffer.from('import { localizeText } from "./i18n/index.js";\nexport function hud(player, p) { player.setDynamicProperty("hud", localizeText(player, "Tournament Announcer").padEnd(24, " ") + localizeText(player, `Power: ${p}`)); }\n'));
        const r1 = await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        // 翻好的中文放回再转换
        const en = NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString());
        const zhLines = [...en].filter(([k]) => /script\.catalog\./.test(k)).map(([k, v]) => `${k}=${v === 'Tournament Announcer' ? '武道会播报员' : v.replace('Power', '力量')}`);
        void r1;
        const o = new MemFS(readDir(path.join(__dirname, 'fixture')));
        o.files.set('BP/scripts/i18n/catalog.js', Buffer.from('export const translationCatalog = [\n  ["Tournament Announcer", "Locutor do Torneio", "Locutor del Torneo"],\n  ["Power: %s", "Poder: %s", "Poder: %s"],\n  ["Lower your fighting power", "Diminua seu poder de luta", "Reduce tu poder de pelea"],\n  ["You are not in a party yet.", "Você ainda não faz parte de um time.", "Todavía no estás en un equipo."],\n  ["Benefits", "Benefícios", "Beneficios"],\n];\n'));
        o.files.set('BP/scripts/i18n/index.js', Buffer.from('import { translationCatalog } from "./catalog.js";\nconst pt = new Map(translationCatalog.map(([e, p]) => [e, p]));\nfunction languageForPlayer(player) { const l = String(player?.clientSystemInfo?.locale ?? ""); return l.startsWith("pt") ? "pt" : "en"; }\nexport function localizeText(player, value) { return languageForPlayer(player) === "pt" ? (pt.get(value) ?? value) : value; }\n'));
        o.files.set('BP/scripts/hud.js', Buffer.from('import { localizeText } from "./i18n/index.js";\nexport function hud(player, p) { player.setDynamicProperty("hud", localizeText(player, "Tournament Announcer").padEnd(24, " ") + localizeText(player, `Power: ${p}`)); }\n'));
        o.files.set('RP/texts/zh_CN.lang', Buffer.from(((o.files.get('RP/texts/zh_CN.lang') || '').toString()) + '\n' + zhLines.join('\n') + '\n'));
        await NS.runPipeline(o, { baseName: 'fixture' }, () => {});
        const hud = o.files.get('BP/scripts/hud.js').toString();
        let rt;
        for (const f of ['BP/scripts/i18n/catalog.js', 'BP/scripts/hud.js']) { const js = o.files.get(f).toString(); const e = js.indexOf('// ---- end i18n runtime ----'); if (e > 0) rt = new Function(js.slice(0, e).replace(/^import.*$/mg, '') + '\nreturn __i18n;')(); }
        const zh = { clientSystemInfo: { locale: 'zh-CN' } };
        const a = rt.BL(zh, 'Tournament Announcer'), b = rt.BL(zh, 'Power: 25'), c = rt.BL({ clientSystemInfo: { locale: 'en-US' } }, 'Power: 25');
        check('作者自己的 localizeText：调用处套 BL，中文玩家显示放回的译文', hud.includes('__i18n.BL(player, localizeText(player, "Tournament Announcer"))') && a === '武道会播报员' && b === '力量: 25' && c === 'Power: 25', JSON.stringify([a, b, c]));
    }
    {
        // 附加包需人工翻译：导出时相同原文合并成一行、已改的填进 translation；导入合并行写回所有位置
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/n1.js', Buffer.from('export function a(e){ e.nameTag = "Old Guard"; }\n'));
        mm.files.set('BP/scripts/n2.js', Buffer.from('export function b(e){ e.nameTag = "Old Guard"; }\n'));
        const res = await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ms = res.manualSession;
        const items = ms.ctx.untranslatable.filter(u => u.text === 'Old Guard');
        ms.setValue(items[0].ref, '老守卫');
        const rows = NS.worldParseCsv(ms.workbook()['untranslatable.csv'].slice(1));
        const h = rows[0], og = rows.filter(r => r[h.indexOf('text')] === 'Old Guard');
        const okExport = items.length === 2 && og.length === 1 && og[0][h.indexOf('ref')].split(';').length === 2;
        og[0][h.indexOf('translation')] = '老卫兵';
        const imp = ms.importCsv(rows.map(r => r.map(x => /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x).join(',')).join('\n'));
        check('需人工翻译导出合并相同原文；导入合并行写回所有位置', okExport && items.every(u => ms.getText(u.ref) === '老卫兵') && imp.applied === 2, JSON.stringify(og));
    }
    {
        // 先存进常量再 runCommand(常量) 的命令不提取
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/flame.js', Buffer.from('import { world, system } from "@minecraft/server";\nconst COMMAND = "function flamethrower";\nconst MSG = "The flamethrower is overheating!";\nexport function f(player) { player.runCommand(COMMAND); player.sendMessage(MSG); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const vals = [...NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString())].filter(([k]) => /script\.flame\./.test(k)).map(([, v]) => v);
        check('存进常量再执行的命令不提取', !vals.includes('function flamethrower') && vals.includes('The flamethrower is overheating!'), JSON.stringify(vals));
    }
    {
        // 原版名字的多语言表：葡萄牙语 / 西班牙语写的原版名字也认得出
        const a = NS.vanillaKeyFor('diamond_sword', 'item', 'Espada de diamante');
        const b = NS.vanillaKeyFor('minecraft:zombie', 'entity', 'Zumbi');
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/wp2.js', Buffer.from('import { ModalFormData } from "@minecraft/server-ui";\nconst C = {}; C.ICONES = { "Muda de Carvalho": "textures/blocks/sapling_oak", "Meu Ícone": "x" };\nexport function show(p) { const i = Object.keys(C.ICONES); new ModalFormData().dropdown("Ícone", i).show(p); }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const js = mm.files.get('BP/scripts/wp2.js').toString();
        check('原版名字多语言表：葡萄牙语原版名也换成游戏自带键', a === 'item.diamond_sword.name' && b === 'entity.zombie.name' && js.includes('["Muda de Carvalho","tile.sapling.oak.name"]'), JSON.stringify([a, b, NS.VANILLA.intl.pt_BR['tile.sapling.oak.name']]));
    }
    {
        // 调试输出：xx_debug.js / xx_probe.js 整个文件、抛出的错误、错误信息表、一层层转给调试函数的包装、算哈希的字符串、调试日志里的参数
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/wall_debug.js', Buffer.from('export function f(p, n) { p.onScreenDisplay.setActionBar(`Debug on | walls ${n}`); p.sendMessage("Wall debug is enabled."); }\n'));
        mm.files.set('BP/scripts/canon.js', Buffer.from('import { system } from "@minecraft/server";\nconst errors = { MISSING: `Item must have a durability component.` };\nfunction debugCannon(m) { console.warn(m); }\nfunction logCannon(c, msg) { debugCannon(`tick=${system.currentTick} ${msg}`); }\nfunction logEvery(c, k, msg) { logCannon(c, msg); }\nfunction hashString(s) { return s.length; }\nfunction failPearl(o, reason) { debugPearl(o, `fail: ${reason}`); }\nfunction debugPearl(o, m) { console.warn(m); }\n'
            + 'export function f(p, c, t) { if (!c) throw new ReferenceError("Missing modified structure."); logEvery(c, "k", `cooldown target=${t}`); hashString(`${c}:${t}:jungle`); failPearl(p, "unloaded"); p.sendMessage("The cannon is ready to fire."); return errors; }\n'));
        await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const vals = [...NS.parseLang(mm.files.get('RP/texts/en_US.lang').toString())].filter(([k]) => /script\.(wall_debug|canon)\./.test(k)).map(([, v]) => v);
        check('调试输出、错误信息、哈希字符串不提取；正常提示照常', vals.length === 1 && vals[0] === 'The cannon is ready to fire.', JSON.stringify(vals));
    }
    {
        // 计分板显示名：默认隐藏（不导出），勾选后才显示
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/sb.js', Buffer.from('import { world } from "@minecraft/server";\nexport function f(e) { world.scoreboard.addObjective("kills", "Kill Count"); e.nameTag = "Village Guard"; }\n'));
        const res = await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ms = res.manualSession;
        const cats = ms.ctx.untranslatable.map(u => NS.worldCategoryOf(u));
        const csv1 = ms.workbook()['untranslatable.csv'];
        ms.hiddenCats.delete('计分板');
        const csv2 = ms.workbook()['untranslatable.csv'];
        check('计分板名默认隐藏，勾选后导出', cats.includes('计分板') && !csv1.includes('Kill Count') && csv1.includes('Village Guard') && csv2.includes('Kill Count'), JSON.stringify(cats));
        // 别的软件填写的翻译表：多行译文没加引号，也能正确读回
        const csv = 'ref,location,where,text,reason,count,translation\n"92|[3,""book""]",L,讲台书标题,Link,x,1,连接过去\n"328|[5,""pages"",1]",L,第 2 页,"\n\n- After -\nEV = 14",x,1,\n\n- 获得后 -\n期望值 = 14\n"386|[3,""pages"",0]",L,第 1 页,Hi,x,1,你好\n';
        const rows = NS.worldParseCsv(csv);
        check('翻译表：没加引号的多行译文按同一格读回', rows.length === 4 && rows[2][6] === '\n\n- 获得后 -\n期望值 = 14' && rows[3][6] === '你好' && rows[1][6] === '连接过去', JSON.stringify(rows.map(r => r[6])));
    }
    {
        // 编辑器勾了“只看未修改”：导出的需人工翻译表也只含还没改过的
        const mm = new MemFS(readDir(path.join(__dirname, 'fixture')));
        mm.files.set('BP/scripts/todo.js', Buffer.from('export function a(e){ e.nameTag = "Old Guard"; }\nexport function b(e){ e.nameTag = "Young Guard"; }\n'));
        const res = await NS.runPipeline(mm, { baseName: 'fixture' }, () => {});
        const ms = res.manualSession;
        ms.setValue(ms.ctx.untranslatable.find(u => u.text === 'Old Guard').ref, '老守卫');
        const all = ms.workbook()['untranslatable.csv'];
        ms.exportOnlyTodo = true;
        const todo = ms.workbook()['untranslatable.csv'];
        check('勾了只看未修改时导出只含未改过的', all.includes('Old Guard') && all.includes('Young Guard') && !todo.includes('Old Guard') && todo.includes('Young Guard'), todo);
    }
    {
        // 沉浸式工作台：动作栏把前缀和格子内容拼成一行；聊天栏把 Error.message 发出去。
        // 物品名在另一个文件里登记，运行时共用一份查找表。
        const key = '__ADDON_I18N_TEST_STATION__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key };
        const names = NS.processScript(
            'export const NAMES = { "minecraft:crafting_table": "Bancada de Trabalho" };\n',
            'BP/scripts/recipe_catalog.js', new NS.ExtractContext({ splitNewlines: false }), opt);
        const bullet = '\u2022';
        const src = [
            'export function message(p, text) { p.sendMessage("§b[Cinematic] §r" + text); }',
            'export function take(ctx) {',
            '  if (!ctx.slot) throw new Error("Esse slot está vazio.");',
            '  try { if (!ctx.ok) throw new Error("Esse item não cabe nesta área da estação."); }',
            '  catch (e) { message(ctx.p, "§c" + (e.message || e)); }',
            '  if (!ctx.space) throw Error("Esse espaço está vazio.");',
            '  if (!ctx.n) throw new TypeError("station index");',
            '  if (!ctx.ref) throw new ReferenceError("Missing modified structure.");',
            '  const errors = { MISSING: "Missing modified structure." };',
            '  return errors;',
            '}',
            'export function hint(ctx, index, item, amount) {',
            '  const visible = item ? label(item) + " §e×" + amount : "§7Vazia";',
            '  const prefix = ctx.role === "input" ? "§bCélula " + (index + 1) + " §8' + bullet + ' §f" : "";',
            '  ctx.p.onScreenDisplay.setActionBar(prefix + visible);',
            '  const mark = ctx.filled ? "§fFrasco " + index + " §a' + bullet + ' Mão vazia: retirar" : "§fFrasco " + index + " §7' + bullet + ' Com frasco: colocar";',
            '  const head = (index >= 1 && index <= 3) ? "§bFrasco " + index : "§bIngrediente";',
            '  ctx.p.onScreenDisplay.setActionBar(head + " §8' + bullet + ' §f" + mark);',
            '}',
            ''
        ].join('\n');
        const stationCtx = new NS.ExtractContext({ splitNewlines: false });
        const station = NS.processScript(src, 'BP/scripts/direct.js', stationCtx, opt);
        const js = station.content;
        const vals = [...stationCtx.entries.values()].map(e => e.value);
        const load = (out) => new Function(out.content.slice(0, out.content.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        load(names);
        const rt = load(station);
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n || typeof n === 'string') return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const vazia = rt.M('§bCélula 8 §8' + bullet + ' §f§7Vazia');
        const named = rt.M('§bCélula 7 §8' + bullet + ' §fBancada de Trabalho §e×1');
        const bottle = rt.M('§bFrasco 1 §8' + bullet + ' §f§fFrasco 1 §7' + bullet + ' Com frasco: colocar');
        const chat = rt.M('§cEsse slot está vazio.');
        check('沉浸式工作台：给玩家看的 Error 句子登记，throw 保持原文；开发者错误仍不登记',
            js.includes('throw new Error("Esse slot está vazio.")') && js.includes('throw new Error("Esse item não cabe nesta área da estação.")') && js.includes('throw Error("Esse espaço está vazio.")')
            && vals.includes('Esse slot está vazio.') && vals.includes('Esse item não cabe nesta área da estação.') && vals.includes('Esse espaço está vazio.')
            && !vals.includes('station index') && !vals.includes('Missing modified structure.'),
            JSON.stringify(vals));
        check('  └ 聊天栏带颜色码的错误句能对上', chat && chat.rawtext && chat.rawtext.some(x => x.translate) && !rawWords(chat).length, JSON.stringify(chat));
        check('  └ 动作栏两段拼在一行时分别对上，物品名来自另一个文件',
            vazia && vazia.rawtext && vazia.rawtext.filter(x => x.translate).length === 2 && !rawWords(vazia).length
            && named && named.rawtext && named.rawtext.filter(x => x.translate).length === 2 && !rawWords(named).some(t => /Bancada/.test(t)),
            JSON.stringify({ vazia, named }));
        check('  └ 短句式只吃序号，不把后面的句子留在原文里',
            bottle && bottle.rawtext && bottle.rawtext.filter(x => x.translate).length === 2 && !rawWords(bottle).some(t => /Frasco|colocar/.test(t)),
            JSON.stringify(bottle));
        delete globalThis[key];
    }
    {
        // 五号化合物：自定义表单把正文存起来再交给真正的表单；技能动作栏把名字、技能、[READY] 拼成一行
        const key = '__ADDON_I18N_TEST_COMPOUND__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button', 'label']), colonPrefix: true };
        const src = [
            'import { ActionFormData } from "@minecraft/server-ui";',
            'const A_BLOOD_RUSH = "Blood Rush";',
            'function bigNameOf(p) { return p === "coward" ? "THE COWARD" : "THE MANIAC"; }',
            'function abilityHudSegment(sel, cd) {',
            '  if (sel === A_BLOOD_RUSH) {',
            '    const cdTxt = cd > 0 ? `§7 [${Math.ceil(cd / 20)}s]` : "§a [READY]";',
            '    return `§b✦ ${sel}${cdTxt}`;',
            '  }',
            '  return "";',
            '}',
            'function drawHud(player, personality) {',
            '  const line = "§c§l" + bigNameOf(personality) + "  §r" + abilityHudSegment(A_BLOOD_RUSH, 0);',
            '  player.onScreenDisplay.setActionBar(line);',
            '}',
            'const OBJECTIVE = "punches or weapon hits that hurt monsters you can see during Blood Rush";',
            'function describe(target, ability) { return target + " " + OBJECTIVE + " with " + ability + " selected."; }',
            'function questLine(target, ability) { return "- Goal: " + describe(target, ability); }',
            'function readable(text) { return String(text).replaceAll("§8", "§7"); }',
            'export function devForm() {',
            '  let body = "";',
            '  return {',
            '    body(text) { body = text; return this; },',
            '    button(text) { return this; },',
            '    show(player) {',
            '      const ui = new ActionFormData();',
            '      ui.body(readable(body) + "\\n\\n§6COMMAND PAGE 1 / 1");',
            '    }',
            '  };',
            '}',
            'const activeOr = () => "\\n§7(currently active)";',
            'export function menu(player, odds) {',
            '  const personality = "Maniac";',
            '  const button = (text) => { const ui = new ActionFormData(); ui.button(text); };',
            '  for (const lane of ["Maniac", "Warrior", "Coward"]) button(`${lane === personality ? "§a" : "§7"}${lane} challenges`);',
            '  const form = devForm();',
            '  form.button(`§bRandom Origin${activeOr()}`);',
            '  form.button(`§dPotential Origin${activeOr()}`);',
            '  form.body(',
            '    "Choose the origin flow for first-time players.\\n\\n" +',
            '    "§bRandom Origin§r — every new player receives §9Compound V§r.\\n" +',
            '    `§dPotential Origin§r — everyone rolls potential: ${odds}.\\n` +',
            '    "§8Applies to players who have not been offered an origin yet.\\n"',
            '  );',
            '}',
            'const DURATION = "Blood Rush Rush duration: 2 to 3 seconds";',
            'const COST = "Blood Rush Blood cost: 25 resource";',
            'function topic(label) { return label.slice(0, label.indexOf(":")).trim(); }',
            'function applies(label) { return "Applies to: " + topic(label) + "."; }',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/compound.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n || typeof n === 'string') return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const origin = rt.M('§bRandom Origin§r — every new player receives §9Compound V§r.');
        const potential = rt.M('§dPotential Origin§r — everyone rolls potential: §720% Human§r.');
        const appliesLine = rt.M('§7Applies to players who have not been offered an origin yet.');
        const bar = rt.M('§c§lTHE MANIAC  §r§b✦ Blood Rush§a [READY]');
        const goal = rt.M('- Goal: 12 punches or weapon hits that hurt monsters you can see during Blood Rush with Blood Rush selected.');
        const lane = rt.M('§aManiac challenges');
        const about = rt.M('Applies to: Blood Rush Rush duration.');
        const cost = rt.M('Applies to: Blood Rush Blood cost.');
        check('五号化合物：表单说明整句登记，短按钮名不吞后面的句子；§8 换成 §7 仍能对上',
            vals.includes('Choose the origin flow for first-time players.')
            && vals.includes('§bRandom Origin§r — every new player receives §9Compound V§r.')
            && origin && origin.rawtext && origin.rawtext.some(x => x.translate) && !rawWords(origin).some(t => /receives|Compound/.test(t))
            && potential && potential.rawtext && potential.rawtext.some(x => x.translate) && !rawWords(potential).some(t => /rolls potential/.test(t))
            && appliesLine && appliesLine.rawtext && appliesLine.rawtext.some(x => x.translate) && !rawWords(appliesLine).length,
            JSON.stringify({ origin, potential, appliesLine }));
        check('  └ 动作栏名字、技能、[READY] 按段翻译；比较用的技能名不被改写',
            out.content.includes('if (sel === A_BLOOD_RUSH)')
            && vals.includes('§a [READY]') && vals.includes('THE MANIAC]') === false && vals.includes('THE MANIAC')
            && bar && bar.rawtext && bar.rawtext.filter(x => x.translate).length >= 3 && !rawWords(bar).some(t => /MANIAC|Blood|READY/.test(t)),
            JSON.stringify(bar));
        check('  └ 目标句、人格按钮、升级说明的 Applies to 不再把说明留在原文里',
            goal && !rawWords(goal).some(t => /punches|selected/.test(t))
            && lane && lane.rawtext && !rawWords(lane).some(t => /Maniac|challenges/.test(t))
            && about && !rawWords(about).some(t => /Blood Rush Rush duration|Applies/.test(t))
            && cost && !rawWords(cost).some(t => /Blood cost|Applies/.test(t)),
            JSON.stringify({ goal, lane, about, cost }));
        delete globalThis[key];
    }
    {
        // 五号化合物第二轮：目标句被“- Goal: %s.”从句号处切开；短句式切开按钮和“未解锁”；单位和 {x} 说明留在原文；插值后的 % 在表单里变成 %%
        const key = '__ADDON_I18N_TEST_COMPOUND_BODY__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button', 'label']), colonPrefix: true };
        const src = [
            'import { ActionFormData } from "@minecraft/server-ui";',
            'const units = { damage: "health", range: "blocks" };',
            'const families = { poison: "poison", pool: "acid pool", spray: "spray" };',
            'const suffixes = { Duration: "How long {x} lasts before ending." };',
            'function words(k) { return k.replace(/^./, c => c.toUpperCase()); }',
            'function settingLine(key, value) {',
            '  let text = String(value);',
            '  if (units[key]) text += " " + units[key];',
            '  const label = key === "damage" ? "Damage per hit" : "Reach";',
            '  return label + ": " + text;',
            '}',
            'function explain(key) {',
            '  const subject = families[key];',
            '  return suffixes.Duration.replaceAll("{x}", subject);',
            '}',
            'function goal(task) { return "- Goal: " + task + "."; }',
            'const hit = (n, ability) => `Hit monsters ${n} times with ${ability}.`;',
            'export function show(player, n, odds) {',
            '  const personality = "haste";',
            '  const line = ["haste", "speed"].map(effect => words(effect) + ": " + (effect === personality ? "Not unlocked from this power" : "Level I" + " unlocked from this power")).join("\\n");',
            '  player.sendMessage(line);',
            '  player.sendMessage(settingLine("damage", 3));',
            '  player.sendMessage(settingLine("range", 12));',
            '  player.sendMessage(explain("poison"));',
            '  player.sendMessage("Applies to: " + "Glob and pool poison: I → II".slice(0, "Glob and pool poison: I → II".indexOf(":")) + ".");',
            '  const title = "About your power";',
            '  const on = true;',
            '  const form = new ActionFormData();',
            '  form.button((on ? "> §b" : "§f") + title);',
            '  form.body(`§7${odds}% Human§r / §9${n}% Compound V§r`);',
            '  form.body(goal(hit(24, "Acid Vomit")));',
            '  const cap = `${n} power${n === 1 ? "" : "s"}`;',
            '  form.button(cap);',
            '}',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/compound-body.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n || typeof n === 'string') return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const goalLine = rt.M('- Goal: Hit monsters 24 times with Acid Vomit.');
        const about = rt.M('> §bAbout your power');
        const locked = rt.M('Haste: Not unlocked from this power');
        const health = rt.M('Damage per hit: 3 health');
        const blocks = rt.M('Reach: 12 blocks');
        const how = rt.M('How long poison lasts before ending.');
        const topic = rt.M('Applies to: Glob and pool poison.');
        const odds = vals.find(v => /Human/.test(v) && /Compound V/.test(v));
        check('五号化合物：目标句不被句号句式吞掉，按钮和“未解锁”按整句对上',
            goalLine && !rawWords(goalLine).some(t => /Hit monsters|Acid/.test(t))
            && about && !rawWords(about).some(t => /About your|power/.test(t))
            && locked && !rawWords(locked).some(t => /Haste|Not unlocked|unlocked from/.test(t))
            && vals.includes('About your power') && vals.includes('Not unlocked from this power') && vals.includes('Haste'),
            JSON.stringify({ goal: rawWords(goalLine), about: rawWords(about), locked: rawWords(locked), hasAbout: vals.includes('About your power'), hasLock: vals.includes('Not unlocked from this power'), hasHaste: vals.includes('Haste') }));
        check('  └ 单位、{x} 说明、罗马数字升级名不再留在原文里',
            health && !rawWords(health).some(t => /health|Damage/.test(t))
            && blocks && !rawWords(blocks).some(t => /blocks|Reach/.test(t))
            && how && !rawWords(how).some(t => /How long|poison|lasts/.test(t))
            && topic && !rawWords(topic).some(t => /Glob|poison|Applies/.test(t)),
            JSON.stringify({ health, blocks, how, topic }));
        check('  └ 表单里插值后面的百分号不写进带参数的译文',
            odds && !/%%/.test(odds) && /%1\$s/.test(odds),
            JSON.stringify(odds));
        delete globalThis[key];
    }
    {
        // 内部编号不是句子：prefix + "_seconds"、kind + "Push"。说明表的键名要变成画面上的 Pull / Push。
        const key = '__ADDON_I18N_TEST_ID_FRAGMENT__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']), colonPrefix: true };
        const src = [
            'const help = {',
            '  pull: "How strongly the move pulls creatures closer.",',
            '  push: "The horizontal shove delivered to a target; larger values cause stronger knockback.",',
            '  swirl: "How strongly the move spins creatures around its middle.",',
            '  jump: "Jump Boost lets you jump higher."',
            '};',
            'function words(k) { return k.replace(/^./, c => c.toUpperCase()); }',
            'function record(event) { return event; }',
            'function stat(player, id) { return player[id]; }',
            'export function f(player, prefix, kind) {',
            '  record(prefix + "_seconds");',
            '  stat(player, kind + "Push");',
            '  player.sendMessage(words("pull") + ": 0.3");',
            '  player.sendMessage(words("push") + ": 0.7");',
            '  player.sendMessage(help.pull);',
            '}',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/soulRemedy.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n || typeof n === 'string') return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const pull = rt.M('Pull: 0.3');
        const push = rt.M('Push: 0.7');
        check('奖品说明去掉末尾的 · 300s 后能对上；奖励行里的 Luck 不再留在原文里', (() => {
            const key = '__ADDON_I18N_TEST_PRIZE__';
            delete globalThis[key];
            const src = [
                'export const ABILITY = "Lucky Shot";',
                'export function prize(level) { return "+" + level * 25 + "% dice damage; no Strength potion"; }',
                'export function hunger() { return "Blindness + Hunger"; }',
                'export function rewardText(v) { return "Luck " + v; }',
                'export function rewardLine(ability, v) { return "§6- Reward: §e" + ability + " · " + rewardText(v) + "§r"; }',
                'export function show(p, level, ability, v, seconds) {',
                '  p.sendMessage(prize(level) + " · " + seconds + "s");',
                '  p.sendMessage(hunger() + " · " + seconds + "s");',
                '  p.sendMessage(rewardLine(ability, v));',
                '}',
                ''
            ].join('\n');
            const ctx = new NS.ExtractContext({ splitNewlines: false });
            const out = NS.processScript(src, 'BP/scripts/jackpotGuide.js', ctx, { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) });
            const vals = [...ctx.entries.values()].map(e => e.value);
            const end = out.content.indexOf('// ---- end i18n runtime ----');
            const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
            const rawWords = (r) => {
                const hit = [];
                const walk = (n) => {
                    if (!n || typeof n === 'string') { if (typeof n === 'string' && /\p{L}/u.test(n)) hit.push(n); return; }
                    if (!n) return;
                    if (Array.isArray(n)) { n.forEach(walk); return; }
                    if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                    if (n.with) walk(n.with);
                    if (n.rawtext) n.rawtext.forEach(walk);
                };
                walk(r);
                return hit;
            };
            const dice = rt.M('+50% dice damage; no Strength potion · 300s');
            const blind = rt.M('Blindness + Hunger · 15s');
            const reward = rt.M('§6- Reward: §eLucky Shot · Luck 1§r');
            const ok = !!(dice && !rawWords(dice).some(t => /dice|Strength|potion/.test(t))
                && blind && !rawWords(blind).some(t => /Blindness|Hunger/.test(t))
                && reward && !rawWords(reward).some(t => /Lucky|Luck|Reward/.test(t))
                && !vals.some(v => /20%%/.test(v)));
            delete globalThis[key];
            if (!ok) console.log('      prize', JSON.stringify({ dice, blind, reward, vals }));
            return ok;
        })());
        check('内部编号 _seconds / Push 不登记成句式；说明表键名 Pull、Push 能对上',
            !vals.some(v => /_seconds|%1\$sPush|%1\$s_seconds/.test(v))
            && vals.includes('Pull') && vals.includes('Push')
            && pull && !rawWords(pull).some(t => /Pull/.test(t))
            && push && !rawWords(push).some(t => /Push/.test(t))
            && out.content.includes('prefix + "_seconds"') && out.content.includes('kind + "Push"'),
            JSON.stringify({ vals: vals.filter(v => /second|Push|Pull|push|pull/i.test(v)), pull, push }));
        delete globalThis[key];
    }
    {
        const key = '__ADDON_I18N_TEST_DOSSIER__';
        delete globalThis[key];
        const src = [
            'export const ABOUT = "About your power";',
            'export const ABILITIES = { "Adaptation": 1 };',
            'export const DETAILS = "Lightning Punch sends lightning at an enemy. Its reach grows from 4 to 24 blocks.";',
            'export function title(name, more) { return name + (more ? " (continued)" : ""); }',
            'export function learned(n) { return n + "% learned"; }',
            'export function grant(name, who) { return "§a§lGRANT §r§a" + name + " §8to " + who; }',
            'export function show(p, name, n, who) {',
            '  p.sendMessage(title(ABOUT, true));',
            '  p.sendMessage(learned(n));',
            '  p.sendMessage("+ §r" + grant(name, who));',
            '  p.sendMessage(DETAILS);',
            '}',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/powerUi.js', ctx, { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) });
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (typeof n === 'string') { if (/\p{L}/u.test(n)) hit.push(n); return; }
                if (!n) return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const cont = rt.M('About your power (continued)');
        const adapt = rt.M('Adaptation (continued)');
        const learn = rt.M('§a|||| §70% learned');
        const grant = rt.M('+ §r§a§lGRANT §r§aShock Fist §8to Steve');
        const wrapped = rt.M('Lightning Punch sends lightning\nat an enemy. Its reach grows\nfrom 4 to 24 blocks.');
        check('续页 (continued)、% learned、授权按钮和按列折行的档案正文能对上',
            vals.includes('(continued)') && vals.some(v => /learned/.test(v) && !/blueprint/.test(v))
            && cont && !rawWords(cont).some(t => /About your power/.test(t))
            && adapt && !rawWords(adapt).some(t => /Adaptation/.test(t))
            && learn && !rawWords(learn).some(t => /learned/.test(t))
            && grant && !rawWords(grant).some(t => /GRANT|\bto\b/.test(t))
            && wrapped && !rawWords(wrapped).some(t => /Lightning|reach|blocks/.test(t)),
            JSON.stringify({ cont, adapt, learn, grant, wrapped, vals }));
        delete globalThis[key];
    }
    {
        const key = '__ADDON_I18N_TEST_LAYOUT__';
        delete globalThis[key];
        const src = [
            'export const TYPES = { fire: { name: "Fire", color: "§c" } };',
            'export const PHRASE = "blocks swum underwater";',
            'export const DIVE = "Deep Dive";',
            'export const BLINK = "Blink";',
            'const idle = " §7ready";',
            'export function row(color, name, n, bar) { return color + name + ": " + n + " seconds of learning\\n" + bar + " §7" + n + "% learned"; }',
            'export function locked(color, name, bar) { return color + name + ": locked — earn its challenge upgrade\\n" + bar + " §7LOCKED"; }',
            'export function goal(n, ability) { return "- Goal: " + n + " " + PHRASE + " with " + ability + " selected."; }',
            'export function progress(text) { return "§b- Progress: " + text + "§r"; }',
            'export const TITLE = "§b§lYOUR CHALLENGE§r";',
            'export function show(p, n, ability, text) {',
            '  p.sendMessage(TITLE + "\\n§f" + goal(n, ability) + "§r\\n" + progress(text));',
            '}',
            'export function header(n) { return "§8DOSSIER " + n + "  /  ALL POWERS"; }',
            'export function browse(n) { return "§7" + n + " powers   §8|   Scroll to browse powers"; }',
            'export const DETAILS = "Arc Lightning fires while you hold crouch with an empty hand. It cannot fire in water. Its reach grows from 3 to 9 blocks, and upgrades let it hit through a line of enemies.";',
            ''
        ].join('\n');
        // 上面的正则只是占位。真正的词边界补丁作用在附加包的 hud.js 原文上。
        const hudSrc = 'function withoutRepeatedAbility(text,name){const escaped=name.replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&");const patterns=[new RegExp("^\\\\s*(?:\\\\[\\\\s*)?[✦✖⚡]\\\\s*"+escaped+"\\\\s*(?:\\\\]\\\\s*)?(?:[|:·•]\\\\s*)?","i")];return patterns;}\n';
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/adaptive.js', ctx, { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) });
        const hud = NS.processScript(hudSrc, 'BP/scripts/core/hud.js', new NS.ExtractContext({ splitNewlines: false }), { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) });
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n) return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const monitor = rt.M('§cFire§r: 30 seconds of learning\n§a|||| §70% learned');
        const locked = rt.M('§cFire§r: locked — earn its challenge upgrade\n§8|||||||||| §7LOCKED');
        const body = rt.M('§b§lYOUR CHALLENGE§r\n§f- Goal: 120 blocks swum underwater with Deep Dive selected.§r\n§b- Progress: 0 / 120§r');
        const dossier = rt.M('§8DOSSIER 01 / ALL POWERS');
        const browse = rt.M('§760 powers §8| Scroll to browse powers');
        const tail = rt.M('It cannot fire in water. Its reach grows from 3 to 9 blocks,');
        const ready = rt.M('§b✦ Blink §8· §7ready');
        const kept = (r) => JSON.stringify(r).includes('\\n') || vals.some(v => /seconds of learning\n|challenge upgrade\n/.test(v) && JSON.stringify(r).includes('script.adaptive.fmt'));
        const ok = kept(monitor) && !rawWords(monitor).some(t => /seconds of learning|learned|Fire/.test(t))
            && kept(locked) && !rawWords(locked).some(t => /locked|LOCKED|Fire/.test(t))
            && JSON.stringify(body).includes('\\n') && !rawWords(body).some(t => /Goal|blocks swum|selected|Deep Dive|CHALLENGE|Progress/.test(t))
            && dossier && !rawWords(dossier).some(t => /DOSSIER|POWERS/.test(t))
            && browse && !rawWords(browse).some(t => /powers|Scroll|browse/.test(t))
            && vals.includes('Arc Lightning fires while you hold crouch with an empty hand.')
            && vals.includes('It cannot fire in water.')
            && vals.includes('ready')
            && tail && !rawWords(tail).some(t => /cannot fire in water/.test(t))
            && ready && !rawWords(ready).some(t => /ready|Blink/.test(t))
            && hud.content.includes('(?![A-Za-z])');
        check('学习监控保留换行，目标、档案折页、档案尾句和动作栏状态能对上', ok,
            JSON.stringify({ monitor, locked, body, dossier, browse, tail, ready, hud: hud.content.includes('(?![A-Za-z])'), vals: vals.filter(v => /ready|LOCKED|DOSSIER|water|learned|Goal|Fire/.test(v)) }));
        delete globalThis[key];
    }
    {
        // CV-2：升级结构里的冒号主题（无箭头/无数值变化、Unlock 前缀、单词主题）单独登记，普通 Title: Description 不拆分，且旧键与只放回译文不错配
        await require('./issue-171')(NS, MemFS, check);
        await require('./issue-172')(NS, MemFS, check);
        require('./issue-174')(NS, check);
        require('./issue-219')(NS, check);
        await require('./issue-175')(NS, MemFS, check);
        require('./issue-176')(NS, check);
        require('./issue-177')(NS, check);
        const key = '__ADDON_I18N_TEST_CV2_TOPICS__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']), colonPrefix: true };
        const src = [
            'import { ActionFormData } from "@minecraft/server-ui";',
            'const step = (stat, value, label, event, target) => ({ stat, value, label, event, target });',
            'function upgrade(text) { return text; }',
            'const PROFILES = {',
            '  shrink: {',
            '    base: { size: 0, slowFall: 0, micro: 0 },',
            '    upgrades: [',
            '      step("size", 1, "Small form: 70% → 45% of normal size", "small_distance", 180),',
            '      step("slowFall", 1, "Soft Landing: gain Slow Falling in small and micro forms", "small_distance", 320),',
            '      step("micro", 1, "Micro Form: shrink again to 10% size with 4 maximum health", "small_distance", 600),',
            '    ],',
            '  },',
            '  enlarge: {',
            '    base: { jump: 0, stomp: 0, colossal: 0, pin: 0, execute: 0, ring: 0, tier: 0 },',
            '    upgrades: [',
            '      step("jump", 1, "Heavy Bound: gain Jump Boost I while enlarged", "giant_distance", 250),',
            '      step("stomp", 1, "Impact Landing: 1-block falls hit 1 visible target within 3 blocks for 3 damage (3s recovery)", "giant_distance", 520),',
            '      step("colossal", 1, "Colossal Form: enlarge again to 6x size with 48 upright maximum health (24 hearts)", "power_hits", 24),',
            '      step("pin", 20, "Unlock Pressure Pin: three consecutive damaging pulses apply Slowness 1", "pm_streaks", 8),',
            '      step("pin", 30, "Ignored Second Pin: later upgrade for same stat should not be extracted", "pm_streaks", 16),',
            '      { stat: "execute", value: 0.1, label: "Finisher: targets at 10% health or lower take remaining health", event: "hits", target: 18 },',
            '      step("ring", 20, "Unlock Repulsion Ring: repel nearby attackers after a blocked hit", "ff_pressure", 10),',
            '      step("tier", 2, "Tier 2 Boost: should be skipped because topic has digit", "hits", 10),',
            '    ],',
            '  },',
            '};',
            'const note = "Story Hint: speak to the guard at dawn";',
            'const fake = upgrade("Normal Title: plain description without arrow");',
            'export function statContext(k, profile) {',
            '  const label = profile.upgrades.find(u => u.stat === k)?.label;',
            '  if (!label || !label.includes(":")) return "";',
            '  const topic = label.slice(0, label.indexOf(":")).trim();',
            '  return /\\d|→/.test(topic) ? "" : "Applies to: " + topic.replace(/^Unlock /, "") + ".";',
            '}',
            'export function show(p, msg) { new ActionFormData().body(msg).show(p); }',
            'export const keep = [PROFILES, note, fake];',
            ''
        ].join('\n');
        const helpSrc = [
            'const families = { ring: "Repulsion Ring", cross: "Crossed Sear", drag: "pulling or slowing" };',
            'const suffixes = { Range: "Maximum distance in blocks used by {x}." };',
            'export function explain(p, k) { return suffixes.Range.replaceAll("{x}", families[k]); }',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/masteryProfiles.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n) return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const expected = ['Colossal Form', 'Heavy Bound', 'Impact Landing', 'Micro Form', 'Soft Landing', 'Pressure Pin', 'Finisher'];
        const missingVals = expected.filter(t => !vals.includes(t));
        const runtimeMiss = expected.filter(t => {
            const res = rt.M(`Applies to: ${t}.`);
            return !res || !res.rawtext || rawWords(res).some(w => w.includes(t) || /Applies/.test(w));
        });
        check('CV-2：升级结构里的招式主题、Unlock 剥离与单词主题均被提取并在 Applies to 运行时翻译',
            missingVals.length === 0 && runtimeMiss.length === 0 && vals.includes('Small form'),
            JSON.stringify({ missingVals, runtimeMiss }));
        const falsePos = ['Story Hint', 'Normal Title', 'Ignored Second Pin', 'Tier 2 Boost'].filter(t => vals.includes(t));
        check('  └ 反例：普通 Title: Description、同名普通函数、同 stat 后续项及含数字前缀不被额外拆分',
            falsePos.length === 0,
            JSON.stringify({ falsePos }));
        // 流水线端到端：只放回旧 zh_CN.lang（无 en_US.lang，不含新增 word 键）时，已有 str 键不变且不抢占后续文件键
        const runPack = async (zhLang) => {
            const memFiles = new Map([
                ['BP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '11111111-1111-1111-1111-111111111111', version: [1, 0, 0] }, modules: [{ type: 'script', language: 'javascript', uuid: '22222222-2222-2222-2222-222222222222', version: [1, 0, 0], entry: 'scripts/masteryProfiles.js' }] })],
                ['RP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '33333333-3333-3333-3333-333333333333', version: [1, 0, 0] }, modules: [{ type: 'resources', uuid: '44444444-4444-4444-4444-444444444444', version: [1, 0, 0] }] })],
                ['BP/scripts/masteryProfiles.js', src],
                ['BP/scripts/masteryStatHelp.js', helpSrc],
            ]);
            if (zhLang) memFiles.set('RP/texts/zh_CN.lang', zhLang);
            const memFs = {
                list: () => [...memFiles.keys()],
                readText: async (p) => memFiles.get(p),
                readBinary: async () => null,
                writeText: async (p, c) => { memFiles.set(p, c); },
            };
            await NS.runPipeline(memFs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true, splitNewlines: false });
            return { en: NS.parseLang(memFiles.get('RP/texts/en_US.lang') || ''), zh: NS.parseLang(memFiles.get('RP/texts/zh_CN.lang') || ''), mp: memFiles.get('BP/scripts/masteryProfiles.js') };
        };
        const fresh = await runPack(null);
        // 构造只含旧 str 键（不含新增 script.masteryProfiles.word*）的 zh_CN.lang
        const oldZhLines = ['## ==== addon-i18n ===='];
        for (const [k, v] of fresh.en) {
            if (/^script\.masteryProfiles\.word/.test(k)) continue;
            oldZhLines.push(`${k}=ZH_${v}`);
        }
        const pb = await runPack(oldZhLines.join('\n'));
        const keyOfEn = (map, text) => [...map.entries()].find(([, v]) => v === text)?.[0];
        let mismatch = 0;
        for (const [k, v] of fresh.en) {
            if (/^script\.masteryProfiles\.word/.test(k)) continue;
            if (pb.en.get(k) !== v || pb.zh.get(k) !== `ZH_${v}`) mismatch++;
        }
        const repKey = keyOfEn(pb.en, 'Repulsion Ring');
        const colKey = keyOfEn(pb.en, 'Colossal Form');
        check('  └ 键稳定性：已有 str 键与后续文件键不变，只放回译文时零错配',
            mismatch === 0 && /^script\.masteryStatHelp\./.test(repKey || '') && /^script\.masteryProfiles\.word/.test(colKey || '') && pb.mp.includes('Colossal Form'),
            JSON.stringify({ mismatch, repKey, colKey }));
        // 只加载 masteryProfiles.js（不加载 masteryStatHelp.js），跨文件复用的 Repulsion Ring 在运行时仍能命中原键
        const mpEnd = pb.mp.indexOf('// ---- end i18n runtime ----');
        const rtOnlyMp = new Function(pb.mp.slice(0, mpEnd).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const repRes = rtOnlyMp.M('Applies to: Repulsion Ring.');
        const repJson = JSON.stringify(repRes);
        check('  └ 加载顺序无关：仅加载 masteryProfiles 时，跨文件复用的主题仍命中原键且无英文残留',
            repRes && repJson.includes(repKey) && !rawWords(repRes).some(w => /Repulsion|Applies/.test(w)),
            JSON.stringify({ repKey, repRes }));
        const topicOnly = NS.processScript(
            'const upgrades = [{ stat: "guard", value: 1, label: "Guard Stance: improve defense" }];',
            'BP/scripts/upgrades.js', new NS.ExtractContext({ splitNewlines: false }), { ...opt, deferTopics: true });
        check('  └ 仅有延后主题的脚本仍生成可登记的运行时',
            topicOnly.changed && topicOnly.deferredTopics.includes('Guard Stance') &&
                topicOnly.content.includes('// ---- end i18n runtime ----'));
        delete globalThis[key];
    }
    {
        // CV-1：说明模板表（如 suffixes）里带 {x} 占位符的首字母大写键名（Depth/Distance/Ticks/Rings/Rise）单独提取并在 cover() 运行时翻译；
        // 反例（普通配置对象、全大写常量对象、不含 {x} 的键）不误提取，且旧 str_*/word_* 键与只放回译文零错配
        const key = '__ADDON_I18N_TEST_CV1_SUFFIX_KEYS__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) };
        const src = [
            'const help = {',
            '  radius: "How far the effect reaches from its middle.",',
            '  damage: "How much health a hit takes before armour and bonuses.",',
            '  duration: "How long the move lasts.",',
            '  cooldown: "The starting wait before using the move again.",',
            '};',
            'const families = {',
            '  crater: "terrain crater",',
            '  hold: "held target",',
            '  pull: "grab pull",',
            '  crown: "fang crown",',
            '  wave: "rising wave",',
            '};',
            'const suffixes = {',
            '  Radius: "Distance from the centre to the edge of {x}, in blocks.",',
            '  Depth: "Maximum downward depth in blocks of {x}.",',
            '  Distance: "Distance that must be reached or maintained for {x}.",',
            '  Ticks: "How long {x} lasts; 20 game ticks equal one second.",',
            '  Rings: "Number of expanding rings produced by {x}.",',
            '  Rise: "Upward movement speed targeted by {x}.",',
            '  PlainKey: "A plain note without any template placeholder.",',
            '};',
            'const CONFIG = {',
            '  Mode: "Default server mode for normal players.",',
            '  Theme: "Dark blue panel style for menus.",',
            '  Layout: "Compact two-column form layout.",',
            '  Region: "Primary region used for matching.",',
            '};',
            'const unrelated = {',
            '  Notice: "The notice describes {x} for the player.",',
            '  Warning: "The warning gives more details about {x}.",',
            '  Reminder: "The reminder shows the owner of {x}.",',
            '  Summary: "The summary explains the effects of {x}.",',
            '};',
            'const CAPS = {',
            '  DEPTH: "Maximum downward depth in blocks of {x}.",',
            '  DISTANCE: "Distance that must be reached for {x}.",',
            '  TICKS: "How long {x} lasts for {x}.",',
            '  RINGS: "Number of rings produced by {x}.",',
            '};',
            'const SHORT = { Alpha: "{x}", Beta: "{x}", Gamma: "{x}", Delta: "{x}" };',
            'export function explain(k) {',
            '  if (help[k]) return help[k];',
            '  for (const [suffix, tpl] of Object.entries(suffixes)) {',
            '    if (k.endsWith(suffix)) return tpl.replaceAll("{x}", families[k.slice(0, -suffix.length)] || "");',
            '  }',
            '  return unrelated[k] || CONFIG[k] || CAPS[k] || SHORT[k] || null;',
            '}',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/masteryStatHelp.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n) return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const expectedWords = ['Depth', 'Distance', 'Ticks', 'Rings', 'Rise'];
        const missingWords = expectedWords.filter(w => !vals.includes(w));
        const lines = ['Crater Depth: 1', 'Hold Distance: 3', 'Pull Ticks: 20', 'Crown Rings: 2', 'Wave Rise: 4'];
        const runtimeMiss = lines.filter(line => {
            const res = rt.M(line);
            return !res || !res.rawtext || res.rawtext.filter(x => x.translate).length < 2 || rawWords(res).length > 0;
        });
        check('CV-1：说明模板表中的首字母大写后缀键 Depth/Distance/Ticks/Rings/Rise 均被提取并在 cover() 运行时翻译',
            missingWords.length === 0 && runtimeMiss.length === 0,
            JSON.stringify({ missingWords, runtimeMiss }));
        const falsePos = ['Mode', 'Theme', 'Layout', 'Region', 'Notice', 'Warning', 'Reminder', 'Summary', 'DEPTH', 'DISTANCE', 'TICKS', 'RINGS', 'PlainKey', 'Alpha', 'Beta'].filter(w => vals.includes(w));
        check('  └ 反例：未参与替换的同占位符说明表、普通配置、全大写常量及无占位符键不被误提取',
            falsePos.length === 0,
            JSON.stringify({ falsePos }));
        // 旧键及原文来自 v100 对同一夹具的真实输出。只把合成译文交给当前版。
        const runPack = async (zhLang) => {
            const memFiles = new Map([
                ['BP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '11111111-1111-1111-1111-111111111111', version: [1, 0, 0] }, modules: [{ type: 'script', language: 'javascript', uuid: '22222222-2222-2222-2222-222222222222', version: [1, 0, 0], entry: 'scripts/masteryStatHelp.js' }] })],
                ['RP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '33333333-3333-3333-3333-333333333333', version: [1, 0, 0] }, modules: [{ type: 'resources', uuid: '44444444-4444-4444-4444-444444444444', version: [1, 0, 0] }] })],
                ['BP/scripts/masteryStatHelp.js', src],
            ]);
            if (zhLang) memFiles.set('RP/texts/zh_CN.lang', zhLang);
            const memFs = {
                list: () => [...memFiles.keys()],
                readText: async (p) => memFiles.get(p),
                readBinary: async () => null,
                writeText: async (p, c) => { memFiles.set(p, c); },
            };
            await NS.runPipeline(memFs, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true, splitNewlines: false });
            return { en: NS.parseLang(memFiles.get('RP/texts/en_US.lang') || ''), zh: NS.parseLang(memFiles.get('RP/texts/zh_CN.lang') || '') };
        };
        const { en: oldEn } = require('./cv1-v100-lang.json');
        const fresh = await runPack(null);
        const oldZhLines = oldEn.map(([k, v]) => `${k}=译:${v}`);
        const pb = await runPack(['## ==== addon-i18n ====', ...oldZhLines].join('\n'));
        const mismatches = oldEn.filter(([k, v]) =>
            fresh.en.get(k) !== v || pb.en.get(k) !== v || pb.zh.get(k) !== `译:${v}`);
        const oldKeys = new Set(oldEn.map(([k]) => k));
        const oldValues = new Set(oldEn.map(([, v]) => v));
        const reallocated = [...pb.en].filter(([k, v]) => !oldKeys.has(k) && oldValues.has(v));
        check('  └ v100 跨版本回填：本次提取、只放回旧译文的新原文及旧译文均沿用既有键',
            mismatches.length === 0 && reallocated.length === 0, JSON.stringify({ mismatches, reallocated }));

        const keyFor = (entries, word) => [...entries].find(([, value]) => value === word)?.[0];
        const direct = [...ctx.entries].map(([k, e]) => [k, e.value]);
        const suffixKeys = expectedWords.map(word => [word, keyFor(direct, word), keyFor(fresh.en, word), keyFor(pb.en, word)]);
        check('  └ 键分配：直接与流水线延后模式使用相同的 suffix 键，回填后保持一致',
            suffixKeys.every(([, immediate, deferred, refilled]) =>
                /^script\.masteryStatHelp\.suffix(?:_\d+)?$/.test(immediate) && immediate === deferred && deferred === refilled),
            JSON.stringify(suffixKeys));
        delete globalThis[key];
    }
    {
        // CV-3B：ASCII 折叠整句精确查表 cf.get(sf) 应优先于冒号拆分回退 lv；
        // 完整句（如 Small form: 70% -> 45% of normal size）命中整句译文，动态数值标签（Damage: 20 / Radius: 5）仍回退到 lv
        const key = '__ADDON_I18N_TEST_CV3B_CF_BEFORE_LV__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']), colonPrefix: true };
        const src = [
            'import { ActionFormData } from "@minecraft/server-ui";',
            'const upgrades = [',
            '  "Small form: 70% → 45% of normal size",',
            '  "Shrink recovery: 12 → 10 seconds",',
            '  "Giant vitality: 28 → 32 maximum health (14 → 16 hearts)",',
            '];',
            'const help = {',
            '  damage: "How much health a hit takes before armour and bonuses.",',
            '  radius: "How far the effect reaches from its middle.",',
            '  duration: "How long the move lasts.",',
            '  cooldown: "The starting wait before using the move again.",',
            '};',
            'export const rewardLine = (r) => `§6- Reward: §e${r}§r`;',
            'export function show(p, msg) { new ActionFormData().body(msg).show(p); }',
            'export const keep = [upgrades, help];',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/masteryProfiles.js', ctx, opt);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const keyOf = (text) => [...ctx.entries.entries()].find(([, e]) => e.value === text)?.[0];
        const kSmallFull = keyOf('Small form: 70% → 45% of normal size');
        const kSmallPre = keyOf('Small form');
        const kShrinkFull = keyOf('Shrink recovery: 12 → 10 seconds');
        const kGiantFull = keyOf('Giant vitality: 28 → 32 maximum health (14 → 16 hearts)');
        const kDamage = keyOf('Damage');
        const kRadius = keyOf('Radius');

        const rSmall = rt.M('Small form: 70% -> 45% of normal size');
        const rReward = rt.M('§6- Reward: §eSmall form: 70% -> 45% of normal size§r');
        const rShrink = rt.M('Shrink recovery: 12 -> 10 seconds');
        const rGiant = rt.M('Giant vitality: 28 -> 32 maximum health (14 -> 16 hearts)');
        const fullHitOk = kSmallFull && kSmallPre
            && JSON.stringify(rSmall) === JSON.stringify({ rawtext: [{ translate: kSmallFull }] })
            && JSON.stringify(rReward).includes(kSmallFull) && !JSON.stringify(rReward).includes('of normal size')
            && JSON.stringify(rShrink) === JSON.stringify({ rawtext: [{ translate: kShrinkFull }] })
            && JSON.stringify(rGiant) === JSON.stringify({ rawtext: [{ translate: kGiantFull }] });
        check('CV-3B：ASCII 折叠的 → 奖励行优先命中整句译文，不被冒号拆分 lv 提前截胡',
            fullHitOk,
            JSON.stringify({ kSmallFull, kSmallPre, rSmall, rReward, rShrink, rGiant }));

        const rDmg = rt.M('Damage: 20');
        const rRad = rt.M('Radius: 5');
        const rLv = rt.M('Radius: 5 blocks');
        const lvFallbackOk = kDamage && kRadius
            && JSON.stringify(rDmg).includes(kDamage) && JSON.stringify(rDmg).includes('20')
            && JSON.stringify(rRad).includes(kRadius) && JSON.stringify(rRad).includes('5')
            && JSON.stringify(rLv) === JSON.stringify({ rawtext: [{ translate: kRadius }, { text: ': ' }, { text: '5 blocks' }] });
        check('  └ 反例：整句未登记的动态数值标签 Damage: 20、Radius: 5、Radius: 5 blocks 仍正确回退翻译',
            lvFallbackOk,
            JSON.stringify({ kDamage, kRadius, rDmg, rRad, rLv }));
        delete globalThis[key];
    }
    {
        // 动态冒号标签可能先建折叠索引，之后登记的 ID 名称也要能折叠匹配。
        const key = '__ADDON_I18N_TEST_CV3B_FOLDED_NAMES__';
        const ctx = new NS.ExtractContext({});
        const out = NS.processScript('export function f(p, a) { p.sendMessage(a); }', 'BP/scripts/hud.js', ctx, { injectRuntime: true, runtimeKey: key });
        const rt = new Function(out.content.slice(0, out.content.indexOf('// ---- end i18n runtime ----')) + '\nreturn __i18n;')();
        rt.reg([['Damage', 'k.damage']], []);
        const dynamic = rt.M('Damage: 20 health');
        rt.regIds({ 'minecraft:stone': 'k.wall' }, {});
        rt.H('minecraft:stone', 'Stone · Wall');
        const folded = rt.M('Stone - Wall');
        rt.reg([['Status', 'k.status'], ['Status: §8Sensor ready · online', 'k.full']], []);
        const hud = rt.M('Status: §7Sensor ready - online');
        check('  └ HUD：动态冒号标签之后登记的名称可折叠，颜色变化的完整状态行也优先整句',
            JSON.stringify(dynamic) === JSON.stringify({ rawtext: [{ translate: 'k.damage' }, { text: ': ' }, { text: '20 health' }] }) &&
            JSON.stringify(folded) === JSON.stringify({ rawtext: [{ translate: 'k.wall' }] }) &&
            JSON.stringify(hud) === JSON.stringify({ rawtext: [{ translate: 'k.full' }] }),
            JSON.stringify({ dynamic, folded, hud }));
        delete globalThis[key];
    }
    {
        // CV-3A-1：经 (table[event] ?? ...).split(";")[0] 截取的文本表（如 OBJECTIVES）提取分号前半段到独立 split 键系列；
        // 固定索引或取后半段不会触发整表提取。
        const key = '__ADDON_I18N_TEST_CV3A1_SEMI_SPLIT__';
        delete globalThis[key];
        const opt = { injectRuntime: true, runtimeKey: key, formSinksEnabled: true, collidingMethods: new Set(['title', 'body', 'button']) };
        const src = [
            'const OBJECTIVES = {',
            '  small_distance: "blocks walked while small or tiny; teleporting and falling do not count",',
            '  power_use: "times the move works; failed attempts do not count",',
            '  giant_distance: "blocks walked while giant or colossal; teleporting and falling do not count",',
            '  plain_goal: "monsters hit with your power",',
            '};',
            'const NOTES = {',
            '  a: "first sentence before semicolon; second clause here",',
            '  b: "another note before semicolon; extra details",',
            '  c: "third note before semicolon; more info",',
            '  d: "fourth note before semicolon; trailing info",',
            '};',
            'export const ABILITIES = ["Shrink", "Heat Shield"];',
            'export const describe = (ability, event, target) => `${target} ${(OBJECTIVES[event] ?? event.replace(/_/g, " ")).split(";")[0]} with ${ability} selected.`;',
            'export const alternative = (event) => (((OBJECTIVES[event]) || "fallback")).split /* comment */ (";")[0];',
            'export const shadowed = (OBJECTIVES, event) => (OBJECTIVES[event] ?? "fallback").split(";")[0];',
            'export const singleNote = NOTES["a"].split(";")[0];',
            'export const tail = (event) => NOTES[event].split(";")[1];',
            'export const unreachable = (event) => ("constant" || NOTES[event]).split(";")[0];',
            'export const keep = [NOTES];',
            ''
        ].join('\n');
        const ctx = new NS.ExtractContext({ splitNewlines: false });
        const out = NS.processScript(src, 'BP/scripts/masteryData.js', ctx, opt);
        const vals = [...ctx.entries.values()].map(e => e.value);
        const end = out.content.indexOf('// ---- end i18n runtime ----');
        const rt = new Function(out.content.slice(0, end).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
        const rawWords = (r) => {
            const hit = [];
            const walk = (n) => {
                if (!n) return;
                if (Array.isArray(n)) { n.forEach(walk); return; }
                if (typeof n.text === 'string' && /\p{L}/u.test(n.text.replace(/\u00a7./g, ''))) hit.push(n.text);
                if (n.with) walk(n.with);
                if (n.rawtext) n.rawtext.forEach(walk);
            };
            walk(r);
            return hit;
        };
        const expected = [
            'blocks walked while small or tiny',
            'times the move works',
            'blocks walked while giant or colossal',
        ];
        const missing = expected.filter(t => !vals.includes(t));
        const r1 = rt.M('272 blocks walked while small or tiny with Shrink selected.');
        const r2 = rt.M('42 times the move works with Heat Shield selected.');
        const rtMiss = [r1, r2].filter(r => !r || !r.rawtext || rawWords(r).length > 0);
        check('CV-3A-1：经 .split(";")[0] 截取的目标短语被提取并在运行时完整翻译',
            missing.length === 0 && rtMiss.length === 0,
            JSON.stringify({ missing, r1, r2 }));
        const falsePos = ['first sentence before semicolon', 'another note before semicolon'].filter(t => vals.includes(t));
        check('  └ 反例：固定表键、不可达回退和取分号后半段不触发整表拆分',
            falsePos.length === 0,
            JSON.stringify({ falsePos }));
        const runPack = async (zhLang) => {
            const memFiles = new Map([
                ['BP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '11111111-1111-1111-1111-111111111111', version: [1, 0, 0] }, modules: [{ type: 'script', language: 'javascript', uuid: '22222222-2222-2222-2222-222222222222', version: [1, 0, 0], entry: 'scripts/masteryData.js' }] })],
                ['RP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '33333333-3333-3333-3333-333333333333', version: [1, 0, 0] }, modules: [{ type: 'resources', uuid: '44444444-4444-4444-4444-444444444444', version: [1, 0, 0] }] })],
                ['BP/scripts/masteryData.js', src],
            ]);
            if (zhLang) memFiles.set('RP/texts/zh_CN.lang', zhLang);
            await NS.runPipeline({ list: () => [...memFiles.keys()], readText: async p => memFiles.get(p), readBinary: async () => null, writeText: async (p, c) => { memFiles.set(p, c); } }, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true, splitNewlines: false });
            return { en: NS.parseLang(memFiles.get('RP/texts/en_US.lang') || ''), zh: NS.parseLang(memFiles.get('RP/texts/zh_CN.lang') || '') };
        };
        // 同一夹具由 v102 (a533d5d) 实际生成的 en_US.lang。
        const oldEn = [
            ["script.masteryData.str","blocks walked while small or tiny; teleporting and falling do not count"],
            ["script.masteryData.str_1","times the move works; failed attempts do not count"],
            ["script.masteryData.str_2","blocks walked while giant or colossal; teleporting and falling do not count"],
            ["script.masteryData.str_3","monsters hit with your power"],
            ["script.masteryData.str_4","first sentence before semicolon; second clause here"],
            ["script.masteryData.str_5","another note before semicolon; extra details"],
            ["script.masteryData.str_6","third note before semicolon; more info"],
            ["script.masteryData.str_7","fourth note before semicolon; trailing info"],
            ["script.masteryData.str_8","Shrink"],
            ["script.masteryData.str_9","Heat Shield"],
            ["script.masteryData.fmt","%1$s %2$s with %3$s selected."],
            ["pack.name","T"],
            ["pack.description","T"],
        ];
        const fresh = await runPack(null);
        const pb = await runPack(['## ==== addon-i18n ====', ...oldEn.map(([k, v]) => `${k}=译:${v}`)].join('\n'));
        const mismatches = oldEn.filter(([k, v]) => fresh.en.get(k) !== v || pb.en.get(k) !== v || pb.zh.get(k) !== `译:${v}`);
        const oldKeys = new Set(oldEn.map(([k]) => k));
        const oldValues = new Set(oldEn.map(([, v]) => v));
        const reallocations = [...pb.en].filter(([k, v]) => !oldKeys.has(k) && oldValues.has(v));
        const splitKeys = expected.map(t => [...pb.en].find(([, v]) => v === t)?.[0]);
        check('  └ v102 跨版本回填：旧键不变，新增短语使用独立 split 系列',
            mismatches.length === 0 && reallocations.length === 0 &&
                splitKeys.every(k => /^script\.masteryData\.split(?:_\d+)?$/.test(k || '')),
            JSON.stringify({ mismatches, reallocations, splitKeys }));
        const alternativeOnly = src.split('\n').filter(line => !/export const (?:describe|shadowed|singleNote|tail|unreachable)\b/.test(line)).join('\n');
        const alt = new NS.ExtractContext({ splitNewlines: false });
        NS.processScript(alternativeOnly, 'BP/scripts/masteryData.js', alt, opt);
        check('  └ 带注释和括号的 || 回退仍识别正确的外层绑定',
            expected.every(t => [...alt.entries].some(([k, e]) => k.startsWith('script.masteryData.split') && e.value === t)));
        // 专项反例 1：%键引用保护（含 %stats.total 的分号前半段不得新增 split 键）
        const refSrc = [
            'const STATS_TABLE = {',
            '  bare_ref: "%stats.total; hidden details after semicolon",',
            '  embedded_ref: "Total count %stats.total; hidden details after semicolon",',
            '  normal_a: "blocks walked while small or tiny; teleporting does not count",',
            '  normal_b: "times the move works; failed attempts do not count",',
            '  normal_c: "monsters hit with your power; bosses count twice",',
            '};',
            'export const fmt = (k) => (STATS_TABLE[k] ?? "").split(";")[0];',
        ].join('\n');
        const refCtx = new NS.ExtractContext({ splitNewlines: false });
        NS.processScript(refSrc, 'BP/scripts/statsView.js', refCtx, opt);
        const refSplits = [...refCtx.entries].filter(([k]) => k.startsWith('script.statsView.split')).map(([, e]) => e.value);
        check('  └ 反例：%键引用（含 %stats.total）不新增 split 键',
            !refSplits.some(v => v.includes('%stats.total')) && refSplits.includes('blocks walked while small or tiny'),
            JSON.stringify({ refSplits }));
        // 专项反例 2：技术命令排除（runCommand 参数与内部布尔比较不登记为玩家文本）
        const techSrc = [
            'const CMD_TABLE = {',
            '  a: "effect @s speed 30 1; grants temporary speed boost",',
            '  b: "event entity @s start_flight; begins flight state",',
            '  c: "time set day; sets world time to morning",',
            '  d: "say Hello welcome back; greets the player in chat",',
            '  e: "help weather; shows help for the weather command",',
            '};',
            'const STATE_TABLE = {',
            '  a: "Status is already active; cannot trigger again",',
            '  b: "Target is currently immune; wait for cooldown",',
            '  c: "Shield is fully charged; ready to deploy",',
            '  d: "Power is temporarily locked; finish trial first",',
            '};',
            'const NOTICE_TABLE = {',
            '  a: "Your shield is now active; details follow",',
            '  b: "Your equipment is ready; details follow",',
            '  c: "The next challenge begins soon; details follow",',
            '  d: "This reward can be collected; details follow",',
            '};',
            'function runCommand(player, message) { player.sendMessage(message); }',
            'export function exec(player, k, current) {',
            '  player.runCommandAsync((CMD_TABLE[k] ?? "").split(";")[0]["trim"]());',
            '  runCommand(player, (NOTICE_TABLE[k] ?? "").split(";")[0].trim());',
            '  return (STATE_TABLE[k] ?? "").split(";")[0] === current;',
            '}',
        ].join('\n');
        const techCtx = new NS.ExtractContext({ splitNewlines: false });
        NS.processScript(techSrc, 'BP/scripts/cmdCheck.js', techCtx, opt);
        const techSplits = [...techCtx.entries].filter(([k]) => k.startsWith('script.cmdCheck.split')).map(([, e]) => e.value);
        check('  └ 反例：真实命令调用和内部比较排除，同名本地聊天函数保留',
            JSON.stringify(techSplits) === JSON.stringify([
                'Your shield is now active', 'Your equipment is ready',
                'The next challenge begins soon', 'This reward can be collected',
            ]),
            JSON.stringify({ techSplits }));
        // 专项反例 3：uiCompared 保护（deferredTopics 不得绕过 uiCompared）
        const uiSrc = [
            'const UI_TABLE = {',
            '  a: "Status is already active; cannot trigger again",',
            '  b: "Target is currently immune; wait for cooldown",',
            '  c: "Shield is fully charged; ready to deploy",',
            '  d: "Power is temporarily locked; finish trial first",',
            '};',
            'export const label = (k) => `${(UI_TABLE[k] ?? "").split(";")[0]}`;',
        ].join('\n');
        const uiFiles = new Map([
            ['BP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '11111111-1111-1111-1111-111111111111', version: [1, 0, 0] }, modules: [{ type: 'script', language: 'javascript', uuid: '22222222-2222-2222-2222-222222222222', version: [1, 0, 0], entry: 'scripts/uiStatus.js' }] })],
            ['RP/manifest.json', JSON.stringify({ format_version: 2, header: { name: 'T', description: 'T', uuid: '33333333-3333-3333-3333-333333333333', version: [1, 0, 0] }, modules: [{ type: 'resources', uuid: '44444444-4444-4444-4444-444444444444', version: [1, 0, 0] }] })],
            ['RP/ui/custom.json', JSON.stringify({ namespace: 'custom_hud', panel: { type: 'panel', visible: "(#title_text = 'Status is already active')" } })],
            ['BP/scripts/uiStatus.js', uiSrc],
        ]);
        await NS.runPipeline({ list: () => [...uiFiles.keys()], readText: async p => uiFiles.get(p), readBinary: async () => null, writeText: async (p, c) => { uiFiles.set(p, c); } }, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true, splitNewlines: false });
        const uiEn = NS.parseLang(uiFiles.get('RP/texts/en_US.lang') || '');
        const uiSplits = [...uiEn].filter(([k]) => k.startsWith('script.uiStatus.split')).map(([, v]) => v);
        check('  └ 反例：uiCompared 保护不被 deferredTopics 绕过（Status is already active 保持原文）',
            !uiSplits.includes('Status is already active') && uiSplits.includes('Target is currently immune'),
            JSON.stringify({ uiSplits }));
        delete globalThis[key];
    }
    require('./issue-189')(NS, check);
    await require('./issue-190')(NS, MemFS, check);
    await require('./issue-195')(NS, MemFS, check);
    await require('./issue-222')(NS, MemFS, check);
    await require('./issue-227')(NS, MemFS, check);
    await require('./issue-228')(NS, MemFS, check);
    await require('./issue-226')(NS, MemFS, check);
    await require('./issue-191')(NS, MemFS, check);
    await require('./issue-347')(NS, MemFS, check);
    await require('./issue-348')(NS, MemFS, check);
    await require('./issue-192')(NS, MemFS, check);
    await require('./issue-351')(NS, MemFS, check);
    await require('./waypoint-labels')(NS, MemFS, check);
    await require('./issue-357')(NS, MemFS, check);
    await require('./issue-170-eb')(NS, MemFS, check);
    await require('./issue-170-bv')(NS, MemFS, check);
    await require('./issue-178')(NS, MemFS, check);
    await require('./issue-198')(NS, MemFS, check);
    await require('./issue-218')(NS, MemFS, check);
    await require('./issue-354')(NS, MemFS, check);
    require('./issue-354-runtime')(NS, check);
    await require('./issue-354-history')(NS, MemFS, check);
    await require('./issue-371')(NS, MemFS, check);
    await require('./issue-187')(NS, MemFS, check);
    await require('./issue-187-caves')(NS, MemFS, check);
    await require('./issue-187-hook')(NS, MemFS, check);
    await require('./issue-187-orb')(NS, MemFS, check);
    await require('./issue-187-disks')(NS, MemFS, check);
    await require('./issue-187-mushroom')(NS, MemFS, check);
    await require('./issue-187-machines')(NS, MemFS, check);
    await require('./issue-187-tanks')(NS, MemFS, check);
    await require('./issue-173')(NS, MemFS, check);
    require('./issue-287')(NS, check);
    await require('./issue-193')(NS, MemFS, check, readSyntheticWorld);
    await require('./issue-418')(NS, MemFS, check, readSyntheticWorld);
    await require('./issue-419')(NS, MemFS, check, readSyntheticWorld);
    await require('./issue-290')(NS, MemFS, check);
    await require('./issue-217')(NS, MemFS, check);
    require('./issue-216')(NS, check);
    await require('./issue-294')(NS, MemFS, check);
    require('./issue-231')(NS, check);
    await require('./issue-296')(NS, MemFS, check);
    await require('./issue-298')(NS, MemFS, check);
    await require('./issue-230')(NS, MemFS, check);
    await require('./issue-301')(NS, MemFS, check);
    await require('./issue-203')(NS, MemFS, check);
    await require('./issue-203-b')(NS, MemFS, check);
    await require('./issue-203-c')(NS, MemFS, check);
    await require('./issue-203-d')(NS, MemFS, check);
    await require('./issue-199-a')(NS, MemFS, check);
    await require('./issue-199-b')(NS, MemFS, check);
    await require('./issue-199-c')(NS, MemFS, check);
    await require('./issue-316')(NS, MemFS, check);
    await require('./issue-318')(NS, MemFS, check);
    require('./issue-229')(NS, check);
    require('./issue-194')(NS, check);
    await require('./issue-225')(NS, MemFS, check);
    await require('./issue-211')(NS, MemFS, check);
    await require('./issue-212')(NS, MemFS, check);
    await require('./issue-325')(NS, MemFS, check);
    await require('./issue-213-a')(NS, MemFS, check);
    await require('./issue-213-b')(NS, MemFS, check);
    await require('./issue-224')(NS, MemFS, check);
    await require('./issue-382')(NS, MemFS, check);
    await require('./issue-197')(NS, MemFS, check);
    await require('./issue-223')(NS, MemFS, check);
    await require('./issue-223-b')(NS, MemFS, check);
    await require('./issue-335')(NS, MemFS, check);
    await require('./issue-337')(NS, MemFS, check);
    await require('./issue-340')(NS, MemFS, check);
    await require('./issue-203-e')(NS, MemFS, check);
    await require('./issue-205')(NS, MemFS, check);
    await require('./issue-205-joined')(NS, MemFS, check);
    await require('./issue-205-colour')(NS, MemFS, check);
    await require('./issue-205-team')(NS, MemFS, check);
    await require('./issue-422')(NS, MemFS, check);
    await require('./issue-384')(NS, MemFS, check);
    await require('./issue-463')(NS, MemFS, check);
    await require('./issue-465')(NS, MemFS, check);
    await require('./issue-469')(NS, MemFS, check);
    await require('./issue-471')(NS, MemFS, check);
    await require('./issue-473')(NS, MemFS, check);
    await require('./issue-475')(NS, MemFS, check);
    await require('./issue-477')(NS, MemFS, check);
    await require('./issue-479')(NS, MemFS, check);
    await require('./issue-480')(NS, MemFS, check);
    await require('./issue-481')(NS, MemFS, check);
    await require('./issue-484')(NS, MemFS, check);
    await require('./issue-486')(NS, MemFS, check);
    await require('./issue-488')(NS, MemFS, check);
    await require('./issue-489')(NS, MemFS, check);
    await require('./issue-508')(NS, MemFS, check);
    await require('./issue-493')(NS, MemFS, check);
    await require('./issue-491')(NS, MemFS, check);
    await require('./issue-495')(NS, MemFS, check);
    await require('./issue-497')(NS, MemFS, check);
    await require('./issue-498')(NS, MemFS, check);
    await require('./issue-499')(NS, MemFS, check);
    await require('./issue-501')(NS, MemFS, check);
    await require('./issue-503')(NS, MemFS, check);
    await require('./issue-387')(NS, MemFS, check);
    await require('./issue-389')(NS, MemFS, check);
    await require('./issue-394')(NS, MemFS, check);
    await require('./issue-414')(NS, MemFS, check);
    await require('./issue-413')(NS, MemFS, check);
    await require('./issue-412')(NS, MemFS, check);
    await require('./issue-409')(NS, MemFS, check);
    await require('./issue-408')(NS, MemFS, check);
    await require('./issue-403')(NS, MemFS, check);
    await require('./issue-402')(NS, MemFS, check);
    await require('./issue-399')(NS, MemFS, check);
    await require('./issue-398')(NS, MemFS, check);
    await require('./issue-397')(NS, MemFS, check);
    await require('./issue-393')(NS, MemFS, check);
    await require('./issue-391')(NS, MemFS, check);
    await require('./issue-390')(NS, MemFS, check);
    await require('./issue-205-war')(NS, MemFS, check);
    await require('./issue-428')(NS, MemFS, check);
    await require('./issue-430')(NS, MemFS, check);
    await require('./issue-431')(NS, MemFS, check);
    await require('./issue-432')(NS, MemFS, check);
    await require('./issue-433')(NS, MemFS, check);
    await require('./issue-434')(NS, MemFS, check);
    await require('./issue-435')(NS, MemFS, check);
    await require('./issue-436')(NS, MemFS, check);
    await require('./issue-437')(NS, MemFS, check);
    await require('./issue-438')(NS, MemFS, check);
    await require('./issue-439')(NS, MemFS, check);
    await require('./issue-440')(NS, MemFS, check);
    await require('./issue-441')(NS, MemFS, check);
    await require('./issue-459')(NS, MemFS, check);
    await require('./issue-461')(NS, MemFS, check);
    await require('./issue-443')(NS, MemFS, check, readSyntheticWorld);
    await require('./issue-429')(NS, MemFS, check, readSyntheticWorld);
    await require('./issue-305')(NS, MemFS, check);
    await require('./issue-310')(NS, MemFS, check, readSyntheticWorld);
    const concatCheck = '#188 队伍按钮拼接保留括号、颜色、译文和运行时参数';
    try {
        require('./concat-regressions.js').checkTeamButtonConcat();
        check(concatCheck, true);
    } catch (error) {
        check(concatCheck, false, error.stack);
    }
    const formBodyCheck = '#214 表单正文拼接保留末尾条件式的括号、颜色和金额参数';
    try {
        require('./concat-regressions.js').checkFormBodyConcat();
        check(formBodyCheck, true);
    } catch (error) {
        check(formBodyCheck, false, error.stack);
    }
    const displaySinkCheck = '#196 聊天保留自定义接收者，备用标题映射副标题且保留原作者钩子';
    try {
        require('./display-sink-regressions.js').checkForwardedDisplaySinks();
        check(displaySinkCheck, true);
    } catch (error) {
        check(displaySinkCheck, false, error.stack);
    }
    const btaTemplateCheck = '#199 BTA6 工资、当前职业、时钟及旧译文占位符';
    try {
        await require('./bta-display-template-regressions.js').checkBtaDisplayTemplates();
        check(btaTemplateCheck, true);
    } catch (error) {
        check(btaTemplateCheck, false, error.stack);
    }
    const btaDaily = '#199 BTA6 每日奖励复用英西双参数旧键并保留结算';
    try {
        await require('./bta-daily-reward-regressions.js').checkBtaDailyReward();
        check(btaDaily, true);
    } catch (error) {
        check(btaDaily, false, error.stack);
    }
    const btaReputation = '#199 BTA6 声望通知按阵营 ID 复用双参数旧键';
    try {
        await require('./bta-reputation-regressions.js').checkBtaReputation();
        check(btaReputation, true);
    } catch (error) {
        check(btaReputation, false, error.stack);
    }
    const btaHired = '#199 BTA6 录用聊天按职业 ID 复用旧译文';
    try {
        await require('./bta-job-hired-regressions.js').checkBtaJobHired();
        check(btaHired, true);
    } catch (error) {
        check(btaHired, false, error.stack);
    }
    const btaWallet = '#199 BTA6 钱包拆钞按物品 ID 复用旧译文';
    try {
        await require('./bta-wallet-regressions.js').checkBtaWallet();
        check(btaWallet, true);
    } catch (error) {
        check(btaWallet, false, error.stack);
    }
    const btaPacked = '#199 BTA6 钱包打包通知复用英西旧键并保留交易顺序';
    try {
        await require('./bta-wallet-packed-regressions.js').checkBtaWalletPacked();
        check(btaPacked, true);
    } catch (error) {
        check(btaPacked, false, error.stack);
    }
    const btaBankAll = '#199 BTA6 银行全部金额选项复用共享语言键';
    try {
        await require('./bta-bank-all-regressions.js').checkBtaBankAll();
        check(btaBankAll, true);
    } catch (error) {
        check(btaBankAll, false, error.stack);
    }
    const btaBankHistory = '#199 BTA6 银行交易记录只翻译类型标签';
    try {
        await require('./bta-bank-history-regressions.js').checkBtaBankHistory();
        check(btaBankHistory, true);
    } catch (error) {
        check(btaBankHistory, false, error.stack);
    }
    const btaBankReceipts = '#199 BTA6 银行存取款成功通知复用旧译文并保留结算顺序';
    try {
        await require('./bta-bank-receipts-regressions.js').checkBtaBankReceipts();
        check(btaBankReceipts, true);
    } catch (error) {
        check(btaBankReceipts, false, error.stack);
    }
    const btaBankTransfer = '#199 BTA6 银行转账成功通知按收件人复用双参数旧译文';
    try {
        await require('./bta-bank-transfer-regressions.js').checkBtaBankTransfer();
        check(btaBankTransfer, true);
    } catch (error) {
        check(btaBankTransfer, false, error.stack);
    }
    const btaTaxiEntry = '#199 BTA6 出租车地点进入提示保留既有地名映射';
    try {
        require('./bta-taxi-entry-regressions.js').checkBtaTaxiEntry();
        check(btaTaxiEntry, true);
    } catch (error) {
        check(btaTaxiEntry, false, error.stack);
    }
    const btaPlaceNamed = '#199 BTA6 地点改名通知按原样显示已保存名称';
    try {
        await require('./bta-place-named-regressions.js').checkBtaPlaceNamed();
        check(btaPlaceNamed, true);
    } catch (error) {
        check(btaPlaceNamed, false, error.stack);
    }
    const btaPlaceAdded = '#199 BTA6 新增地点通知保留世界语言的默认名称';
    try {
        await require('./bta-place-added-regressions.js').checkBtaPlaceAdded();
        check(btaPlaceAdded, true);
    } catch (error) {
        check(btaPlaceAdded, false, error.stack);
    }
    const btaNarrator = '#199 BTA6 手球和断球解说按台词变体复用译文';
    try {
        await require('./bta-narrator-regressions.js').checkBtaNarrator();
        check(btaNarrator, true);
    } catch (error) {
        check(btaNarrator, false, error.stack);
    }
    const btaSlotSpin = '#199 BTA6 老虎机和幸运轮盘旋转按钮按作者语言复用旧键';
    try {
        await require('./bta-slot-spin-regressions.js').checkBtaSlotSpin();
        check(btaSlotSpin, true);
    } catch (error) {
        check(btaSlotSpin, false, error.stack);
    }
    const btaCasinoRaise = '#199 BTA6 赌场加注按钮复用作者语言旧键';
    try {
        await require('./bta-casino-raise-regressions.js').checkBtaCasinoRaise();
        check(btaCasinoRaise, true);
    } catch (error) {
        check(btaCasinoRaise, false, error.stack);
    }
    const btaSlotCurrentBet = '#199 BTA6 五种老虎机正文的余额、当前下注和中奖结果各自复用旧键';
    try {
        await require('./bta-slot-current-bet-regressions.js').checkBtaSlotCurrentBet();
        check(btaSlotCurrentBet, true);
    } catch (error) {
        check(btaSlotCurrentBet, false, error.stack);
    }
    const btaSlotPaytable = '#199 BTA6 三滚轮老虎机赔率表复用图案名称旧键';
    try {
        await require('./bta-slot-paytable-regressions.js').checkBtaSlotPaytable();
        check(btaSlotPaytable, true);
    } catch (error) {
        check(btaSlotPaytable, false, error.stack);
    }
    const btaCoinResult = '#199 BTA6 抛硬币的余额、赔率、落面与输赢金额各自复用旧键';
    try {
        await require('./bta-coin-result-regressions.js').checkBtaCoinResult();
        check(btaCoinResult, true);
    } catch (error) {
        check(btaCoinResult, false, error.stack);
    }
    const btaLuckyBalance = '#199 BTA6 幸运轮盘正文的余额、倍率、中奖与每日奖励各自复用旧键';
    try {
        await require('./bta-lucky-balance-regressions.js').checkBtaLuckyBalance();
        check(btaLuckyBalance, true);
    } catch (error) {
        check(btaLuckyBalance, false, error.stack);
    }
    const btaCasinoNet = '#199 BTA6 赌场统计局数和净盈亏按字段复用作者语言旧键';
    try {
        await require('./bta-casino-net-regressions.js').checkBtaCasinoNet();
        check(btaCasinoNet, true);
    } catch (error) {
        check(btaCasinoNet, false, error.stack);
    }
    const btaOnDuty = '#199 BTA6 值班动作栏复用职业键并保留 HUD 选择';
    try {
        await require('./bta-on-duty-regressions.js').checkBtaOnDuty();
        check(btaOnDuty, true);
    } catch (error) {
        check(btaOnDuty, false, error.stack);
    }
    const btaWantedUp = '#199 BTA6 升星通知复用旧键并保留 HUD 生命周期';
    try {
        await require('./bta-wanted-up-regressions.js').checkBtaWantedUp();
        check(btaWantedUp, true);
    } catch (error) {
        check(btaWantedUp, false, error.stack);
    }
    const btaPlaceNames = '#201 BTA6 按地点身份翻译地图与路标';
    try {
        require('./bta-place-name-regressions.js').checkBtaPlaceNames();
        check(btaPlaceNames, true);
    } catch (error) {
        check(btaPlaceNames, false, error.stack);
    }
    const btaFieldHud = 'BTA6 实机复验：作者副标题、弹药与战斗提示、锁定标签';
    try {
        require('./bta-field-hud-regressions.js').checkBtaFieldHud();
        check(btaFieldHud, true);
    } catch (error) {
        check(btaFieldHud, false, error.stack);
    }
    const btaHudLines = '#208 保留 BTA6 HUD 字段行、债务行及独立副标题';
    try {
        require('./bta-hud-lines-regressions.js').checkBtaHudLines();
        check(btaHudLines, true);
    } catch (error) {
        check(btaHudLines, false, error.stack);
    }
    const soldierForm = '#202 士兵表单保留原生 RawMessage、作者标记和代理行为';
    try {
        await require('./bta-soldier-form-regressions.js').checkBtaSoldierForm();
        check(soldierForm, true);
    } catch (error) {
        check(soldierForm, false, error.stack);
    }
    const mapWelcome = 'BTA6 地图开场欢迎帧沿用译文、时序和作者语言回退';
    try {
        await require('./bta-map-welcome-regressions.js').checkBtaMapWelcome();
        check(mapWelcome, true);
    } catch (error) {
        check(mapWelcome, false, error.stack);
    }
    const hospitalBill = '#199 BTA6 医疗账单使用实收金额及已有译文';
    try {
        await require('./bta-hospital-bill-regressions.js').checkBtaHospitalBill();
        check(hospitalBill, true);
    } catch (error) {
        check(hospitalBill, false, error.stack);
    }
    const achievementReward = '#199 BTA6 成就奖励副标题保留正号、金额及发奖顺序';
    try {
        await require('./bta-achievement-reward-regressions.js').checkBtaAchievementReward();
        check(achievementReward, true);
    } catch (error) {
        check(achievementReward, false, error.stack);
    }
    const escort = '#199 BTA6 护送、保镖及守卫动作栏保留 HUD 筛选与清屏';
    try {
        await require('./bta-escort-regressions.js').checkBtaEscort();
        check(escort, true);
    } catch (error) {
        check(escort, false, error.stack);
    }
    const btaShop = '#200 BTA6 商品身份、作者名称及价格在购买按钮中保持独立';
    try {
        require('./bta-shop-regressions.js').checkBtaShopNames();
        check(btaShop, true);
    } catch (error) {
        check(btaShop, false, error.stack);
    }
    const review = require('./review-regressions.js');
    const reviewResults = await review.runReviewRegressions();
    for (const result of reviewResults) {
        if (result.tier === 'Mandatory') check(result.id + ' ' + result.name, !result.error, result.error?.message);
        else console.log(review.formatReviewResult(result));
    }
    console.log('历史回归分级结果 ' + JSON.stringify(review.summarizeReviewResults(reviewResults)));
    for (const { name, error } of await require('./ore-ui-regressions.js').runOreUiRegressions()) {
        check(name, !error, error && error.stack);
    }
    for (const { name, error } of await require('./achv-regressions.js').runAchvRegressions()) {
        check(name, !error, error?.message);
    }
    console.log(`\n结果：${passed} 通过，${failed} 失败，私人存档跳过 ${skippedPrivate} 项`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
