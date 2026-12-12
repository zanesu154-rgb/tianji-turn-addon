module.exports = async function formPayloads(NS, MemFS, check) {
    const manifest = (type, digit) => JSON.stringify({ format_version: 2,
        header: { name: 'Pack', description: 'Description', uuid: '11111111-1111-1111-1111-11111111111' + digit, version: [1,0,0] },
        modules: [{ type, uuid: '22222222-2222-2222-2222-22222222222' + digit, version: [1,0,0] }] });
    const src = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'const PROGRESS_ACHIEVEMENTS = [{id:"journey", cat:"travel", name:"Long Journey", hint:"Visit the tallest mountain in the whole world.\\nSecond line"}];',
        'const category = "Mountain Travel";',
        'export function show(g, exp, next, d) {',
        ' const gui = new ActionFormData(); const a = PROGRESS_ACHIEVEMENTS[0];',
        ' gui.button(`C:§l${g.cat.name}   §r§7${g.items.filter(x => x.d).length} / ${g.items.length}`);',
        ' const short = a.hint.split("\\n")[0];',
        ' gui.button(`${d ? "A:" : "L:"}§l${d ? "§f" : "§7"}${a.name}§r\\n${d ? "§7" : "§8"}${short.length > 30 ? short.slice(0, 29) + "…" : short}`, a.icon);',
        ' gui.button(`G:§7 EXP  §e ${exp} EXP  ${next ? `§7Next Grade ${next.name} §7to go: §e ${next.minExp - exp}` : "§dTop rank"}`, "gauge");',
        ' gui.button(`C:${exp}:${exp}`);',
        '}'
    ].join('\n');
    const run = async history => {
        const fs = new MemFS([['BP/manifest.json', manifest('data', 1)], ['RP/manifest.json', manifest('resources', 2)], ['BP/scripts/system/phone_and_shop.js', src]]);
        if (history) fs.writeText('RP/texts/zh_CN.lang', history);
        await NS.runPipeline(fs, { sourceLang:'en_US', targetLangs:['zh_CN'], processScripts:true, injectRuntime:true, splitNewlines:false });
        const js = await fs.readText('BP/scripts/system/phone_and_shop.js');
        acorn.parse(js, { ecmaVersion:'latest', sourceType:'module' });
        const calls = [];
        class Form { button(...args) { calls.push(args); } }
        const show = new Function('ActionFormData', js.replace(/^import .*$/gm,'').replace('export function show','function show') + '\nreturn show;')(Form);
        const group = { cat:{ name:'Mountain Travel' }, items:[{d:true},{d:false}] };
        show(group, 12, { name:'Gold', minExp:100 }, true);
        show(group, 100, null, false);
        return { calls, en:NS.parseLang(await fs.readText('RP/texts/en_US.lang')), zh:NS.parseLang(await fs.readText('RP/texts/zh_CN.lang')) };
    };
    const { calls, en } = await run();
    const nodes = i => calls[i][0].rawtext || [];
    check('#172 category and counters', nodes(0)[0]?.text === 'C:§l' && JSON.stringify(nodes(0)).includes('translate') && nodes(0).slice(3).map(n => n.text).join('') === '1 / 2');
    check('#172 unrelated button keeps baseline key and arguments', JSON.stringify(nodes(3)) === JSON.stringify([{ translate:'script.phone_and_shop.button_2', with:{rawtext:[{text:'12'},{text:'12'}]} }]));
    check('#172 EXP, remaining amount and icon', nodes(2)[0]?.text?.startsWith('G:') && JSON.stringify(nodes(2)).includes('88') && calls[2][1] === 'gauge' && JSON.stringify(nodes(6)).includes('translate'));
    const key = nodes(1).at(-1)?.translate;
    check('#172 completed/locked markers and first-line summary', nodes(1)[0]?.text === 'A:' && nodes(5)[0]?.text === 'L:' && !!key && nodes(5).at(-1)?.translate === key && en.get(key) === 'Visit the tallest mountain in the whole world.'.slice(0,29) + '…');
    const full = [...en].find(([,v]) => v.startsWith('Visit the tallest') && v.includes('Second line'))?.[0];
    const { zh } = await run(`${full}=登上最高的山峰。\\n不应显示\n`);
    check('#172 use translated hint before clipping', !!full && !!key && zh.get(key) === '登上最高的山峰。');
};
