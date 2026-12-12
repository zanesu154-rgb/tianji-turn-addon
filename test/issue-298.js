module.exports = async function returnedCompanion(NS, MemFS, check) {
    const bp = 'demo_BP/', rp = 'demo_texts_RP/';
    const behavior = { format_version:2, header:{ name:'Demo', description:'Demo pack',
        uuid:'20000000-1111-2222-3333-444444444444', version:[1,0,0] }, modules:[{type:'script'}],
        dependencies:[{module_name:'@minecraft/server', version:'2.0.0'}] };
    const script = 'export function send(p){p.sendMessage("Welcome home");}';
    const initial = new MemFS([['manifest.json', JSON.stringify(behavior)], ['scripts/main.js',script]]);
    await NS.runPipeline(initial, {baseName:'demo'});
    const resource = JSON.parse(await initial.readText(rp + 'manifest.json'));
    resource.header.version = [1,2,3];
    const translated = (await initial.readText(rp + 'texts/zh_CN.lang')).replace('Welcome home','欢迎回家');
    const dependency = {uuid:resource.header.uuid, version:resource.header.version};
    const run = async (root, source = translated, extra = [], manifest = behavior) => {
        const fs = new MemFS([[root + 'manifest.json',JSON.stringify(manifest)], [root + 'scripts/main.js',script],
            [root + 'data/keep.bin',new Uint8Array([42,99])], [rp + 'manifest.json',JSON.stringify(resource)],
            [rp + 'texts/zh_CN.lang',source], ...extra]);
        const { summary } = await NS.runPipeline(fs, {baseName:'demo'});
        const path = fs.list().includes(bp + 'manifest.json') ? bp : '';
        const output = JSON.parse(await fs.readText(path + 'manifest.json'));
        const deps = output.dependencies.filter(d => d.uuid === dependency.uuid);
        const ok = path === bp && deps.length === 1 && deps[0].version.join() === '1,2,3' &&
            summary.createdRPs.length === 1 && summary.createdRPs[0].uuid === dependency.uuid &&
            output.dependencies[0].module_name === '@minecraft/server' && !fs.list().includes('manifest.json') &&
            await fs.readText(rp + 'manifest.json') === JSON.stringify(resource) &&
            (await fs.readText(rp + 'texts/zh_CN.lang')).includes('=欢迎回家') &&
            (await fs.readBytes(bp + 'data/keep.bin')).join() === '42,99';
        return {ok, deps, summary, fs};
    };
    const nested = await run(''), sibling = await run(bp);
    check('#298 归还完整翻译包时，根行为包独立成目录，不移动资源包或改动资产',
        nested.ok && nested.summary.restructured && !nested.fs.list().some(f => f.startsWith(bp + rp)));
    const linked = await run(bp, translated, [], {...behavior, dependencies:[...behavior.dependencies, dependency]});
    check('#298 同级旧翻译包复用原 UUID 和版本，已有依赖不重复',
        sibling.ok && !sibling.summary.restructured && linked.ok);
    const author = await run(bp, 'pack.name=Author\npack.description=Author pack\n' + translated.replace(/^pack\..*\n?/gm,''));
    const assets = await run(bp, translated, [[rp + 'textures/own.png',new Uint8Array([1])]]);
    const multi = await run(bp, translated, [['extra/manifest.json', JSON.stringify({...behavior,
        header:{ ...behavior.header, uuid:'30000000-1111-2222-3333-444444444444' }})]]);
    check('#298 不根据文件夹后缀给含有作者包名、其他资源或独立多包的输入补依赖',
        [author, assets, multi].every(r => !r.deps.length && !r.summary.restructured));
    const collision = await run('', translated, [[bp + 'data/keep.bin',new Uint8Array([13])]]);
    check('#298 目标目录已有同名文件时不覆盖任何一份原件',
        !collision.summary.restructured && (await collision.fs.readBytes('data/keep.bin')).join() === '42,99' &&
        (await collision.fs.readBytes(bp + 'data/keep.bin')).join() === '13');
};
