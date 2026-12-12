const vm = require('node:vm');

module.exports = async function singlePackHistory(NS, MemFS, check) {
    const manifest = JSON.stringify({ format_version:2, header:{ name:'Demo', description:'Demo pack',
        uuid:'10000000-1111-2222-3333-444444444444', version:[1, 0, 0] }, modules:[{ type:'script' }] });
    const rp = 'demo_texts_RP/', bp = 'demo_BP/';
    const first = 'p.sendMessage("Welcome home");', second = 'p.sendMessage("Please stay");';
    const convert = async (files = [], code = first + second) => {
        const fs = new MemFS([['manifest.json', manifest], ['scripts/main.js', 'function show(p){' + code + '}'], ...files]);
        const { ctx } = await NS.runPipeline(fs, { baseName:'demo', targetLangs:['en_US','zh_CN'] });
        const get = p => fs.list().includes(p) ? fs.readText(p) : '';
        const read = async p => JSON.parse(await get(p) || 'null');
        const man = await read(rp + 'manifest.json'), behavior = await read(bp + 'manifest.json');
        const langs = await read(rp + 'texts/languages.json') || [];
        const en = await get(rp + 'texts/en_US.lang'), zh = await get(rp + 'texts/zh_CN.lang');
        const script = await get(bp + 'scripts/main.js') || await get('scripts/main.js');
        const messages = JSON.parse(vm.runInNewContext(script + '\nconst out=[];show({sendMessage:m=>out.push(m)});JSON.stringify(out)',
            {}, { timeout:2000 }));
        const render = lang => messages.map(m => NS.parseLang(lang).get(m.rawtext[0].translate)).join('|');
        return { get, ctx, en, zh, original:render(en), localized:render(zh),
            paired:man && behavior?.dependencies?.some(d => d.uuid === man.header.uuid) &&
                ['zh_CN','en_US'].every(l => langs.includes(l)) };
    };
    const fresh = await convert();
    const marked = fresh.zh.replace('Welcome home','欢迎回家').replace('Please stay','请留下');
    const input = (dir, en, zh) => [[dir + 'texts/zh_CN.lang', zh], ...(en ? [[dir + 'texts/en_US.lang', en]] : [])];
    const both = await convert(input('', fresh.en, marked));
    const only = await convert(input('', null, marked));
    const repeated = await convert(input('', both.en, both.zh));
    const valid = r => r.paired && r.original === 'Welcome home|Please stay' && r.localized === '欢迎回家|请留下';
    check('#296 单 BP 全部复用也生成配对 RP，双语和仅中文可连续回填到实际消息',
        both.ctx.entries.size === 0 && [both, only, repeated].every(valid));
    const reordered = await convert([...input(rp, fresh.en, marked), [rp + 'texts/languages.json','["fr_FR"]']], second + first);
    check('#296 无清单的翻译目录参与原文认领，重排消息后按原键显示，已有语言声明保留',
        reordered.paired && reordered.localized === '请留下|欢迎回家' && reordered.original === 'Please stay|Welcome home' &&
        (await reordered.get(rp + 'texts/languages.json')).includes('fr_FR') && !await reordered.get(bp + rp + 'texts/zh_CN.lang'));
    const privateText = '# Custom\ncontentKey=private\nscript.author.keep=Custom text\n';
    const extra = 'script.main.removed=Stale\n';
    const mixed = await convert(input('', privateText + fresh.en + extra, privateText + marked + extra));
    check('#296 作者行、内容密钥及未认领的废弃行留在原包，不随脚本译文复制',
        valid(mixed) && !/private|script\.author|Stale/.test(mixed.zh + mixed.en) &&
        (await mixed.get(bp + 'texts/zh_CN.lang')).startsWith(privateText));
    const unmarked = 'script.main.sendmessage=无关文本\n';
    const other = await convert([[rp + 'texts/zh_CN.lang', unmarked], [rp + 'notes.txt','keep']]);
    check('#296 无标记的相似子目录仍随原包移动，不用作历史译文',
        other.paired && other.localized === fresh.localized && await other.get(bp + rp + 'texts/zh_CN.lang') === unmarked &&
        await other.get(bp + rp + 'notes.txt') === 'keep');
};
