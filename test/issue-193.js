const assert = require('node:assert/strict');

module.exports = async function manifestRefs(NS, MemFS, check, readWorld) {
    const manifest = (type, name = 'pack.name', description = 'pack.description') =>
        JSON.stringify({ format_version: 2, header: { name, description, uuid: '10000000-1111-2222-3333-44444444444' + type.length, version: [1, 0, 0] },
            modules: [{ type }] });
    const bp = manifest('data');
    const source = 'pack.name=Demo BP\npack.description=§aDescription %1$s\\nNext\t## note\ncontentKey=private\nentity.demo:actor.name=Actor\n';
    const parse = async (fs, path) => NS.parseLang(fs.list().includes(path) ? await fs.readText(path) : '');
    const target = 'BP/texts/zh_CN.lang';
    const translations = '# Custom\npack.name=保留包名\n';
    const convert = async (opts, extra = []) => {
        const fs = new MemFS([['BP/manifest.json', bp], ['BP/texts/en_US.lang', source],
            ['BP/texts/languages.json', '["fr_FR","en_US"]'],
            ['RP/manifest.json', manifest('resources')], ['RP/texts/en_US.lang', 'pack.name=Demo RP\npack.description=Resource pack\n'],
            ...extra]);
        const result = await NS.runPipeline(fs, { targetLangs: ['zh_CN', 'zh_CN'], ...opts });
        return { fs, result, zh: await parse(fs, target) };
    };
    const a = await convert();
    const list = JSON.parse(await a.fs.readText('BP/texts/languages.json'));
    check('#193 BP 只补本包已有的名称和描述，不复制内容密钥和游戏键',
        a.zh.size === 2 && a.zh.get('pack.name') === 'Demo BP' && a.zh.get('pack.description') === '§aDescription %1$s\\nNext' &&
        (await parse(a.fs, 'RP/texts/zh_CN.lang')).get('pack.name') === 'Demo RP' &&
        list.join('|') === 'fr_FR|en_US|zh_CN' && a.result.workbook['strings.csv'].includes('BP/manifest.json'));
    assert.equal(await a.fs.readText('BP/manifest.json'), bp);
    assert.equal(await a.fs.readText('BP/texts/en_US.lang'), source);
    const b = await convert({}, [[target, translations]]);
    const previous = b.fs.list().includes(target) ? await b.fs.readText(target) : '';
    const repeat = await convert({}, [[target, previous]]);
    check('#193 已译行和注释保留，缺简介独立补全，重复输入幂等',
        previous.startsWith(translations) && b.zh.get('pack.name') === '保留包名' &&
        b.zh.get('pack.description') === '§aDescription %1$s\\nNext' &&
        await repeat.fs.readText(target) === previous && JSON.parse(await repeat.fs.readText('BP/texts/languages.json')).includes('zh_CN'));
    const custom = await convert({ sourceLang: 'es_ES' }, [
        ['BP/manifest.json', manifest('data', '%custom.name', 'missing.description')],
        ['BP/texts/es_ES.lang', 'custom.name=Mi paquete\n'],
        ['RP/texts/es_ES.lang', 'missing.description=Wrong pack\n'],
    ]);
    const off = await convert({ fillMissing: false });
    check('#193 自定义键按包与源语言解析，无来源不从 RP 借文，关闭补全时不写',
        custom.zh.size === 1 && custom.zh.get('custom.name') === 'Mi paquete' && !off.fs.list().includes(target));
    const literals = await convert({}, [
        ['BP/manifest.json', manifest('data', 'Sample behavior', 'Demo behavior pack')],
        ['RP/texts/en_US.lang', 'pack.name=Demo RP\npack.description=Resource pack\nentity.demo:actor.name=Actor\n'],
        ['RP/texts/zh_CN.lang', 'entity.demo:actor.name=角色\n'],
    ]);
    check('#215 字面 BP 元数据仍只写包名与简介，重叠实体键沿用 RP 独立译文',
        literals.zh.size === 2 && literals.zh.get('pack.name') === 'Sample behavior' &&
        (await parse(literals.fs, 'RP/texts/zh_CN.lang')).get('entity.demo:actor.name') === '角色');
    if (!readWorld) return;
    const files = new Map([...readWorld()].map(([k, v]) => ['level/' + k, v]));
    const root = manifest('world_template');
    files.set('level/manifest.json', root);
    files.set('level/texts/en_US.lang', source.replace('Demo BP', 'Demo template'));
    files.set('level/texts/zh_CN.lang', 'pack.description=模板说明\n');
    const fs = new MemFS(files);
    const result = await NS.runWorldPipeline(fs, { targetLangs: ['en_US', 'zh_CN'] });
    const map = await parse(fs, 'level/texts/zh_CN.lang');
    check('#193 完整世界入口独立补全带外层目录的模板，不改原 manifest 或内容密钥',
        map.size === 2 && map.get('pack.name') === 'Demo template' && map.get('pack.description') === '模板说明' &&
        JSON.parse(await fs.readText('level/texts/languages.json')).includes('zh_CN') &&
        await fs.readText('level/manifest.json') === root && result.workbook['strings.csv'].includes('level/manifest.json'));
};
