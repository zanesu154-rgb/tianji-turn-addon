module.exports = function wrappedNotice(NS, check) {
    const runtimeKey = '__LFMC_WRAPPED_NOTICE__';
    const src = [
        'export const notice = (target, limit) => `§c${target.name} is at the max power limit (${limit}). §7Remove one first, or raise the cap in Supes Config.`;',
        'export const other = (target, limit) => `§c${target.name} is at the daily trade limit (${limit}). §7Remove one first, or raise the cap in Market Config.`;',
        'export const header = "Player settings";',
        'export const skill = "Ice Bolt";'
    ].join('\n');
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const { content } = NS.processScript(src, 'BP/scripts/core/devmenu.js', ctx, { injectRuntime: true, runtimeKey });
    acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
    const rt = new Function(content.split('// ---- end i18n runtime ----')[0] + '\nreturn __i18n;')();
    const page = msg => rt.M(`Player settings§r\n\n${msg}\n\n§b§lPOWER PROFILE§r\n\n§fDetails`);
    const msg = '§cPlayerX is at the max power limit (4). §7Remove one first, or raise the cap in Supes Config.';
    const key = rt.M(msg).rawtext[0].translate;
    const wrapped = page(msg.replace('or raise', 'or \nraise'));
    const node = wrapped.rawtext?.find(x => x.translate === key);
    check('#177 wrapped player and limit stay separate', !!key && node?.with?.rawtext[0]?.text === 'PlayerX' && node.with.rawtext[1]?.text === '4', JSON.stringify(wrapped));
    const named = page(msg.replace('PlayerX', 'Ice Bolt').replace('or raise', 'or \nraise')).rawtext?.find(x => x.translate === key);
    check('#177 player sharing a translation stays literal', !!rt.M('Ice Bolt').rawtext && named?.with.rawtext[0].text === 'Ice Bolt');
    const other = msg.replace('max power', 'daily trade').replace('Supes', 'Market');
    for (const [label, text, k] of [
        ['manual break', msg.replace('one first', 'one \nfirst'), key],
        ['other pattern', other.replace('or raise', 'or \nraise'), rt.M(other).rawtext[0].translate],
        ['non-numeric limit', msg.replace('(4)', '(X)').replace('or raise', 'or \nraise'), key]
    ]) check(`#177 preserve residue guard: ${label}`, !page(text).rawtext?.some(x => x.translate === k));
    delete globalThis[runtimeKey];
};
