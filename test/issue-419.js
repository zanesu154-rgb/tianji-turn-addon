const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const JSZip = require('../vendor/jszip.min.js');

// Exercise the page's file selection and ZIP download path without a browser.
module.exports = async function templateDownload(NS, MemFS, check, readSyntheticWorld) {
    const elements = new Map(), downloads = [];
    const element = id => {
        if (!elements.has(id)) elements.set(id, {
            style: {}, value: id === 'opt-source' ? 'auto' : '', checked: id === 'opt-fill',
            classList: { contains() {}, toggle() {}, remove() {} },
            addEventListener(type, callback) { this[type] = callback; },
        });
        return elements.get(id);
    };
    const document = {
        body: element('body'), getElementById: element, querySelector: () => null, querySelectorAll: () => [],
        createElement: () => ({ click() { downloads.push(this.download); } }),
    };
    const UI = { lang: 'zh_CN', LANGS: [], t: k => k, onChange() {}, apply() {} };
    const page = vm.createContext({
        document, window: { AddonI18n: { ...NS, UI, mountWorldEditor() {} }, innerWidth: 1200 },
        setInterval() {}, setTimeout() {}, requestAnimationFrame() {}, URL: { createObjectURL() {} },
        JSZip, TextDecoder, TextEncoder, Uint8Array, Blob, console,
    });
    vm.runInContext(readFileSync(path.join(__dirname, '../app.js'), 'utf8'), page);
    const manifest = type => JSON.stringify({ format_version: 2, header: {
        name: 'Demo', description: 'Demo template', uuid: '41000000-1111-4222-8333-000000000419', version: [1, 0, 0],
    }, modules: [{ type, uuid: '41000000-1111-4222-8333-000000000420', version: [1, 0, 0] }] });
    const template = manifest('world_template'), resource = manifest('resources');
    const level = readSyntheticWorld().get('level.dat');
    async function open(files, ext, start = 'world') {
        const zip = new JSZip();
        for (const [name, value] of files) zip.file(name, value);
        const file = await zip.generateAsync({ type: 'nodebuffer' });
        file.name = 'demo.' + ext;
        page.setMode(start);
        await element('file-input').change({ target: { files: [file] } });
        if (element('download-result').disabled) throw Error(vm.runInContext('state.logContent', page));
        await element('download-result').click();
        return { ...vm.runInContext('({mode, session: state.session, log: state.logContent, blob: state.resultBlob})', page),
            name: downloads.pop() };
    }

    const source = [['manifest.json', template], ['level.dat', level]];
    const a = await open(source, 'mctemplate');
    const b = await open(source.map(([k, v]) => ['outer/' + k, v]), 'MCTEMPLATE', 'addon');
    const out = await JSZip.loadAsync(await b.blob.arrayBuffer(), { checkCRC32: true });
    check('#419 无数据库模板保持世界模式与后缀，原样保留 level.dat，不伪造数据库',
        [a, b].every(x => x.name === 'demo_i18n.mctemplate' && x.mode === 'world' && !x.session &&
            x.log.includes('仅处理包内容') && !x.log.includes('这不是世界存档')) &&
        level.equals(await out.file('outer/level.dat').async('nodebuffer')) && !Object.keys(out.files).some(k => k.startsWith('outer/db/')));

    const ordinary = [
        [['manifest.json', resource], ['level.dat', level]], [['manifest.json', template]],
        [['other/manifest.json', template], ['level.dat', level]], [...source, ['db/000123.log', 'data']],
    ];
    const controls = [];
    for (const files of ordinary) controls.push(await open(files, 'mctemplate'));
    controls.push(await open(source, 'mcaddon'), await open(source, 'zip'));
    const pack = await open([['manifest.json', resource]], 'mcpack');
    check('#419 非模板、目录错位和不完整数据库不进入模板分支，单包继续导出 mcpack',
        controls.every(x => x.mode === 'addon' && x.name === 'demo_i18n.mcaddon') && pack.name === 'demo_i18n.mcpack');

    const world = readSyntheticWorld();
    const regular = await open(world, 'mcworld', 'addon');
    world.set('manifest.json', template);
    const complete = await open(world, 'mctemplate');
    check('#419 有数据库的世界与模板仍打开世界编辑会话',
        regular.session && regular.name === 'demo_i18n.mcworld' && complete.session && complete.name === 'demo_i18n.mctemplate');
};
