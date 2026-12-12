module.exports = function dynamicTopics(NS, check) {
    const runtimeKey = '__LFMC_DYNAMIC_TOPICS__';
    const src = [
        'const step = (stat, value, label) => ({stat, value, label});',
        'function profile(skill) { return { upgrades: [',
        '  step("range", 4, `${skill} range: ${2} → 4 blocks`),',
        '  step("damage", 2, `${skill} damage: 1 → 2`),',
        '  step("range", 6, "Ignored Repeat: more power"),',
        '  step("speed", 2, "Speed Boost: 1 → 2"),',
        '  step("speed", 4, `${skill} speed: 2 → 4`),',
        '  step("cost", 3, `${other} cost: 4 → 3`)',
        '] }; }',
        'export const data = profile("Ice Beam");',
        'export function explain(topic) { return "Applies to: " + topic + "."; }'
    ].join('\n');
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const out = NS.processScript(src, 'BP/scripts/skills.js', ctx, { injectRuntime: true, runtimeKey, colonPrefix: true });
    acorn.parse(out.content, { ecmaVersion: 'latest', sourceType: 'module' });
    const entries = [...ctx.entries];
    const rt = new Function(out.content.slice(0, out.content.indexOf('// ---- end i18n runtime ----')).replace(/^import.*$/mg, '') + '\nreturn __i18n;')();
    for (const topic of ['Ice Beam range', 'Ice Beam damage']) {
        const key = entries.find(([, e]) => e.value === topic)?.[0];
        const payload = JSON.stringify(rt.M(`Applies to: ${topic}.`));
        check(`#176 nested topic: ${topic}`, !!key && payload.includes(JSON.stringify(key)) && !payload.includes(topic), payload);
    }
    check('#176 first stat and parameter identity', !entries.some(([, e]) => ['Ignored Repeat', 'Ice Beam speed', 'Ice Beam cost'].includes(e.value)));
    delete globalThis[runtimeKey];
};
