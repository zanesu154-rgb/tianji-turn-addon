module.exports = async function statLabel(NS, MemFS, check) {
    const manifest = (type, digit) => JSON.stringify({ format_version: 2,
        header: { name: 'Pack', description: 'Description', uuid: '11111111-1111-1111-1111-11111111111' + digit, version: [1,0,0] },
        modules: [{ type, uuid: '22222222-2222-2222-2222-22222222222' + digit, version: [1,0,0] }] });
    const profiles = `const step = (stat, value, label) => ({ stat, value, label });
        export const move = { base: { directions: 1, flags: 3 }, upgrades: [
            {...step('directions', 3, 'Launch more waves'), idStat: 'angle'}, step('flags', 5, 'Raise flags')
        ] };`;
    const guide = `const words = key => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
        const names = { range: 'Reach' };
        export function settingLine(key, value) { let label = names[key] ?? words(key); return label + ': ' + value; }`;
    for (const enabled of [true, false]) {
        const files = new MemFS([['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)],
            ['BP/scripts/core/masteryProfiles.js', profiles], ['BP/scripts/core/masteryGuide.js', enabled ? guide : guide.replace('words(key)', 'key')],
            ['BP/scripts/core/help.js', `export function topic(s) { return s.slice(0, s.indexOf(':')); }`]]);
        await NS.runPipeline(files, { sourceLang: 'en_US', targetLangs: ['zh_CN'], processScripts: true, injectRuntime: true, splitNewlines: false });
        const values = [...NS.parseLang(await files.readText('RP/texts/en_US.lang')).values()];
        const out = await files.readText('BP/scripts/core/masteryProfiles.js');
        acorn.parse(out, { ecmaVersion: 'latest', sourceType: 'module' });
        check(`#175 stat label requires display fallback: ${enabled}`, values.includes('Directions') === enabled && !values.includes('Flags') && out.includes("step('directions', 3"));
        if (enabled) {
            const runtime = out.split('// ---- end i18n runtime ----')[0];
            const rt = new Function(runtime + '\nreturn __i18n;')();
            const msg = JSON.stringify(rt.M('Directions: 3'));
            check('#175 display payload keeps numeric value', msg.includes('script.masteryProfiles.statLabel') && msg.includes('3') && !msg.includes('Directions'), msg);
        }
    }
};
