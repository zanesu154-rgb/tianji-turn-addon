module.exports = function hudNameOwnership(NS, check) {
    const script = 'BP/scripts/system/slot_swap.js', ui = 'RP/ui/hud_screen.json';
    const scriptKey = 'script.slot_swap.setactionbar', uiKey = 'ui.hud_screen.label';
    const item = 'item.demo:wind.name', entity = 'entity.demo:wind.name';
    function allocate(file, kind, base, author = false, missing = false) {
        const rows = [[item, '§bWind Rush']];
        if (!missing) rows.push([base, '疾风']);
        if (author) rows.push([entity, 'Wind Rush']);
        const ctx = new NS.ExtractContext({
            existingValues: new Map(rows), knownKeys: new Set(rows.map(([k]) => k)),
            keyLangs: new Map(rows.map(([k]) => [k, new Set(['zh_CN'])])),
            prevKeys: new Set(rows.map(([k]) => k).filter(k => k !== entity)),
        });
        ctx.indexedTables = { files: new Set(), scripts: new Set(), hudFiles: new Set([script, ui]),
            hudSeries: new Map(), authorKeys: new Set(author ? [entity] : []) };
        return ctx.alloc(base, 'Wind Rush', { file, kind, scope: kind });
    }
    check('#287 HUD 和动作栏沿用各自译文，缺行不借用回填生成的同名物品键',
        allocate(script, 'script', scriptKey) === scriptKey && allocate(ui, 'ui', uiKey) === uiKey &&
        allocate(script, 'script', scriptKey, false, true) === scriptKey);
    check('#287 作者原有实体别名和其他包的名称查找不变',
        allocate(script, 'script', scriptKey, true) === entity &&
        allocate('other/scripts/example.js', 'script', scriptKey) === item);
    const first = 'script.phone.str', original = new Map([[first, 'Open menu'], [first + '_1', '学生证'], [item, 'Student ID']]);
    const ctx = new NS.ExtractContext({ existingValues: original, knownKeys: new Set(original.keys()),
        keyLangs: new Map([...original.keys()].map(k => [k, new Set(['zh_CN'])])), prevKeys: new Set([first, first + '_1']) });
    ctx.indexedTables = { files: new Set(), scripts: new Set(), hudFiles: new Set([script]), hudSeries: new Map(), authorKeys: new Set([item]) };
    const meta = { file: script, kind: 'script', scope: 'script' };
    check('#287 脚本系列首项复用后，后续译文不被同名实体抢占',
        ctx.alloc(first, 'Open menu', meta) === first &&
        ctx.alloc(first, 'Student ID', meta) === first + '_1');
};
