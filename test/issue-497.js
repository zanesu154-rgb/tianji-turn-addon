'use strict';

const vm = require('node:vm');

module.exports = function rawMessageParts(NS, MemFS, check) {
    // The guide builds its own messages before it hands them to the form.
    const source = [
        'const captions = ["Harbor guide", "Boat schedules", "Return to map"];',
        'function line(text) { return {rawtext:[{text:""}, {text}]}; }',
        'function list(value) {',
        '    const m = { rawtext: [{text:""}] };',
        '    m.rawtext.push({text:value});',
        '    return m;',
        '}',
        'function show(player) {',
        '    const form = new ActionFormData();',
        '    form.title(line(captions[0]));',
        '    form.body(line(captions[1]));',
        '    form.button(line(captions[2]), "textures/ui/map");',
        '    return form.show(player);',
        '}',
        'function display(value) { const form = new ActionFormData(); form.body(value); return form; }',
    ].join('\n');
    const ctx = new NS.ExtractContext();
    const { content } = NS.processScript(source, 'BP/scripts/guide.js', ctx, { injectRuntime: true });
    class ActionFormData {
        title(v) { this.heading = v; return this; }
        body(v) { this.message = v; return this; }
        button(v, icon) { this.choice = v; this.icon = icon; return this; }
        show(p) { this.player = p; return this; }
    }
    const run = js => {
        acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
        return vm.runInNewContext(js + '\n({ captions, show, display, list })', { ActionFormData }, { timeout: 1000 });
    };
    const api = run(content), player = {}, form = api.show(player);
    const keys = api.captions.map(s => [...ctx.entries].find(([, entry]) => entry.value === s)?.[0]);
    const result = value => api.display(value).message;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const test = (label, ok, actual) => check('#497 ' + label, ok, JSON.stringify(actual));
    const translated = i => ({ translate: keys[i] });
    const text = s => ({ text: s });
    const part = i => text(api.captions[i]);
    const message = (...rawtext) => ({ rawtext });
    test('标题、正文和按钮分别登记', keys.length === 3 && keys.every(Boolean) && new Set(keys).size === 3, keys);
    for (const [i, label] of ['heading', 'message', 'choice'].entries()) {
        test(['标题', '正文', '按钮'][i] + '的译文直接进入原数组并保留空白段', same(form[label], message(text(''), translated(i))), form[label]);
    }
    test('图标和玩家保持不变', form.icon === 'textures/ui/map' && form.player === player);
    const appended = result(api.list(api.captions[0]));
    test('动态追加的纯文本命中后与空白段同级', same(appended, message(text(''), translated(0))), appended);
    const opaque = { text: api.captions[0], extra: 1 }, score = { score: { name: '@s', objective: 'visits' } };
    const sourceParts = [part(0), score, opaque, text('§b' + api.captions[1] + '§r'), text('\n'), part(2)];
    const original = Object.freeze({ rawtext: Object.freeze(sourceParts.map(Object.freeze)), note: 5 });
    const before = JSON.stringify(original);
    const after = result(original);
    test('颜色、重置、换行、计分板和额外字段按原顺序保留',
        same(after, { ...message(translated(0), score, opaque, text('§b'), translated(1), text('§r'), text('\n'), translated(2)), note: 5 }), after);
    test('不修改原对象或缓存，再次调用结果相同', JSON.stringify(original) === before && same(result(original), after));
    const untouched = message(opaque, score, text('unregistered value'));
    test('没有匹配时保留消息身份', result(untouched) === untouched);
    const nested = { ...message(part(1)), flag: true };
    const wrapped = result(message(part(0), nested));
    test('保留作者原有的子消息和属性，内部仍可翻译',
        same(wrapped, message(translated(0), { ...message(translated(1)), flag: true })), wrapped);
    const authored = message(translated(1));
    const authoredMix = result(message(authored, part(2)));
    test('不展开作者原有的单字段消息', authoredMix.rawtext[0] === authored &&
        same(authoredMix, message(authored, translated(2))), authoredMix);
    const loop = message();
    loop.rawtext.push(loop);
    test('没有命中的循环引用仍有递归上限', result(loop) === loop);
    const tinted = '§e' + api.captions[0] + '§r';
    const colored = message(text('§e'), translated(0), text('§r'));
    const args = message(text(tinted), text('second argument'));
    const parameter = result({ translate: 'custom.two', with: args });
    test('with.rawtext 的多段文字仍占一个参数，后一个参数位置不变',
        same(parameter, { translate: 'custom.two', with: message(colored, args.rawtext[1]) }), parameter);
    const array = result({ translate: 'custom.two', with: [tinted, 'second argument'] });
    test('数组形式的 with 保留相同的参数边界', same(array, parameter), array);
    test('直接字符串仍返回完整消息', same(result(tinted), colored), result(tinted));
    const block = message(part(0), { translate: 'custom.two', with: args }, part(1));
    const composed = result(block);
    test('嵌入翻译参数的前后均可就地展开', same(composed, message(translated(0), parameter, translated(1))), composed);
    const unchanged = message({ translate: 'native.key', with: ['untranslated', 'another value'] });
    test('无匹配的原生参数保持对象身份', result(unchanged) === unchanged);
    const mixed = result(message(text(tinted), text(' / '), text(tinted)));
    test('同一段命中两次时缓存内容保持完整', same(mixed,
        message(...colored.rawtext, text(' / '), ...colored.rawtext)), mixed);
    const stale = content.replace('const M = (v) =>', 'const M = /* previous runtime */ (v) =>');
    const upgraded = NS.upgradeRuntime(stale);
    test('更新旧运行时只替换运行时，保留已有登记和调用', upgraded === content && NS.upgradeRuntime(content) === null);
    const replay = upgraded && run(upgraded).show(player);
    test('升级后也不产生额外包裹', replay && same(replay.message, message(text(''), translated(1))), replay?.message);
};
