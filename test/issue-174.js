module.exports = function toastHeading(NS, check) {
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const label = text => ({ type: 'label', text, localize: false });
    const expr = "('§lTask Complete§r   §7' + $tcat)";
    const head = label(expr), unrelated = label(expr), other = label(expr.replace('$tcat', '$other'));
    const data = { namespace: 'hud', jk_toast_card: { type: 'panel', controls: [{ head }, { name: unrelated }, { head: other }] } };
    const file = 'RP/ui/hud_screen.json';
    NS.processUI(data, file, ctx, {});
    const [key, entry] = [...ctx.entries][0] || [];
    check('#174 only static toast heading registered', ctx.entries.size === 1 && entry?.value === '§lTask Complete§r');
    check('#174 keep expression boundary and dynamic category', head.localize && head.text === `('%${key}   §7' + $tcat)`);
    check('#174 unrelated expressions untouched', unrelated.text === expr && !unrelated.localize && !other.localize && other.text === expr.replace('$tcat', '$other'));
    const before = JSON.stringify(data);
    NS.processUI(data, file, ctx, {});
    check('#174 do not nest percent references on repeat', before === JSON.stringify(data) && ctx.entries.size === 1);
};
