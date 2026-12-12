const assert = require('node:assert/strict');
const vm = require('node:vm');
const { NS } = require('./load');

function checkTeamButtonConcat() {
    const source = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'function teamName(team) { return team === "home" ? "Home Team" : "Away Team"; }',
        'function build(team, count, describe) {',
        '  const form = new ActionFormData();',
        '  form.button((team === "home" ? "§1" : "§4") + teamName(team) + "\\n§8" + describe(count, { side: team }));',
        '  return form;',
        '}',
    ].join('\n');
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const { content } = NS.processScript(source, 'BP/scripts/ball/items.js', ctx, { injectRuntime: true });
    const ast = globalThis.acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
    const declaration = ast.body.find(node => node.type === 'ImportDeclaration');
    const runnable = content.slice(0, declaration.start) + content.slice(declaration.end);
    class ActionFormData {
        button(message) { this.message = message; }
    }
    const build = vm.runInNewContext(runnable + '\nbuild', { ActionFormData }, { timeout: 1000 });
    const entries = new Map([...ctx.entries].map(([key, item]) => [key, item.value]));
    const names = new Map([['Home Team', '主队'], ['Away Team', '客队']]);
    const render = part => {
        if (part.rawtext) return part.rawtext.map(render).join('');
        if (!part.translate) return part.text;
        const sourceText = entries.get(part.translate);
        assert.ok(names.has(sourceText), `unexpected translation key ${part.translate}`);
        return names.get(sourceText);
    };
    for (const [team, color, label] of [['home', '§1', '主队'], ['away', '§4', '客队']]) {
        const args = [];
        const form = build(team, 3, (count, options) => {
            args.push([count, options.side]);
            return 'Count: ' + count;
        });
        assert.deepEqual(args, [[3, team]]);
        assert.equal(render(form.message), `${color}${label}\n§8Count: 3`);
    }
}

// #214: the last operand before the first literal needs its closing parenthesis.
function checkFormBodyConcat() {
    const source = [
        'import { ActionFormData } from "@minecraft/server-ui";',
        'function details(item, bonus, format) {',
        '  return new ActionFormData().body(item.color + item.name +',
        '    (bonus ? " §7| " + bonus.name + " (x" + bonus.rate + ")" : "") +',
        '    "\\n§6Price: $" + format(item.price) + "\\n§cRefund: $" + format(item.refund));',
        '}',
    ].join('\n');
    const ctx = new NS.ExtractContext({ splitNewlines: false });
    const { content } = NS.processScript(source, 'BP/scripts/details.js', ctx, { injectRuntime: true });
    const ast = globalThis.acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module' });
    const imp = ast.body.find(n => n.type === 'ImportDeclaration');
    class ActionFormData { body(message) { return message; } }
    const details = vm.runInNewContext(content.slice(0, imp.start) + content.slice(imp.end) + '\ndetails',
        { ActionFormData }, { timeout: 1000 });
    const item = { color: '§a', name: 'Pear', price: 60, refund: 24 };
    for (const bonus of [null, { name: 'Gold', rate: 3 }]) {
        const calls = [];
        const body = details(item, bonus, n => { calls.push(n); return String(n); });
        assert.deepEqual(calls, [60, 24]);
        assert.equal(body.rawtext.length, 1);
        const part = body.rawtext[0];
        assert.equal(part.translate, 'script.details.body');
        assert.equal(ctx.entries.get(part.translate).value, '%1$s\n§6Price: $%2$s\n§cRefund: $%3$s');
        assert.deepEqual(Array.from(part.with.rawtext, v => v.text),
            [bonus ? '§aPear §7| Gold (x3)' : '§aPear', '60', '24']);
    }
}

module.exports = { checkTeamButtonConcat, checkFormBodyConcat };
