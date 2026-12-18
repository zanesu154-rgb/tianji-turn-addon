module.exports = function guideLabels(NS, check) {
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const hud = 'RP/ui/hud_screen.json', guide = 'RP/ui/how_to_play_screen.json';
    const expr = "('Region: ' + $biome)";
    const label = (text, source = "($action_text - 'biome:')") => ({
        type: 'label', $biome: source, text, localize: false, bindings: [{ binding_name: '#hud_actionbar_text_string' }]
    });
    const main = label(expr), route = "(not ($action_text - 'biome:' = $action_text))";
    const other = [{ biome: label("('Region: ' + $other)") }, { name: label(expr) },
        { biome: label("('Region:' + $biome)") }, { biome: label(expr, '$input') }];
    const negative = JSON.stringify(other);
    const screen = { namespace: 'hud', biome_text: { type: 'image', visible: route, controls: [{ biome: main }, ...other] } };
    NS.processUI(screen, hud, ctx, {});
    const [key, entry] = [...ctx.entries][0] || [];
    check('#219 only the visible prefix goes into lang', ctx.entries.size === 1 && entry?.value === 'Region:');
    check('#219 keep the separator and dynamic biome', main.localize && main.text === "('%" + key + " ' + $biome)");
    check('#219 preserve actionbar bindings, routing and unrelated expressions',
        JSON.stringify(main) === JSON.stringify({ ...label(main.text), localize: main.localize }) &&
        screen.biome_text.visible === route && JSON.stringify(other) === negative);

    const on = { text: '§bon', font_size: 'large' }, or = { text: '§bor', font_size: 'large' };
    const untouched = [{ 'or@assets.button': { ...or } }, { 'on@assets.black_text': { ...on, text: 'on' } },
        { 'or@assets.black_text': { ...or, text: '$or' } }, { 'id@assets.black_text': { ...or, text: '§bid' } }];
    const before = JSON.stringify(untouched);
    const book = { namespace: 'how_to_play', diagram: { type: 'panel', controls: [
        { 'on@assets.black_text': on }, { 'icon@assets.picture': {} }, { 'or@assets.black_text': or }, ...untouched
    ] } };
    NS.processUI(book, 'RP/ui/other.json', ctx, {});
    check('#219 scope short words to the guide', on.text === '§bon' && or.text === '§bor');
    NS.processUI(book, guide, ctx, {});
    check('#219 guide labels keep colours and separate keys', ctx.entries.get(on.text)?.value === '§bon' &&
        ctx.entries.get(or.text)?.value === '§bor' && ctx.entries.size === 3 && JSON.stringify(untouched) === before);
    const unrelated = new NS.ExtractContext({ knownKeys: new Set(['§bor']) });
    for (const [i,name] of ['Region:', '§bon'].entries()) unrelated.existingValues.set('item.test' + i + '.name',new Set([name]));
    const section = label(expr), legend = {text:'§bon',font_size:'large'}, existing = {text:'§bor',font_size:'large'};
    NS.processUI({namespace:'hud',biome_text:{type:'image',controls:[{biome:section}]}},hud,unrelated,{});
    NS.processUI({namespace:'how_to_play',controls:[{'on@assets.black_text':legend},{'or@assets.black_text':existing}]},
        guide,unrelated,{});
    check('#219 captions do not borrow item translations', section.text.startsWith("('%ui.") &&
        legend.text.startsWith('ui.') && unrelated.entries.size === 2);
    check('#219 preserve a known caption key', existing.text === '§bor' && unrelated.referenced.has('§bor'));
    const saved = JSON.stringify([screen, book]), size = ctx.entries.size;
    NS.processUI(screen, hud, ctx, {});
    NS.processUI(book, guide, ctx, {});
    check('#219 repeat keeps keys and dynamic label', saved === JSON.stringify([screen, book]) && ctx.entries.size === size);
};
