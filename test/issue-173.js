const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function skillHud(NS, MemFS, check) {
    const manifest = (id, type) => JSON.stringify({ format_version: 2,
        header: { name: 'Demo', description: 'HUD test', uuid: '10000000-1111-2222-3333-44444444444' + id, version: [1, 0, 0] },
        modules: [{ type }] });
    const producer = [
        'const skillLineText = new Map(), ROULETTE_NAMES = { tide: "§bHigh Tide", sun: "§eSun Ray" };',
        'function rouletteFields(st,at) { return "1000203" + rbytes(st.label ?? ROULETTE_NAMES[at(0)] ?? "", 36); }',
        'function update(player, name, amount, cd) {',
        '    const mode = `${name}§f (Cursed Energy cost:§6 ${amount}§f) `;',
        '    const sub = player.tag ? "§6Strong Wind" : "";',
        '    skillLineText.set(player.id, `[${mode}§r] ${sub}`);',
        '    skillLineText.set(player.id, `§r[${name}§f][${cd}§f]` + (typeof amount === "number" ? ` §f(Cursed Energy cost: §6 ${amount}§f)` : ""));',
        '}',
    ].join('\n');
    const gauge = [
        'const MARKER = "JKHUD";',
        'function utf8Len(ch) { const n=ch.codePointAt(0); return n<128?1:n<2048?2:n<65536?3:4; }',
        'function show(player, line, cell) {',
        '    const bannerFields=()=> "B".repeat(298), rouletteFields=()=> "1000203" + cell;',
        '    const hpFields=()=>"H".repeat(34), armorFields=()=>"A".repeat(32), targetFields=()=>"T".repeat(193);',
        '    const jfix=s=>s, skillLineText=new Map([[player.id,line]]);',
        '    const text = MARKER + bannerFields(player) + rouletteFields(player) + hpFields(player) + armorFields(player) + targetFields(player) + jfix(skillLineText.get(player.id) ?? "");',
        '    player.onScreenDisplay.setTitle(text, {stayDuration:14}); return text;',
        '}',
    ].join('\n');
    const run = async (history, offset = 346) => {
        const fs = new MemFS([
            ['BP/manifest.json', manifest(1, 'data')], ['RP/manifest.json', manifest(2, 'resources')],
            ['BP/scripts/system/dispatch.js', 'const modes=[{name:"High Jump",cost:0},{name:"Double Jump",cost:8}];'],
            ['BP/scripts/system/player_lifecycle.js', producer], ['BP/scripts/system/ce_gauge.js', gauge],
            ['BP/scripts/system/slot_swap.js', 'function notify(p){ p.onScreenDisplay.setActionBar("Wind Rush"); }'],
            ['RP/ui/hud_screen.json', JSON.stringify({
                $rname: "(('%." + offset + "s'*$atext) - ('%.310s'*$atext))",
                $skill_text: "($atext - ('%.605s'*$atext))",
            })],
        ]);
        if (history) fs.writeText('RP/texts/zh_CN.lang', history);
        await NS.runPipeline(fs, { processScripts: true, injectRuntime: true, sourceLang: 'en_US', targetLangs: ['zh_CN'] });
        const js = await fs.readText('BP/scripts/system/ce_gauge.js');
        acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
        const show = vm.runInNewContext(js + '\nshow', {}, { timeout: 1000 });
        const zh = await fs.readText('RP/texts/zh_CN.lang');
        return { js, zh, table: NS.parseLang(zh), show, swap: await fs.readText('BP/scripts/system/slot_swap.js') };
    };
    const fresh = await run();
    const hist = fresh.zh.replace('=High Jump', '=高跳').replace('=§bHigh Tide', '=§b潮水😺不截断最后一个字')
        .replace('Cursed Energy cost:§6', '体术花费:§6').replace('Cursed Energy cost: §6', '花费: §6');
    const result = await run(hist);
    const render = n => typeof n === 'string' ? n : 'text' in n ? n.text : n.rawtext ? n.rawtext.map(render).join('') :
        result.table.get(n.translate).replace(/%(\d+)\$s/g, (_, k) => render(n.with.rawtext[Number(k) - 1]));
    const slot = ' '.repeat(12) + '§bHigh Tide' + ' '.repeat(12);
    assert.equal(Buffer.byteLength(slot), 36);
    let last;
    function display(line) {
        const cached = result.show({ id: 'P', onScreenDisplay: { setTitle(payload, opts) {
            assert.equal(opts.stayDuration, 14); last = payload;
        } } }, line, slot);
        const bytes = Buffer.from(render(last)), original = Buffer.from(cached);
        assert.ok(bytes.subarray(0, 310).equals(original.subarray(0, 310)));
        assert.ok(bytes.subarray(346, 605).equals(original.subarray(346, 605)));
        assert.equal(original.subarray(605).toString(), line);
        return [bytes.subarray(310, 346).toString(), bytes.subarray(605).toString()];
    }
    const [name, line] = display('§r[High Jump§f][§c3s§f] §f(Cursed Energy cost: §6 8§f)  status');
    check('#173 轮盘保持 36 UTF-8 字节，颜色、长中文和四字节字符按边界裁切',
        name.trim() === '§b潮水😺不截断最后一个' && !name.includes('�'));
    check('#173 标题只翻译技能名和消耗，冷却、缓存和附加状态保持原值',
        line === '§r[高跳§f][§c3s§f] §f(花费: §6 8§f)  status' &&
        display('§r[Unlisted Name§f][§a0§f]')[1] === '§r[Unlisted Name§f][§a0§f]');
    check('#173 体术名和零消耗分别进入原模板，无轮盘译文及不同协议不生成别名',
        display('[High Jump§f (Cursed Energy cost:§6 0§f) §r] ')[1] === '[高跳§f (体术花费:§6 0§f) §r] ' &&
        !fresh.zh.includes('.lfmc_roll_') && !(await run(hist, 347)).js.includes('_skillHud('));
    const next = await run(result.zh);
    const gap = await run(result.zh.replace(/^.*=高跳\r?\n/m, '').replace('=Double Jump', '=二段跳'));
    const key = source => [...fresh.table].find(([, v]) => v === source)[0];
    const blocked = await run('script.player_lifecycle.lfmc_roll_tide=Reserved\n' + hist);
    check('#173 仅中文缺行独立回退，重填槽位幂等，作者已有键不覆盖',
        gap.table.get(key('High Jump')) === 'High Jump' && gap.table.get(key('Double Jump')) === '二段跳' &&
        next.table.get('script.player_lifecycle.lfmc_roll_tide') === name &&
        blocked.table.get('script.player_lifecycle.lfmc_roll_tide') === 'Reserved' &&
        !blocked.js.includes('script.player_lifecycle.lfmc_roll_tide'));
    const labels = hist.replace('=Wind Rush', '=风行') + '\nitem.demo:wind.name=Wind Rush\n';
    const swapped = await run(labels);
    check('#287 识别到配对 HUD 时恢复动作栏旧键，其他协议保留原查找行为',
        swapped.table.get(key('Wind Rush')) === '风行' && swapped.swap.includes(JSON.stringify(key('Wind Rush'))) &&
        (await run(labels, 347)).swap.includes('"item.demo:wind.name"'));
};
