/* ================================================================
 *  script.js —— 基于 AST（acorn）的脚本文本提取
 *
 *  两层策略：
 *  1) 静态改写：显示类 API 的参数（form.title/button/…、sendMessage、
 *     setActionBar、setTitle、runCommand…）如果是字面量 / 模板字符串 /
 *     字符串拼接 / 三元表达式，直接改写成 RawMessage（带 with 参数）。
 *  2) 运行时映射：参数是变量、对象属性、函数返回值等无法静态确定的值时，
 *     用注入的小运行时 __i18n.M(x) 包一层。文件中所有“像玩家文本”的字符串
 *     （包括模板/拼接形成的句式）都登记到映射表里，运行时按原文查到键，
 *     再转换成 RawMessage。原数据仍是字符串，比较/拼接逻辑不受影响。
 * ================================================================ */
(function (root) {
    'use strict';
    const NS = root.AddonI18n;
    const { looksLikeText, fileBaseOf, translateCommand, looksLikeCommand, sanitizeKeyPart, hasCJK } = NS;

    const FORM_CLASSES = new Set(['ActionFormData', 'ModalFormData', 'MessageFormData']);

    // kind: form = server-ui 表单；msg = 消息/标题；cmd = 命令
    const SINKS = {
        title: { kind: 'form', args: [0] },
        body: { kind: 'form', args: [0] },
        button: { kind: 'form', args: [0] },
        button1: { kind: 'form', args: [0] },
        button2: { kind: 'form', args: [0] },
        label: { kind: 'form', args: [0] },
        header: { kind: 'form', args: [0] },
        submitButton: { kind: 'form', args: [0] },
        textField: { kind: 'form', args: [0, 1], optKeys: ['tooltip'] },
        dropdown: { kind: 'form', args: [0], arrays: [1], optKeys: ['tooltip'] },
        slider: { kind: 'form', args: [0], optKeys: ['tooltip'] },
        toggle: { kind: 'form', args: [0], optKeys: ['tooltip'] },
        sendMessage: { kind: 'msg', args: [0] },
        setActionBar: { kind: 'msg', args: [0] },
        setTitle: { kind: 'msg', args: [0], optKeys: ['subtitle'] },
        updateSubtitle: { kind: 'msg', args: [0] },
        runCommand: { kind: 'cmd' },
        runCommandAsync: { kind: 'cmd' },
    };

    // 这些调用的字符串参数是技术标识，不登记到映射表
    const TECH_CALLS = new Set([
        'getDynamicProperty', 'setDynamicProperty', 'hasTag', 'addTag', 'removeTag', 'getObjective',
        'removeObjective', 'getComponent', 'hasComponent', 'spawnEntity', 'spawnItem',
        'spawnParticle', 'playSound', 'playMusic', 'queueMusic', 'triggerEvent', 'getProperty', 'setProperty',
        'resolve', 'startsWith', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'split', 'replace',
        'replaceAll', 'match', 'matchAll', 'search', 'localeCompare', 'padStart', 'padEnd', 'join', 'get',
        'has', 'delete', 'require', 'getDimension', 'matches', 'getEffect', 'addEffect', 'removeEffect',
        'log', 'warn', 'error', 'info', 'debug', 'trace', 'sendScriptEvent', 'getTypeId', 'setGameRule',
        'getBlockAbove', 'setPermutation', 'withState', 'getState', 'registerCommand', 'registerEnum',
        // Error("给玩家看的句子") 会经 e.message 进聊天或动作栏。原文照样抛出，只登记运行时查找。
        // TypeError / RangeError / ReferenceError 仍是开发者错误，不在这里。
        'TypeError', 'RangeError', 'RegExp', 'ItemStack', 'BlockPermutation', 'MolangVariableMap',
        'test', 'exec', 'Symbol', 'parseInt', 'parseFloat', 'Number', 'Date', 'setItem', 'getItem', 'querySelector',
        // 装备栏位（"Mainhand"、"Offhand"、"Head"…）、方块状态、游戏规则等枚举值
        'getEquipment', 'getEquipmentSlot', 'setEquipment', 'getBlockState', 'setBlockState', 'getStates',
        'getEntities', 'getPlayers', 'getEntitiesAtBlockLocation', 'createExplosion',
        // 状态机切换：fsm.transition("Attacking")、setState("Idle")
        'transition', 'setState', 'changeState', 'goto', 'gotoState',
        // 按键名（"Jump"、"Sneak"）、动画名
        'getButtonState', 'playAnimation',
        // 液体类型（"Water"）
        'canBeDestroyedByLiquidSpread', 'liquidSpreadCausesSpawn', 'canContainLiquid', 'isLiquidBlocking', 'getLiquidType',
    ]);

    // 这些属性名对应的值是技术数据
    const TECH_PROPS = /^(controller|debug_?name|fsm_?name|state|patterns?|keywords?|triggers?|aliases|synonyms|regex(es)?|regexp|match(es)?|intent|intents|id|typeId|identifier|type|icon|iconPath|texture|image|path|sound|event|tag|tags|objective|permission|defaultValue|key|namespace|entity|item|block|dimension|mode|command|cmd|url|uuid|color|font|username|userName|playerName|gamertag|xuid)$/i;
    // 这些字段的值不带空格时（"Ready"、"melee"）是内部取值；带空格的（role: "Arcane caster"）照常当文字
    const TECH_PROPS_WORD = /^(kind|phase|clip|role|playback|policy|stat)$/i;
    // retailId、skillKey、hitSound、trailParticle 这类驼峰后缀：内部标识，不是显示文本
    const TECH_SUFFIX = /[a-z0-9](Id|ID|Ids|IDs|Key|Keys|Type|Types|Path|File|Files|Sound|Sounds|Particle|Particles|Texture|Geometry|Clip|Locator|Locators|Tag|Tags|Event|Events|Identifier)$/;
    // 开发备注字段：adaptation / notes / timingBasis: {…} 等（字段本身或所在对象的字段名命中都算）
    const DEV_NOTE_KEY = /^(todo|fixme|adaptation|evidence|rationale|provenance|basis|changelog)$|^(debug|dev|internal|meta)([A-Z_]|$)|[a-z](Basis|Evidence|Debug|Timing)$/;
    // 调试相关：字符串（如标签 "dungeons:debug_damage"）、变量 / 函数名（DEBUG、isDebug、debugLog、devMode）
    const DEBUG_STR = /(^|[^a-z])(debug|dbg)/i;
    const DEBUG_ID = /debug|dbg|^dev(_?mode)?$|devMode|^is_?dev$/i;
    // 整个文件都是调试用（debug.js、dev-tools.js、test/…）
    const DEBUG_FILE = /(^|\/)(debug|dbg|devtools?|dev[-_]tools?|tests?)(\/|[._-][^\/]*$|\.[cm]?js$)|(^|\/)[^\/]*[_-](debug|dbg|probe|diag|diagnostics?)([_.-][^\/]*)?\.[cm]?js$/i;

    // 这些位置的文本玩家能看到但游戏不支持翻译键 —— 记录到报告
    const UNTRANSLATABLE_ASSIGN = new Set(['nameTag']);
    const UNTRANSLATABLE_CALLS = { setLore: '物品描述（setLore）', addObjective: '计分板显示名', setDisplayName: '显示名' };

    // ---------------------------------------------------------------
    //  AST 工具
    // ---------------------------------------------------------------

    function parse(source) {
        const acorn = root.acorn;
        if (!acorn) throw new Error('未加载 acorn 解析器');
        const base = {
            ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true,
            allowAwaitOutsideFunction: true, allowImportExportEverywhere: true,
        };
        try { return acorn.parse(source, { ...base, sourceType: 'module' }); }
        catch (e) { return acorn.parse(source, { ...base, sourceType: 'script' }); }
    }

    function childrenOf(node) {
        const out = [];
        for (const k in node) {
            if (k === 'parent' || k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
            const v = node[k];
            if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') out.push(c); }
            else if (v && typeof v.type === 'string') out.push(v);
        }
        return out;
    }

    /** 深度优先遍历并设置 parent（非枚举属性，避免被 childrenOf 遍历到） */
    function walk(ast, visit) {
        const stack = [ast];
        while (stack.length) {
            const node = stack.pop();
            visit(node);
            const kids = childrenOf(node);
            for (let i = kids.length - 1; i >= 0; i--) {
                Object.defineProperty(kids[i], 'parent', { value: node, enumerable: false, configurable: true, writable: true });
                stack.push(kids[i]);
            }
        }
    }

    function isStr(n) {
        return n && n.type === 'Literal' && typeof n.value === 'string';
    }

    function propName(member) {
        if (!member || member.type !== 'MemberExpression') return null;
        if (!member.computed && member.property.type === 'Identifier') return member.property.name;
        if (member.computed && isStr(member.property)) return member.property.value;
        return null;
    }

    // #224: an inline header value escapes only into the request options.
    // The same text in a label, a callback or any other object is independent.
    function requestHeaderValue(node) {
        if (!isStr(node)) return false;
        const field = node.parent;
        if (field?.value !== node || !propKey(field)) return false;
        const headers = field.parent, slot = headers?.parent;
        if (headers?.type !== 'ObjectExpression' || propKey(slot) !== 'headers' || slot.value !== headers) return false;
        const options = slot.parent, call = options?.parent;
        return options?.type === 'ObjectExpression' && call?.type === 'CallExpression' &&
            call.arguments[1] === options && propName(call.callee) === 'sendHttpRequest' &&
            options.properties.some(p => propKey(p) === 'method' && isStr(p.value) &&
                /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/i.test(p.value.value));
    }

    function calleeName(call) {
        const c = call.callee;
        if (c.type === 'Identifier') return c.name;
        return propName(c);
    }

    // #230: only the rows returned by buildLore are display text. The codec
    // appends an opaque data line which must never reach the text matcher.
    NS.equipmentLoreSite = function (folder, infos) {
        const ast = infos.get(folder + 'core/itemData.js')?.ast;
        if (!ast) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === from &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        const exported = (file, name) => infos.get(folder + file)?.ast?.body
            .find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === name)?.declaration;
        const stamp = exported('core/itemData.js', 'stampItem');
        if (!stamp?.body || !imported('./render.js', 'buildLore') || !exported('core/render.js', 'buildLore') ||
            !imported('../lib/codec.js', 'attachPayload') || !exported('lib/codec.js', 'attachPayload')) return null;
        const tables = infos.get(folder + 'data/tables.js')?.ast?.body;
        if (!['RARITIES', 'QUALITIES', 'STAT_DEFS', 'EFFECT_DEFS'].every(name => tables?.some(n =>
            n.type === 'ExportNamedDeclaration' && n.declaration?.declarations?.some(d =>
                d.id.name === name && d.init?.type === 'ArrayExpression')))) return null;
        const inputs = [];
        walk(stamp.body, call => {
            if (call.type !== 'CallExpression' || propName(call.callee) !== 'setLore' ||
                call.callee.object.name !== 'itemStack') return;
            const payload = call.arguments[0], rows = payload?.arguments?.[0];
            if (payload?.type === 'CallExpression' && payload.callee.name === 'attachPayload' &&
                rows?.type === 'CallExpression' && rows.callee.name === 'buildLore') inputs.push(rows);
        });
        return inputs.length === 1 ? inputs[0] : null;
    };

    // #301: only split compound names made by the author's classifier. A
    // custom baseName containing the same separator must remain opaque.
    NS.equipmentNames = function (ast, commands) {
        const classifier = ast?.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'classify');
        const fn = commands?.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'describe');
        if (!classifier || !fn || !commands.body.some(n => n.type === 'ImportDeclaration' && n.source.value === '../core/aggregate.js' &&
            n.specifiers.some(s => s.imported?.name === 'readMainhand' && s.local.name === 'readMainhand'))) return null;
        const local = name => fn.body.body.flatMap(n => n.declarations || []).find(d => d.id.name === name)?.init;
        const held = local('held'), data = local('data');
        if (held?.callee?.name !== 'readMainhand' || held.arguments?.[0]?.name !== 'player' ||
            data?.object?.name !== 'held' || propName(data) !== 'data') return null;
        const table = (name, field) => {
            const node = ast.body.flatMap(n => n.declarations || []).find(d => d.id.name === name)?.init;
            if (node?.type !== 'ObjectExpression') return [];
            return node.properties.flatMap(p => {
                const key = propKey(p), value = field ? p.value?.properties?.find(p => propKey(p) === field)?.value : p.value;
                return key && isStr(value) ? [[key, value.value]] : [];
            });
        };
        let separator;
        walk(classifier, n => {
            if (propKey(n) !== 'baseName') return;
            const parts = flattenConcat(n.value);
            if (parts?.length !== 3 || !parts[1].lit) return;
            const a = parts[0].prefixNode, b = parts[2].expr;
            if (a?.object?.name === 'MATERIALS' && a.computed && a.property.name === 'material' &&
                b?.object?.name === 'info' && propName(b) === 'label') separator = parts[1].lit;
        });
        const materials = table('MATERIALS'), kinds = table('KINDS', 'label'), special = table('SPECIAL', 'baseName');
        return separator && materials.length && kinds.length ? { separator, materials, kinds, special } : null;
    };

    // #203: only the final plain-text label is editable. The classifier
    // object is cached and also feeds inspection, roll and save data.
    NS.equipmentTagSite = function (folder, infos, lore, names) {
        const file = folder + 'core/itemData.js', ast = infos.get(file)?.ast;
        if (!ast?.body.some(s => s.type === 'ImportDeclaration' && s.source.value === './render.js' &&
            s.specifiers.some(x => x.local.name === 'buildName' && x.imported?.name === 'buildName'))) return;
        const render = infos.get(folder + 'core/render.js')?.ast;
        const fn = render?.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'buildName')?.declaration;
        const result = fn?.body?.body?.[0]?.argument, color = result?.left?.right;
        if (result?.type !== 'BinaryExpression' || result.operator !== '+' ||
            result.left.type !== 'BinaryExpression' || result.left.operator !== '+' || result.left.left.name !== 'R' ||
            propName(color) !== 'color' || propName(color.object) !== 'rarity' || color.object.object.name !== fn.params[1]?.name ||
            propName(result.right) !== 'baseName' || result.right.object.name !== fn.params[0]?.name) return;
        const write = lore.parent.parent.parent, block = write.parent;
        if (block.type !== 'BlockStatement') return;
        const assign = block.body[block.body.indexOf(write)-1]?.expression, call = assign?.right;
        if (assign?.operator !== '=' || propName(assign.left) !== 'nameTag' || assign.left.object.name !== 'itemStack' ||
            call?.type !== 'CallExpression' || call.callee.name !== 'buildName' || call.arguments.length !== 2 ||
            !call.arguments[0].name || call.arguments[0].name !== lore.arguments[0]?.name) return;
        // A name used as an identity or saved separately is not an editable
        // display. The original renderer only checks for legacy formatting.
        for (const [path,info] of infos) {
            if (!path.startsWith(folder) || !info.ast) continue;
            let otherUse = false;
            walk(info.ast, n => {
                if (propName(n) !== 'nameTag' || n === assign.left) return;
                const decl = n.parent.type === 'ChainExpression' ? n.parent.parent : n.parent;
                const reader = decl.type === 'VariableDeclarator' && decl.parent.parent.parent;
                if (info.ast !== render || reader?.type !== 'FunctionDeclaration' ||
                    reader.id?.name !== 'needsDisplayRefresh' || !decl.id.name) { otherUse = true; return; }
                walk(reader.body, x => {
                    if (x.type !== 'Identifier' || x.name !== decl.id.name || x === decl.id) return;
                    const p = x.parent, use = p.parent, arg = use?.arguments?.[0];
                    if (p.operator === 'typeof' || (p.object === x && propName(p) === 'length')) return;
                    if (p.object === x && use?.callee === p && use.arguments.length === 1 &&
                        ((propName(p) === 'startsWith' && arg.name === 'R') ||
                        (propName(p) === 'includes' && arg.type === 'BinaryExpression' && arg.operator === '+' &&
                            arg.left.value === ' ' && arg.right.name === 'R'))) return;
                    otherUse = true;
                });
            });
            if (otherUse) return { call, identity:true };
        }
        const fields = [];
        for (const [group, table] of [['material',names.materials],['kind',names.kinds],['special',names.special]]) {
            for (const [id,text] of table) fields.push([group + '.' + id, text, folder + 'data/categories.js']);
        }
        fields.push(['format', '%1$s' + names.separator + '%2$s', folder + 'systems/commands.js']);
        if (new Set(fields.map(([id])=>id)).size !== fields.length) return;
        return { call, fields };
    };

    // Rows contain field ID, source, editable value and optionally the
    // baked default. Editing a field never changes the classifier itself.
    function equipmentTagHelper(rt) {
        return `const ${rt}_equipmentLabels = /* LFMC equipment labels */ [];
const ${rt}_equipmentTag = (name, c) => {
  const rows = ${rt}_equipmentLabels;
  if (!rows.length || typeof name !== "string" || typeof c?.baseName !== "string" || !c.baseName || !name.endsWith(c.baseName)) return name;
  const field = id => rows.find(r => r[0] === id);
  const value = r => r[2] === r[1] && r.length > 3 ? r[3] : r[2];
  const prefix = name.slice(0, -c.baseName.length);
  if (c.material === "") {
    const single = field("special." + c.kind);
    return single && single[1] === c.baseName ? prefix + value(single) : name;
  }
  const a = field("material." + c.material), b = field("kind." + c.kind), fmt = field("format");
  if (!a || !b || !fmt) return name;
  const join = (s, left, right) => s.replace(/%([12])\\$s/g, (_, i) => i === "1" ? left : right);
  if (join(fmt[1], a[1], b[1]) !== c.baseName) return name;
  return prefix + join(value(fmt), value(a), value(b));
};\n`;
    }

    function inspectionRows(ast, src, names, patterns, overrides, rt, nameKey) {
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'describe');
        if (!fn) return false;
        const rows = fn.body.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'lines')?.init;
        const send = fn.body.body.at(-1)?.expression, join = send?.arguments?.[0];
        if (rows?.type !== 'ArrayExpression' || rows.elements.length !== 6 ||
            propName(send?.callee) !== 'sendMessage' || send.callee.object.name !== 'player' ||
            propName(join?.callee) !== 'join' || join.callee.object.name !== 'lines' ||
            join.arguments?.[0]?.value !== '\n' || !overrides.has(join)) return false;
        const code = n => src.slice(n.start, n.end);
        const edits = new Map();
        const t = expr => `${rt}.T(${expr})`;
        const text = expr => `{text:String(${expr})}`;
        const template = (node, fields, values) => {
            if (!node) return false;
            const parts = flattenConcat(node);
            if (!parts) return false;
            const args = [], literals = [''];
            for (const part of parts) {
                if ('lit' in part) literals[literals.length - 1] += part.lit;
                else if (part.expr) { args.push(code(part.expr)); literals.push(''); }
                else return false;
            }
            if (JSON.stringify(args) !== JSON.stringify(fields)) return false;
            const match = patterns.find(([,lits]) => JSON.stringify(lits) === JSON.stringify(literals));
            if (!match) return false;
            edits.set(node, () => `{translate:${JSON.stringify(match[0])},with:{rawtext:[${values().join(',')}]}}`);
            return true;
        };
        const item = () => {
            const { separator, materials, kinds, special } = names;
            return `(c => {
  const left = new Map(${JSON.stringify(materials)}).get(c.material);
  const right = new Map(${JSON.stringify(kinds)}).get(c.kind);
  if (left && right && c.baseName === left + ${JSON.stringify(separator)} + right)
    return {translate:${JSON.stringify(nameKey(separator))},with:{rawtext:[${t('left')},${t('right')}]}};
  return c.material === "" && new Map(${JSON.stringify(special)}).get(c.kind) === c.baseName ? ${t('c.baseName')} : ${text('c.baseName')};
})(data.cls)`;
        };
        const [, name, rarity, quality] = rows.elements;
        if (!template(name, ['data.cls.baseName','held.item.typeId'], () => [item(),text('held.item.typeId')]) ||
            !template(rarity, ['data.rarity.color','data.rarity.label'], () => [text('data.rarity.color'),t('data.rarity.label')]) ||
            !template(quality, ['data.quality.color','data.quality.label','data.quality.mult'],
                () => [text('data.quality.color'),t('data.quality.label'),text('data.quality.mult')])) return false;
        const group = (list, sep) => `{rawtext:${list}.flatMap((v,i)=>i?[{text:${JSON.stringify(sep)}},${t('v')}]:[${t('v')}])}`;
        let otherUse = false;
        walk(fn.body, n => {
            if (n.type !== 'Identifier' || n.name !== 'lines') return;
            const p = n.parent, call = p.parent;
            if (p.init === rows || call === join) return;
            if (propName(p) !== 'push' || call?.type !== 'CallExpression' || call.arguments.length !== 1) {
                otherUse = true;
                return;
            }
            const arg = call.arguments[0], parts = flattenConcat(arg);
            if (!parts || !parts[0].lit || !parts[1]?.expr) return;
            const expr = parts[1].expr;
            if (parts.length === 5 && code(expr) === 'def.label' && parts[2].lit &&
                parts[3].expr?.name === 'total' && parts[4].expr?.name === 'suffix') {
                const block = call.parent?.parent;
                if (block?.type !== 'BlockStatement' || block.body.at(-1) !== call.parent) return;
                const decl = block.body.at(-2)?.declarations;
                const suffix = decl?.length === 1 && decl[0].id.name === 'suffix' && decl[0].init;
                if (suffix?.type !== 'ConditionalExpression' || suffix.consequent.value !== '' ||
                    !template(suffix.alternate, ['base','total - base'], () => [text('base'),text('total - base')])) return;
                edits.set(arg, () => `{rawtext:[{text:${JSON.stringify(parts[0].lit)}},${t('def.label')},` +
                    `{text:${JSON.stringify(parts[2].lit)}+total},${t('suffix')}]}`);
            } else if (parts.length === 2 && expr.type === 'LogicalExpression' && expr.operator === '??' &&
                code(expr).replace(/\s/g, '') === 'EFFECT_BY_ID[id]?.label??id') {
                edits.set(arg, () => `{rawtext:[{text:${JSON.stringify(parts[0].lit)}},` +
                    `(label=>label==null?${text('id')}:${t('label')})(${code(expr.left)})]}`);
            } else if (parts.length === 2 && propName(expr.callee) === 'join' && expr.callee.object.name === 'bits' &&
                isStr(expr.arguments[0])) {
                template(arg, [code(expr)], () => [group('bits',expr.arguments[0].value)]);
            }
        });
        if (otherUse) return false;
        for (const [node, render] of edits) overrides.set(node, render);
        overrides.set(join, () => group('lines','\n'));
        return true;
    }

    // #203: the left half is an item ID, not a name. Only follow a local
    // default import whose second argument is split for these two uses alone.
    function itemNameInput(other) {
        const cls = other?.ast?.body.find(s => s.type === 'ExportDefaultDeclaration')?.declaration;
        if (cls?.type !== 'ClassDeclaration') return;
        if (!other.ast.body.some(s => s.type === 'ImportDeclaration' && s.source.value === '@minecraft/server' &&
            s.specifiers.some(x => x.imported?.name === 'ItemStack' && x.local.name === 'ItemStack'))) return;
        const methods = cls.body.body.filter(m => m.static && !m.computed && m.key.name === 'itemGive');
        if (methods.length !== 1 || methods[0].type !== 'MethodDefinition') return;
        const fn = methods[0].value, param = fn.params[1]?.name;
        const vars = fn.body.body.filter(s => s.type === 'VariableDeclaration' && s.kind === 'const')
            .flatMap(s => s.declarations);
        const split = vars.find(d => param && d.id.name && propName(d.init?.callee) === 'split' &&
            d.init.callee.object.name === param && d.init.arguments.length === 1 && d.init.arguments[0].value === '|');
        if (!split) return;
        const part = (n,i) => n?.type === 'MemberExpression' && n.object.name === split.id.name && n.computed && n.property.value === i;
        const item = vars.find(d => d.id.name && d.init?.type === 'NewExpression' && d.init.callee.name === 'ItemStack' &&
            part(d.init.arguments[0],0));
        if (!item) return;
        const input = fn.body.body.map(s => s.expression).find(n => n?.operator === '=' && propName(n.left) === 'nameTag' &&
            n.left.object.name === item.id.name && part(n.right,1))?.right;
        if (!input || !(split.start < item.start && item.start < input.start)) return;
        let unsafe = false;
        if (fn.params.some(p => p.name === 'ItemStack')) return;
        walk(fn.body, n => {
            if (n.type === 'Identifier' && n.name === 'ItemStack' && n !== item.init.callee) unsafe = true;
            if (n.type === 'Identifier' && n.name === param && n !== split.init.callee.object) unsafe = true;
            if (n.type === 'Identifier' && n.name === split.id.name && n !== split.id &&
                n !== item.init.arguments[0].object && n !== input.object) unsafe = true;
            if (propName(n) === 'nameTag' && n !== input.parent.left) unsafe = true;
        });
        if (!unsafe) return input;
    }

    NS.itemNameSites = function (ast, file, infos) {
        const sites = [], providers = new Map();
        for (const imp of ast.body) {
            if (imp.type !== 'ImportDeclaration' || !/^\.\/[\w.-]+\.m?js$/.test(imp.source.value)) continue;
            const spec = imp.specifiers.find(s => s.type === 'ImportDefaultSpecifier');
            if (!spec) continue;
            const other = infos?.get(file.slice(0,file.lastIndexOf('/')+1) + imp.source.value.slice(2));
            const input = itemNameInput(other);
            if (!infos || input) providers.set(spec.local.name, { spec, other, input });
        }
        if (!providers.size) return sites;
        // Reject shadowing and escaped references.
        walk(ast, n => {
            if (n.type !== 'Identifier' || !providers.has(n.name) || n === providers.get(n.name).spec.local) return;
            if (n.parent.type !== 'MemberExpression' || n.parent.object !== n ||
                n.parent.parent?.type !== 'CallExpression' || n.parent.parent.callee !== n.parent) providers.delete(n.name);
        });
        walk(ast, n => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'itemGive' || n.arguments.length !== 2) return;
            const provider = providers.get(n.callee.object.name), branch = n.parent.parent;
            if (!provider || branch?.type !== 'SwitchCase' || !isStr(branch.test) ||
                propName(branch.parent.discriminant) !== 'typeId') return;
            let node = n.arguments[1];
            if (!infos && node.callee?.id?.name === '__lfmcItemTag') node = node.arguments[0];
            const m = isStr(node) && /^([\w.-]+:[\w.-]+\|)([^|\r\n]+)$/.exec(node.value);
            if (!m) return;
            const id = 'itemGive[' + branch.test.value + ']';
            sites.push({ node, id, prefix:m[1], text:m[2] });
            if (infos) (provider.other.itemNameInputs ||= new Set()).add(provider.input);
        });
        return sites.filter(s => sites.filter(t => t.id === s.id).length === 1);
    };

    // #203: these names must stay strings. Locate editable fields again on
    // write-back, including after the optional plain-text bake wrapper.
    NS.manualNameSites = function (ast, generated = false) {
        const tables = new Map(), sites = [], targets = new Map(), guards = new Set();
        const saved = new Set();
        for (const stmt of ast.body) {
            if (stmt.type !== 'VariableDeclaration' || stmt.kind !== 'const') continue;
            for (const d of stmt.declarations) {
                if (!d.id.name || d.init?.type !== 'ObjectExpression' || !d.init.properties.length ||
                    !d.init.properties.every(p => /^[\w.-]+:[\w.-]+$/.test(propKey(p)) && isStr(p.value))) continue;
                tables.set(d.id.name, d);
            }
        }
        const lookup = n => n?.type === 'MemberExpression' && n.computed && tables.has(n.object.name) &&
            propName(n.property) === 'typeId' && n.property.object.type === 'Identifier';
        const isGuard = n => {
            let p = n;
            while (p.parent?.type === 'LogicalExpression' && p.parent.operator === '&&') p = p.parent;
            return p.parent?.type === 'IfStatement' && p.parent.test === p;
        };
        let index = 0;
        walk(ast, n => {
            const label = generated && n.type === 'VariableDeclarator' && /^__i18n_+(equipment|collection|gang)Labels$/.exec(n.id.name);
            if (label) {
                for (const row of n.init?.elements || []) {
                    const [field, , node] = row?.elements || [];
                    if (isStr(field) && isStr(node)) sites.push({node, protect:row, id:label[1] + '.' + field.value, text:node.value});
                }
            }
            if (lookup(n) && isGuard(n)) guards.add(n);
            if (propName(n) === 'nameTag' && n.object.name && n.parent?.type === 'CallExpression' &&
                /^(setDynamicProperty|setProperty)$/.test(propName(n.parent.callee))) saved.add(n.object.name);
            if (n.type !== 'AssignmentExpression' || n.operator !== '=' || propName(n.left) !== 'nameTag') return;
            const ordinal = ++index;
            let value = n.right;
            const id = (n.left.object.name || 'template') + '.' + ordinal;
            if (generated && value.callee?.id?.name === '__lfmcNameTag' && isStr(value.arguments[0])) {
                sites.push({ node:value.arguments[0], id, text:value.arguments[0].value });
                return;
            }
            if (generated && value.callee?.id?.name === '__lfmcEntityTag' && tables.has(value.arguments[0]?.name)) {
                targets.set(value.arguments[0], value);
                return;
            }
            if (value.type === 'CallExpression' && propName(value.callee) === 'B' &&
                /^__i18n_*$/.test(value.callee.object.name) && value.arguments.length === 1) value = value.arguments[0];
            if (lookup(value) && n.left.object.name === value.property.object.name) targets.set(value.object, value);
            if (value.type !== 'TemplateLiteral' || value.expressions.length !== 1) return;
            const x = value.expressions[0], owner = x.type === 'ChainExpression' ? x.expression : x;
            if (propName(owner) !== 'name' || !/^(player|owner)$/i.test(owner.object.name)) return;
            const parts = value.quasis.map(q => q.value.cooked);
            if (parts.every(s => typeof s === 'string' && !/%\d+\$s/.test(s))) {
                sites.push({ node:value, id, text:parts.join('%1$s') });
            }
        });
        for (const site of sites) if (saved.has(site.node.parent?.left?.object?.name)) site.identity = true;
        if (!targets.size) return sites;
        // Reject escaped, exported, shadowed or mutated dictionaries.
        walk(ast, n => {
            if (n.type !== 'Identifier' || !tables.has(n.name) || tables.get(n.name).id === n) return;
            if (!guards.has(n.parent) && !targets.has(n)) tables.delete(n.name);
        });
        for (const name of new Set([...targets.keys()].map(n => n.name))) {
            const properties = tables.get(name)?.init.properties || [];
            if (new Set(properties.map(propKey)).size !== properties.length) continue;
            const reads = [...targets].filter(([ref]) => ref.name === name).map(([,read]) => read);
            const identity = reads.some(read => saved.has(read.parent?.left?.object?.name));
            for (const p of properties) {
                sites.push({ node:p.value, id:name + '[' + propKey(p) + ']', text:p.value.value, reads, type:propKey(p), identity });
            }
        }
        return sites;
    };

    // #225: a summon name is a plain string. Keep all five coordinate and
    // rotation expressions intact and edit only the final template element.
    NS.summonNameSites = function (ast) {
        const sites = new Map();
        walk(ast, call => {
            if (call.type !== 'CallExpression' || propName(call.callee) !== 'runCommand' || call.arguments.length !== 1) return;
            const arg = call.arguments[0];
            if (arg.type !== 'TemplateLiteral' || arg.expressions.length !== 5) return;
            const q = arg.quasis, args = arg.expressions;
            const head = /^\/?summon[ \t]+([\w.-]+:[\w.-]+)[ \t]+$/.exec(q[0].value.cooked);
            if (!head || !q.slice(1,5).every(l => /^[ \t]+$/.test(l.value.cooked)) ||
                !args.every((a,i) => propName(a) === 'xyzxy'[i] && a.object.type === 'Identifier' &&
                    a.object.name === args[i < 3 ? 0 : 3].object.name)) return;
            const tail = q[5], m = /^([ \t]+minecraft:entity_spawned[ \t]+)(?:"([^"\\\r\n]+)"|([^\s"\\]+))([ \t]*)$/.exec(tail.value.cooked);
            if (!m) return;
            const text = m[2] || m[3], id = 'summon[' + head[1] + ']';
            if (!NS.hasLetters(NS.stripFormatting(text)) || !NS.validNameEdit(text,text,id)) return;
            const renderName = (v,quoted = !!m[2]) => templateEscape(m[1] + (quoted || /\s/.test(v) ? '"' + v + '"' : v) + m[4]);
            // A repeated entity ID in this file has no unique CSV identity.
            sites.set(id,sites.has(id) ? null : {node:arg, tail, text, id, renderName, quoted:!!m[2], summon:head[1]});
        });
        return [...sites.values()].filter(Boolean);
    };

    NS.validNameEdit = function (from, to, id = '') {
        if (id.startsWith('summon[') && (typeof to !== 'string' || to !== to.trim() ||
            /["\\\x00-\x1f\u2028\u2029]/.test(to) || !NS.hasLetters(NS.stripFormatting(to)))) return false;
        if (id === 'equipment.format') {
            return typeof to === 'string' && !/[§\r\n]|\\n/.test(to) &&
                (to.match(/%[12]\$s/g) || []).sort().join('') === '%1$s%2$s' && !to.replace(/%[12]\$s/g, '').includes('%');
        }
        if ((id.startsWith('equipment.') || id.startsWith('gang.')) && /§|\\n/.test(to)) return false;
        const codes = s => (s.match(/§.|\n|%\d+\$s/g) || []).join('');
        return typeof to === 'string' && !!to.trim() && !/\r/.test(to) && codes(to) === codes(from) &&
            !(id.startsWith('itemGive[') && to.includes('|'));
    };

    // #431：地图的英文名称还用于查找、选中状态和图标反查。只在显示时转换。
    function seedMapDisplay(rt) {
        function button(label) {
            const distance = / \d+m$/.exec(label);
            if (!distance) return rt.M(label);
            const name = rt.M(label.slice(0, distance.index));
            return typeof name === 'string' ? label : { rawtext: [name, { text: distance[0] }] };
        }
        function field(label) {
            if (typeof label !== 'string' || !label.trim()) return label;
            const height = / \(Y [~\d.-]+\)$/.exec(label);
            const value = rt.B(height ? label.slice(0, height.index) : label);
            if (!value.trim() || /[\r\n]/.test(value)) return label;
            return height ? value + height[0] : value;
        }
        function result(text, done, busy) {
            // 地名可能含空格。先用计数和距离划分字段，避免把地名末尾当成另一个群系。
            const m = /^(.+) (\d+)\/(\d+)(\+?), (\d+) blocks$/.exec(text);
            if (!m) return field(text);
            const fmt = m[4] ? busy : done;
            if (!fmt) return text;
            const args = [m[1], m[2], m[3], m[5]];
            return fmt.replace(/%%|%([1-4])\$[sd]/g, (_, i) => i ? args[i - 1] : '%');
        }
        return { button, field, result };
    }

    function seedMapLayout(ast, palette) {
        const functions = new Map(ast.body.filter(n => n.type === 'FunctionDeclaration').map(n => [n.id.name, n]));
        if (!['biomeLabel','showFindBiome','gridPick','showModeList','hudRenderRaw'].every(k => functions.has(k)) ||
            !ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './palette.js' &&
                n.specifiers.some(s => s.imported?.name === 'BIOME_NAMES' && s.local.name === 'BIOME_NAMES'))) return false;
        const table = palette.body.flatMap(n => n.declaration?.declarations || [])
            .find(d => d.id.name === 'BIOME_NAMES')?.init;
        if (table?.type !== 'ObjectExpression') return false;
        return { functions, table };
    }

    // 两份原包的入口都是英文。通用语言猜测没有足够的词判断短名称。
    function inputLanguages(phrases) {
        const [source, ...aliases] = phrases;
        if (/^[\x20-\x7e]+$/.test(source) && /[a-z]/i.test(source))
            return [...new Set(['en_US', ...langsOf(aliases)])];
        return langsOf(phrases);
    }

    function seedBiomeName(id) {
        return /^[a-z][a-z0-9_]*$/.test(id) ? id.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ') : '';
    }

    // #432：仅从地图实际筛选的候选集列出输入。保留作者的维度、顺序和英文判断。
    function seedSearchInputs(ast, layout, opts, file, rows, exact, overrides, renderOrig, rt) {
        const { functions, table } = layout;
        const value = (tree, key) => tree?.body.flatMap(n => (n.declaration || n).declarations || [])
            .find(d => d.id.name === key)?.init;
        const imported = (name, path, tree) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name)) && value(tree, name);
        const numbers = list => (list || []).filter(n => n?.type === 'Literal' && Number.isInteger(n.value)).map(n => n.value);
        const scripts = opts.seedSources;
        const types = imported('TYPES', './gen/structures.js', scripts.structures);
        const nether = imported('NETHER_IDS', './gen/nether_end.js', scripts.dimensions);
        const end = imported('END_IDS', './gen/nether_end.js', scripts.dimensions);
        const structures = new Set((types?.properties || []).map(propKey).filter(Boolean));
        const ids = new Set([...numbers(value(ast, 'SURFACE_BIOMES')?.elements), ...numbers(value(ast, 'CAVE_BIOMES')?.elements),
            ...numbers(nether?.elements), ...numbers(end?.properties?.map(p => p.value))]);
        const find = functions.get('findTypes');
        if (find) walk(find.body, n => {
            if (n.type === 'CallExpression' && propName(n.callee) === 'push' && n.callee.object.name === 'out' &&
                n.arguments.length === 1 && isStr(n.arguments[0])) structures.add(n.arguments[0].value);
        });
        const names = new Map();
        for (const [s,k] of exact) if (!names.has(s)) names.set(s,k);
        let code = '';
        // 该版本定义了输入框却没有调用者。沿用列表和回调，仅在有译名时追加末项。
        const prompt = functions.get('searchThen'), menu = functions.get('showModeFind');
        let used = false;
        if (prompt && menu) walk(ast, n => { if (n.type === 'CallExpression' && n.callee.name === 'searchThen') used = true; });
        function entry(fn, map, key) {
            if (!prompt || !menu || used || prompt.params.length !== 4 ||
                fn.params.map(p => p.name).join(',') !== 'player,m,q,page') return;
            let opened = false;
            walk(menu.body, n => {
                if (n.type === 'CallExpression' && n.callee.name === fn.id.name && n.arguments.length === 2) opened = true;
            });
            if (!opened) return;
            const call = fn.body.body.find(n => n.expression?.callee?.name === 'gridPick')?.expression;
            if (!call) return;
            const [, , title, list, , choose] = call.arguments;
            if (list?.name !== 'entries' || !isStr(title?.alternate) || choose?.type !== 'ArrowFunctionExpression' ||
                choose.body.type !== 'BlockStatement' || choose.params[1]?.type !== 'Identifier') return;
            const option = map + '_option';
            code += 'const ' + option + ' = { label: "Type a name", icon: "textures/ui/vsm/tool_find" };\n';
            overrides.set(list, () => '(!q && entries.some(row => ' + map + '.has(String(row.' + key +
                '))) ? entries.concat(' + option + ') : entries)');
            overrides.set(choose.body, () => '{ if (' + choose.params[1].name + ' === ' + option + ') { m.menu = true; ' +
                'return searchThen(player, m, ' + JSON.stringify(title.alternate.value) + ', text => ' + fn.id.name +
                '(player, m, text, 0)); }' + renderOrig(choose.body).slice(1));
        }
        function search(fn, biome, entries, stage) {
            if (!fn || !entries?.properties) return;
            let site, key;
            walk(fn.body, n => {
                if (n.type !== 'CallExpression' || propName(n.callee) !== 'includes' ||
                    n.arguments.length !== 1 || n.arguments[0].name !== 'q') return;
                const lower = n.callee.object;
                if (propName(lower.callee) !== 'toLowerCase' || lower.arguments.length) return;
                const source = lower.callee.object;
                const id = biome ? source.callee?.name === 'biomeLabel' && source.arguments[0]
                    : source.computed && source.object?.name === 'LABELS' && source.property;
                if (id?.type !== 'Identifier') return;
                const or = n.parent;
                if (or.operator !== '||' || or.left.operator !== '!' || or.left.argument.name !== 'q' || or.right !== n) return;
                const filter = or.parent.operator === '&&' ? or.parent.parent : or.parent;
                if (filter.type !== 'ArrowFunctionExpression' || filter.params[0]?.name !== id.name ||
                    propName(filter.parent.callee) !== 'filter') return;
                const pool = filter.parent.callee.object;
                if (biome ? pool.name !== 'pool' : !find || pool.callee?.name !== 'findTypes') return;
                site = n;
                key = id.name;
            });
            if (!site) return;
            const aliases = [];
            for (const p of entries.properties) {
                const id = propKey(p);
                if (!id || !isStr(p.value) || !(biome ? /^\d+$/.test(id) && ids.has(+id) : structures.has(id))) continue;
                const name = biome ? seedBiomeName(p.value.value) : p.value.value;
                if (!name) continue;
                const phrases = [name];
                const text = opts.injectRuntime !== false && opts.bakeOf && names.has(name) && opts.bakeOf(names.get(name));
                if (typeof text === 'string' && text.trim() && !/[\r\n§]|%(?:\d+\$)?[sd]/.test(text) &&
                    text.trim().toLowerCase() !== name.toLowerCase()) {
                    phrases.push(text.trim());
                    aliases.push([id, text.trim().toLowerCase()]);
                }
                rows.push({ file, kind: '搜索', stage, target: id, answer: '', phrases, keywords: [], langs: inputLanguages(phrases), regex: '' });
            }
            if (!aliases.length) return;
            const map = rt + '_' + stage;
            entry(fn, map, biome ? 'b' : 't');
            code += 'const ' + map + ' = new Map(' + JSON.stringify(aliases) + ');\n';
            overrides.set(site, () => '(' + renderOrig(site) + ' || (' + map + '.get(String(' + key + ')) || "").includes(q))');
        }
        search(functions.get('showFindStructure'), false, value(ast, 'LABELS'), 'structure_search');
        search(functions.get('showFindBiome'), true, table, 'biome_search');
        return code;
    }

    function seedMapLabels(ast, { functions, table }, ctx, exact, patterns, meta, keyBase, overrides, renderOrig, rt, bake) {
        // 用调色表中的标识生成稳定的键。既有名称（例如村庄类型）沿用原来的译文。
        const seen = new Set(exact.map(([s]) => s));
        for (const p of table.properties) {
            if (!/^\d+$/.test(propKey(p)) || !isStr(p.value)) continue;
            const id = p.value.value, label = seedBiomeName(id);
            if (!label || seen.has(label)) continue;
            exact.push([label, ctx.alloc(keyBase('biome.' + id), label, meta('biome'))]);
            seen.add(label);
        }
        const display = rt + '_seedMap';
        walk(functions.get('gridPick').body, n => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'button') return;
            const label = n.arguments[0];
            if (label?.operator === '+' && propName(label.right) === 'label' && overrides.has(label))
                overrides.set(label, () => display + '.button(' + renderOrig(label) + ')');
        });
        walk(functions.get('showModeList').body, n => {
            if (!n.computed || n.object?.name !== 'LABELS' || propName(n.property) !== 'type') return;
            const item = n.property.object;
            if (item.type !== 'Identifier') return;
            const v = item.name;
            overrides.set(n, () => '(' + v + '.type === "visited" && BIOME_NAMES[' + v + '.b] !== undefined ? biomeLabel(' +
                v + '.b) : ' + renderOrig(n) + ')');
        });
        // 保护已拼好的地图协议，尤其是动作栏尾部的切换标记。
        const frames = new Map();
        walk(ast, n => {
            if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init?.callee?.name === 'hudRender')
                frames.set(n.parent.parent, n.id.name);
            if (n.type !== 'CallExpression' || !['setTitle','setActionBar'].includes(propName(n.callee))) return;
            const [title, opts] = n.arguments;
            const sub = opts?.properties?.find(p => propKey(p) === 'subtitle')?.value;
            for (let scope = n.parent; scope && !/Function/.test(scope.type); scope = scope.parent) {
                if (!frames.has(scope)) continue;
                const id = frames.get(scope);
                if (title?.object?.name === id && propName(title) === (propName(n.callee) === 'setTitle' ? 'title' : 'bar')) {
                    overrides.delete(title);
                    if (sub?.object?.name === id && propName(sub) === 'sub') overrides.delete(sub);
                }
                break;
            }
        });
        const progress = sep => {
            const parts = ['', ' ', '/', sep, ' blocks'];
            const entry = patterns.find(([,lits,order]) => !order && lits.length === parts.length &&
                lits.every((s,i) => s === parts[i]));
            const fmt = entry && bake(entry[0]);
            if (typeof fmt !== 'string' || /[\r\n]/.test(fmt)) return null;
            const slots = [...fmt.matchAll(/%%|%(?:(\d+)\$)?[sd]/g)].filter(m => m[0] !== '%%');
            return slots.map(m => m[1]).sort().join(',') === '1,2,3,4' ? fmt : null;
        };
        // 必须在作者截断、补空格和计算气泡宽度之前写入纯文本。完整的标题是界面协议。
        if (bake) walk(functions.get('hudRenderRaw').body, n => {
            if (n.operator === '||' && propName(n.left) === 'label' && n.right?.object?.name === 'LABELS' &&
                propName(n.right.property) === 'type' && n.right.property.object.name === n.left.object.name) {
                overrides.set(n, () => display + '.field(' + renderOrig(n) + ')');
            }
            if (n.type !== 'CallExpression') return;
            const arg = n.arguments[0], fn = n.callee.name;
            if (!arg) return;
            const dim = propName(arg) === 'name' && arg.object.object?.name === 'DIMS';
            if ((fn === 'hf' && (dim || arg.name === 'sBio')) ||
                (fn === 'fld' && arg.name === 'sBio') || fn === 'centerPad') {
                overrides.set(arg, () => display + '.field(' + renderOrig(arg) + ')');
            } else if (fn === 'fld' && arg.name === 'sFind') {
                const args = [progress(', '), progress('+, ')].map(v => JSON.stringify(v));
                overrides.set(arg, () => display + '.result(' + renderOrig(arg) + ', ' + args.join(', ') + ')');
            } else if (fn === 'tipLabel' && n.parent.left?.name === 'tipName') {
                overrides.set(n, () => display + '.field(' + renderOrig(n) + ')');
            }
        });
    }

    // #430：这两个自定义命令字段在 server 2.1 和 2.5 中只接受字符串。
    // 注册发生在启动阶段，没有可供查询语言的玩家。只消费明确启用的固定译文。
    function bakeCommandStrings(ast, exact, patterns, bakeOf, overrides, render) {
        const field = (obj, key) => obj?.properties?.find(p => propKey(p) === key && p.kind === 'init')?.value;
        const callbacks = new Set();
        const bake = n => {
            if (!n || overrides.has(n)) return;
            if (n.type === 'ConditionalExpression') { bake(n.consequent); bake(n.alternate); return; }
            const template = n.type === 'TemplateLiteral';
            if (!isStr(n) && !template) return;
            const parts = template ? n.quasis.map(q => q.value.cooked) : [n.value];
            const keys = new Set(parts.length === 1
                ? exact.filter(([s]) => s === parts[0]).map(([,k]) => k)
                : patterns.filter(([,lits,order]) => !order && lits.length === parts.length &&
                    lits.every((s,i) => s === parts[i])).map(([k]) => k));
            if (keys.size !== 1) return;
            const text = bakeOf([...keys][0]);
            if (typeof text !== 'string' || !text.trim() || text === parts[0] && parts.length === 1) return;

            // 只接受原有的参数且各出现一次。先按原顺序求值和转字符串，再按译文顺序拼接。
            const used = new Set(), output = [];
            for (const s of text.split(/(%%|%\d+\$[sd]|%[sd])/)) {
                const slot = /^%(?:(\d+)\$)?[sd]$/.exec(s);
                if (!slot) { output.push(JSON.stringify(s === '%%' && template ? '%' : s)); continue; }
                const i = Number(slot[1]) - 1;
                if (!Number.isInteger(i) || i < 0 || i >= parts.length - 1 || used.has(i)) return;
                used.add(i);
                output.push('v[' + i + ']');
            }
            if (used.size !== parts.length - 1) return;
            if (!used.size) overrides.set(n, () => JSON.stringify(text));
            else overrides.set(n, () => {
                const args = n.expressions.map(e => '`${' + render(e) + '}`');
                return '((...v) => ' + output.join(' + ') + ')(' + args.join(', ') + ')';
            });
        };
        walk(ast, n => {
            if (n.type === 'CallExpression' && propName(n.callee) === 'registerCommand') {
                const registry = n.callee.object;
                if (registry.name !== 'customCommandRegistry' && propName(registry) !== 'customCommandRegistry') return;
                const [command, fn] = n.arguments;
                const name = field(command, 'name');
                if (!isStr(name) || !name.value.includes(':') || !field(command, 'permissionLevel')) return;
                bake(field(command, 'description'));
                if (fn?.type === 'ArrowFunctionExpression' || fn?.type === 'FunctionExpression') callbacks.add(fn);
            }
            if (n.type !== 'ObjectExpression' || !callbacks.size) return;
            let fn = n.parent;
            if (fn.type === 'ReturnStatement') {
                while (fn && !/Function/.test(fn.type)) fn = fn.parent;
            }
            if (callbacks.has(fn) && field(n, 'status')) bake(field(n, 'message'));
        });
    }

    // #171: the receiver tutorial reuses TextPrimitive objects. Keep the
    // original text in its event queue and cache, baking only the two displays.
    function bakeReceiverLabels(ast, exact, bakeOf, overrides) {
        const ctor = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers).find(s => s.imported?.name === 'TextPrimitive')?.local.name;
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'abt');
        if (!ctor || !fn || fn.params[1]?.type !== 'Identifier' || fn.params[2]?.type !== 'Identifier') return;
        const key = fn.params[1].name, value = fn.params[2].name;
        let create, update;
        walk(fn.body, n => {
            if (n.type === 'NewExpression' && n.callee.name === ctor && n.arguments[1]?.name === value) create = n.arguments[1];
            if (n.type === 'CallExpression' && propName(n.callee) === 'setText' &&
                propName(n.callee.object) === 'prim' && n.arguments[0]?.name === value) update = n.arguments[0];
        });
        if (!create || !update) return;
        const field = (obj, name) => obj?.properties?.find(p => propKey(p) === name)?.value;
        let display = value;
        for (const {expression: call} of ast.body) {
            if (call?.type !== 'CallExpression' || propName(call.callee) !== 'push' || call.callee.object.name !== 'Wn') continue;
            for (const row of field(call.arguments[0], 'events')?.elements || []) {
                const event = row?.elements?.[1], label = field(event, 'label')?.value;
                if (!/^pair[23]?$/.test(label)) continue;
                const node = field(event, 'text');
                const original = node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : node?.value;
                if (typeof original !== 'string') continue;
                const entry = exact.find(([s]) => s === original);
                const translated = entry && bakeOf(entry[1]);
                if (translated === original || !NS.validNameEdit(original, translated) || !NS.hasLetters(NS.stripFormatting(translated))) continue;
                // The dispatcher prepends §f. A missing row must not fall back to
                // a shorter caption or translate unrelated names by value.
                display = `${key} === ${JSON.stringify('lb:' + label)} && ${value} === ${JSON.stringify('§f' + original)} ? ${JSON.stringify('§f' + translated)} : ${display}`;
            }
        }
        if (display === value) return;
        for (const arg of [create, update]) overrides.set(arg, () => '(' + display + ')');
    }

    // #305: a sibling module can own both the RawMessage writer and
    // the reader for the same first-line identifier. Only restore lore
    // for code that consumes this metadata, never for arbitrary displays.
    NS.linkedLoreReads = function (file, infos) {
        const ast = infos.get(file)?.ast;
        if (!ast) return;
        const first = n => n?.type === 'MemberExpression' && n.computed && n.property.value === 0;
        const calls = (n, name) => n?.type === 'CallExpression' && propName(n.callee) === name;
        const prefixes = new Set();
        for (const imp of ast.body) {
            if (imp.type !== 'ImportDeclaration' || !/^\.\/[\w.-]+\.m?js$/.test(imp.source.value)) continue;
            const names = new Set(imp.specifiers.map(s=>s.imported?.name).filter(Boolean));
            if (names.size < 2) continue;
            const other = infos.get(file.slice(0,file.lastIndexOf('/')+1) + imp.source.value.slice(2))?.ast;
            const written = new Set(), read = new Set();
            for (const stmt of other?.body || []) {
                const fn = stmt.declaration;
                if (stmt.type !== 'ExportNamedDeclaration' || fn?.type !== 'FunctionDeclaration' || !names.has(fn.id.name)) continue;
                const arrays = new Set();
                const matches = [];
                walk(fn.body, n => {
                    if (n.type === 'VariableDeclarator' && n.id.name &&
                        calls(n.init?.type === 'ChainExpression' ? n.init.expression : n.init,'getLore')) arrays.add(n.id.name);
                    if (calls(n,'replace') && first(n.callee.object) && isStr(n.arguments[0]) && n.arguments[1]?.value === '') {
                        matches.push([n.callee.object.object.name,n.arguments[0].value]);
                    }
                    if (!calls(n,'setLore')) return;
                    const row = n.arguments[0]?.elements?.[0];
                    if (row?.type === 'TemplateLiteral' && row.expressions.length === 1 && !row.quasis[1].value.cooked) {
                        written.add(row.quasis[0].value.cooked);
                    }
                });
                for (const [name,s] of matches) if (arrays.has(name)) read.add(s);
            }
            for (const s of written) if (s && read.has(s)) prefixes.add(s);
        }
        if (!prefixes.size) return;
        const reads = new Set(), locals = [];
        walk(ast, n => {
            if (!calls(n,'getLore') || n.arguments.length) return;
            const row = n.parent;
            if (row.type === 'AssignmentExpression' && row.operator === '=' && row.right === n) locals.push(row);
            if (!first(row) || row.object !== n) return;
            const call = row.parent.parent;
            if (!isStr(call?.arguments?.[0])) return;
            const prefix = call.arguments[0].value;
            if (!(calls(call,'replace') && prefixes.has(prefix) && call.arguments[1]?.value === '') &&
                !(calls(call,'includes') && [...prefixes].some(s => s.trimEnd() === prefix))) return;
            reads.add(n);
            const guard = call.parent.type === 'BinaryExpression' ? call.parent.parent : call.parent;
            if (guard.type !== 'LogicalExpression') return;
            const test = guard.left, prior = test.left?.object;
            if (test.type === 'BinaryExpression' && first(test.left) && test.right.name === 'undefined' &&
                calls(prior,'getLore') && n.callee.object.name && prior.callee.object.name === n.callee.object.name) reads.add(prior);
        });
        if (!reads.size) return;
        // The same module can also test a stored identifier via a temporary
        // array. Require the local try/catch read and a first-line ID check.
        for (const a of locals) {
            const attempt = a.parent.parent?.parent, block = attempt?.parent;
            if (!a.left.name || attempt?.type !== 'TryStatement' || block?.type !== 'BlockStatement') continue;
            const i = block.body.indexOf(attempt), local = block.body[i-1]?.declarations?.[0];
            const id = block.body[i+1]?.declarations?.[0], test = block.body[i+2]?.test;
            if (local?.id.name !== a.left.name || local.init || !calls(id?.init,'getDynamicProperty') || !/Id$/i.test(id.id.name)) continue;
            const check = test?.right;
            if (test?.operator === '&&' && first(test.left?.left) && test.left.left.object.name === a.left.name &&
                test.left.right?.name === 'undefined' && calls(check,'includes') && first(check.callee.object) &&
                check.callee.object.object.name === a.left.name && check.arguments[0]?.name === id.id.name) reads.add(a.right);
        }
        return reads;
    };

    function bakedLoreHelper(rt) {
        return `const ${rt}_lore = lines => !Array.isArray(lines) ? lines : lines.map(line => {
  if (typeof line !== "string") return line;
  // Fuzzy matching may recognize a label while dropping its icon and colors.
  const prefix = /^(?:§.|[\\s\\p{S}])*/u.exec(line)[0];
  const text = line.slice(prefix.length);
  if (!text) return line;
  const whole = ${rt}.B(line);
  const value = whole.startsWith(prefix) ? whole : prefix + ${rt}.B(text);
  return value.length <= 50 && value.slice(prefix.length).trim() && !/[\\r\\n]/.test(value) ? value : line;
});\n`;
    }

    // A nullish global hook can forward its original arguments to a direct
    // ScreenDisplay fallback. Translate forwarded options only inside it.
    function forwardedTitleOptions(call) {
        const arrow = call.parent, choice = arrow?.parent, invoke = choice?.parent;
        const screen = call.callee.object;
        if (arrow?.type !== 'ArrowFunctionExpression' || arrow.body !== call || arrow.async ||
            arrow.params.length !== 3 || !arrow.params.every(p => p.type === 'Identifier') ||
            choice?.type !== 'LogicalExpression' || choice.operator !== '??' || choice.right !== arrow ||
            choice.left.type !== 'MemberExpression' || choice.left.object.name !== 'globalThis' ||
            invoke?.type !== 'CallExpression' || invoke.callee !== choice ||
            invoke.arguments.length !== 3 || invoke.arguments.some(a => a.type === 'SpreadElement') ||
            screen?.type !== 'MemberExpression' || propName(screen) !== 'onScreenDisplay' ||
            screen.object.type !== 'Identifier' || screen.object.name !== arrow.params[0].name ||
            call.arguments.length !== 2 ||
            !call.arguments.every((a, i) => a.type === 'Identifier' && a.name === arrow.params[i + 1].name)) return null;

        const options = invoke.arguments[2];
        if (options.type !== 'ObjectExpression' || !options.properties.every(p =>
            p.type === 'Property' && !p.computed && !p.method && p.kind === 'init' &&
            (p.key.name || p.key.value) !== '__proto__')) return null;
        return options.properties.some(p => (p.key.name || p.key.value) === 'subtitle') ? call.arguments[1] : null;
    }

    function btaInstalledTitleOptions(call, file) {
        if (!/(?:^|\/)scripts\/bta\/hud\.js$/.test(file)) return null;
        const [title, options] = call.arguments;
        if (call.arguments.length !== 2 || title.type !== 'Identifier' || options.type !== 'Identifier') return null;
        const screen = call.callee.object;
        if (propName(screen) !== 'onScreenDisplay' || screen.object.type !== 'Identifier') return null;
        let fn = call.parent;
        while (fn?.type === 'ExpressionStatement' || fn?.type === 'BlockStatement' || fn?.type === 'TryStatement') fn = fn.parent;
        const assign = fn?.parent;
        if (fn?.type !== 'ArrowFunctionExpression' || fn.params.length !== 3 ||
            ![screen.object, title, options].every((arg, i) => fn.params[i].type === 'Identifier' && fn.params[i].name === arg.name) ||
            assign?.type !== 'AssignmentExpression' || assign.operator !== '=' || assign.right !== fn ||
            propName(assign.left) !== '__btaTitle' || assign.left.object.name !== 'globalThis') return null;
        return options;
    }

    /**
     * 把模板字符串 / 字符串拼接拆成 [{lit} | {expr}] 片段。
     * 拼接链左侧连续的非字符串操作数（可能是数值加法）作为一个整体表达式。
     */
    function flattenConcat(node) {
        if (node.type === 'TemplateLiteral') {
            const parts = [];
            node.quasis.forEach((q, i) => {
                if (q.value.cooked) parts.push({ lit: q.value.cooked });
                if (i < node.expressions.length) parts.push({ expr: node.expressions[i] });
            });
            return parts;
        }
        if (node.type === 'BinaryExpression' && node.operator === '+') {
            // 收集左脊上的操作数
            const operands = [];
            const prefixes = [];
            let cur = node;
            while (cur.type === 'BinaryExpression' && cur.operator === '+' && !cur.extra_paren) {
                operands.unshift(cur.right);
                prefixes.unshift(cur.left);
                cur = cur.left;
            }
            operands.unshift(cur);
            const firstStr = operands.findIndex(o => isStr(o) || o.type === 'TemplateLiteral');
            if (firstStr < 0) return null;
            const parts = [];
            if (firstStr > 0) {
                // 用 '+' 节点保存完整前缀。单个操作数的 AST 区间可能省略自身括号。
                const prefix = prefixes[firstStr - 1];
                parts.push(firstStr === 1 ? { prefixNode: prefix } : { prefixExpression: prefix });
            }
            for (let i = firstStr; i < operands.length; i++) {
                const o = operands[i];
                if (isStr(o)) parts.push({ lit: o.value });
                else if (o.type === 'TemplateLiteral') parts.push(...flattenConcat(o));
                else parts.push({ expr: o });
            }
            return parts;
        }
        return null;
    }

    /**
     * `${n}%`：百分号紧挨着插值。写进带参数的 lang 后要变成 %%，自定义表单却会把两个百分号都画出来。
     * 把这一个 % 留在参数里（运行时匹配时它落在占位符里，静态改写时拼到表达式后面），译文里不再出现 %%。
     * 作者已经写成 %% 的（本来就转义过）不动。
     */
    function absorbLiteralPercent(parts) {
        const out = [];
        for (const p of parts) {
            const prev = out[out.length - 1];
            if (prev && !('lit' in prev) && 'lit' in p && /^%(?![%sd]|[0-9]+\$)/.test(p.lit)) {
                prev.pct = true;
                if (p.lit.length > 1) out.push({ lit: p.lit.slice(1) });
                continue;
            }
            out.push(p);
        }
        return out;
    }

    const wordy = (t) => /[A-Za-z]{2,}|[\u3040-\u30ff\u4e00-\u9fff]/.test(NS.stripKeyRefs(NS.stripFormatting(t))) && !looksLikeCommand(t);
    function litText(parts) {
        return parts.filter(p => 'lit' in p).map(p => p.lit).join('');
    }

    /** 把片段按换行切成多行（每行仍是片段数组） */
    function splitLines(parts) {
        const lines = [[]];
        for (const p of parts) {
            if ('lit' in p) {
                const segs = p.lit.split(/\r?\n/);
                segs.forEach((s, i) => {
                    if (i > 0) lines.push([]);
                    if (s) lines[lines.length - 1].push({ lit: s });
                });
            } else lines[lines.length - 1].push(p);
        }
        return lines;
    }

    /** 片段 → lang 值（动态部分为 %1$s …） */
    /**
     * 原版 ID（或旧式写法）→ 游戏自带翻译键；英文必须和给定文字一致（作者改过名的不替换）
     * @param {'item'|'block'|'entity'} kind
     */
    let vanillaByValue = null;
    NS.vanillaKeyFor = function (id, kind, value) {
        const V = NS.VANILLA;
        if (!V || typeof value !== 'string') return null;
        const ns = id.indexOf(':') >= 0 ? id.split(':')[0] : 'minecraft';
        if (ns !== 'minecraft') return null;
        const full = id.indexOf(':') >= 0 ? id : 'minecraft:' + id;
        const want = value.replace(/§./g, '').trim().toLowerCase();
        // 英文或任一种语言的原版名字一致都算（作者用葡萄牙语等写的 "Espada de Diamante"）
        const ok = (k) => {
            if (!k) return false;
            if (V.en[k] && V.en[k].trim().toLowerCase() === want) return true;
            for (const l in V.intl || {}) { const v = V.intl[l][k]; if (v && v.trim().toLowerCase() === want) return true; }
            return false;
        };
        const k1 = kind === 'entity' ? V.ents[full] : (V.ids[full] || V.ents[full]);
        if (ok(k1)) return k1;
        // 旧式 / 自造的写法（appleEnchanted、porkchop_cooked）：按英文名在同类键里找唯一的一个
        if (!vanillaByValue) {
            vanillaByValue = new Map();
            const addV = (k, v) => {
                const t = v.trim().toLowerCase();
                if (!vanillaByValue.has(t)) vanillaByValue.set(t, []);
                if (!vanillaByValue.get(t).includes(k)) vanillaByValue.get(t).push(k);
            };
            for (const [k, v] of Object.entries(V.en)) addV(k, v);
            for (const l in V.intl || {}) for (const [k, v] of Object.entries(V.intl[l])) addV(k, v);
        }
        const pre = kind === 'entity' ? /^entity\./ : kind === 'block' ? /^tile\./ : /^(item|tile)\./;
        const ks = (vanillaByValue.get(want) || []).filter(k => pre.test(k) && /\.name$/.test(k) && !/spawn_egg/.test(k));
        return ks.length === 1 ? ks[0] : null;
    };

    // 脚本字典的 @引用 / $变量 记号（见 collectCrossFileDicts）
    const DICT_REF = /@[A-Za-z0-9_\-$#]*[.:][A-Za-z0-9_.:\-$#]*[A-Za-z0-9_\-#]|\$#?[A-Za-z0-9_]+#?/g;
    /** 把字面量片段里的 @引用 / $变量 拆成占位（{ ref }），运行时由作者解析后的文字按句式匹配 */
    function splitDictRefs(parts) {
        const out = [];
        let any = false;
        // 先把跨表达式拼出来的引用合成一个占位：`@attributes.${id}.name`、`@items.${id}§r`
        const merged = [];
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            const m = 'lit' in p && i + 1 < parts.length && !('lit' in parts[i + 1]) ? /@[A-Za-z0-9_\-$#]*(?:[.:][A-Za-z0-9_\-$#]+)*[.:]$/.exec(p.lit) : null;
            if (!m) { merged.push(p); continue; }
            if (m.index > 0) merged.push({ lit: p.lit.slice(0, m.index) });
            let j = i + 1;
            while (j < parts.length && !('lit' in parts[j])) j++;   // 连续的表达式
            const nx = j < parts.length ? parts[j] : null;
            const cont = nx ? /^(?:[.:][A-Za-z0-9_\-$#]+)*/.exec(nx.lit)[0] : '';
            merged.push({ ref: '@dynamic' });
            any = true;
            if (nx) { const rest = nx.lit.slice(cont.length); if (rest) merged.push({ lit: rest }); j++; }
            i = j - 1;
        }
        parts = merged;
        for (const p of parts) {
            if (!('lit' in p)) { out.push(p); continue; }
            let last = 0;
            for (const m of p.lit.matchAll(DICT_REF)) {
                let a = m.index, b = a + m[0].length;
                if (m[0].startsWith('$#') && a > 0) a--;
                if (m[0].endsWith('#') && p.lit[b] === ' ') b++;
                if (a > last) out.push({ lit: p.lit.slice(last, a) });
                out.push({ ref: m[0] });
                any = true;
                last = b;
            }
            if (last < p.lit.length) out.push({ lit: p.lit.slice(last) });
        }
        return any ? out : null;
    }

    function partsToValue(parts) {
        const hasExpr = parts.some(p => !('lit' in p));
        let n = 0;
        // 带参数时不再把字面 % 写成 %%。自定义表单会把 %% 原样画出来（20%%）。
        // 作者自己写成 %% 的保持不变。紧挨插值的 % 已经留在参数里。
        return parts.map(p => ('lit' in p) ? (hasExpr ? p.lit : NS.pctPlain(p.lit)) : `%${++n}$s`).join('');
    }

    function templateEscape(s) {
        return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    }

    // ---------------------------------------------------------------
    //  脚本自带的多语言表
    //   { en: "Hello", zh: "你好" } / { en_US: {...}, zh_CN: {...} } / [{ s: "...", v: "..." }]
    // ---------------------------------------------------------------

    const LOCALE_ALIASES = {
        en: 'en_US', en_us: 'en_US', enus: 'en_US', english: 'en_US', en_gb: 'en_GB',
        zh: 'zh_CN', zh_cn: 'zh_CN', zhcn: 'zh_CN', cn: 'zh_CN', chs: 'zh_CN', chinese: 'zh_CN', zh_hans: 'zh_CN',
        zh_tw: 'zh_TW', zhtw: 'zh_TW', tw: 'zh_TW', cht: 'zh_TW', zh_hant: 'zh_TW',
        vi: 'vi_VN', vn: 'vi_VN', vi_vn: 'vi_VN', ja: 'ja_JP', jp: 'ja_JP', ja_jp: 'ja_JP',
        ko: 'ko_KR', kr: 'ko_KR', ko_kr: 'ko_KR', ru: 'ru_RU', ru_ru: 'ru_RU',
        es: 'es_ES', es_es: 'es_ES', es_mx: 'es_MX', de: 'de_DE', de_de: 'de_DE', fr: 'fr_FR', fr_fr: 'fr_FR', fr_ca: 'fr_CA',
        pt: 'pt_BR', pt_br: 'pt_BR', pt_pt: 'pt_PT', it_it: 'it_IT', th: 'th_TH', th_th: 'th_TH',
        tr: 'tr_TR', tr_tr: 'tr_TR', pl: 'pl_PL', pl_pl: 'pl_PL', uk: 'uk_UA', uk_ua: 'uk_UA', nl: 'nl_NL', nl_nl: 'nl_NL', id_id: 'id_ID',
    };
    const localeOfKey = (k) => LOCALE_ALIASES[String(k).toLowerCase().replace(/-/g, '_')] ||
        (/^[a-z]{2}_[A-Z]{2}$/.test(String(k)) ? String(k) : null);

    // 常用虚词 + 特征字母，用于区分拉丁字母语言
    const LATIN_LANGS = {
        en_US: { words: 'the is are was were and you your to of with for this that it its in on not what how there have has be can will as by from an or which when than into through more means same also if so do does just', chars: '' },
        es_ES: { words: 'el la los las es son y de que en un una para con por del al cuando está hay muy pero como estoy cuántos', chars: 'ñ¿¡áíóú' },
        fr_FR: { words: 'le la les est sont et de des que en un une pour avec dans du au vous pas je il elle ce suis combien qui ne mon ma où nous', chars: 'çœèêàùâîôë' },
        de_DE: { words: 'der die das ist sind und zu von mit für ein eine nicht den dem ich du wenn auch auf', chars: 'äöüß' },
        pt_BR: { words: 'o a os as é são e de que em um uma para com não do da quando você mas isso seu sua pelo pela nos nas ao muito também está', chars: 'ãõ' },
        it_IT: { words: 'il lo la gli le è sono e di che in un una per con non del della quando anche', chars: 'ìò' },
        id_ID: { words: 'yang dan di ke dari ini itu dengan untuk tidak adalah ada kamu saya akan', chars: '' },
        nl_NL: { words: 'de het een is zijn en van dat met voor niet op je als ook', chars: 'ĳ' },
        tr_TR: { words: 've bir bu için ile değil çok ne da de gibi', chars: 'ğşıİ' },
        pl_PL: { words: 'i w nie na się jest że do z to jak ale', chars: 'ąęłńśźż' },
    };
    for (const v of Object.values(LATIN_LANGS)) v.set = new Set(v.words.split(' '));

    /** 粗略判断文本语言；没把握返回 null */
    function guessLang(text, minScore = 2) {
        const t = String(text).replace(/§./g, '');
        if (/[぀-ヿ]/.test(t)) return 'ja_JP';
        if (/[가-힯]/.test(t)) return 'ko_KR';
        if (/[一-鿿]/.test(t)) return 'zh_CN';
        if (/[Ѐ-ӿ]/.test(t)) return 'ru_RU';
        if (/[฀-๿]/.test(t)) return 'th_TH';
        if (/[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(t)) return 'vi_VN';
        const words = t.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
        if (!words.length) return null;
        const lower = t.toLowerCase();
        const scores = Object.entries(LATIN_LANGS).map(([lang, d]) => {
            let sc = words.filter(w => d.set.has(w)).length;
            for (const c of d.chars) if (lower.includes(c)) sc += 2;
            return [lang, sc];
        }).sort((x, y) => y[1] - x[1]);
        const [best, second] = scores;
        if (best[1] >= minScore && best[1] > second[1]) return best[0];
        return null;
    }

    /** 从文件名里找语言提示：dialogue_es.js / lang-vi.js / spanish.js */
    function langHintFromFile(file) {
        const base = String(file).split('/').pop().replace(/\.[^.]+$/, '');
        const NAMES = { spanish: 'es_ES', espanol: 'es_ES', vietnamese: 'vi_VN', french: 'fr_FR', german: 'de_DE',
            portuguese: 'pt_BR', italian: 'it_IT', russian: 'ru_RU', japanese: 'ja_JP', korean: 'ko_KR', chinese: 'zh_CN', english: 'en_US' };
        const m = /(?:^|[_\-.])([a-z]{2}(?:[_\-][a-z]{2})?)$/i.exec(base);
        if (m) { const l = localeOfKey(m[1]); if (l) return l; }
        for (const tok of base.toLowerCase().split(/[_\-.]+/)) if (Object.prototype.hasOwnProperty.call(NAMES, tok)) return NAMES[tok];
        return null;
    }

    /**
     * 把简单的句式正则还原成句子：/^(.+) is my only one\.$/ → { parts: [{g:1}, {lit:" is my only one."}] }
     * 只接受：普通文字、转义的标点、不嵌套的捕获组；其它语法（可选、分支、字符类…）返回 null
     */
    function regexToSentence(pattern) {
        let p = pattern;
        if (p.startsWith('^')) p = p.slice(1);
        if (p.endsWith('$') && !p.endsWith('\\$')) p = p.slice(0, -1);
        const parts = [];
        let lit = '', group = 0;
        for (let i = 0; i < p.length; i++) {
            const c = p[i];
            if (c === '\\') {
                const nx = p[i + 1];
                if (nx === 'n') lit += '\n';
                else if (/[.?*+()[\]{}|^$\\/\-]/.test(nx)) lit += nx;
                else return null;           // \d \s \b … 出现在组外
                i++;
                continue;
            }
            if (c === '(') {
                if (p[i + 1] === '?') return null;
                let depth = 1, j = i + 1;
                for (; j < p.length && depth; j++) {
                    if (p[j] === '\\') { j++; continue; }
                    if (p[j] === '(') return null;
                    if (p[j] === ')') depth--;
                }
                if (depth) return null;
                if (p[j] === '?' || p[j] === '*' || p[j] === '+') return null;   // 可选组
                if (lit) { parts.push({ lit }); lit = ''; }
                parts.push({ g: ++group });
                i = j - 1;
                continue;
            }
            if (/[.?*+[\]{}|^$]/.test(c)) return null;
            lit += c;
        }
        if (lit) parts.push({ lit });
        if (!parts.some(x => x.lit && /\p{L}{2,}/u.test(x.lit))) return null;
        return { parts, groups: group, text: parts.filter(x => x.lit).map(x => x.lit).join(' ') };
    }

    /** 模板 `${a} de ${b} corazones.` 配合参数 (_, a, b) 或 (m) → m[1] 还原成 { parts: [{g:1}, {lit:" de "}, {g:2}, …] } */
    function templateToSentence(node, params) {
        const paramIdx = new Map();
        params.forEach((pa, i) => { if (pa.type === 'Identifier') paramIdx.set(pa.name, i); });
        const matchVar = params.length === 1 && params[0].type === 'Identifier' ? params[0].name : null;
        const groupOf = (expr) => {
            // 允许 name(d)、translateOutput(c) 这类单参数包装
            let e = expr;
            while (e.type === 'CallExpression' && e.arguments.length === 1) e = e.arguments[0];
            if (e.type === 'Identifier' && paramIdx.has(e.name) && paramIdx.get(e.name) > 0) return paramIdx.get(e.name);
            if (matchVar && e.type === 'MemberExpression' && e.computed && e.object.type === 'Identifier' &&
                e.object.name === matchVar && e.property.type === 'Literal' && Number.isInteger(e.property.value) && e.property.value > 0) return e.property.value;
            return null;
        };
        if (isStr(node)) return { parts: [{ lit: node.value }], text: node.value };
        const parts = [];
        for (let i = 0; i < node.quasis.length; i++) {
            const q = node.quasis[i].value.cooked;
            if (q) parts.push({ lit: q });
            if (i < node.expressions.length) {
                const g = groupOf(node.expressions[i]);
                if (!g) return null;
                parts.push({ g });
            }
        }
        return { parts, text: parts.filter(x => x.lit).map(x => x.lit).join(' ') };
    }

    function propKey(p) {
        if (!p || p.type !== 'Property' || p.computed) return null;
        return p.key.type === 'Identifier' ? p.key.name : (typeof p.key.value === 'string' ? p.key.value : null);
    }

    // #170 EB-1: the placement message takes the captured mode ID, while the
    // preview already passes a nested eb.mode.* message to the author's t().
    NS.ebPlacement = (file, scripts, langs, fillMissing) => {
        const folder = file.slice(0, -'main.js'.length);
        const main = scripts.get(file)?.ast, registry = scripts.get(folder + 'modes/ModeRegistry.js')?.ast;
        const text = scripts.get(folder + 'utils/Text.js')?.ast;
        const en = langs?.get('en_US')?.map, title = en?.get('eb.bar.placed');
        if (!main || !registry || !text || !/%1(?!\d)/.test(title) || !/%2(?!\d)/.test(title)) return;
        const imported = (ast, name) => ast.body.find(n => n.type === 'ImportDeclaration' &&
            n.specifiers.some(s => s.local.name === name && s.imported?.name === name))?.source.value;
        if (imported(main,'t') !== './utils/Text.js' || imported(main,'getModeHandler') !== './modes/ModeRegistry.js' ||
            imported(main,'getState') !== './core/PlayerState.js' || imported(main,'placeBlocks') !== './core/BlockPlacer.js') return;
        const helper = text.body.find(n => n.declaration?.id?.name === 't')?.declaration;
        let nested = false;
        if (helper) walk(helper, n => {
            if (propKey(n) === 'with' && n.value.properties?.some(p => propKey(p) === 'rawtext')) nested = true;
        });
        if (!nested) return;
        const constant = (block, name) => Array.isArray(block?.body) && block.body.map(n => n.declaration || n)
            .filter(n => n.kind === 'const').flatMap(n => n.declarations).find(d => d.id.name === name)?.init;
        const fn = main.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'confirmPlacement');
        const state = constant(fn?.body,'state'), mode = constant(fn?.body,'mode'), lookup = constant(fn?.body,'handler');
        if (fn?.params[0]?.name !== 'player' || state?.callee?.name !== 'getState' || state.arguments[0]?.name !== 'player' ||
            mode?.object?.name !== 'state' || propName(mode) !== 'mode' ||
            lookup?.callee?.name !== 'getModeHandler' || lookup.arguments[0]?.name !== 'mode') return;
        const list = constant(registry,'MODE_LIST')?.elements;
        const ids = [];
        for (const field of constant(registry,'REGISTRY')?.properties || []) {
            const id = propKey(field), name = field.value?.name;
            if (!name || !id || !/^[a-z_]+$/.test(id) ||
                !list?.some(row => row?.properties?.some(p => propKey(p) === 'id' && p.value.value === id))) continue;
            const path = imported(registry, name);
            if (!/^\.\/\w+\.js$/.test(path)) continue;
            const handler = constant(scripts.get(folder + 'modes/' + path.slice(2))?.ast, name);
            if (!handler?.properties?.some(p => propKey(p) === 'getPositions' && p.method)) continue;
            const key = 'eb.mode.' + id;
            if (en.get(key)?.trim() && [...langs.values()].every(({map}) =>
                map.has(key) ? map.get(key).trim() : fillMissing)) ids.push(id);
        }
        if (!ids.length) return;
        const sites = [];
        let shadowed = false;
        walk(fn.body, n => {
            if (n.type === 'VariableDeclarator' && (n.id.name === 'mode' && n.init !== mode || n.id.name === 't') ||
                n.params?.some(p => p.name === 'mode' || p.name === 't')) shadowed = true;
            if (n.type !== 'CallExpression' || n.callee.name !== 't' || n.arguments.length !== 3 ||
                n.arguments[0].value !== 'eb.bar.placed' || n.arguments[1].name !== 'placed' || n.arguments[2].name !== 'mode') return;
            const bar = n.parent, guard = bar.parent?.parent?.parent;
            if (propName(bar.callee) !== 'setActionBar' || propName(bar.callee.object) !== 'onScreenDisplay' ||
                bar.callee.object.object?.name !== 'player' || guard?.type !== 'IfStatement' ||
                guard.test.operator !== '>' || guard.test.left.name !== 'placed' || guard.test.right.value !== 0) return;
            if (constant(guard.parent,'placed')?.callee?.name === 'placeBlocks') sites.push(n.arguments[2]);
        });
        if (sites.length && !shadowed) return {sites, ids};
    };

    // #212: this exported list and display table describe simultaneous
    // options, not alternative translations of one message.
    function languageChoices(ast) {
        const constants = ast.body.filter(n => n.type === 'ExportNamedDeclaration' && n.declaration?.kind === 'const')
            .flatMap(n => n.declaration.declarations);
        const ids = constants.find(d => d.id.name === 'IDIOMAS')?.init;
        const labels = constants.find(d => d.id.name === 'NOME_DO_IDIOMA')?.init;
        if (ids?.type !== 'ArrayExpression' || labels?.type !== 'ObjectExpression' ||
            !ids.elements.every(e => isStr(e) && /^[a-z]{2,3}$/.test(e.value))) return null;
        const remaining = new Set(ids.elements.map(e => e.value));
        if (remaining.size < 2 || remaining.size !== ids.elements.length || labels.properties.length !== remaining.size) return null;
        const names = new Map();
        for (const p of labels.properties) {
            const id = propKey(p);
            if (!remaining.delete(id) || !isStr(p.value) || !p.value.value.trim()) return null;
            names.set(p.value, id);
        }
        return new Set([...names.keys()].map(n => n.value)).size === names.size ? names : null;
    }

    // #213: the author's t() returns a string after replacing {name} slots.
    // Only use these patterns for the exact dictionary read by that helper.
    function namedMessageTable(ast) {
        const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 't')?.declaration;
        if (!fn || fn.params.length !== 3 || !fn.params.every(p => p.type === 'Identifier')) return null;
        const table = ast.body.flatMap(n => n.type === 'VariableDeclaration' && n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === 'TEXTOS')?.init;
        if (table?.type !== 'ObjectExpression') return null;
        let read = false, replace = false;
        walk(fn, n => {
            if (n.type === 'MemberExpression' && n.computed && n.object.name === 'TEXTOS' &&
                n.property.name === fn.params[1].name) read = true;
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'join') return;
            const split = n.callee.object, arg = n.arguments[0];
            if (split?.type !== 'CallExpression' || propName(split.callee) !== 'split' ||
                arg?.type !== 'CallExpression' || arg.callee.name !== 'String') return;
            const slot = split.arguments[0], value = arg.arguments[0];
            if (slot?.type === 'TemplateLiteral' && slot.expressions.length === 1 &&
                slot.quasis[0].value.cooked === '{' && slot.quasis[1].value.cooked === '}' &&
                value?.type === 'MemberExpression' && value.computed && value.object.name === fn.params[2].name &&
                value.property.type === 'Identifier' && value.property.name === slot.expressions[0].name) replace = true;
        });
        return read && replace ? table : null;
    }

    NS.trackerIds = function (file,infos) {
        const dir = file.slice(0, -'i18n.js'.length);
        if (!infos.has(dir + 'trackerUI.js') || !infos.has(dir + 'ambience.js')) return new Set();
        const items = new Set();
        for (const [module, id] of [['config','BODIES'],['catalog','SYSTEMS']]) {
            const data = infos.get(dir + module + '.js')?.ast?.body
                .flatMap(n => n.type === 'ExportNamedDeclaration' ? n.declaration?.declarations || [] : [])
                .find(d => d.id?.name === id)?.init;
            for (const row of data?.elements || []) {
                const key = row?.properties?.find(p => propKey(p) === 'id')?.value;
                if (isStr(key) && /^[a-z][a-z_0-9]*$/.test(key.value)) items.add(key.value);
            }
        }
        return items;
    };

    // #213. Tracker labels include words that are also channel IDs. Resolve
    // them by field at the display boundary, never via a global string alias.
    NS.bindTracker = function (file, fields, infos, pending, ctx) {
        const dir = file.slice(0, -'i18n.js'.length);
        const ast = infos.get(file).ast;
        const exported = (tree, id) => tree?.body.filter(n => n.type === 'ExportNamedDeclaration')
            .map(n => n.declaration).find(n => n?.id?.name === id);
        const table = namedMessageTable(ast);
        const names = ast.body.flatMap(n => n.type === 'VariableDeclaration' && n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === 'NOMES')?.init;
        const nome = exported(ast, 'nome');
        if (!table || names?.type !== 'ObjectExpression' || nome?.params?.length !== 3) return;
        let keyed = false;
        walk(nome, n => {
            if (n.type === 'MemberExpression' && n.computed && n.object.name === 'NOMES' &&
                n.property.name === nome.params[1].name) keyed = true;
        });
        if (!keyed) return;
        const prop = (obj, id) => obj?.properties?.find(p => propKey(p) === id)?.value;
        const items = NS.trackerIds(file,infos);
        const records = [];
        for (const id of items) {
            const node = prop(names,id), key = fields.get(node);
            if (!key || !isStr(prop(node,'en')) || !node.properties.every(p => localeOfKey(propKey(p)) && isStr(p.value))) continue;
            records.push([id,key,node.properties.map(p => p.value.value)]);
        }
        if (!records.length) return;
        const edits = [];
        // Inspect the actual generated sinks. Bind only direct imports in
        // these sibling modules, independently of script traversal order.
        for (const ui of [true,false]) {
            const path = dir + (ui ? 'trackerUI.js' : 'ambience.js');
            const source = pending.get(path), marker = '// ---- end i18n runtime ----';
            const index = source?.indexOf(marker) ?? -1;
            if (index < 0) continue;
            const body = source.slice(index + marker.length);
            const rt = /const (__i18n_*) = /.exec(source.slice(0,index))?.[1];
            if (!rt) continue;
            const tree = collectScriptInfo(body).ast;
            const spec = tree?.body.find(n => n.type === 'ImportDeclaration' && n.source.value === './i18n.js');
            if (!spec || !['nome','t'].every(id => spec.specifiers.some(s =>
                s.local.name === id && s.imported?.name === id))) continue;
            const fn = exported(tree, ui ? 'openTracker' : 'showCompass');
            if (!fn || fn.params[0]?.name !== 'player') continue;
            const local = id => tree.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === id);
            const changes = [], tag = rt + '_tracker';
            const raw = n => body.slice(n.start,n.end);
            const code = n => raw(n).replace(/\s/g,'');
            const edit = (n, emit) => changes.push([n.start,n.end,emit]);
            if (ui) {
                const system = local('openSystem');
                const channel = local('canal')?.body?.body;
                if (!system || !local('stripColor') || !local('say') || channel?.length !== 1 ||
                    channel[0].type !== 'ReturnStatement' || !channel[0].argument ||
                    code(channel[0].argument) !== 't(player,`tracker.canal_${id}`)') continue;
                const ids = ['ligado','desligado','ligado_cor','desligado_cor','canal_sidebar'];
                const rows = ids.map(id => prop(table,'tracker.' + id));
                const notice = fields.get(prop(table,'tracker.agora'));
                if (ctx.numberedScriptKeys.get(notice) !== 'gh:canal' || rows.some(r => !isStr(prop(r,'en')) || r.properties.length < 2 ||
                    !r.properties.every(p => localeOfKey(propKey(p)) && isStr(p.value) && p.value.value.trim()))) continue;
                const status = (node, flag, suffix) => node?.callee?.name === 't' && node.arguments.length === 2 &&
                    node.arguments[0].name === 'player' && code(node.arguments[1].test || node) === flag &&
                    node.arguments[1].consequent?.value === 'tracker.ligado' + suffix &&
                    node.arguments[1].alternate?.value === 'tracker.desligado' + suffix;
                const name = (item, plain) => `${tag}Name(${item}.id,nome(player, ${item}.id, ${item}.name),${plain})`;
                for (const owner of [fn,system]) walk(owner, n => {
                    if (n.type !== 'CallExpression') return;
                    const [a,b] = n.arguments;
                    if (n.callee.name === 'say' && a?.name === 'player' && b && n.arguments.length === 2) {
                        if (b.callee?.name === 't' && b.arguments[0]?.name === 'player' &&
                            b.arguments[1]?.value === 'tracker.agora' && b.arguments.length === 3 &&
                            code(b.arguments[2]) === '{canal:canal(player,next)}') {
                            edit(b, () => `{translate:${JSON.stringify(notice)},with:{rawtext:[${tag}Channel(player, next)]}}`);
                        }
                        if (b.operator !== '+' || !status(b.right,'on','_cor') || b.left.type !== 'TemplateLiteral') return;
                        const t = b.left;
                        if (t.expressions.length !== 1 || t.quasis[0].value.cooked || t.quasis[1].value.cooked !== ': ') return;
                        for (const item of ['body','system']) {
                            if (code(t.expressions[0]) !== `stripColor(nome(player,${item}.id,${item}.name))`) continue;
                            edit(b, () => `{rawtext:[${name(item,true)},{text:": "},${tag}State(on,true,${raw(b.right)})]}`);
                        }
                    }
                    if (!a || code(n.callee) !== rt + '.T') return;
                    if (code(a) === 'canal(player,hudChannel(player))') edit(a, () => `${tag}Channel(player, hudChannel(player))`);
                    if (code(a) === 'nome(player,system.id,system.name)') edit(a, () => name('system',false));
                    if (code(a) === 'stripColor(nome(player,system.id,system.name))') edit(a, () => name('system',true));
                    if (status(a,'system.on','')) edit(a, () => `${tag}State(system.on,false,${raw(a)})`);
                });
                if (!changes.length) continue;
                // Leave unknown names untouched even if their text happens
                // to be registered by an unrelated script.
                walk(local('say'), n => {
                    if (n.type === 'CallExpression' && code(n) === rt + '.M(msg)') {
                        edit(n, () => `typeof msg === "string" ? ${raw(n)} : msg`);
                    }
                });
                const register = (id,row,format = s => s) => {
                    const value = format(prop(row,'en').value);
                    const key = ctx.alloc('script.i18n.tracker.' + id, value, {file,kind:'tracker'});
                    // A previous exact match still needs authored translations
                    // for newly generated locales, even with English history.
                    if (ctx.prevKeys.has(key)) ctx.entries.set(key,{value,file,kind:'tracker'});
                    for (const p of row.properties) ctx.addTranslation(key,localeOfKey(propKey(p)),format(p.value.value));
                    return key;
                };
                const labels = rows.map((row,i) => [fields.get(row) || register(ids[i],row),row.properties.map(p => p.value.value)]);
                // Reused keys follow the usual fill order. Restore authored
                // tracker labels only when their locale is absent from input.
                ctx.trackerKeys ||= new Set();
                for (const [,key] of records) ctx.trackerKeys.add(key);
                for (const p of table.properties) if (propKey(p)?.startsWith('tracker.') && fields.has(p.value)) {
                    ctx.trackerKeys.add(fields.get(p.value));
                }
                const channels = table.properties.flatMap(p => {
                    const id = propKey(p);
                    return id?.startsWith('tracker.canal_') && fields.has(p.value)
                        ? [[id.slice('tracker.canal_'.length), fields.get(p.value)]] : [];
                });
                for (const record of records) {
                    const [id,key] = record;
                    const plain = register('name.' + id,prop(names,id),s => s.replace(/§./g,''));
                    (ctx.trackerNames ||= new Map()).set(plain,key);
                    record.push(plain);
                }
                const adapter = `
const ${tag}Names = new Map(${JSON.stringify(records.map(([id,...row])=>[id,row]))});
function ${tag}Name(id, value, plain) {
  const row = ${tag}Names.get(id);
  return row && row[1].includes(value) ? {translate:row[plain ? 2 : 0]} : {text:plain ? stripColor(value) : String(value)};
}
const ${tag}Labels = ${JSON.stringify(labels)};
function ${tag}State(on, colored, text) {
  const [key, variants] = ${tag}Labels[(colored ? 2 : 0) + (on ? 0 : 1)];
  return variants.includes(text) ? {translate:key} : {text};
}
const ${tag}Channels = new Map(${JSON.stringify(channels)});
function ${tag}Channel(player, id) {
  const text = canal(player, id);
  const key = id === "sidebar" ? ${tag}Labels[4][0] : ${tag}Channels.get(id);
  return key ? {translate:key} : {text};
}
`;
                edits.push({path,source,index,adapter,changes,body});
            } else {
                const write = local('write');
                if (!write || write.params.map(p => p.name).join(',') !== 'player,channel,lines') continue;
                let rows, call, bar;
                walk(fn, n => {
                    if (n.type === 'VariableDeclarator' && n.id.name === 'lines' &&
                        n.init?.callee && code(n.init.callee) === 'entries.map' &&
                        code(n.init).includes('nome(player,e.body.id,e.body.name)')) rows = n;
                    if (n.type === 'CallExpression' && code(n) === 'write(player,channel,lines)') call = n;
                });
                walk(write, n => {
                    if (n.type !== 'CallExpression' || code(n.callee) !== 'player.onScreenDisplay.setActionBar') return;
                    const arg = n.arguments[0], joined = arg?.arguments?.[0];
                    if (joined?.callee && code(arg.callee) === rt + '.M' && code(joined.callee) === 'lines.join' &&
                        joined.arguments.length === 1 && isStr(joined.arguments[0])) bar = arg;
                });
                if (!rows || !call || !bar || rows.start >= call.start) continue;
                // The sidebar still sees the original strings, scores and cache.
                // Keep the sorted entries alongside just the compass write.
                edit(write.params[2], () => 'lines, ' + tag + 'Entries');
                edit(call.arguments[2], () => 'lines, entries');
                const sep = JSON.stringify(bar.arguments[0].arguments[0].value);
                edit(bar, () => `${tag}Bar(lines, ${tag}Entries, ${sep})`);
                const adapter = `
const ${tag}Names = new Map(${JSON.stringify(records.map(([id,key,values]) => [id,[key,values]]))});
function ${tag}Bar(lines, entries, sep) {
  if (!entries && lines.length === 1) return ${rt}.M(lines[0]);
  const rawtext = [];
  lines.forEach((line,i) => {
    if (i) rawtext.push({text:sep});
    if (!entries) { rawtext.push(${rt}.T(line)); return; }
    const row = ${tag}Names.get(entries[i]?.body?.id);
    const m = row && /^(§[a-z0-9][|<>] )(.+)( §f[0-9]+m)$/.exec(line);
    if (m && row[1].includes(m[2])) rawtext.push({text:m[1]}, {translate:row[0]}, {text:m[3]});
    else rawtext.push({text:line});
  });
  return {rawtext};
}
`;
                edits.push({path,source,index,adapter,changes,body});
            }
        }
        for (const {path,source,index,adapter,changes,body} of edits) {
            let text = body;
            for (const [a,b,emit] of changes.sort((x,y)=>y[0]-x[0])) text = text.slice(0,a) + emit() + text.slice(b);
            pending.set(path,source.slice(0,index) + adapter + '// ---- end i18n runtime ----' + text);
        }
    };

    function namedMessagePatterns(table, group, first) {
        if (!table || first.parent?.parent?.parent?.parent !== table) return null;
        const parts = s => s.split(/\{([a-zA-Z_]\w*)\}/g);
        const names = [...new Set(parts(first.value).filter((s,i) => i % 2))];
        if (!names.length) return null;
        const patterns = [];
        for (const nd of group.values()) {
            const all = parts(nd.value), literals = all.filter((s,i) => !(i % 2));
            const order = all.filter((s,i) => i % 2).map(s => names.indexOf(s) + 1);
            if (order.includes(0) || new Set(order).size !== names.length ||
                !/\p{L}{2}/u.test(literals.join(' ')) || literals.some(s => /[{}]/.test(s)) ||
                literals.slice(1,-1).some(s => !s)) return null;
            patterns.push([literals,order]);
        }
        return { style:'gh:' + names.join(','), patterns };
    }

    // Reconstruct the source series from the actual dictionary. Two help
    // messages may have the same slot and colors, e.g. warming vs cooling.
    // Do not let a gap move a surviving translation to the other field.
    NS.namedMessageHistory = function (ast, history, english, trackerIds) {
        const table = languageChoices(ast) && namedMessageTable(ast);
        if (!table) return [];
        const groups = collectTranslationGroups(ast, { mode:'auto' }).groups;
        const rows = [], owners = new Map();
        for (const group of groups) {
            const first = group.get('en_US');
            if (!first || !group.entryId || group.fromDict || !isStr(first) ||
                /\{\d+\}|\$\{|%(?:\d+\$)?s/.test(first.value)) return [];
            const field = namedMessagePatterns(table,group,first);
            const key = 'script.i18n.str' + (rows.length ? '_' + rows.length : '');
            const source = NS.toLangValue(first.value);
            const printed = field ? NS.numberedValue(source,field.style) : source;
            for (const v of [source,printed]) {
                if (owners.has(v) && owners.get(v) !== key) return [];
                owners.set(v,key);
            }
            const dict = first.parent?.parent?.parent?.parent;
            const tracker = dict?.parent?.id?.name === 'NOMES' && trackerIds?.has(propKey(first.parent.parent.parent));
            rows.push({ key, field, tracker, source, printed, text:first.value });
        }
        const fields = [];
        let anchors = 0, signatures = 0;
        for (const [k,v] of history) {
            if (!/^script\.i18n\.str(?:_\d+)?$/.test(k)) continue;
            if (owners.has(v) && owners.get(v) !== k) return [];
        }
        for (const {key,field,tracker,source,printed,text} of rows) {
            const en = english?.get(key), old = history.get(key);
            if (en != null && en !== source && en !== printed) return [];
            if (en != null || old === source || old === printed) anchors++;
            if (!field) {
                if (tracker && en == null && old !== source) fields.push([key,text]);
                continue;
            }
            if (old != null) {
                const normalized = NS.numberedValue(old,field.style);
                const slots = s => [...s.matchAll(/%%|%([1-9]\d*)\$s/g)].map(m => m[1]).filter(Boolean).sort().join(',');
                if (/[{}]/.test(normalized) || slots(normalized) !== slots(printed)) return [];
                signatures++;
            }
            fields.push([key,text]);
        }
        return anchors >= 2 || signatures >= 3 ? fields : [];
    };

    // #325: the translated help paragraph can have fewer lines. Identify
    // its field from the author's menu and the marked menu block,
    // never from a particular suffix or a global relaxation of line counts.
    NS.languageMenuBody = function (ast, history) {
        if (!ast || !languageChoices(ast)) return null;
        const texts = ast.body.flatMap(n => n.type === 'VariableDeclaration' && n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === 'TEXTOS')?.init;
        if (texts?.type !== 'ObjectExpression') return null;
        const english = name => {
            const row = texts.properties.find(p => propKey(p) === name)?.value;
            const node = row?.type === 'ObjectExpression' && row.properties.find(p => propKey(p) === 'en')?.value;
            return isStr(node) ? node.value : '';
        };
        const title = english('idioma.titulo'), source = english('idioma.corpo');
        if (!/^§l[^§\n]+$/.test(title) || english('idioma.trocado') !== '§a' + title.slice(2) + ': §f{idioma}' ||
            !/^§7[^{}§\n]+(?:\n§7[^{}§\n]+)+$/.test(source)) return null;
        let copies = 0;
        walk(ast, n => { if (isStr(n) && n.value === source) copies++; });
        if (copies !== 1) return null;
        const rows = [...history], matches = [];
        const welcome = NS.toLangValue(english('idioma.boas_vindas'));
        const isRow = k => /^script\.i18n\.str(?:_[1-9]\d*)?$/.test(k);
        const greeting = i => welcome && isRow(rows[i]?.[0]) && rows[i][1] === welcome;
        for (let i = 1; i + 1 < rows.length; i++) {
            const [key, value] = rows[i];
            if (!isRow(key) || !isRow(rows[i-1][0]) || !isRow(rows[i+1][0])) continue;
            const heading = /^§l([^§\\\n]+)$/.exec(rows[i-1][1]);
            const confirmation = /^§a([^§\\\n]+?)[:：]\s*§f[^§{}%\\\n]*(?:\{idioma\}|%1\$s)$/.exec(rows[i+1][1]);
            // If either neighbor was removed, require the exact greeting
            // from this dictionary. Contradictory headings are ambiguous.
            if (heading && confirmation) {
                if (heading[1] !== confirmation[1]) continue;
            } else if (!(heading && greeting(i+1)) && !(confirmation && greeting(i+2))) continue;
            const lines = value.split('\\n');
            if (!NS.hasCJK(value) || lines.length >= source.split('\n').length ||
                !lines.every(s => /^§7[^{}%§\r\n]+$/.test(s))) continue;
            matches.push([key, source]);
        }
        return matches.length === 1 ? matches[0] : null;
    };

    /**
     * 找出脚本里的多语言表。
     * @param fieldMode { mode: 'auto'|'off'|'manual', map: Map(字段名 → 语言) }
     * @returns { groups: [Map(语言 → 字符串节点)], notes: [string] }
     */
    function collectTranslationGroups(ast, fieldMode) {
        const groups = [];
        const notes = [];
        const sentenceRules = [];
        const used = new Set();
        const ignoredNodes = new Set();   // 残留的无用字典条目：不提取
        const userMap = (fieldMode && fieldMode.map) || new Map();
        if (fieldMode && fieldMode.mode === 'off') return { groups, notes, sentenceRules, ignoredNodes };

        // 变量名 → 赋给它的对象字面量（const a = {...} / a = {...}），用于解析 { en_US: a } 或 register("en_US", a, b)
        const objBind = new Map();
        walk(ast, (n) => {
            if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && n.init.type === 'ObjectExpression') objBind.set(n.id.name, n.init);
            else if (n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'Identifier' && n.right.type === 'ObjectExpression') objBind.set(n.left.name, n.right);
        });
        const resolveObj = (nd) => nd && (nd.type === 'ObjectExpression' ? nd : nd.type === 'Identifier' ? objBind.get(nd.name) : null);

        // pairs: [[语言, 对象/数组节点]…]；同一路径下不同语言的字符串组成一组
        const emitPairs = (pairs) => {
            const byPath = new Map();
            const collect = (node, lang, path) => {
                if (!node) return;
                if (node.type === 'Identifier' && path === '') node = resolveObj(node);
                if (!node) return;
                if (isStr(node) || (node.type === 'TemplateLiteral' && !node.expressions.length)) {
                    if (!byPath.has(path)) byPath.set(path, new Map());
                    const nd = isStr(node) ? node : Object.assign(node, { value: node.quasis[0].value.cooked });
                    byPath.get(path).set(lang, nd);
                } else if (node.type === 'ObjectExpression') {
                    used.add(node);
                    for (const p of node.properties) { const k = propKey(p); if (k != null) collect(p.value, lang, `${path}.${k}`); }
                } else if (node.type === 'ArrayExpression') {
                    node.elements.forEach((e, i) => collect(e, lang, `${path}[${i}]`));
                }
            };
            for (const [lang, nd] of pairs) collect(nd, lang, '');
            let n = 0;
            // 没有英文版本的条目：只有代码里用到这个字典键时才保留
            // （作者改了键名后，其他语言字典里常残留旧键，如 gluttony_ring ↔ 英文的 gluttony_rings）
            let usedKey = null;
            const isUsed = (path) => {
                if (!usedKey) {
                    const lits = new Set(), pats = [];
                    walk(ast, (x) => {
                        if (isStr(x) && x.parent && x.parent.type !== 'Property') lits.add(x.value);
                        else if (isStr(x) && x.parent && x.parent.type === 'Property' && x.parent.value === x) lits.add(x.value);
                        else if (x.type === 'BinaryExpression' && x.operator === '+' && !(x.parent && x.parent.type === 'BinaryExpression' && x.parent.operator === '+')) {
                            // "guide.mob." + t + ".name" 这类拼接出来的键
                            const parts = [];
                            const flat = (e) => { if (e.type === 'BinaryExpression' && e.operator === '+') { flat(e.left); flat(e.right); } else parts.push(e); };
                            flat(x);
                            if (parts.some(isStr)) {
                                const src = parts.map(e => isStr(e) ? e.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '.+').join('');
                                if (src.replace(/\.\+/g, '').length >= 4) pats.push(new RegExp('^' + src + '$'));
                            }
                        }
                        else if (x.type === 'TemplateLiteral' && x.expressions.length) {
                            const q = x.quasis.map(t => (t.value.cooked || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                            if (q.join('').length >= 4) pats.push(new RegExp('^' + q.join('.+') + '$'));
                        }
                    });
                    usedKey = (k) => lits.has(k) || pats.some(r => r.test(k));
                }
                const k = path.replace(/^\./, '');
                return usedKey(k);
            };
            let orphan = 0;
            for (const [path, m] of byPath) {
                // 身份是属性路径。同一路径的各语言共用它；路径不同就是另一条，即使英文原文相同。
                m.entryId = path.replace(/^\./, '');
                if (!m.has('en_US') && /^\.[^.[\]]+(\.[^.[\]]+)+$/.test(path) && !isUsed(path)) { orphan++; continue; }
                const vals = [...m.values()].map(nd => nd.value);
                if (m.size >= 2 && new Set(vals).size > 1 && vals.some(v => looksLikeText(v, 'loose'))) { m.fromDict = true; groups.push(m); n++; }
                // 只有某种非英语字典里才有的条目（作者没写英文）→ 也归到该语言
                else if (m.size === 1 && !m.has('en_US') && looksLikeText(vals[0], 'loose')) { m.fromDict = true; groups.push(m); n++; }
            }
            if (orphan) {
                notes.push(`${orphan} 条字典条目没有英文版本、代码中也没有用到（多为改名后残留的旧键），已忽略`);
                // 这些字符串不再作为普通文字提取
                const kept = new Set(groups); for (const m of byPath.values()) if (!m.has('en_US') && !kept.has(m)) for (const nd of m.values()) ignoredNodes.add(nd);
            }
            return n;
        };

        const emit = (objNode, langOf) => {
            const byPath = new Map();
            const collect = (node, lang, path) => {
                if (!node) return;
                if (isStr(node)) {
                    if (!byPath.has(path)) byPath.set(path, new Map());
                    byPath.get(path).set(lang, node);
                } else if (node.type === 'ObjectExpression') {
                    used.add(node);
                    for (const p of node.properties) { const k = propKey(p); if (k != null) collect(p.value, lang, `${path}.${k}`); }
                } else if (node.type === 'ArrayExpression') {
                    node.elements.forEach((e, i) => collect(e, lang, `${path}[${i}]`));
                }
            };
            for (const p of objNode.properties) {
                const k = propKey(p);
                const lang = k != null && langOf(k);
                if (lang) collect(p.value, lang, '');
            }
            used.add(objNode);
            let n = 0;
            for (const [path, m] of byPath) {
                // 同一个语言对象里用属性路径；不同对象即使路径相同也要分开。
                m.entryId = objNode.start + ':' + path.replace(/^\./, '');
                const vals = [...m.values()].map(nd => nd.value);
                // 各语言的值完全相同 → 不是译文（如每种语言下都有同一句英文原文）
                if (m.size >= 2 && new Set(vals).size > 1 && vals.some(v => looksLikeText(v, 'loose'))) { groups.push(m); n++; }
            }
            return n;
        };

        // (a) 键名是语言代码 / 用户指定的字段
        const langOfKey = (k) => userMap.get(k) || localeOfKey(k);
        walk(ast, (n) => {
            if (n.type !== 'ObjectExpression' || used.has(n)) return;
            const langProps = n.properties.filter(p => { const k = propKey(p); return k != null && langOfKey(k); });
            if (langProps.length < 2) return;
            // { es: [{ s, v }], vi: [{ s, v }] } —— 每种语言下是“对象数组”，交给下面按数组识别平行字段
            if (!userMap.size && langProps.some(p => p.value.type === 'ArrayExpression' &&
                p.value.elements.some(e => e && e.type === 'ObjectExpression'))) return;
            emit(n, langOfKey);
        });

        // (a2) 按语言分开的字典，用带语言代码的调用登记：
        //      register("en_US", dictA, dictB); register("ja_JP", dictC, dictD)   （打包后的脚本常见）
        //      { en_US: dictA, ja_JP: dictC }（值是变量名）
        {
            const pairs = [];
            walk(ast, (n) => {
                if (n.type === 'CallExpression' && n.arguments.length >= 2 && isStr(n.arguments[0])) {
                    const lang = localeOfKey(n.arguments[0].value);
                    if (!lang) return;
                    for (const a of n.arguments.slice(1)) { const o = resolveObj(a); if (o && !used.has(o)) pairs.push([lang, o]); }
                } else if (n.type === 'ObjectExpression' && !used.has(n)) {
                    const lp = n.properties.filter(p => { const k = propKey(p); return k != null && localeOfKey(k) && p.value && p.value.type === 'Identifier' && resolveObj(p.value); });
                    if (lp.length >= 2) { used.add(n); lp.forEach(p => pairs.push([localeOfKey(propKey(p)), resolveObj(p.value)])); }
                }
            });
            if (new Set(pairs.map(p => p[0])).size >= 2) {
                const n = emitPairs(pairs);
                if (n) notes.push(`识别到按语言登记的翻译字典（${[...new Set(pairs.map(p => p[0]))].join(', ')}），合并 ${n} 组`);
            }
        }

        // (b) 自动识别“语言不同的平行字段”
        //     对象数组 [{ s: "英文", v: "西语" }, ...]
        //     成对数组 [["英文", "西语"], ...]（常见于 new Map([...])）
        //     名称字典 { "end portal": "портал энда", ... }
        const INPUT_NAME = /input|alias|synonym|keyword|pattern|trigger|fold|normali[sz]e|intent/i;
        const ownerName = (node) => {
            let c = node;
            for (let i = 0; i < 4 && c; i++) {
                c = c.parent;
                if (!c) break;
                if (c.type === 'VariableDeclarator' && c.id && c.id.type === 'Identifier') return c.id.name;
                if (c.type === 'AssignmentExpression') return c.left.type === 'Identifier' ? c.left.name : (propName(c.left) || '');
                if (c.type === 'Property') return propKey(c) || '';
            }
            return '';
        };
        const analyze = (rows, kindLabel, label, allowLongNames) => {
            const cols = new Map();   // 字段 → [文本]
            for (const r of rows) for (const [k, nd] of r) {
                if (looksLikeText(nd.value, 'loose')) {
                    if (!cols.has(k)) cols.set(k, []);
                    cols.get(k).push(nd.value);
                }
            }
            const colLang = new Map();
            for (const [k, texts] of cols) {
                // 只有一行时要求句子足够长，避免两个短词碰巧像不同语言
                if (texts.length < 2 && texts[0].split(/\s+/).length < 5) continue;
                // 逐句判断后投票（个别句子里的人名、外来词不会带偏整列）
                const cnt = new Map();
                texts.forEach(t => { const g = guessLang(t); if (g) cnt.set(g, (cnt.get(g) || 0) + 1); });
                const decided = [...cnt.values()].reduce((x, y) => x + y, 0);
                const best = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0];
                let lang = null;
                if (best && decided >= 3 && best[1] / decided >= 0.7 && best[1] / texts.length >= 0.3) lang = best[0];
                else if (decided < 3) {
                    const joint = guessLang(texts.join(' '), 3);
                    if (joint && [...cnt.keys()].every(l => l === joint)) lang = joint;
                }
                colLang.set(k, lang);
            }
            // 只有一个字段判断不出语言：
            //  - 文件名有提示（dialogue_es.js）→ 用提示
            //  - 另一列已确定是非英语，而这一列全是 ASCII 短句（"Ouch!"、"I'm here."）→ 视为英文原文
            const unknown = [...colLang].filter(([, l]) => !l).map(([k]) => k);
            const known = [...colLang.values()].filter(Boolean);
            const hint = fieldMode && fieldMode.fileHint;
            if (unknown.length === 1 && known.length === 1) {
                const texts = cols.get(unknown[0]);
                if (hint && !known.includes(hint)) colLang.set(unknown[0], hint);
                else if (known[0] !== 'en_US' && texts.every(t => /^[\x20-\x7e—–’…]*$/.test(t))) colLang.set(unknown[0], 'en_US');
            }
            for (const [k, l] of [...colLang]) if (!l) colLang.delete(k);
            // 同一种语言出现在多个字段（如 name 和 desc 都是中文）→ 不是平行翻译
            const langCount = new Map();
            for (const l of colLang.values()) langCount.set(l, (langCount.get(l) || 0) + 1);
            for (const [k, l] of [...colLang]) if (langCount.get(l) > 1) colLang.delete(k);
            if (colLang.size < 2) return false;
            const desc = [...colLang].map(([k, l]) => `${label(k)}→${l}`).join(', ');
            if (allowLongNames || [...colLang.keys()].every(k => k.length <= 3)) {
                let total = 0;
                for (const r of rows) {
                    const g = new Map();
                    for (const [k, l] of colLang) if (r.has(k)) g.set(l, r.get(k));
                    const vals = [...g.values()].map(nd => nd.value);
                    if (g.size >= 2 && new Set(vals).size > 1 && vals.some(v => looksLikeText(v, 'loose'))) { groups.push(g); total++; }
                }
                notes.push(`自动识别脚本内置多语言${kindLabel} ${desc}，合并 ${total} 条（如识别有误，可在选项中关闭或手动指定）`);
                return true;
            }
            notes.push(`字段 ${desc} 可能是脚本内置的多语言版本，未自动合并；如确认，请在选项“脚本自带翻译字段”中填写 ${[...colLang].map(([k, l]) => `${k}=${l}`).join(', ')}`);
            return false;
        };

        if (!fieldMode || fieldMode.mode === 'auto') {
            walk(ast, (n) => {
                if (n.type === 'ArrayExpression') {
                    if (INPUT_NAME.test(ownerName(n))) return;   // 玩家输入归一化表（外语 → 英文），不是译文
                    const rows = [];
                    let pairRows = 0;
                    for (const e of n.elements) {
                        if (!e || used.has(e)) continue;
                        if (e.type === 'ObjectExpression') {
                            const r = new Map();
                            for (const p of e.properties) { const k = propKey(p); if (k != null && isStr(p.value)) r.set(k, p.value); }
                            rows.push(r);
                        } else if (e.type === 'ArrayExpression' && e.elements.length >= 2 && e.elements.length <= 4 && e.elements.every(isStr)) {
                            rows.push(new Map(e.elements.map((x, i) => [String(i), x])));
                            pairRows++;
                        }
                    }
                    if (!rows.length) return;
                    if (analyze(rows, pairRows ? '（成对数组）' : '字段', k => pairRows ? `第${+k + 1}项` : k, false)) {
                        n.elements.forEach(e => e && used.add(e));
                    }
                    return;
                }
                // 名称字典 { "end portal": "портал энда" } —— 键是原文、值是译文
                if (n.type === 'ObjectExpression' && !used.has(n) && n.properties.length >= 3) {
                    if (INPUT_NAME.test(ownerName(n))) return;   // 玩家输入归一化，不是译文
                    if (!n.properties.every(p => p.type === 'Property' && !p.computed && isStr(p.value) && propKey(p) != null)) return;
                    const rows = n.properties.map(p => new Map([['0', { value: propKey(p), pseudo: true }], ['1', p.value]]));
                    if (analyze(rows, '（名称字典）', k => (k === '0' ? '键' : '值'), true)) used.add(n);
                }
            });
        }

        // (b2) 逐条 .set("英文", "译文")：CURATED_OUTPUT.set(...); 按对象名分组
        if (!fieldMode || fieldMode.mode === 'auto') {
            const byObj = new Map();
            walk(ast, (n) => {
                if (n.type !== 'CallExpression' || n.arguments.length !== 2 || !n.arguments.every(isStr)) return;
                if (n.callee.type !== 'MemberExpression' || propName(n.callee) !== 'set' || n.callee.object.type !== 'Identifier') return;
                const obj = n.callee.object.name;
                if (INPUT_NAME.test(obj)) return;
                if (!byObj.has(obj)) byObj.set(obj, []);
                byObj.get(obj).push(new Map([['0', n.arguments[0]], ['1', n.arguments[1]]]));
            });
            for (const [obj, rows] of byObj) {
                if (rows.length >= 2) analyze(rows, `（${obj}.set）`, k => (k === '0' ? '参数1' : '参数2'), true);
            }
        }

        // (c) 句式规则 [/^Good morning, (.+)\.$/, (m) => `Chào buổi sáng, ${m[1]}.`]
        //     正则还原成英文句式，模板还原成译文句式，按捕获组对齐参数
        if (!fieldMode || fieldMode.mode !== 'off') {
            walk(ast, (n) => {
                if (n.type !== 'ArrayExpression') return;
                if (INPUT_NAME.test(ownerName(n))) return;
                const rules = [];
                for (const e of n.elements) {
                    if (!e || e.type !== 'ArrayExpression' || e.elements.length !== 2) continue;
                    const [re, fn] = e.elements;
                    if (!re || re.type !== 'Literal' || !re.regex) continue;
                    if (!fn || !/FunctionExpression$/.test(fn.type)) continue;
                    const src = regexToSentence(re.regex.pattern);
                    if (!src) continue;
                    let body = fn.body;
                    if (body.type === 'BlockStatement') {
                        const ret = body.body.length === 1 && body.body[0].type === 'ReturnStatement' ? body.body[0].argument : null;
                        body = ret;
                    }
                    if (!body || (body.type !== 'TemplateLiteral' && !isStr(body))) continue;
                    const tr = templateToSentence(body, fn.params);
                    if (!tr) continue;
                    rules.push({ src, tr, node: body });
                }
                if (rules.length < 2) return;
                const cnt = new Map();
                rules.forEach(r => { const g = guessLang(r.tr.text); if (g && g !== 'en_US') cnt.set(g, (cnt.get(g) || 0) + 1); });
                let lang = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0];
                lang = lang && lang[1] >= Math.max(2, rules.length * 0.4) ? lang[0] : (fieldMode && fieldMode.fileHint) || null;
                if (!lang || lang === 'en_US') return;
                for (const r of rules) sentenceRules.push({ ...r, lang });
                notes.push(`自动识别句式规则（正则 → 模板）${rules.length} 条：英文 → ${lang}`);
            });
        }
        return { groups, notes, sentenceRules, ignoredNodes };

    }

    // ---------------------------------------------------------------
    //  玩家输入匹配表（聊天关键词 / 正则）—— 只导出，不修改
    // ---------------------------------------------------------------

    /** 把 /\b(?:a|b c|d)\b/ 拆成 ["a", "b c", "d"]；拆不开返回 [原样] */
    function regexPhrases(pattern) {
        let p = pattern.replace(/^\^|\$$/g, '').replace(/^(\\b)+|(\\b)+$/g, '');
        const unwrap = /^\((?:\?:)?([\s\S]*)\)$/.exec(p);
        if (unwrap) {
            // 确认首尾括号是一对
            let depth = 0, ok = true;
            for (let i = 0; i < p.length; i++) {
                if (p[i] === '\\') { i++; continue; }
                if (p[i] === '(') depth++;
                else if (p[i] === ')') { depth--; if (depth === 0 && i < p.length - 1) { ok = false; break; } }
            }
            if (ok) p = unwrap[1];
        }
        const alts = [];
        let cur = '', depth = 0;
        for (let i = 0; i < p.length; i++) {
            const c = p[i];
            if (c === '\\') { cur += c + (p[i + 1] || ''); i++; continue; }
            if (c === '(' || c === '[') depth++;
            if (c === ')' || c === ']') depth--;
            if (c === '|' && depth === 0) { alts.push(cur); cur = ''; continue; }
            cur += c;
        }
        alts.push(cur);
        return alts.map(a => a.replace(/\\b/g, '').replace(/\\s[+*]?/g, ' ').replace(/\\(.)/g, '$1').trim()).filter(Boolean);
    }

    function langsOf(texts) {
        const set = new Set();
        for (const t of texts) { const g = guessLang(t, 1); if (g) set.add(g); }
        // 短语太短判断不出时，整体再判断一次
        if (!set.size) { const g = guessLang(texts.join(' ')); if (g) set.add(g); }
        return [...set];
    }

    // #228: expand only bounded literal spellings. Keep the source regex in
    // its own column, including any operators which cannot be shown as words.
    function questionPhrases(pattern) {
        let words = [''];
        const parts = pattern.replace(/\\b/g, '').replace(/\\s[+*]?/g, ' ');
        for (const match of parts.matchAll(/\[([\p{L}]+)\]|\(([\p{L} |]+)\)\?|([\p{L} ]+)|./gu)) {
            if (match[3]) words = words.map(w => w + match[3]);
            else {
                const choices = match[1] ? [...match[1]] : match[2] ? ['', ...match[2].split('|')] : [];
                if (!choices.length || choices.length * words.length > 32) return [];
                words = words.flatMap(w => choices.map(s => w + s));
            }
        }
        return words.map(s => s.trim()).filter(Boolean);
    }

    // Walk the question transformation, not arbitrary replace() calls in
    // the module. Only literal words assigned back to the input are aliases.
    function questionRows(fn, file) {
        const [init, write, ret, extra] = fn.body.body;
        const local = init?.declarations?.[0], start = local?.init, assign = write?.expression;
        if (extra || fn.params.length !== 1 || !fn.params[0].name || !local?.id.name ||
            start?.type !== 'CallExpression' || propName(start.callee) !== 'toLowerCase' ||
            start.callee.object.name !== fn.params[0].name || assign?.operator !== '=' ||
            assign.left.name !== local.id.name || ret?.type !== 'ReturnStatement' ||
            propName(ret.argument?.callee) !== 'trim') return [];
        const rows = [];
        function chain(node, collect) {
            while (node?.type === 'CallExpression' && propName(node.callee) === 'replace') {
                const [pattern, word] = node.arguments;
                if (!pattern?.regex || !isStr(word) || node.arguments.length !== 2) return false;
                const target = word.value.trim();
                if (!collect && target) return false;
                if (collect && /^[\p{L}]+(?: [\p{L}]+)*$/u.test(target)) {
                    const phrases = questionPhrases(pattern.regex.pattern);
                    if (phrases.length) rows.push({ file, kind: '归一化', stage: 'normalize', target, answer: '', phrases,
                        keywords: [], regex: pattern.raw });
                }
                node = node.callee.object;
            }
            return node?.name === local.id.name;
        }
        if (!chain(ret.argument.callee.object, false) || !chain(assign.right, true)) return [];
        // Short spellings with accents can be ambiguous. Use evidence from
        // the same replacement chain for Latin spellings only.
        const language = guessLang(rows.flatMap(r => r.phrases).join(' '));
        for (const r of rows) {
            const latin = r.phrases.every(s => /^[\p{Script=Latin} ]+$/u.test(s));
            r.langs = latin && language === 'vi_VN' ? [language] : langsOf(r.phrases);
        }
        return rows.reverse();
    }

    // Associate tables with their consumers before rows from separate files
    // are merged. The same string can be a normalizer, an expansion and a reply.
    NS.questionInputStages = function (infos) {
        const extra = new Map(), stages = new WeakMap();
        const body = file => infos.get(file)?.ast?.body || [];
        const fn = (file, name) => body(file).map(n => n.declaration || n)
            .find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
        const table = (file, name) => body(file).map(n => n.declaration || n)
            .flatMap(n => n.kind === 'const' ? n.declarations : []).find(n => n.id.name === name)?.init;
        const imported = (file, name) => {
            const imp = body(file).find(n => n.type === 'ImportDeclaration' &&
                n.specifiers.some(s => s.local.name === name && s.imported?.name === name));
            if (/^\.\/[\w/-]+\.js$/.test(imp?.source.value)) return file.slice(0, file.lastIndexOf('/') + 1) + imp.source.value.slice(2);
        };
        const has = (node, test) => {
            let yes = false;
            if (node) walk(node, n => { if (test(n)) yes = true; });
            return yes;
        };
        const call = (n, name) => n?.type === 'CallExpression' && n.callee.name === name;
        const expanded = f => has(f, n => call(n, 'expandMessage') && call(n.arguments[0], 'normalizeQuestion'));
        const loop = (f, name, method) => has(f, n => n.type === 'ForOfStatement' && n.right.name === name &&
            has(n.body, x => x.type === 'CallExpression' && propName(x.callee) === method));
        const mark = (file, name, stage) => {
            for (const el of table(file, name)?.elements || []) if (el) stages.set(el, stage);
        };
        for (const [file, info] of infos) {
            const norm = info.ast?.body.find(n => n.type === 'ExportNamedDeclaration' &&
                n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'normalizeQuestion');
            if (!norm || !expanded(fn(file, 'getMessageExpanded'))) continue;
            const expand = fn(file, 'expandMessage');
            const synonyms = table(file, 'SYNONYM_EXPAND');
            if (synonyms?.type !== 'ObjectExpression' || !has(expand, n => {
                if (n.type !== 'ForOfStatement' || propName(n.right.callee) !== 'entries' ||
                    n.right.callee.object.name !== 'Object' || n.right.arguments[0]?.name !== 'SYNONYM_EXPAND') return false;
                const [term, list] = n.left.declarations?.[0]?.id.elements || [];
                return term?.name && list?.name && has(n.body, loop => {
                    const alias = loop.left?.declarations?.[0]?.id.name;
                    if (loop.type !== 'ForOfStatement' || loop.right.name !== list.name || !alias) return false;
                    return has(loop.body, branch => branch.type === 'IfStatement' &&
                        propName(branch.test.callee) === 'includes' && branch.test.arguments[0]?.name === alias &&
                        has(branch.consequent, x => x.type === 'AssignmentExpression' && x.operator === '+=' &&
                            x.left.name === branch.test.callee.object.name &&
                            x.right.expressions?.some(e => e.name === term.name)));
                });
            })) continue;
            const rows = questionRows(norm.declaration, file);
            if (!rows.length) continue;
            for (const p of synonyms.properties) {
                const target = propKey(p), syn = p.value?.elements;
                if (!target || !syn?.length || !syn.every(isStr)) continue;
                const phrases = syn.map(n => n.value);
                rows.push({ file, kind: '同义扩展', stage: 'expand', target, answer: '', phrases,
                    keywords: [], langs: langsOf(phrases), regex: '' });
            }
            extra.set(file, rows);
            for (const [name, list] of [['tryOreTip', 'ORE_TIPS'], ['tryGameplayTip', 'GAMEPLAY_TIPS']]) {
                const f = fn(file, name);
                if (expanded(f) && loop(f, list, 'test')) mark(file, list, 'normalized');
            }
        }
        if (extra.size) for (const file of infos.keys()) {
            const source = imported(file, 'normalizeQuestion');
            if (!extra.has(source) || imported(file, 'expandMessage') !== source) continue;
            if (loop(fn(file, 'parseMathFragment'), 'WORD_OPS', 'replace')) mark(file, 'WORD_OPS', 'math');
            if (loop(fn(file, 'tryBasicChat'), 'CHAT_ENTRIES', 'test')) mark(file, 'CHAT_ENTRIES', 'raw');
            const score = fn(file, 'scoreEntry');
            const tests = name => has(score, n => n.type === 'CallExpression' &&
                propName(n.callee) === 'test' && n.arguments[0]?.name === name);
            if (!expanded(score) || !tests('raw') || !tests('n')) continue;
            const pack = imported(file, 'KNOWLEDGE_ENTRIES');
            for (const n of table(pack, 'KNOWLEDGE_ENTRIES')?.elements || []) {
                if (n?.type !== 'SpreadElement' || !n.argument.name) continue;
                const name = n.argument.name;
                mark(imported(pack, name) || pack, name, 'raw_or_normalized');
            }
        }
        return { extra, stages };
    };

    // #170 BV-A. Bind only the two CustomForm labels in the blueprint preview.
    // Use the palette's item ID: the displayed spelling has already lost its namespace.
    function blueprintLabels(ast, file) {
        if (!/(?:^|\/)scripts\/rc_bv\/main\.js$/.test(file) || !ast.body.some(n =>
            n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server-ui' &&
            n.specifiers.some(s => s.imported?.name === 'CustomForm' && s.local.name === 'Sr'))) return;
        const panel = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'cV');
        const table = ast.body.filter(n => n.type === 'VariableDeclaration').flatMap(n => n.declarations)
            .find(d => d.id.name === 'n_')?.init;
        if (!panel || table?.type !== 'ObjectExpression') return;
        const label = n => propName(n?.callee) === 'label' && n.callee.object.name === 'd';
        let form, facing, join, loop, sorted;
        walk(panel.body, n => {
            if (n.type === 'AssignmentExpression' && n.left.name === 'd' && n.right.type === 'NewExpression' &&
                n.right.callee.name === 'Sr') form = true;
            if (n.type === 'VariableDeclarator' && n.id.name === '_' && propName(n.init?.callee) === 'sort') sorted = true;
            if (n.type === 'TemplateLiteral' && label(n.parent) && n.quasis.at(-2)?.value.cooked?.includes('front to the')) {
                const value = n.expressions.at(-1);
                if (propName(value) === 'facing' && value.object.name === 'n') facing = value;
            }
            if (n.type === 'ForOfStatement' && propName(n.right.callee) === 'slice' &&
                n.right.callee.object.name === '_' && n.right.arguments[0]?.value === 0 && n.right.arguments[1]?.value === 20 &&
                n.left.declarations?.[0].id.elements?.[0]?.name === 'y') loop = n;
            if (n.type === 'CallExpression' && propName(n.callee) === 'join' && n.callee.object.name === 'm' &&
                n.arguments.length === 1 && (n.arguments[0].value === '\n' ||
                    n.arguments[0].quasis?.length === 1 && n.arguments[0].quasis[0].value.cooked === '\n') &&
                n.parent.consequent === n && label(n.parent.parent)) join = n;
        });
        if (!form || !facing || !loop || !join || !sorted || loop.end > join.start) return;
        const styles = [];
        walk(loop.body, n => {
            if (n.type === 'CallExpression' && n.callee.name === 'e_' && n.arguments[0]?.name === 'y' &&
                n.parent.type === 'TemplateLiteral' && n.parent.expressions[1] === n &&
                n.parent.quasis[1].value.cooked === ' x ') styles.push(n.parent.quasis[0].value.cooked);
        });
        if (styles.join(',') !== '§f,§a,§c') return;
        const ids = new Set();
        for (const prop of table.properties) {
            const text = prop.value?.properties?.find(p => propKey(p) === 'text')?.value;
            if (!isStr(text)) continue;
            let plan;
            try { plan = JSON.parse(text.value); } catch { continue; }
            if (Array.isArray(plan?.p)) for (const row of plan.p) {
                if (typeof row?.i === 'string' && /^(?:minecraft|rc_bv):[a-z0-9_]+$/.test(row.i)) ids.add(row.i);
            }
        }
        if (ids.size) return { facing, join, ids };
    }

    // The panel has finished sorting, checking stock and building its original
    // lines. Replace only the material component; keep the existing shortage
    // translation and its count arguments without mutating cached messages.
    function blueprintList(rt, names) {
        return `((lines, sorted, keys) => {
  const rawtext = [];
  lines.forEach((line, i) => {
    if (i) rawtext.push({text:"\\n"});
    const entry = i < 20 && sorted[i], key = entry && keys[entry[0]];
    if (!entry) {
      const footer = ${rt}.T(line);
      rawtext.push(...(footer.rawtext || [footer]));
      return;
    }
    const prefix = line.slice(0, 2) + entry[1] + " x ";
    if (!line.startsWith(prefix)) { rawtext.push({text:line}); return; }
    const label = typeof key === "string" ? {translate:key} : null;
    if (/^§[af]/.test(line) && label) {
      rawtext.push({text:prefix}, label);
      return;
    }
    const end = line.lastIndexOf(" §7(you have ");
    if (line.startsWith("§c") && end >= prefix.length) {
      const parts = ${rt}.T(line).rawtext, msg = parts?.[0], args = msg?.with?.rawtext;
      if (parts?.length === 1 && msg.translate && args?.length === 3) {
        const name = label || {text:line.slice(prefix.length, end)};
        rawtext.push({translate:msg.translate, with:{rawtext:[args[0], name, args[2]]}});
        return;
      }
    }
    rawtext.push({text:line});
  });
  return {rawtext};
})(m, _, ${JSON.stringify(names)})`;
    }

    // #191. Keep the drop ID and the entity display name separate. A
    // renamed entity can be linked by its two loot table registrations.
    function harvestSlots(ast, ctx) {
        const table = ast.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'SOUL_MAPPING')?.init;
        if (table?.type !== 'ObjectExpression' || !table.properties.length ||
            !table.properties.every(p => /^[a-z][a-z0-9_]*$/.test(propKey(p) || '') && isStr(p.value))) return;
        if (new Set(table.properties.map(propKey)).size !== table.properties.length) return;
        const pairs = new Map(), slots = new Map();
        let refs = 0, book = false;
        walk(ast, call => {
            if (call.type === 'Identifier' && call.name === 'SOUL_MAPPING') refs++;
            if (call.type !== 'CallExpression') return;
            const [msg, id] = call.arguments;
            if (propName(call.callee) === 'hasTag' && msg?.value === 'ssmc_sc:sword_enchant_book') book = true;
            if (call.callee.name === 'handleMobDeathSnail' && isStr(msg) && isStr(id)) {
                const path = /^entities\/ssmc_sc_([a-z0-9_]+)$/.exec(msg.value);
                const item = /^ssmc_sc:([a-z0-9_]+)_soul_(common|rare)$/.exec(id.value);
                if (!path || !item) return;
                if (!pairs.has(item[1])) pairs.set(item[1], []);
                pairs.get(item[1]).push([path[1], item[2]]);
            }
            if (propName(call.callee) !== 'sendMessage' || call.callee.object.name !== 'player' ||
                msg?.type !== 'TemplateLiteral' || msg.expressions.length !== 2) return;
            const [name, type] = msg.expressions;
            if (name.name !== 'cleanName' || type.name !== 'soulType') return;
            const inner = call.parent?.parent?.parent, outer = inner?.parent?.parent;
            if (inner?.type !== 'BlockStatement' || outer?.type !== 'BlockStatement' ||
                outer.parent?.type !== 'ForOfStatement' || call.parent.parent.test?.name !== 'player' ||
                call.parent.parent.consequent !== call.parent) return;
            const init = (block, id) => block.body.flatMap(n => n.kind === 'const' ? n.declarations : [])
                .find(d => d.id.name === id)?.init;
            const base = init(outer, 'baseName'), rare = init(outer, 'isRare'), clean = init(outer, name.name);
            const label = init(inner, type.name), drop = init(inner, 'soulId');
            if (propName(base?.callee) !== 'replace' || propName(base.callee.object) !== 'typeId' ||
                !outer.parent.left.declarations?.[0]?.id.name ||
                base.callee.object.object.name !== outer.parent.left.declarations[0].id.name ||
                base.arguments[0]?.value !== 'ntap:' || base.arguments[1]?.value !== '' ||
                propName(rare?.callee) !== 'endsWith' || rare.callee.object.name !== 'baseName' ||
                rare.arguments[0]?.value !== '_rare' || clean?.test?.name !== 'isRare' ||
                propName(clean.consequent?.callee) !== 'replace' || clean.consequent.callee.object.name !== 'baseName' ||
                clean.consequent.arguments[0]?.value !== '_rare' || clean.consequent.arguments[1]?.value !== '' ||
                clean.alternate?.name !== 'baseName' || label?.test?.name !== 'isRare' ||
                label.consequent?.value !== 'rare' || label.alternate?.value !== 'common' ||
                drop?.type !== 'TemplateLiteral' || drop.expressions.length !== 2 ||
                drop.quasis.map(q => q.value.cooked).join('|') !== 'ssmc_sc:|_soul_|' ||
                !drop.expressions[0].computed || drop.expressions[0].object?.name !== 'SOUL_MAPPING' ||
                drop.expressions[0].property?.name !== name.name || drop.expressions[1].name !== type.name) return;
            slots.set(name, 'entity');
            slots.set(type, 'rarity');
        });
        // Declaration and one computed lookup only. Another write or
        // shadowed binding would make this static association unsafe.
        if (refs !== 2 || !slots.size) return;
        const names = Object.create(null);
        for (const p of table.properties) {
            const id = propKey(p), key = name => 'entity.ssmc_sc:' + name + '.name';
            if (ctx.knownKeys.has(key(id))) names[id] = key(id);
            else {
                const group = pairs.get(p.value.value);
                if (group?.length !== 2 || group[0][0] !== group[1][0] || group[0][1] === group[1][1] ||
                    table.properties.some(q => q !== p && q.value.value === p.value.value)) continue;
                const alias = key(group[0][0]);
                if (ctx.knownKeys.has(alias)) names[id] = alias;
            }
        }
        if (Object.keys(names).length) return { slots, names, book };
    }

    // #348. A lore predicate compares the original text, even when the
    // same words also appear in the translated name of an item.
    function loreComparison(node) {
        const call = node?.parent, test = call?.parent;
        if (call?.callee?.name !== 'hasLore' || call.arguments.length !== 1 ||
            test?.operator !== '&&' || test.left !== call || test.parent?.test !== test) return false;
        const block = test.parent.parent;
        if (block?.type !== 'BlockStatement') return false;
        const constants = block.body.flatMap(n => n.kind === 'const' ? n.declarations : []);
        const fn = constants.find(d => d.id.name === call.callee.name)?.init;
        const some = fn?.body, includes = some?.arguments?.[0];
        if (fn?.type !== 'ArrowFunctionExpression' || !fn.params[0]?.name ||
            propName(some.callee) !== 'some' || !some.callee.object.name ||
            includes?.type !== 'ArrowFunctionExpression' || !includes.params[0]?.name ||
            propName(includes.body.callee) !== 'includes' ||
            includes.body.callee.object.name !== includes.params[0].name ||
            includes.body.arguments[0]?.name !== fn.params[0].name) return false;
        const lore = constants.find(d => d.id.name === some.callee.object.name)?.init;
        return propName((lore?.operator === '??' ? lore.left : lore)?.callee) === 'getLore';
    }

    // #198. These chest wrappers splice rawtext into a title or slot
    // before adding their own formatting. Do not change the slot number,
    // item texture, dynamic name or lore passed to the wrapper.
    function enchantingLabels(ast) {
        const forms = new Set(ast.body.filter(n => n.type === 'ImportDeclaration' &&
            n.source.value === '@minecraft/server-ui').flatMap(n => n.specifiers
            .filter(s => s.imported?.name === 'ActionFormData').map(s => s.local.name)));
        const wrappers = new Set(), labels = [];
        for (const d of ast.body.flatMap(n => n.declarations || [])) {
            if (!d.id.name || d.init?.type !== 'ClassExpression') continue;
            const method = name => d.init.body.body.find(m => m.type === 'MethodDefinition' && m.key.name === name)?.value;
            const title = method('title'), button = method('button'), show = method('show');
            if (!title || !button || !show) continue;
            const spreads = (fn,i) => {
                let accepts = false;
                walk(fn, n => {
                    if (n.type === 'SpreadElement' && propName(n.argument) === 'rawtext' &&
                        fn.params[i]?.name && n.argument.object.name === fn.params[i].name) accepts = true;
                });
                return accepts;
            };
            let native = false, count = false;
            walk(show, n => { if (n.type === 'NewExpression' && forms.has(n.callee.name)) native = true; });
            walk(button, n => {
                if (n.type === 'TemplateLiteral' && n.quasis[0].value.cooked === 'stack#' &&
                    n.quasis[1]?.value.cooked === 'dur#') count = true;
            });
            if (native && count && spreads(title,0) && spreads(button,1)) wrappers.add(d.id.name);
        }
        if (!wrappers.size) return labels;
        const folder = 'textures/enchanting_plus/ui/enchanting/';
        for (const fn of ast.body.filter(n => n.type === 'FunctionDeclaration')) {
            const declarations = fn.body.body.flatMap(n => n.declarations || []);
            const chain = (call, buttons) => {
                while (propName(call?.callee) === 'button') {
                    const [index, label, lore, icon] = call.arguments;
                    if (Number.isInteger(index?.value) && isStr(label) && isStr(icon) &&
                        lore?.type === 'ArrayExpression' && !lore.elements.length) {
                        buttons.push({slot:index.value,label,icon:icon.value});
                    }
                    call = call.callee.object;
                }
                return call;
            };
            for (const d of declarations) {
                const buttons = [], call = chain(d.init, buttons), ctor = call?.callee?.object;
                if (!d.id.name || propName(call?.callee) !== 'title' || !isStr(call.arguments[0]) ||
                    ctor?.type !== 'NewExpression' || !wrappers.has(ctor.callee.name) ||
                    ctor.arguments[0]?.value !== 'large' || d.parent.kind !== 'const' ||
                    fn.params.some(p => p.name === ctor.callee.name) ||
                    declarations.some(n => n.id.name === ctor.callee.name)) continue;
                let shown = false;
                for (const stmt of fn.body.body) {
                    if (stmt.type !== 'ExpressionStatement') continue;
                    const expr = stmt.expression;
                    for (const item of expr.type === 'SequenceExpression' ? expr.expressions : [expr]) {
                        const more = [], base = chain(item,more);
                        if (base?.name === d.id.name) buttons.push(...more);
                        const show = propName(item.callee) === 'then' ? item.callee.object : item;
                        if (propName(show.callee) === 'show' && show.callee.object.name === d.id.name) shown = true;
                    }
                }
                const tabs = buttons.filter(b => b.slot >= 10 && b.slot <= 16 && b.icon.startsWith(folder));
                if (!shown || !tabs.length) continue;
                labels.push(call.arguments[0],...tabs.map(b => b.label));
                // Some categories have two fixed section headings. Dynamic book
                // rows and level prices can use the same slot numbers.
                const sections = [28,37].map(i => buttons.find(b => b.slot === i &&
                    (b.icon.startsWith(folder) || b.icon === 'textures/items/mace')));
                if (sections.every(Boolean)) labels.push(...sections.map(b => b.label));
            }
        }
        return labels;
    }

    // #226: distinguish user-supplied name tags from engine component IDs.
    // Follow the bindings and consumers, not the names used by a minifier.
    function itemInputTables(ast, file, rows) {
        const server = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server');
        const api = name => new Set(server.flatMap(n => n.specifiers).filter(s => s.imported?.name === name).map(s => s.local.name));
        const blocks = api('BlockTypes'), items = api('ItemComponentTypes');
        if (!blocks.size && !items.size) return;
        const top = new Map(), uses = new Map(), tags = new Set(), internal = new WeakSet();
        const declarations = body => body.flatMap(n => n.declarations || []);
        const local = (node, name) => {
            if (!name) return;
            for (let x = node.parent; x && x.type !== 'Program'; x = x.parent) {
                if (x.type !== 'BlockStatement') continue;
                const found = declarations(x.body).find(d => d.id.name === name);
                if (found) return found.init;
            }
        };
        const method = (n, name) => n?.type === 'CallExpression' && propName(n.callee) === name;
        const direct = n => n?.type === 'CallExpression' && n.callee.type === 'Identifier' && n.arguments.length === 1;
        for (const n of ast.body) {
            if (n.type === 'FunctionDeclaration') top.set(n.id.name, n);
            for (const d of n.declarations || []) if (d.id.name) top.set(d.id.name, d.init);
        }
        const find = [];
        walk(ast, n => {
            if (n.type === 'Identifier' && top.has(n.name)) uses.set(n.name, (uses.get(n.name) || 0) + 1);
            if (items.size && method(n, 'find')) find.push(n);
            if (!blocks.size || !direct(n) || top.get(n.callee.name)?.type !== 'FunctionDeclaration' || !n.arguments[0]?.name) return;
            const input = local(n, n.arguments[0].name);
            if (method(input, 'trim') && propName(input.callee.object) === 'nameTag') tags.add(n.callee.name);
        });

        // table.find(row => row.aliases.some(a => effectId.includes(a))).
        // If the table is read anywhere else, retain the ordinary alias scan.
        for (const call of find) {
            const name = call.callee.object.name, list = top.get(name)?.elements;
            if (!list || uses.get(name) !== 2) continue;
            const match = call.arguments[0], some = match?.body, test = some?.arguments?.[0], hit = test?.body;
            if (!match?.params?.[0]?.name || !test?.params?.[0]?.name ||
                !method(some, 'some') || propName(some.callee.object) !== 'aliases' ||
                some.callee.object.object.name !== match.params?.[0]?.name || !method(hit, 'includes') ||
                hit.arguments[0]?.name !== test.params?.[0]?.name) continue;
            let id = local(call, hit.callee.object.name);
            while (method(id, 'replace') || method(id, 'toLowerCase')) id = id.callee.object;
            if (propName(id) !== 'id' || propName(id.object) !== 'potionEffectType') continue;
            const component = local(call, id.object.object.name);
            if (!method(component, 'getComponent') || propName(component.arguments[0]) !== 'Potion' ||
                !items.has(component.arguments[0].object.name)) continue;
            for (const row of list) if (row?.type === 'ObjectExpression' &&
                row.properties.some(p => propKey(p) === 'aliases' && p.value.elements?.every(isStr))) internal.add(row);
        }

        for (const fn of tags) {
            const reader = top.get(fn);
            if (reader?.type !== 'FunctionDeclaration' || !reader.params[0]?.name) continue;
            const body = reader.body.body, result = body.find(n => n.type === 'ReturnStatement')?.argument;
            if (result?.type !== 'ConditionalExpression' || !method(result.alternate, 'get')) continue;
            const lookup = local(result, result.consequent.name);
            if (lookup?.type !== 'MemberExpression' || !lookup.computed || !lookup.property.name ||
                result.alternate.arguments[0]?.name !== lookup.property.name) continue;
            const key = local(result, lookup.property.name);
            if (!direct(key)) continue;
            const input = local(result, key.arguments[0]?.name), norm = top.get(key.callee.name);
            if (!method(input, 'trim') || input.callee.object.name !== reader.params[0].name ||
                norm?.type !== 'FunctionDeclaration' || !norm.params[0]?.name) continue;
            let chain = norm.body.body.find(n => n.type === 'ReturnStatement')?.argument;
            while (method(chain, 'replace') || method(chain, 'trim')) chain = chain.callee.object;
            if (!method(chain, 'toLowerCase') || chain.callee.object.name !== norm.params[0].name) continue;
            const fallback = top.get(result.alternate.callee.object.callee?.name);
            if (fallback?.type !== 'FunctionDeclaration') continue;
            let registry = false;
            walk(fallback, n => { if (method(n, 'getAll') && blocks.has(n.callee.object.name)) registry = true; });
            const pairs = top.get(lookup.object.name)?.properties;
            if (!registry || !pairs?.length || !pairs.every(p => propKey(p) && isStr(p.value) &&
                /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(p.value.value))) continue;
            for (const p of pairs) {
                const phrases = [propKey(p)];
                rows.push({file, kind:'命名牌', stage:'name_tag', target:p.value.value, answer:'',
                    phrases, keywords:[], langs:langsOf(phrases), regex:''});
            }
        }
        return internal;
    }

    // #432：从聊天订阅追到具体角色判断。只导出字面量，不改写消息或合并重复分支。
    function moonChatInputs(ast, file, rows) {
        const match = /(?:^|\/)scripts\/no_moon\/chat\/talk_(alone|billy|dark|error_code|nothing_left)\.js$/.exec(file);
        if (!match) return;
        const actor = match[1];
        const name = {alone:'AloneChat', billy:'BillyChat', dark:'DarkChat', error_code:'ErrorChat',
            nothing_left:'TalkNothingLeft'}[actor] + 'Procedure_execute';
        const fn = ast.body.map(n => n.declaration).find(n => n?.type === 'FunctionDeclaration' && n.id.name === name);
        if (!fn || fn.params.at(-1)?.name !== 'text') return;
        let connected = false;
        walk(ast, n => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'subscribe') return;
            const event = n.callee.object, callback = n.arguments[0];
            if (propName(event) !== 'chatSend' || !['beforeEvents','afterEvents'].includes(propName(event.object)) ||
                event.object.object.name !== 'world' || !callback?.params?.[0]?.name) return;
            walk(callback.body, c => {
                if (c.type !== 'CallExpression' || c.callee.name !== name || c.arguments.length !== fn.params.length) return;
                const text = c.arguments.at(-1);
                if (propName(text) === 'message' && text.object.name === callback.params[0].name) connected = true;
            });
        });
        if (!connected) return;
        const lower = fn.body.body.flatMap(n => n.kind === 'const' ? n.declarations : [])
            .find(d => propName(d.init?.callee) === 'toLowerCase' && d.init.callee.object.name === 'text')?.id.name;
        const conditions = new Set();
        walk(fn.body, n => {
            if (n.type !== 'IfStatement') return;
            walk(n.test, child => { if (child.type === 'Identifier') conditions.add(child.name); });
        });
        let order = 0;
        walk(fn.body, n => {
            const exact = n.operator === '===';
            if (!exact && !(n.type === 'CallExpression' && propName(n.callee) === 'includes' && n.arguments.length === 1)) return;
            const input = exact ? n.left : n.callee.object, value = exact ? n.right : n.arguments[0];
            if (!isStr(value) || !value.value || input.type !== 'Identifier' || !(input.name === 'text' || input.name === lower)) return;
            let test = n;
            while (test.parent.type === 'LogicalExpression') test = test.parent;
            const parent = test.parent;
            if (!(parent.type === 'IfStatement' && parent.test === test) &&
                !(parent.type === 'VariableDeclarator' && parent.init === test && conditions.has(parent.id.name))) return;
            let scope = parent;
            while (scope && !/Function/.test(scope.type)) scope = scope.parent;
            if (scope !== fn) return;
            const stage = (exact ? 'chat_exact' : 'chat_includes') + (input.name === lower ? '_lower' : '');
            rows.push({ file, kind: '对话', stage, target: actor + ':' + (++order), answer: '',
                phrases: [value.value], keywords: [], langs: inputLanguages([value.value]), regex: '' });
        });
    }

    // #440: Canopy's VanillaCommand registers each alias with the custom
    // command registry. Limit the exception to that imported API and its
    // top-level command descriptors, never to an ID spelling or a whole file.
    function commandAliases(ast, row, aliases) {
        const site = row.parent;
        if (propKey(aliases) !== 'aliases' || site?.type !== 'NewExpression' ||
            site.arguments.length !== 1 || site.arguments[0] !== row ||
            site.parent.type !== 'ExpressionStatement' || site.parent.parent !== ast) return false;
        const imported = (local, name, module) => local?.type === 'Identifier' && ast.body.some(n =>
            n.type === 'ImportDeclaration' && module.test(n.source.value) &&
            n.specifiers.some(s => s.local.name === local.name && s.imported?.name === name));
        if (!imported(site.callee, 'VanillaCommand', /^\.\.?\/(?:[^/]+\/)*canopy\/(?:Canopy|commands\/VanillaCommand)(?:\.js)?$/)) return false;
        const fields = new Map(row.properties.map(p => [propKey(p), p.value]));
        if (fields.has(null) || fields.size !== row.properties.length ||
            [...fields.keys()].some(k => /^(keywords?|synonyms)$/i.test(k))) return false;
        const level = fields.get('permissionLevel'), callback = fields.get('callback');
        const command = n => isStr(n) && /^[a-z0-9_.-]+:[a-z0-9_.-]+$/.test(n.value);
        return command(fields.get('name')) && propName(level) &&
            imported(level.object, 'CommandPermissionLevel', /^@minecraft\/server$/) &&
            ['Identifier','FunctionExpression','ArrowFunctionExpression'].includes(callback?.type) &&
            aliases.value.elements?.length && aliases.value.elements.every(command);
    }

    // #441: mark individual protocol literals, never blacklist a word.
    // Require a local const table and account for every read before suppressing it.
    function protocolLists(ast, source) {
        const skip = new WeakSet(), joined = new Set(), labels = new Map(), constants = new WeakMap();
        const tags = source.includes('hasTag') && source.includes('join');
        const faces = source.includes('face') && (source.includes('minecraft:block_face') || source.includes('getBlock'));
        if (!tags && !faces) return { skip, joined, labels, constants };
        const byScope = new WeakMap();
        const uses = (scope, id) => {
            if (!byScope.has(scope)) {
                const table = new Map();
                walk(scope, n => {
                    if (n.type !== 'Identifier') return;
                    const p = n.parent;
                    // In direction.direction only the object reads the loop variable.
                    if (p.type === 'MemberExpression' && !p.computed && p.property === n) return;
                    if (!table.has(n.name)) table.set(n.name, []);
                    table.get(n.name).push(n);
                });
                byScope.set(scope, table);
            }
            return (byScope.get(scope).get(id.name) || []).filter(n => n !== id);
        };
        const method = (n, name) => n?.type === 'CallExpression' && propName(n.callee) === name;
        const gate = call => {
            if (!method(call, 'some') || call.arguments.length !== 1) return false;
            const fn = call.arguments[0], param = fn.params?.[0]?.name;
            if (!param || fn.params.length !== 1) return false;
            let test = fn.body;
            if (test.operator === '===' && test.right.value === true) test = test.left;
            if (test.type === 'ChainExpression') test = test.expression;
            return method(test, 'hasTag') && test.arguments.length === 1 && test.arguments[0].name === param;
        };
        const directionUse = (loop, kind) => {
            const id = loop.left.declarations?.[0]?.id;
            if (id?.type !== 'Identifier') return false;
            let compared = false, placed = false, location;
            for (const ref of uses(loop.body, id)) {
                const member = ref.parent, next = member.parent, key = propName(member);
                if (member.object !== ref) return false;
                if (key === 'face' && ['===','!=='].includes(next.operator)) {
                    compared = true;
                } else if (kind === 'direction' && key === kind && method(next, 'withState') &&
                    next.arguments[0]?.value === 'minecraft:block_face' && next.arguments[1] === member) {
                    placed = true;
                } else if (kind === 'offset' && key === kind && ['x','y','z'].includes(propName(next)) &&
                    next.parent.operator === '+' && propKey(next.parent.parent) === propName(next)) {
                    const dest = next.parent.parent.parent.parent;
                    if (dest.type !== 'VariableDeclarator' || !dest.id.name || (location && location !== dest.id)) return false;
                    location = dest.id;
                } else return false;
            }
            if (location) {
                const refs = uses(loop.body, location);
                placed = refs.length === 1 && method(refs[0].parent, 'getBlock') && refs[0].parent.arguments[0] === refs[0];
            }
            return compared && placed;
        };
        walk(ast, decl => {
            if (decl.type !== 'VariableDeclarator' || decl.parent.kind !== 'const' ||
                decl.id.type !== 'Identifier' || decl.init?.type !== 'ArrayExpression') return;
            const scope = decl.parent.parent, rows = decl.init.elements;
            if (rows.length < 2 || rows.some(r => !r)) return;
            if (tags && scope === ast && rows.every(n => isStr(n) && /^[A-Za-z0-9_.-]+$/.test(n.value))) {
                const refs = uses(ast, decl.id);
                if (refs.length !== 2 || refs.some(r => r.parent.object !== r)) return;
                const calls = refs.map(r => r.parent.parent);
                const join = calls.find(n => method(n,'join'));
                if (!calls.some(gate) || join?.parent.type !== 'TemplateLiteral' ||
                    join.arguments.length !== 1 || !isStr(join.arguments[0]) || !/^[\s\/,·|&+-]+$/.test(join.arguments[0].value)) return;
                for (const n of rows) {
                    skip.add(n);
                    if (!labels.has(n.value)) labels.set(n.value, []);
                }
                // Preserve just the whole tag argument, even when another UI
                // independently registers each word for translation.
                const text = rows.map(n => n.value).join(join.arguments[0].value);
                joined.add(text);
                // The runtime can also try the following punctuation as part of the argument.
                const index = join.parent.expressions.indexOf(join);
                const suffix = join.parent.quasis[index + 1].value.cooked;
                if (/^[.!?]+$/.test(suffix)) joined.add(text + suffix);
                return;
            }
            if (!faces || scope.type !== 'BlockStatement' ||
                !rows.every(r => r.type === 'ObjectExpression' && r.properties.length === 2)) return;
            const field = (row, key) => row.properties.find(p => propKey(p) === key)?.value;
            const kind = field(rows[0],'direction') ? 'direction' : 'offset';
            const names = rows.map(r => field(r,'face'));
            if (!names.every(n => isStr(n) && /^(North|South|East|West|Up|Down)$/.test(n.value))) return;
            if (!rows.every(r => kind === 'direction' ? isStr(field(r,kind)) : field(r,kind)?.type === 'ObjectExpression')) return;
            const refs = uses(scope,decl.id), loop = refs[0]?.parent;
            if (refs.length !== 1 || loop.type !== 'ForOfStatement' || loop.right !== refs[0] || !directionUse(loop,kind)) return;
            names.forEach(n => skip.add(n));
        });
        if (labels.size) walk(ast, decl => {
            if (decl.type !== 'VariableDeclarator' || decl.parent.kind !== 'const' ||
                decl.id.type !== 'Identifier' || !isStr(decl.init) || !labels.has(decl.init.value)) return;
            const block = decl.parent.parent, refs = uses(ast, decl.id);
            if (!['Program','BlockStatement'].includes(block.type) || !refs.every(r =>
                r.start >= block.start && r.end <= block.end && r.parent.type === 'CallExpression' &&
                r.parent.arguments.includes(r))) return;
            for (const r of refs) constants.set(r, decl.init.value);
        });
        return { skip, joined, labels, constants };
    }

    function collectInputTables(ast, file, inputs) {
        const rows = [];
        moonChatInputs(ast, file, rows);
        const internal = itemInputTables(ast, file, rows);
        walk(ast, (n) => {
            if (internal?.has(n)) return;
            // [/正则/, "内部标记"]
            if (n.type === 'ArrayExpression' && n.elements.length === 2) {
                const [a, b] = n.elements;
                if (a && a.type === 'Literal' && a.regex && isStr(b)) {
                    const phrases = regexPhrases(a.regex.pattern);
                    rows.push({ file, kind: '归一化', stage: inputs?.stages.get(n), target: b.value, answer: '', phrases, keywords: [],
                        langs: langsOf([...phrases, b.value]), regex: `/${a.regex.pattern}/${a.regex.flags}` });
                }
            }
            // { patterns: [/…/], keywords: [...], answers: [...] }
            if (n.type === 'ObjectExpression') {
                const get = (name) => n.properties.find(p => /^(patterns?|regex(es)?|triggers?)$/i.test(propKey(p) || '') && name === 'p' ||
                    /^(keywords?|synonyms|aliases)$/i.test(propKey(p) || '') && name === 'k' ||
                    /^(answers?|responses?|replies|reply|text|message)$/i.test(propKey(p) || '') && name === 'a');
                const pp = get('p'), kp = get('k'), ap = get('a');
                if (!pp && !kp) return;
                if (!pp && !ap && commandAliases(ast, n, kp)) return;
                const arr = (prop) => !prop ? [] : prop.value.type === 'ArrayExpression' ? prop.value.elements.filter(Boolean) : [prop.value];
                const regs = arr(pp).filter(e => e.type === 'Literal' && e.regex);
                const kws = arr(kp).filter(isStr).map(e => e.value);
                if (!regs.length && !kws.length) return;
                const answers = arr(ap).filter(isStr).map(e => e.value);
                const phrases = regs.flatMap(r => regexPhrases(r.regex.pattern));
                rows.push({ file, kind: '触发', stage: inputs?.stages.get(n), target: '', answer: answers[0] || '', phrases, keywords: kws,
                    langs: langsOf([...phrases, ...kws]), regex: regs.map(r => `/${r.regex.pattern}/${r.regex.flags}`).join(' ') });
            }
        });
        return rows;
    }

    // ---------------------------------------------------------------
    //  预扫描：用于跨文件判断
    // ---------------------------------------------------------------

    function collectScriptInfo(source) {
        const info = { usesServerUi: /@minecraft\/server-ui/.test(source), methods: new Set(), ok: true, ast: null };
        let ast;
        try { ast = parse(source); } catch (e) { info.ok = false; info.error = e.message; return info; }
        info.ast = ast;
        walk(ast, (n) => {
            if (n.type === 'MethodDefinition' && n.key && n.key.type === 'Identifier') info.methods.add(n.key.name);
            if (n.type === 'Property' && n.key && n.key.type === 'Identifier' &&
                (n.method || (n.value && /Function/.test(n.value.type)))) info.methods.add(n.key.name);
        });
        return info;
    }

    /**
     * 保守判定 "接收者确定是原生 ActionFormData"：构造器本地名来自 @minecraft/server-ui 且全文件只有这一个绑定；
     * 接收者变量的每个绑定都是普通声明、每个初值/赋值都是 new ActionFormData(...)（链式亦可）。不做作用域推理，任何不确定都返回 false。
     */
    function actionFormChecker(ast) {
  let actionInfo = null;
        const getActionInfo = () => {
            if (actionInfo) return actionInfo;
            const bindCount = new Map(), inits = new Map(), declN = new Map(), actionNames = new Set();
            const addB = (nm) => bindCount.set(nm, (bindCount.get(nm) || 0) + 1);
            const pat = (p) => {
                if (!p) return;
                if (p.type === 'Identifier') addB(p.name);
                else if (p.type === 'ObjectPattern') p.properties.forEach(x => pat(x.type === 'RestElement' ? x.argument : x.value));
                else if (p.type === 'ArrayPattern') p.elements.forEach(pat);
                else if (p.type === 'AssignmentPattern') pat(p.left);
                else if (p.type === 'RestElement') pat(p.argument);
            };
            const addInit = (nm, init) => { if (!inits.has(nm)) inits.set(nm, []); inits.get(nm).push(init); };
            walk(ast, (n) => {
                if (n.type === 'ImportSpecifier' || n.type === 'ImportDefaultSpecifier' || n.type === 'ImportNamespaceSpecifier') {
                    addB(n.local.name);
                    if (n.type === 'ImportSpecifier' && n.parent && n.parent.source && n.parent.source.value === '@minecraft/server-ui' && (n.imported.name || n.imported.value) === 'ActionFormData') actionNames.add(n.local.name);
                } else if (n.type === 'VariableDeclarator') { pat(n.id); if (n.id.type === 'Identifier') { addInit(n.id.name, n.init); declN.set(n.id.name, (declN.get(n.id.name) || 0) + 1); } }
                else if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') { if (n.id) addB(n.id.name); n.params.forEach(pat); }
                else if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') { if (n.id) addB(n.id.name); }
                else if (n.type === 'CatchClause') pat(n.param);
                else if (n.type === 'AssignmentExpression') { if (n.left.type === 'Identifier') addInit(n.left.name, n.operator === '=' ? n.right : null); else if (n.left.type !== 'MemberExpression') pat(n.left); }
            });
            actionInfo = { bindCount, inits, declN, actionNames };
            return actionInfo;
        };
        const isActionNew = (e) => {
            const { bindCount, actionNames } = getActionInfo();
            return !!e && e.type === 'NewExpression' && e.callee.type === 'Identifier' && actionNames.has(e.callee.name) && bindCount.get(e.callee.name) === 1;
        };
        const chainIsActionNew = (e) => {
            for (let g = 0; g < 200 && e; g++) {
                if (isActionNew(e)) return true;
                if (e.type === 'CallExpression' && e.callee.type === 'MemberExpression') e = e.callee.object;
                else if (e.type === 'ParenthesizedExpression') e = e.expression;
                else return false;
            }
            return false;
        };
        const definitelyActionRecv = (recv) => {
            let e = recv;
            for (let g = 0; g < 200 && e; g++) {
                if (e.type === 'CallExpression' && e.callee.type === 'MemberExpression') e = e.callee.object;
                else if (e.type === 'ParenthesizedExpression') e = e.expression;
                else break;
            }
            if (!e) return false;
            if (isActionNew(e)) return true;
            if (e.type !== 'Identifier') return false;
            const { bindCount, inits, declN } = getActionInfo();
            const list = inits.get(e.name) || [];
            // 所有绑定都是普通 `const/let/var N = …` 声明（排除参数、解构、导入等别的绑定），且每个初值/赋值都是 new ActionFormData(...)
            return list.length > 0 && (bindCount.get(e.name) || 0) === (declN.get(e.name) || 0) && list.every(x => chainIsActionNew(x));
        };
        return definitelyActionRecv;
    }

    /**
     * 跨文件预扫描：路由标记标题（"ACHV§l Progress"）的整段文字在所有脚本里分别以"title() 的第一个参数"和"其他位置"出现几次。
     * 只有它在所有脚本里都只出现在 title() 参数位置时才允许拆分标记；否则整段文字会和别处共用同一个键，拆分会改掉别处的显示。
     * 整段文字按提取器同样的拼接语义（flattenConcat）计算："ACHV§l " + "Progress" 也是这段文字的一次"其他用法"。
     * 另外按文件基名记下所有 .title(…) 参数里出现的静态文字：标记后面的可见文字（Progress）如果也被普通标题使用，
     * 同一个 title 系列里的旧键就无法凭文字判断归属。
     * 返回 { uses: Map(整段文字 → { title, other }), titleTexts: Map(文件基名 → Set(文字)) }。
     */
    function collectAchvTitles(infos) {
        const uses = new Map();
        const titleTexts = new Map();
        const titleUnits = new Map();
        const isAchv = (t) => typeof t === 'string' && /^ACHV(?:\u00a7.|\s)/.test(t);
        const count = (t, isTitle) => {
            let u = uses.get(t);
            if (!u) uses.set(t, u = { title: 0, other: 0 });
            if (isTitle) u.title++; else u.other++;
        };
        // 与提取器相同：字符串、模板、+ 拼接；全部片段都是字面量时得到整段文字，否则 null
        const staticText = (n) => {
            if (isStr(n)) return n.value;
            if (n.type !== 'TemplateLiteral' && !(n.type === 'BinaryExpression' && n.operator === '+')) return null;
            const parts = flattenConcat(n);
            return parts && parts.every(p => 'lit' in p) ? parts.map(p => p.lit).join('') : null;
        };
        const inConcat = (n) => {
            const p = n.parent;
            return !!p && ((p.type === 'BinaryExpression' && p.operator === '+') || p.type === 'TemplateLiteral');
        };
        const trimCodes = (t) => t.replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, '');
        for (const [file, info] of infos) {
            if (!info || !info.ast) continue;
            const recvOk = actionFormChecker(info.ast);
            const fb = fileBaseOf(file);
            if (!titleTexts.has(fb)) titleTexts.set(fb, new Set());
            const tset = titleTexts.get(fb);
            if (!titleUnits.has(fb)) titleUnits.set(fb, { set: new Set(), multi: false });
            const uset = titleUnits.get(fb);
            const titleArgs = [];
            walk(info.ast, (n) => {
                if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && propName(n.callee) === 'title') titleArgs.push(...n.arguments);
                const t = staticText(n);
                if (typeof t !== 'string') return;
                // 提取器写 lang 时会去掉首尾格式码（含尾部 §r）和空白："ACHV§l " + "Progress§r" 与 "ACHV§l Progress" 共用一个键
                const key = trimCodes(t);
                if (!isAchv(key)) return;
                // 拼接里的片段、拼出来的整段、模板：都算其他用法；只有"确定是原生 ActionFormData 的 title() 的、没有首尾格式码的字符串字面量参数"算标题用法
                if (inConcat(n)) { count(key, false); return; }
                const p = n.parent;
                const isTitle = isStr(n) && t === key && p && p.type === 'CallExpression' && p.arguments[0] === n && p.callee.type === 'MemberExpression' && propName(p.callee) === 'title' && recvOk(p.callee.object);
                count(key, isTitle);
            });
            // title(...) 参数里的静态文字（条件表达式分支、拼接片段也会落进同一个 title 系列）：原样、去首尾格式码、按行
            for (const a of titleArgs) walk(a, (x) => {
                const t = staticText(x);
                if (t == null) return;
                for (const v of [t, trimCodes(t), ...t.split(/\r?\n/).map(trimCodes)]) if (v) tset.add(v);
                // 每个不同的整段静态标题文字（去首尾格式码）需要一个自己的键：用来判断旧 lang 的 title 系列是否"每个标题一个旧键"
                if (trimCodes(t)) uset.set.add(trimCodes(t));
                if (/[\r\n]/.test(t)) uset.multi = true;
            });
        }
        return { uses, titleTexts, titleUnits };
    }

    // ---------------------------------------------------------------
    //  运行时（注入到脚本顶部）
    // ---------------------------------------------------------------

    // #216: accept only an exported, constant color prefix with both chat wrappers.
    function coloredChatPrefix(ast) {
        if (!ast) return null;
        const exports = ast.body.filter(n => n.type === 'ExportNamedDeclaration').map(n => n.declaration).filter(Boolean);
        const constants = exports.filter(n => n.kind === 'const').flatMap(n => n.declarations);
        const prefix = constants.find(n => n.id.name === 'PREFIX')?.init;
        const code = constants.find(n => isStr(n.init) && n.init.value === '§')?.id.name;
        if (!code || prefix?.type !== 'BinaryExpression') return null;
        const parts = flattenConcat(prefix);
        if (parts?.length !== 8 || parts.some((p, i) => i % 2 ? !p.lit : (p.prefixNode || p.expr)?.name !== code)) return null;
        const value = parts.map(p => p.lit || '§').join('');
        if (!/^§[0-9a-u]\[§[0-9a-u][^§%\r\n\]]+§[0-9a-u]\] §[0-9a-u]$/i.test(value)) return null;
        const args = [];
        for (const name of ['say', 'tell']) {
            const fn = exports.find(n => n.type === 'FunctionDeclaration' && n.id.name === name);
            const send = fn?.body.body[0]?.block?.body[0]?.expression;
            if (send?.type !== 'CallExpression' || propName(send.callee) !== 'sendMessage' ||
                send.callee.object.name !== (name === 'say' ? 'world' : fn.params[0]?.name) ||
                send.arguments.length !== 1 || send.arguments[0].type !== 'Identifier' ||
                fn.params.at(-1)?.name !== send.arguments[0].name) return null;
            args.push(send.arguments[0]);
        }
        return { prefix, value, args };
    }

    // #217: the wrapper accepts RawMessage directly. Split only the two
    // independently registered fields, leaving the numeric prefix intact.
    function lockBarSite(ast, util) {
        const imported = (name, path) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
            n.specifiers.some(s => s.type === 'ImportNamespaceSpecifier' && s.local.name === name));
        if (!imported('U', './util.js') || !imported('EV', './events.js')) return null;
        const bar = util.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'bar')?.declaration;
        const call = bar?.body?.body[0]?.block?.body[0]?.expression;
        if (bar?.params?.length !== 2 || bar.body.body.length !== 1 || bar.body.body[0].block?.body.length !== 1 ||
            call?.type !== 'CallExpression' || propName(call.callee) !== 'setActionBar' ||
            propName(call.callee.object) !== 'onScreenDisplay' || call.callee.object.object.name !== bar.params[0].name ||
            call.arguments.length !== 1 || call.arguments[0].name !== bar.params[1].name) return null;
        const hud = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'hud');
        const loop = hud?.body.body.find(n => n.type === 'ForOfStatement' && n.left.declarations?.[0]?.id.name === 'p');
        if (loop?.body.type !== 'BlockStatement') return null;
        const body = loop.body.body;
        const send = body?.at(-1)?.expression, arg = send?.arguments?.[1];
        if (send?.type !== 'CallExpression' || send.arguments.length !== 2 || propName(send.callee) !== 'bar' ||
            send.callee.object.name !== 'U' || send.arguments[0].name !== 'p' || arg.type !== 'BinaryExpression') return null;
        const lock = body.at(-2)?.declarations?.find(d => d.id.name === 'lk')?.init;
        const parts = flattenConcat(arg), event = arg.right;
        if (lock?.type !== 'ConditionalExpression' || lock.alternate.type !== 'ConditionalExpression' ||
            !isStr(lock.alternate.alternate) || parts?.length !== 11 || parts[9].expr?.name !== 'lk' ||
            arg.left.type !== 'BinaryExpression' || arg.left.right !== parts[9].expr || !isStr(arg.left.left.right) ||
            parts[2].lit !== ' §7| §a+$' || parts[4].lit !== '/s §7| §f' || parts[8].lit !== ' §7| ' ||
            event.type !== 'ConditionalExpression' || event.alternate.value !== '') return null;
        const current = n => propName(n) === 'cur' && propName(n.object) === 'EV' && n.object.object.name === 'EV';
        const tail = flattenConcat(event.consequent);
        if (!current(event.test) || tail?.length !== 6 || tail[0].lit !== parts[8].lit ||
            propName(tail[1].expr) !== 'color' || !current(tail[1].expr.object) ||
            propName(tail[2].expr) !== 'name' || !current(tail[2].expr.object) || tail[3].lit !== ' ' ||
            tail[4].expr?.type !== 'CallExpression' || propName(tail[4].expr.callee) !== 'secondsLeft' ||
            tail[4].expr.callee.object.name !== 'EV' || tail[5].lit !== 's') return null;
        return { arg, prefix: arg.left.left, status: parts[9].expr, active: event.test,
            color: tail[1].expr, name: tail[2].expr, seconds: tail[4].expr };
    }

    function btaDailySite(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/achievements\.js$/.test(file)) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!imported('./core.js', 'send') || !imported('./core.js', 'fmt') || !imported('./i18n.js', 't')) return null;
        const entry = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id.name === 'dailyReward' && n.declaration.params[0]?.name === 'p');
        if (!entry) return null;
        const calls = [];
        walk(entry.declaration.body, n => {
            if (n.type !== 'CallExpression' || n.callee.name !== 'send' || n.arguments.length !== 2 ||
                n.arguments[0].name !== 'p') return;
            const text = n.arguments[1];
            if (text.type !== 'CallExpression' || text.callee.name !== 't' || text.arguments.length !== 4 ||
                text.arguments[0].name !== 'p' || text.arguments[1].value !== 'daily.got') return;
            const [, , amount, streak] = text.arguments;
            if (amount.type === 'CallExpression' && amount.callee.name === 'fmt' &&
                amount.arguments.length === 1 && amount.arguments[0].name === 'amount' && streak.name === 'streak' &&
                n.parent?.type === 'ExpressionStatement') calls.push(n);
        });
        return calls.length === 1 ? calls[0] : null;
    }

    function btaHiredSite(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/jobs\.js$/.test(file)) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!['send', 'pset', 'valid'].every(name => imported('./core.js', name)) ||
            !imported('./i18n.js', 't')) return null;
        const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id.name === 'jobsMenu' && n.declaration.params[0]?.name === 'p')?.declaration;
        if (!fn) return null;
        const body = fn.body.body;
        const selected = body.flatMap(n => n.declarations || []).find(d => d.id.name === 'a')?.init;
        if (selected?.type !== 'MemberExpression' || !selected.computed || selected.object.name !== 'acts' ||
            selected.property.type !== 'MemberExpression' || selected.property.object.name !== 'r' ||
            propName(selected.property) !== 'selection') return null;
        const calls = body.flatMap((n, i) => {
            const send = n.expression, write = body[i - 1]?.expression;
            if (send?.type !== 'CallExpression' || send.callee.name !== 'send' || send.arguments.length !== 2 ||
                send.arguments[0].name !== 'p' || write?.type !== 'CallExpression' || write.callee.name !== 'pset' ||
                write.arguments.length !== 3 || write.arguments[0].name !== 'p' || write.arguments[1].value !== 'job' ||
                write.arguments[2].name !== 'a') return [];
            const text = send.arguments[1];
            return btaCurrentJobArgument(text, 't', 'job.hired') === 'a' && text.arguments[0].name === 'p' ? [send] : [];
        });
        return calls.length === 1 ? calls[0] : null;
    }

    function btaDutyProvider(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/jobs\.js$/.test(file)) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!imported('./hud.js', 'addProvider') || !imported('./i18n.js', 't')) return null;
        const matches = ast.body.flatMap(({ expression: call }) => {
            if (call?.type !== 'CallExpression' || call.callee.name !== 'addProvider' || call.arguments.length !== 1) return [];
            const fn = call.arguments[0];
            if (fn.type !== 'ArrowFunctionExpression' || fn.params.length !== 1 ||
                fn.params[0].name !== 'p' || fn.body.type !== 'BlockStatement') return [];
            const [decl, guard, ret] = fn.body.body;
            const j = decl?.declarations?.[0];
            if (fn.body.body.length !== 3 || j?.id.name !== 'j' || j.init?.type !== 'CallExpression' ||
                j.init.callee.name !== 'job' || j.init.arguments[0]?.name !== 'p' ||
                guard?.type !== 'IfStatement' || ret?.type !== 'ReturnStatement') return [];
            const row = ret.argument;
            if (row?.type !== 'ObjectExpression' || row.properties.length !== 2 ||
                row.properties.find(p => propKey(p) === 'prio')?.value.value !== 1) return [];
            const text = row.properties.find(p => propKey(p) === 'text')?.value;
            return text?.type === 'BinaryExpression' && text.operator === '+' && text.left.value === '§b' &&
                btaCurrentJobArgument(text.right, 't', 'job.on_duty') === 'j' &&
                text.right.arguments[0].name === 'p' ? [row] : [];
        });
        return matches.length === 1 ? matches[0] : null;
    }

    function btaWantedSite(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/wanted\.js$/.test(file)) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!imported('./hud.js', 'notify') || !imported('./i18n.js', 't')) return null;
        const entry = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id.name === 'setWanted' && ['p', 'lvl', 'reason'].every((name, i) => n.declaration.params[i]?.name === name));
        if (!entry) return null;
        const raise = entry.declaration.body.body.find(n => n.type === 'IfStatement' &&
            n.test.type === 'BinaryExpression' && n.test.operator === '>' &&
            n.test.left.name === 'lvl' && n.test.right.name === 'before');
        if (raise?.consequent.type !== 'BlockStatement') return null;
        const localize = (n, count) => n?.type === 'CallExpression' && n.callee.name === 't' &&
            n.arguments.length === count && n.arguments[0].name === 'p';
        const matches = raise.consequent.body.flatMap(({ expression: call }) => {
            if (call?.type !== 'CallExpression' || call.callee.name !== 'notify' || call.arguments.length !== 4 ||
                call.arguments[0].name !== 'p' || call.arguments[2].value !== 4 || call.arguments[3].value !== 9) return [];
            const text = call.arguments[1];
            if (text.type !== 'BinaryExpression' || text.operator !== '+' || !localize(text.left, 3) ||
                text.left.arguments[1].value !== 'wanted.up') return [];
            const stars = text.left.arguments[2], tail = text.right;
            if (stars.type !== 'CallExpression' || propName(stars.callee) !== 'repeat' ||
                stars.callee.object.value !== '★' || stars.arguments.length !== 1 || stars.arguments[0].name !== 'lvl' ||
                tail.type !== 'ConditionalExpression' || tail.test.name !== 'reason' || tail.alternate.value !== '') return [];
            const suffix = tail.consequent;
            if (suffix.type !== 'BinaryExpression' || suffix.operator !== '+' || suffix.right.value !== ')' ||
                suffix.left.type !== 'BinaryExpression' || suffix.left.operator !== '+' ||
                suffix.left.left.value !== ' §7(' || !localize(suffix.left.right, 2)) return [];
            const reason = suffix.left.right.arguments[1];
            return reason.type === 'BinaryExpression' && reason.operator === '+' &&
                reason.left.value === 'crime.' && reason.right.name === 'reason' ? [call] : [];
        });
        return matches.length === 1 ? matches[0] : null;
    }

    function btaWantedHud(ast, file) {
        const bar = btaDutyHud(ast, file);
        if (!bar) return null;
        const notify = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id.name === 'notify')?.declaration;
        if (notify?.params.length !== 4 || notify.params[0].name !== 'p' || notify.params[1].name !== 'text' ||
            notify.params[2].left?.name !== 'seconds' || notify.params[3].left?.name !== 'prio') return null;
        const writes = notify.body.body.filter(n => n.expression?.type === 'CallExpression' &&
            propName(n.expression.callee) === 'set' && n.expression.callee.object.name === 'notes' &&
            n.expression.arguments[0]?.object?.name === 'p' && propName(n.expression.arguments[0]) === 'id' &&
            n.expression.arguments[1]?.type === 'ObjectExpression');
        const first = bar.parameter.parent.body.body.find(n => n.type === 'IfStatement' &&
            n.test.type === 'LogicalExpression' && n.test.operator === '&&' && n.test.left.name === 'n' &&
            n.consequent.expression?.type === 'CallExpression' && propName(n.consequent.expression.callee) === 'push' &&
            n.consequent.expression.callee.object.name === 'lines' && n.consequent.expression.arguments[0]?.object?.name === 'n' &&
            propName(n.consequent.expression.arguments[0]) === 'text');
        if (writes.length !== 1 || !first) return null;
        return { ...bar, notePush: first.consequent, noteParam: notify.params[3], note: writes[0].expression.arguments[1] };
    }

    // BTA6 2.7.0 source nodes and their independently verified translation-only history.
    const btaCrimeHistory = {
        en: {
            robbery: ['armed robbery', 'script.i18n.str_350'],
            car_theft: ['car theft', 'script.i18n.str_349'],
            cop_kill: ['killing an officer', 'script.i18n.str_346'],
        },
        es: {
            robbery: ['robo a mano armada', 'script.i18n.str_1275'],
            car_theft: ['robo de vehículo', 'script.i18n.str_1274'],
            cop_kill: ['matar a un agente', 'script.i18n.str_1271'],
        },
    };

    function btaDutyHud(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/hud\.js$/.test(file)) return null;
        const fn = name => ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === name &&
            n.params.length === 1 && n.params[0].name === 'p');
        const bar = fn('barText'), render = fn('renderBar');
        if (!bar || !render) return null;
        const member = (node, receiver, name) => node?.type === 'CallExpression' &&
            node.callee.type === 'MemberExpression' && node.callee.object.name === receiver && propName(node.callee) === name;
        const textProp = node => node?.type === 'MemberExpression' && node.object.name === 'r' && propName(node) === 'text';
        const loop = bar.body.body.find(n => n.type === 'ForOfStatement' && n.left.declarations?.[0]?.id.name === 'r' &&
            member(n.right, 'top', 'slice') && n.right.arguments.length === 2 &&
            n.right.arguments[0].value === 0 && n.right.arguments[1].value === 2);
        const guard = loop?.body;
        const push = guard?.consequent?.expression, test = guard?.test;
        if (guard?.type !== 'IfStatement' || guard.alternate || test.type !== 'UnaryExpression' || test.operator !== '!' ||
            !member(test.argument, 'lines', 'includes') || !textProp(test.argument.arguments[0]) ||
            !member(push, 'lines', 'push') || !textProp(push.arguments[0])) return null;
        const ret = bar.body.body.at(-1);
        if (ret?.type !== 'ReturnStatement' || !member(ret.argument, 'lines', 'join') ||
            ret.argument.arguments.length !== 1 || ret.argument.arguments[0].value !== '\n') return null;
        const args = [];
        walk(render.body, n => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'setActionBar' || n.arguments.length !== 1) return;
            const arg = n.arguments[0];
            if (arg.type === 'CallExpression' && arg.callee.name === 'barText' &&
                arg.arguments.length === 1 && arg.arguments[0].name === 'p') args.push(arg);
        });
        return args.length === 1 ? { parameter: bar.params[0], push: guard.consequent, join: ret.argument, arg: args[0] } : null;
    }

    const btaWalletIds = ['sando:bundle_1000', 'sando:bundle_500', 'sando:bundle_100', 'sando:bundle_50'];

    function btaWalletSite(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/bank\.js$/.test(file)) return null;
        const imported = (module, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === module && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!imported('./i18n.js', 't') || !imported('./i18n.js', 'itemName') ||
            !imported('./economy.js', 'DENOMS') || !imported('@minecraft/server-ui', 'ActionFormData')) return null;
        const menu = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'walletMenu')?.declaration;
        if (menu?.params[0]?.name !== 'p') return null;
        const guard = menu.body.body.find(n => n.type === 'WhileStatement' && n.body.type === 'BlockStatement' &&
            n.test.type === 'CallExpression' && n.test.callee.name === 'valid' && n.test.arguments[0]?.name === 'p');
        if (!guard) return null;
        const body = guard.body.body;
        let form = body.flatMap(n => n.declarations || []).find(d => d.id.name === 'f')?.init;
        while (form?.type === 'CallExpression' && form.callee.type === 'MemberExpression') form = form.callee.object;
        if (form?.type !== 'NewExpression' || form.callee.name !== 'ActionFormData') return null;
        const sites = [];
        for (const loop of body) {
            if (loop.type !== 'ForOfStatement' || loop.right.name !== 'DENOMS' ||
                loop.left.kind !== 'const' || loop.left.declarations[0]?.id.name !== 'd') continue;
            const guard = loop.body;
            const member = (node, name) => node?.type === 'MemberExpression' && node.object.name === 'd' && propName(node) === name;
            if (guard.type !== 'IfStatement' || guard.test.type !== 'BinaryExpression' || guard.test.operator !== '>' ||
                !member(guard.test.left, 'v') || guard.test.right.value !== 1 || guard.consequent.type !== 'BlockStatement') continue;
            for (const statement of guard.consequent.body) {
                const button = statement.expression;
                if (button?.type !== 'CallExpression' || button.callee.type !== 'MemberExpression' ||
                    button.callee.object.name !== 'f' || propName(button.callee) !== 'button' || button.arguments.length !== 1) continue;
                const arg = button.arguments[0], name = arg.arguments?.[2];
                if (arg.type === 'CallExpression' && arg.callee.name === 't' && arg.arguments.length === 3 &&
                    arg.arguments[0].name === 'p' && arg.arguments[1].value === 'wallet.break' &&
                    name?.type === 'CallExpression' && name.callee.name === 'itemName' && name.arguments.length === 2 &&
                    name.arguments[0].name === 'p' && member(name.arguments[1], 'id')) sites.push(arg);
            }
        }
        return sites.length === 1 ? sites[0] : null;
    }

    const btaFactions = ['police', 'military', 'civilians', 'merchants', 'crime', 'vipers', 'reyes', 'azules'];

    function btaReputationSite(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/factions\.js$/.test(file)) return null;
        const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
        if (!imported('./core.js', 'send') || !imported('./core.js', 'valid') || !imported('./i18n.js', 't')) return null;
        const entry = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id.name === 'addRep' && ['p', 'f', 'd'].every((name, i) => n.declaration.params[i]?.name === name));
        if (!entry) return null;
        const isPositive = node => node?.type === 'BinaryExpression' && node.operator === '>' &&
            node.left.name === 'd' && node.right.value === 0;
        const calls = [];
        walk(entry.declaration.body, n => {
            if (n.type !== 'CallExpression' || n.callee.name !== 'send' || n.arguments.length !== 2 ||
                n.arguments[0].name !== 'p' || n.parent?.type !== 'ExpressionStatement') return;
            const text = n.arguments[1];
            if (text.type !== 'CallExpression' || text.callee.name !== 't' ||
                text.arguments.length !== 4 || text.arguments[0].name !== 'p') return;
            const [, which, label, delta] = text.arguments;
            if (which.type !== 'ConditionalExpression' || !isPositive(which.test) ||
                which.consequent.value !== 'rep.up' || which.alternate.value !== 'rep.down') return;
            if (label.type !== 'CallExpression' || label.callee.name !== 't' ||
                label.arguments.length !== 2 || label.arguments[0].name !== 'p') return;
            const id = label.arguments[1];
            if (id.type !== 'BinaryExpression' || id.operator !== '+' || id.left.value !== 'fac.' || id.right.name !== 'f') return;
            if (delta.type === 'BinaryExpression' && delta.operator === '+' && delta.right.name === 'd' &&
                delta.left.type === 'ConditionalExpression' && isPositive(delta.left.test) &&
                delta.left.consequent.value === '+' && delta.left.alternate.value === '') calls.push(n);
        });
        return calls.length === 1 ? calls[0] : null;
    }

    function btaGangNameNodes(ast) {
        const declarations = ast.body.filter(n => n.type === 'ExportNamedDeclaration')
            .flatMap(n => n.declaration?.declarations || []);
        const table = declarations.find(d => d.id.name === 'GANG_NAMES' && d.init?.type === 'ObjectExpression');
        const names = (table?.init.properties || []).filter(p => propKey(p) != null && isStr(p.value));
        return new Map(names.filter(p => ['vipers', 'reyes', 'azules'].includes(propKey(p)) &&
            names.filter(other => other.value.value === p.value.value).length === 1)
            .map(p => [p.value, propKey(p)]));
    }

    // #203: labelFor also supplies a saved property. Match its entire author
    // display at the three nameTag sinks, leaving the saved string and exported
    // names alone. Never translate a partial suffix or a player-supplied name.
    NS.btaGangTagSites = function (folder, infos) {
        const file = folder + 'bta/bod.js', dictionary = folder + 'bta/i18n.js';
        const refresh = folder + 'bod/sando/warfare.js', restore = folder + 'bta/skylife.js';
        const ast = infos.get(file)?.ast, table = infos.get(dictionary)?.ast;
        if (!ast || !table || !infos.get(refresh)?.ast || !infos.get(restore)?.ast) return;
        const exported = name => ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === name)?.declaration;
        const label = exported('labelFor'), set = exported('setLabel');
        if (!label || !set || !ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './i18n.js' &&
            n.specifiers.some(s => s.imported?.name === 'STRINGS' && s.local.name === 'STRINGS'))) return;
        const values = (tree, name) => {
            const obj = tree.body.flatMap(n => n.declarations || []).find(d => d.id.name === name)?.init;
            return new Map((obj?.properties || []).filter(p => isStr(p.value)).map(p => [propKey(p),p.value.value]));
        };
        const names = btaGangNameNodes(ast), colors = values(ast,'GANG_COLOR');
        if (names.size !== 3 || new Set(names.values()).size !== 3) return;
        const fields = [], palette = [];
        for (const [node,id] of names) {
            const color = colors.get(id);
            if (!/^§[0-9a-f]$/.test(color) || !node.value.trim()) return;
            palette.push([id,color]);
            fields.push([id,node.value,file]);
        }
        for (const lang of ['EN','ES']) {
            const roles = values(table, lang);
            for (const role of ['gang','gang_leader']) {
                const value = roles.get('role.' + role);
                if (!value?.trim()) return;
                fields.push([lang + '.' + role,value,dictionary]);
            }
        }
        if (new Set(fields.map(r => r[1])).size !== fields.length) return;
        const indexed = (n,id) => n?.type === 'MemberExpression' && n.computed && n.object.name === id && n.property.name === 'g';
        const plus = n => n?.type === 'BinaryExpression' && n.operator === '+';
        const role = (n, id) => n?.type === 'CallExpression' && n.callee.name === 'L' && n.arguments[0]?.value === id;
        let matched = false;
        walk(label, n => {
            if (n.type !== 'ReturnStatement') return;
            const sum = n.argument;
            if (!plus(sum) || !indexed(sum.right,'GANG_NAMES') || !plus(sum.left) || !indexed(sum.left.left,'GANG_COLOR')) return;
            const c = sum.left.right, a = c.consequent, b = c.alternate;
            if (c.type === 'ConditionalExpression' && plus(a) && plus(b) && a.right.value === ' · ' && b.right.value === ' · ' &&
                plus(a.left) && a.left.left.value === '★ ' && role(a.left.right,'role.gang_leader') && role(b.left,'role.gang')) matched = true;
        });
        if (!matched) return;
        const call = (n,fn,id) => n?.type === 'CallExpression' && n.callee.name === fn && n.arguments[0]?.name === id;
        const stored = (n,id) => n?.type === 'CallExpression' && propName(n.callee) === 'setDynamicProperty' &&
            n.callee.object.name === id && n.arguments[0]?.value === 'bta:label';
        const savedLabel = a => {
            for (let p = a.parent; p && p.type !== 'FunctionDeclaration'; p = p.parent) {
                if (p.type !== 'BlockStatement') continue;
                const d = p.body.flatMap(s => s.declarations || []).find(d => d.id.name === 'label');
                if (d) return d.start < a.start && propName(d.init?.callee) === 'getDynamicProperty' &&
                    d.init.arguments[0]?.value === 'bta:label';
            }
            return false;
        };
        const writes = new Map(), hook = 'gangLabels_' + NS.hash6(folder);
        for (const path of [file,refresh,restore]) {
            const hits = [];
            let read = false;
            walk(infos.get(path).ast, n => {
                if (propName(n) !== 'nameTag') return;
                const a = n.parent;
                if (a.type !== 'AssignmentExpression' || a.left !== n || a.operator !== '=') { read = true; return; }
                const id = n.object.name, value = a.right;
                const block = a.parent.parent;
                const siblings = block.type === 'BlockStatement' ? block.body.map(s => s.expression) : [];
                if (path === file && a.start > set.start && a.end < set.end && call(value,'labelFor',id) &&
                    siblings.some(s => stored(s,id) && call(s.arguments[1],'labelFor',id))) hits.push(value);
                if (path === refresh && value.type === 'ConditionalExpression' && value.test.name === 'owned' &&
                    call(value.alternate,'dp',id) && value.alternate.arguments[1]?.value === 'bta:label') hits.push(value);
                if (path === restore && value.name === 'label' && savedLabel(a) &&
                    siblings.some(s => stored(s,id) && s.arguments[1]?.name === 'label')) hits.push(value);
            });
            if (read || hits.length !== 1) return;
            writes.set(path,{value:hits[0],hook,...(path === file ? {fields,palette} : {})});
        }
        return writes;
    };

    // BTA6 fills these numbered strings in t() before the display API sees them.
    // Use the existing dictionary keys and restrict the captures to the observed values.
    function collectBtaDisplayTemplates(ast, file, daily, reputation, factionNodes, hired, wallet, duty, wanted) {
        if (!/(?:^|\/)scripts\/bta\/i18n\.js$/.test(file)) return [];
        const tables = new Map();
        for (const statement of ast.body) {
            if (statement.type !== 'VariableDeclaration') continue;
            for (const { id, init } of statement.declarations) {
                if (!['EN', 'ES'].includes(id.name) || init?.type !== 'ObjectExpression') continue;
                tables.set(id.name, new Map(init.properties.filter(p => propKey(p) != null && isStr(p.value))
                    .map(p => [propKey(p), p.value])));
            }
        }
        if (!tables.has('EN') || !tables.has('ES') || !ast.body.some(n =>
            n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' &&
            n.declaration.id?.name === 't' && n.declaration.params[2]?.type === 'RestElement')) return [];

        const occurrences = new Map();
        for (const table of tables.values()) for (const node of table.values()) {
            if (!occurrences.has(node.value)) occurrences.set(node.value, []);
            occurrences.get(node.value).push(node);
        }
        const rules = [];
        for (const [language, table] of tables) {
            const [taxiText, taxiKey] = language === 'EN'
                ? ['Taxi driver', 'script.i18n.str_573'] : ['Taxista', 'script.i18n.str_1495'];
            const jobs = ['taxi', 'delivery', 'transporter', 'security', 'police']
                .filter(id => table.has('job.' + id)).map(id => {
                    const node = table.get('job.' + id);
                    const same = occurrences.get(node.value);
                    const npcRole = table.get('role.taxi_driver');
                    // In BTA6 2.7.0 the job node is registered first. The later NPC
                    // role shares that exact entry through the existing script dedupe.
                    const taxiAlias = id === 'taxi' && same.length === 2 &&
                        same[0] === node && same[1] === npcRole && node.start < npcRole.start;
                    const historicalKey = taxiAlias && node.value === taxiText ? taxiKey : null;
                    return { id, node, canOwnKey: same.length === 1 || taxiAlias, historicalKey };
                });
            for (const id of ['job.salary', 'job.current', 'hud.day']) {
                const node = table.get(id);
                const text = node?.value;
                if (!text || text.split('{0}').length !== 2 || /\{(?!0\})|[\r\n]/.test(text)) continue;
                const [head, tail] = text.split('{0}');
                if (head.trim().length < 3) continue;
                rules.push({ node, head, tail, jobs: id === 'job.current' ? jobs : null, clock: id === 'hud.day' });
            }
            for (const [enabled, id, field] of [[hired, 'job.hired', 'hiredLocale'], [duty, 'job.on_duty', 'dutyLocale']]) {
                const node = enabled && table.get(id);
                if (node && occurrences.get(node.value).length === 1 &&
                    node.value.split('{0}').length === 2 && !/\{(?!0\})|[\r\n]/.test(node.value)) {
                    rules.push({ node, jobs, [field]: language.toLowerCase() });
                }
            }
        }
        if (wanted) for (const [language, table] of tables) {
            const node = table.get('wanted.up');
            if (!node || occurrences.get(node.value).length !== 1 ||
                node.value.split('{0}').length !== 2 || /[{}\r\n]/.test(node.value.replace('{0}', ''))) continue;
            const wantedLocale = language.toLowerCase();
            const reasons = [...table].filter(([id, value]) => /^crime\.[a-z_]+$/.test(id) &&
                occurrences.get(value.value).length === 1).map(([id, value]) => {
                const reason = id.slice('crime.'.length);
                const proof = Object.hasOwn(btaCrimeHistory[wantedLocale], reason) && btaCrimeHistory[wantedLocale][reason];
                return { id: reason, node: value, historicalKey: proof?.[0] === value.value ? proof[1] : null };
            });
            rules.push({ node, wantedLocale, reasons });
        }
        if (wallet) {
            const templates = [...tables].map(([language, table]) => [language.toLowerCase(), table.get('wallet.break')]);
            if (templates.every(([, node]) => node && occurrences.get(node.value).length === 1 &&
                node.value.split('{0}').length === 2 && !/[{}\r\n]/.test(node.value.replace('{0}', '')))) {
                for (const [walletLocale, node] of templates) rules.push({ node, walletLocale });
            }
        }
        if (daily) {
            const templates = [...tables].map(([language, table]) => [language.toLowerCase(), table.get('daily.got')]);
            if (templates.every(([, node]) => node && occurrences.get(node.value).length === 1 &&
                node.value.split('{0}').length === 2 && node.value.split('{1}').length === 2 &&
                !/[{}\r\n]/.test(node.value.replace(/\{[01]\}/g, '')))) {
                for (const [dailyLocale, node] of templates) rules.push({ node, dailyLocale });
            }
        }
        if (reputation) {
            const templates = [...tables].flatMap(([language, table]) =>
                ['rep.up', 'rep.down'].map(id => [language.toLowerCase() + ':' + id, table.get(id)]));
            if (templates.every(([, node]) => node && occurrences.get(node.value).length === 1 &&
                node.value.split('{0}').length === 2 && node.value.split('{1}').length === 2 &&
                !/[{}\r\n]/.test(node.value.replace(/\{[01]\}/g, '')))) {
                for (const [reputationId, node] of templates) rules.push({ node, reputationId });
                for (const [language, table] of tables) for (const id of btaFactions) {
                    const node = table.get('fac.' + id);
                    if (node && occurrences.get(node.value).length === 1) factionNodes.set(node, language.toLowerCase() + ':' + id);
                }
            }
        }
        return rules;
    }

    function btaCurrentJobArgument(node, localizer, template = 'job.current') {
        const call = (n, count) => n?.type === 'CallExpression' && n.callee.type === 'Identifier' &&
            n.callee.name === localizer && n.arguments.length === count;
        if (!localizer || !call(node, 3) || node.arguments[1]?.value !== template) return null;
        const [player, , role] = node.arguments;
        if (!call(role, 2) || player.type !== 'Identifier' || role.arguments[0].type !== 'Identifier' ||
            player.name !== role.arguments[0].name) return null;
        const id = role.arguments[1];
        return id.type === 'BinaryExpression' && id.operator === '+' && id.left.value === 'job.' &&
            id.right.type === 'Identifier' ? id.right.name : null;
    }

    function btaHudTitleArgument(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/hud\.js$/.test(file)) return null;
        const render = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'renderPanel');
        const player = render?.params[0];
        if (player?.type !== 'Identifier') return null;
        const block = render.body.body.find(n => n.type === 'TryStatement')?.block.body;
        const title = block?.filter(n => n.type === 'VariableDeclaration' && n.kind === 'const')
            .flatMap(n => n.declarations).find(({ init }) => {
                if (init?.type !== 'ConditionalExpression' || init.alternate.name !== 'PANEL') return false;
                const panel = init.consequent;
                return panel.type === 'CallExpression' && panel.callee.name === 'panelText' &&
                    panel.arguments.length === 1 && panel.arguments[0].name === player.name;
            });
        if (title?.id.type !== 'Identifier') return null;
        for (const statement of block) {
            const call = statement.expression;
            if (call?.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' ||
                propName(call.callee) !== 'setTitle') continue;
            const display = call.callee.object;
            const arg = call.arguments[0];
            if (display.type === 'MemberExpression' && propName(display) === 'onScreenDisplay' &&
                display.object.name === player.name && arg?.name === title.id.name) return arg;
        }
        return null;
    }

    function sandoFormEntry(node, dictionary) {
        const name = node.parent && propKey(node.parent);
        const table = node.parent?.parent?.parent?.parent;
        if (!name || table?.parent?.id?.name !== dictionary) return null;
        return /^(sando\.ui\.(?:status$|neutral\.body$|owned_by$|none$|btn\.|role\.|order\.|stance\.)|sando\.team\.|ext\.rank\.(?:[0-4]$|status$|next$|max$)|w\.)/.test(name) ? name : null;
    }

    function sandoNoCommanderSource(ast, key) {
        const dictionary = ast.body.filter(node => node.type === 'ExportNamedDeclaration' &&
            node.declaration?.type === 'VariableDeclaration')
            .flatMap(node => node.declaration.declarations).find(node => node.id.name === 'STR')?.init;
        const field = (table, name) => table?.type === 'ObjectExpression'
            ? table.properties.find(prop => propKey(prop) === name)?.value : null;
        const en = field(field(dictionary, 'en'), key), es = field(field(dictionary, 'es'), key);
        return isStr(en) && isStr(es) ? new Map([['en_US', en.value], ['es_ES', es.value]]) : null;
    }

    function sandoSoldierFormSites(ast, file) {
        if (!/(?:^|\/)scripts\/bod\/sando\/warfare\.js$/.test(file)) return null;
        const fn = name => ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
        const proxy = fn('LF'), menu = fn('openSoldierMenu');
        const dictionary = ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './lang.js' &&
            n.specifiers.some(spec => spec.imported?.name === 'STR' && spec.local.name === 'STR'));
        if (!dictionary || !proxy || !menu || proxy.params.length !== 2 ||
            proxy.params[0].name !== 'p' || proxy.params[1].name !== 'form') return null;
        const delegates = [], forms = [];
        walk(proxy.body, n => {
            if (n.type === 'CallExpression' && n.callee.name === 'R' && n.arguments.length === 2 &&
                n.arguments[0].name === 'p' && n.arguments[1].name === 'a' &&
                n.parent?.type === 'ConditionalExpression' && n.parent.consequent === n) delegates.push(n.callee);
        });
        walk(menu.body, n => {
            if (n.type === 'CallExpression' && n.callee.name === 'LF' && n.arguments.length === 2 &&
                n.arguments[0].name === 'player' && n.arguments[1].type === 'NewExpression' &&
                n.arguments[1].callee.name === 'ActionFormData') forms.push(n.arguments[1]);
        });
        return delegates.length === 1 && forms.length ? { parameter: proxy.params[1], delegate: delegates[0], forms } : null;
    }

    function btaShopNameNodes(ast, file) {
        const names = new Map();
        if (!/(?:^|\/)scripts\/bta\/i18n\.js$/.test(file)) return names;
        for (const n of ast.body) for (const d of n.declarations || []) {
            const kind = d.id.name;
            if (!['NAMES', 'SNACK_ES'].includes(kind) || d.init?.type !== 'ObjectExpression') continue;
            for (const p of d.init.properties) {
                const prop = propKey(p);
                if (!prop) continue;
                const id = kind === 'SNACK_ES' ? 'sando:' + prop : prop;
                const values = kind === 'NAMES' && p.value.type === 'ArrayExpression' ? p.value.elements : [p.value];
                values.forEach((node, index) => {
                    if (!isStr(node)) return;
                    const wallet = kind === 'NAMES' && values.length === 2 && values.every(isStr) && btaWalletIds.includes(id)
                        ? index : null;
                    names.set(node, { id, label: node.value, key: null, wallet, snack: kind === 'SNACK_ES' });
                });
            }
        }
        return names;
    }

    // #408: a bilingual export may have used an entity label in place of
    // a script slot. Match the original ID, both sides of the source table
    // and the menu layout before sharing that label again.
    NS.btaChoiceSlots = (ast, name, languages) => {
        const init = key => ast.body.map(n => n.declaration || n)
            .flatMap(n => n.declarations || []).find(d => d.id.name === key)?.init;
        const field = (obj, id) => obj?.properties?.find(p => propKey(p) === id)?.value;
        const zh = languages.get('zh_CN')?.map;
        const labels = new Map(), shared = new Map();
        const share = (i, id, source, locale) => {
            const key = 'entity.' + id + '.name';
            if (!source || !zh?.get(key) || languages.get(locale)?.map.get(key) !== source) return;
            for (const [lang, { map }] of languages) if (lang.startsWith(locale.slice(0, 3)) &&
                map.has(key) && map.get(key) !== source) return;
            shared.set(i, key);
        };
        if (name === 'core') {
            const ball = field(init('BALL_TRAITS'), 'sando:trionda_2026');
            const caption = field(ball, 'nameEn')?.value;
            if (!caption || caption !== field(ball, 'name')?.value) return;
            const kit = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
                n.declaration?.id?.name === 'prettyKit')?.declaration;
            if (kit?.type !== 'FunctionDeclaration') return;
            const names = kit.body.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'special')?.init;
            const teams = ['fc_barcelona','ac_milan','inter_milan','real_madrid','atletico_madrid',
                'manchester_city','manchester_united','borussia_dortmund','bayern_munich',
                'south_korea','south_africa','ivory_coast','cape_verde','new_zealand','saudi_arabia'];
            teams.forEach((id, j) => labels.set(j + 7, field(names, id)?.value));
            labels.set(3, caption);
            const white = field(init('BALL_TRAITS'), 'sando:champions_league_ball');
            const black = field(init('BALL_TRAITS'), 'sando:champions_league_black_ball');
            labels.set(4, field(white, 'name')?.value);
            labels.set(5, field(black, 'name')?.value);
            labels.set(6, field(black, 'nameEn')?.value);
            share(3, 'sando:trionda_2026', caption, 'en_US');
            return { length:24, labels, shared };
        }
        const casino = init('CASINO')?.elements, shops = init('SHOP_KINDS')?.elements, types = init('TYPES');
        if (!casino || !shops || !types) return;
        const pair = (i, list, id, link = false) => {
            const row = list.find(n => n?.elements?.[0]?.value === id)?.elements;
            for (const [j, locale] of ['en_US','es_ES'].entries()) {
                const source = row?.[j+1]?.value;
                labels.set(i+j, source);
                if (link) share(i+j, id, source, locale);
            }
        };
        pair(16, shops, 'bank');
        pair(18, shops, 'hospital');
        pair(20, shops, 'jobs');
        pair(23, shops, 'dispatcher');
        pair(25, casino, 'sando:npc_cashier');
        pair(27, casino, 'sando:npc_gambler', true);
        pair(29, casino, 'sando:npc_manager');
        pair(31, casino, 'sando:npc_receptionist', true);
        pair(33, casino, 'sando:npc_exchange');
        for (const [i, id] of [[35,'civ'],[37,'merchant'],[51,'casino'],[53,'dancers'],[55,'fans']]) {
            const row = field(types, id)?.elements;
            labels.set(i, row?.[0]?.value);
            if (id !== 'merchant') labels.set(i+1, row?.[1]?.value);
        }
        share(53, 'sando:dancers', labels.get(53), 'en_US');
        return { length:78, labels, shared };
    };

    // #399: sendTo emits two prompts in each language. Hospital shares a
    // single literal across both branches. Keep those roles when a line is lost.
    NS.btaCityHistory = (ast, history, en) => {
        const fn = ast?.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'sendTo')?.declaration;
        if (!fn || fn.params.map(p => p.name).join(',') !== 'p,type,after') return [];
        const fromCore = name => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './core.js' &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        if (!fromCore('worldLang') || !fromCore('send')) return [];
        const plus = n => n?.type === 'BinaryExpression' && n.operator === '+';
        const branch = (n, prefix, station, suffix) => {
            const site = n?.left?.right, test = site?.test;
            return plus(n) && plus(n.left) && n.left.left.value === prefix && n.right.value === suffix &&
                site.type === 'ConditionalExpression' && test.operator === '===' && test.left.name === 'type' &&
                test.right.value === 'police' && site.consequent.value === station && site.alternate.value === 'Hospital';
        };
        const calls = [];
        walk(fn.body, n => {
            if (n.type !== 'CallExpression' || n.callee.name !== 'send' || n.arguments.length !== 2 ||
                n.arguments[0].name !== 'p') return;
            const text = n.arguments[1], choice = text.right, test = choice?.test;
            if (plus(text) && text.left.value === '§e' && choice.type === 'ConditionalExpression' &&
                test.operator === '===' && test.left.type === 'CallExpression' && test.left.callee.name === 'worldLang' &&
                !test.left.arguments.length &&
                test.right.value === 'es' && branch(choice.consequent, 'Coloca un bloque place de ', 'Policía', ' en tu ciudad.') &&
                branch(choice.alternate, 'Place a ', 'Police', ' place block in your city.')) calls.push(choice);
        });
        if (calls.length !== 1) return [];
        const labels = n => {
            const site = n.left.right, names = [site.consequent.value, site.alternate.value];
            return [...names.map(name => n.left.left.value + name + n.right.value), ...names];
        };
        const [site] = calls;
        const rows = [...labels(site.consequent), ...labels(site.alternate).slice(0, 3)]
            .map((source, i) => ['script.city2.str' + (i ? '_' + i : ''), source]);
        if (!rows.some(([k]) => history.has(k)) || !rows.some(([k]) => !history.has(k) && !en?.has(k)) ||
            rows.some(([k, s]) => en?.has(k) && en.get(k) !== s)) return [];
        return rows;
    };

    // #397: a gap in translation-only NAMES exports can let a drink claim
    // a weapon slot (or the reverse). Bind the original ID and both spellings
    // before alignment. Do not infer ownership from a translated caption.
    NS.btaProductHistory = (ast, file, shops, history, en) => {
        if (!ast || !shops) return [];
        const products = [
            ['sando:cocktail', [2112, 'Cocktail'], [2113, 'Cóctel']],
            ['sando:energy_drink', [2114, 'Energy drink'], [2115, 'Bebida energética']],
            ['sando:combat_knife', [2116, 'Combat knife'], [2117, 'Cuchillo de combate']],
            ['sando:rifle_m4a1', [2118, 'M4A1 rifle'], [2119, 'Rifle M4A1']],
        ];
        const rows = products.flatMap(([, ...pair]) => pair.map(([i, label]) => ['script.i18n.str_' + i, label]));
        if (!rows.some(([key]) => !history.has(key) && !en?.has(key)) ||
            !rows.some(([key]) => history.has(key)) ||
            rows.some(([key, label]) => en?.has(key) && en.get(key) !== label)) return [];
        const site = btaShopButtonSites(shops, file.replace(/i18n\.js$/, 'shops.js'));
        if (!site) return [];
        const names = [...btaShopNameNodes(ast, file).values()];
        for (const [id, ...pair] of products) {
            const own = names.filter(n => n.id === id && !n.snack);
            if (!site.ids.includes(id) || own.length !== 2 || pair.some(([, label], i) =>
                own[i].label !== label || names.filter(n => n.label === label).length !== 1)) return [];
        }
        return rows;
    };

    // #394: the bilingual export used same-ID item/block keys for these
    // literals. Replay only that decision, not a match by translated text.
    NS.btaCatalogAliases = (ast, file, shops, languages, history, marker) => {
        if (!ast || !shops) return [];
        const bilingual = languages.get('en_US')?.raw?.includes(marker);
        // A full script history has its own M79, office chair and pastry
        // rows. Do not override that table or a single missing translation.
        if ([2129, 2157, 2199].some(i => history.has('script.i18n.str_' + i))) return [];
        const notes = NS.langNotes(languages.get('zh_CN')?.raw, marker);
        const prior = ['item.sando:m79', 'tile.bta:office_chair.name'];
        const known = key => /^\t# LFMC shop (?:auto=|manual$)/.test(notes.get(key + '.lfmc_shop_name')?.tail);
        if (!prior.every(known)) return [];
        const site = btaShopButtonSites(shops, file.replace(/i18n\.js$/, 'shops.js'));
        if (!site) return [];
        const originals = new Map([...languages].filter(([l]) => /^(en|es)_/.test(l))
            .map(([l, table]) => [l, NS.parseLang(table.raw.split(marker, 1)[0])]));
        const spanish = [...originals].filter(([l]) => l.startsWith('es_')).map(([, m]) => m);
        const sources = [...originals.values()], matches = new Map(), verified = new Set();
        for (const [node, { id, label, snack }] of btaShopNameNodes(ast, file)) {
            if (!site.ids.includes(id)) continue;
            const keys = ['item.' + id, 'item.' + id + '.name', 'tile.' + id + '.name']
                .filter(k => sources.some(table => table.get(k) === label));
            if (keys.length === 1) {
                verified.add(keys[0]);
                if (!bilingual) matches.set(node, keys[0]);
            }
            // If an exported food has lost its Spanish item row, SNACK_ES
            // still identifies it. Do not allocate a vacant merchant slot.
            const item = 'item.' + id;
            if (bilingual && snack && !keys.length && known(item) && originals.get('en_US')?.has(item) &&
                spanish.length && spanish.every(table => !table.has(item))) matches.set(node, item);
        }
        return prior.every(key => verified.has(key)) ? matches : [];
    };

    function btaShopButtonSites(ast, file) {
        if (!/(?:^|\/)scripts\/bta\/shops\.js$/.test(file)) return null;
        const menu = ast.body.map(n => n.declaration ?? n).find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'openShop');
        const catalog = ast.body.flatMap(n => (n.declaration ?? n).declarations || [])
            .find(d => d.id.name === 'SHOPS' && d.init?.type === 'ObjectExpression');
        if (!menu || !catalog || !ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './i18n.js' &&
            n.specifiers.some(spec => spec.imported?.name === 'itemName' && spec.local.name === 'itemName'))) return null;
        const bindings = menu.body.body.flatMap(n => n.declarations || []);
        const items = bindings.find(d => d.id.name === 'items')?.init;
        let form = bindings.find(d => d.id.name === 'f')?.init;
        while (form?.type === 'CallExpression' && form.callee.type === 'MemberExpression') form = form.callee.object;
        if (items?.type !== 'MemberExpression' || propName(items) !== 'items' ||
            form?.type !== 'NewExpression' || form.callee.name !== 'ActionFormData') return null;
        const buy = btaShopListButton(menu, 'items', '  -  ');
        if (!buy) return null;
        const ids = new Set();
        for (const p of catalog.init.properties) {
            const items = p.value?.properties?.find(x => propKey(x) === 'items')?.value;
            for (const row of items?.elements || []) {
                const id = row?.elements?.[0];
                if (isStr(id)) ids.add(id.value);
            }
        }
        return { ...buy, ids: [...ids] };
    }

    function btaShopListButton(menu, list, separator) {
        const sites = [];
        for (const loop of menu.body.body) {
            if (loop.type !== 'ForOfStatement' || loop.right.name !== list || loop.body.type !== 'BlockStatement') continue;
            const [item] = loop.left.declarations || [];
            const id = item?.id.elements?.[0]?.name;
            if (!id) continue;
            const label = loop.body.body.flatMap(n => n.declarations || []).find(d => {
                const v = d.init;
                return d.id.name === 'txt' && v?.type === 'TemplateLiteral' &&
                    v.quasis.length === 3 && v.quasis.map(q => q.value.cooked).join('|') === '|' + separator + '|';
            })?.init;
            const [name, price] = label?.expressions || [];
            if (name?.type !== 'CallExpression' || name.callee.name !== 'itemName' ||
                name.arguments.length !== 2 || name.arguments[1].name !== id ||
                price.type !== 'CallExpression' || price.callee.name !== 'fmt') continue;
            if (list === 'sellable' && (name.arguments[0]?.name !== 'p' || item.id.elements[1] ||
                item.id.elements[2]?.name !== 'back' || price.arguments.length !== 1 || price.arguments[0].name !== 'back')) continue;
            const uses = [];
            let references = 0;
            walk(loop.body, n => {
                if (n.type === 'Identifier' && n.name === 'txt') references++;
                if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' &&
                    n.callee.object.name === 'f' && propName(n.callee) === 'button' && n.arguments[0]?.name === 'txt') {
                    uses.push(n.arguments[0]);
                }
            });
            if (uses.length === 2 && references === 3) sites.push({ label, id, name, price, uses });
        }
        return sites.length === 1 ? sites[0] : null;
    }

    // #409: "Equipo" is also the Spanish name of a team. Select by
    // merchant ID at the option button, never by shared text alone.
    function btaEquipmentButton(ast, src, casino = false) {
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.async && n.id?.name === 'editMenu');
        if (!fn || fn.params.map(n => n.name).join(',') !== 'p,b') return;
        const init = (body, name) => body.flatMap(n => n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === name)?.init;
        const rows = init(ast.body, 'SHOP_KINDS')?.elements;
        const equipment = rows?.filter(n => n?.elements?.[0]?.value === 'equipment');
        if (equipment?.length !== 1 || equipment[0].elements.length !== 3 ||
            equipment[0].elements[1]?.value !== 'Equipment' || equipment[0].elements[2]?.value !== 'Equipo') return;
        if (!ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server-ui' &&
            n.specifiers.some(s => s.imported?.name === 'ActionFormData' && s.local.name === 'ActionFormData'))) return;
        const compact = n => n && src.slice(n.start, n.end).replace(/\s/g, '');
        for (const branch of fn.body.body) {
            if (branch.type !== 'IfStatement' || branch.consequent.type !== 'BlockStatement') continue;
            const body = branch.consequent.body, options = init(body, 'opts');
            if (options?.type !== 'ConditionalExpression' || options.test.operator !== '===' ||
                options.test.left.name !== 'type' || options.test.right.value !== 'merchant' ||
                compact(options.consequent) !== 'SHOP_KINDS.map((x)=>[x[0],T(x[1],x[2])])') continue;
            let form = init(body, 'sf');
            while (form?.type === 'CallExpression' && form.callee.type === 'MemberExpression') form = form.callee.object;
            if (form?.type !== 'NewExpression' || form.callee.name !== 'ActionFormData') continue;
            const loop = body.find(n => n.type === 'ForOfStatement' && n.right.name === 'opts');
            const call = loop?.body.expression;
            if (loop?.left.kind !== 'const' || loop.left.declarations[0]?.id.name !== 'o' ||
                call?.type !== 'CallExpression') continue;
            if (!casino && compact(call) === 'sf.button(o[1])') return call.arguments[0];
            if (!casino || compact(options.alternate?.alternate) !== 'CASINO.map((x)=>[x[0],T(x[1],x[2])])' ||
                compact(call.callee) !== 'sf.button' || call.arguments.length !== 1) continue;
            const arg = call.arguments[0], rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(src)?.[1];
            if (!rt) continue;
            if (compact(arg) === rt+'.M(o[1])' || compact(arg) ===
                '(label=>type==="merchant"&&o[0]==="equipment"&&label==="Equipo"?{"rawtext":[{"translate":"script.npcpoints.str_9"}]}:'+
                rt+'.M(label))(o[1])') return arg;
        }
    }

    // #397: apply the existing item route only to the filtered resale menu.
    // Keep the two icon paths and the payout expression owned by this loop.
    function btaSellButtonSite(ast) {
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.async && n.id?.name === 'sellMenu');
        if (!fn || fn.params.map(n => n.name).join(',') !== 'p,kind,s') return null;
        const bindings = fn.body.body.flatMap(n => n.declarations || []);
        const source = bindings.find(d => d.id.name === 'sellable')?.init;
        const filter = source?.type === 'CallExpression' && source.callee;
        const predicate = source?.arguments?.[0];
        if (predicate?.type !== 'ArrowFunctionExpression' || predicate.params.length !== 1 ||
            predicate.params[0].elements?.[0]?.name !== 'id' || predicate.params[0].elements?.[2]?.name !== 'back') return null;
        let form = bindings.find(d => d.id.name === 'f')?.init;
        while (form?.type === 'CallExpression' && form.callee.type === 'MemberExpression') form = form.callee.object;
        if (propName(filter) !== 'filter' || propName(filter.object) !== 'items' || filter.object.object.name !== 's' ||
            form?.type !== 'NewExpression' || form.callee.name !== 'ActionFormData') return null;
        return btaShopListButton(fn, 'sellable', '  +');
    }

    function buildRuntime(rtName, globalKey) {
        return `const ${rtName} = (() => {
  const g = globalThis, K = ${JSON.stringify(globalKey)};
  if (g[K]) return g[K];
  const m = new Map(), p = [], cache = new Map(), FUZZY_MAX = 600;
  const esc = (s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
  const T = (v) => {
    if (v !== null && typeof v === "object") return v;
    const s = String(v);
    return lookup(s) || { text: s };
  };
  // 多行文本按“每行去掉首尾空白”再比一次（代码常先 trim 每行再显示）
  const N = (s) => s.split("\\n").map((l) => l.trim()).join("\\n");
  let upper = null;   // 全大写 → 键（第一次用到时才建；登记新文字时清掉重建）
  // 占位符里还剩多少字母。颜色码里的字母（§a）不算。
  const lettersOf = (s) => (String(s).replace(/\\u00a7./g, "").match(/\\p{L}/gu) || []).length;
  const residue = (n) => {
    if (n == null) return 0;
    if (typeof n === "string") return lettersOf(n);
    if (Array.isArray(n)) { let c = 0; for (const x of n) c += residue(x); return c; }
    if (typeof n.text === "string") return lettersOf(n.text);
    if (Array.isArray(n.rawtext)) return residue(n.rawtext);
    if (n.with) return residue(n.with);
    return 0;
  };
  let patDepth = 0;
  const numbered = [];
  const regNumbered = (rules) => {
    for (const [key, head, tail, labels, clock] of rules) {
      if (labels && !labels.length) continue;
      const frame = clock ? "((?:§r§r§r)?§f[0-9]{2}:[0-9]{2}  §7|(?:§.)*)" : "((?:§.)*)";
      // Previously generated registrations stored role names without their identities.
      const jobs = labels && Array.isArray(labels[0]) ? labels : null;
      const slot = labels ? (jobs ? jobs.map(([, name]) => name) : labels).map(esc).join("|") : "[0-9]+";
      numbered.push([key, new RegExp("^" + frame + esc(head) + "(" + slot + ")" + esc(tail) + "((?:§.)*)$"), jobs]);
    }
    cache.clear();
  };
  const numberedLine = (s, jobId) => {
    if (s.length > 160 || s.includes("\\n")) return null;
    for (const [key, re, labels] of numbered) {
      if (Boolean(labels) !== (jobId !== undefined)) continue;
      const match = re.exec(s);
      if (!match) continue;
      const [, prefix, arg, suffix] = match;
      const role = labels?.find(([id, name]) => id === jobId && name === arg);
      if (jobId !== undefined && !role) continue;
      const nameKey = role?.[2];
      const result = [{ translate: key, with: { rawtext: [nameKey ? { translate: nameKey } : { text: arg }] } }];
      if (prefix) result.unshift({ text: prefix });
      if (suffix) result.push({ text: suffix });
      return result;
    }
    return null;
  };
  // #177: distinguish the player slot from translatable subjects, even for a name matching a registered ability.
  const powerLimit = (lits) => lits?.length === 3 && lits[0] === "\\u00a7c" && lits[1] === " is at the max power limit (" &&
    lits[2] === "). \\u00a77Remove one first, or raise the cap in Supes Config.";
  const one = (s) => {
    let k = m.get(s);
    if (k) return [{ translate: k }];
    if (s.indexOf("\\n") >= 0 && (k = m.get(N(s)))) return [{ translate: k }];
    const mm = /^((?:\\u00a7.|\\s)*)([\\s\\S]*?)((?:\\u00a7.|\\s)*)$/.exec(s);
    if (mm && mm[2] !== s && (k = m.get(mm[2]))) {
      const r = [{ translate: k }];
      if (mm[1]) r.unshift({ text: mm[1] });
      if (mm[3]) r.push({ text: mm[3] });
      return r;
    }
    if (numbered.length) {
      const r = numberedLine(s);
      if (r) return r;
    }
    // 全大写显示的标题（"EXPLOSIVE SNEEZES"、ability.toUpperCase()）：按不分大小写再找一次
    const up = mm ? mm[2] : s;
    if (up.length < 120 && /\\p{Lu}/u.test(up) && up === up.toUpperCase() && up !== up.toLowerCase()) {
      if (!upper) { upper = new Map(); for (const [t, kk] of m) { const u = t.toUpperCase(); if (u !== t && !upper.has(u)) upper.set(u, kk); } }
      if ((k = upper.get(up))) {
        const r = [{ translate: k }];
        if (mm && mm[1]) r.unshift({ text: mm[1] });
        if (mm && mm[3]) r.push({ text: mm[3] });
        return r;
      }
    }
    // 下面是模糊匹配：太长、或去掉颜色码和图标字形后没有字母的（小地图、进度条这类字形画）直接放弃，
    // 否则每 tick 刷新的长字符串会让正则回溯卡死脚本（Watchdog hang）
    if (!/\\p{L}/u.test(s.replace(/\\u00a7./g, "").replace(/[\\ue000-\\uf8ff]/g, ""))) return null;
    // 太长的（整页说明拼起来的）只试占位符少的句式：字面片段先排除，正则回溯有限
    const long = s.length > FUZZY_MAX;
    const pat = (t) => {
      // 最长的句式如果以占位符开头，会把更具体的句子吞进参数（"- Goal:" + 整句目标）。
      // 这种匹配留下成句的原文时，继续找以文字开头的句式。普通句式仍用第一条（最长）匹配。
      const score = patDepth < 2;
      patDepth++;
      try {
        let best = null, bestR = 1e9;
        for (const [pk, re, , ord, lits] of p) {
          if (long && lits.length > 4) continue;
          const last = lits[lits.length - 1];
          if (!t.startsWith(lits[0]) || !t.endsWith(last)) continue;
          let at = lits[0].length, ok = true;
          for (let i = 1; i < lits.length - 1; i++) { if (!lits[i]) continue; const j = t.indexOf(lits[i], at); if (j < 0) { ok = false; break; } at = j + lits[i].length; }
          if (!ok || at > t.length - last.length) continue;
          const x = re.exec(t);
          if (!x) continue;
          let caps = x.slice(1);
          if (ord && ord.length) { const a = []; ord.forEach((g, i) => { if (a[g - 1] === undefined) a[g - 1] = caps[i]; }); for (let i = 0; i < a.length; i++) if (a[i] === undefined) a[i] = ""; caps = a; }
          // "- Goal: %s." 的句号是字面量，里面的目标句自己也以句号结尾，对不上。句号改算进参数再试一次。
          const args = caps.map((cap, i) => {
            if (i === 0 && powerLimit(lits)) return { text: cap };
            const next = lits[i + 1];
            if (next && /^[.!?]+$/.test(next)) {
              const withDot = T(cap + next), plain = T(cap);
              if (residue(withDot) < residue(plain)) return withDot;
            }
            return T(cap);
          });
          const result = [{ translate: pk, with: { rawtext: args } }];
          if (!score) return result;
          const r = residue(result);
          if (r === 0) return result;
          const openLead = !/\\p{L}/u.test(lits[0]);
          // 单行以文字开头：留下的只是一个短名字时，最长句式就是最具体的。
          // 留下整句（"- Goal: %s." 把句号算进字面量，里面的目标句对不上）就继续找能译完的。
          if (!openLead && r <= (t.indexOf("\\n") < 0 ? 12 : 40)) return result;
          if (r < bestR) { best = result; bestR = r; }
        }
        if (best && t.indexOf("\\n") >= 0 && bestR > 40) return null;
        return best;
      } finally { patDepth--; }
    };
    // 句式按 ASCII 化的写法再比一次（作者把 · → — 换掉了，如 "Unstable Sneeze - Practice 1"）：只在原样找不到时用
    const patF = (t) => {
      if (!pf) pf = p.map(([pk, , , ord, lits]) => { const fl = lits.map(G); return [pk, new RegExp("^" + fl.map(esc).join(fl.some((x) => x.indexOf("\\n") >= 0) ? "([\\s\\S]*?)" : "([^\\n]*?)") + "$"), ord, fl]; });
      // 只用于去掉了颜色码的文字（中间还有颜色码的，说明没被 ASCII 化过，别放宽）
      if (/§/.test(t.replace(/^(?:§.)+|(?:§.)+$/g, ""))) return null;
      const g = G(t);
      if (g === t && !/[-'"]/.test(t)) return null;
      for (const [pk, re, ord, fl] of pf) {
        if (long && fl.length > 4) continue;
        if (!g.startsWith(fl[0]) || !g.endsWith(fl[fl.length - 1])) continue;
        const x = re.exec(g);
        if (!x) continue;
        let caps = x.slice(1);
        if (ord && ord.length) { const a = []; ord.forEach((gi, i) => { if (a[gi - 1] === undefined) a[gi - 1] = caps[i]; }); for (let i = 0; i < a.length; i++) if (a[i] === undefined) a[i] = ""; caps = a; }
        return [{ translate: pk, with: { rawtext: caps.map(T) } }];
      }
      return null;
    };
    // 整句已经登记过，短句式却从词的中间切开（"%s power" 吃掉 "About your power"，"%s unlocked from this power" 吃掉 "Not unlocked from this power"）
    const suffixKey = (t) => {
      let best = null;
      const take = (i) => {
        if (i < 0 || i >= t.length) return;
        if (i > 0) {
          const c = t[i - 1];
          if (c !== " " && c !== "\\n" && c !== ">" && !(i >= 2 && t[i - 2] === "\\u00a7")) return;
        }
        const suf = t.slice(i);
        if (suf.length < 8 || !/\\p{L}/u.test(suf)) return;
        const kk = m.get(suf);
        if (kk && (!best || suf.length > best[0])) best = [suf.length, i, kk];
      };
      take(0);
      for (let i = 0; i < t.length; i++) {
        if (t[i] === " " || t[i] === "\\n" || t[i] === ">") take(i + 1);
        if (t[i] === "\\u00a7") take(i + 2);
      }
      return best;
    };
    const glued = cover(s);
    if (glued && residue(glued) === 0) return glued;
    let r = pat(s);
    if ((!r || residue(r) > 0) && !(glued && residue(glued) === 0)) {
      const suf = suffixKey(s);
      if (suf) {
        const pre = s.slice(0, suf[1]);
        const bare = pre.replace(/\\u00a7./g, "");
        if (!/\\p{L}/u.test(bare)) r = (pre ? [{ text: pre }] : []).concat([{ translate: suf[2] }]);
        else {
          const head = one(pre);
          if (head && residue(head) === 0) r = head.concat([{ translate: suf[2] }]);
        }
      }
    }
    // 整句前面还有颜色码（"§f- Goal: …"）。以占位符开头的句式不等颜色码，会把 "- Goal:" 吞进参数。
    // 去掉两端颜色码再对一次，留下的原文更少就用那条。
    if (r && residue(r) > 0 && mm && mm[2] && mm[2] !== s) {
      const inner = pat(mm[2]);
      if (inner && residue(inner) < residue(r)) {
        r = inner.slice();
        if (mm[1]) r.unshift({ text: mm[1] });
        if (mm[3]) r.push({ text: mm[3] });
      }
    }
    if (glued && (!r || residue(glued) < residue(r))) return glued;
    if (r) return r;
    // "Poison … · 30s"：奖品说明后面再拼持续时间。整句对不上时，先翻译前面的说明。
    const dur = /^(.*\\S)( · \\d+(?:\\.\\d+)?s)$/.exec(s);
    if (dur) {
      const head = one(dur[1]);
      if (head && residue(head) === 0) return head.concat([{ text: dur[2] }]);
    }
    // "About your power (continued)"：续页只在标题后面加了括号，原标题已经登记
    const cont = /^(.*\\S) \\(continued\\)$/.exec(s);
    if (cont) {
      const head = one(cont[1]);
      if (head && residue(head) === 0) {
        const tail = m.get("(continued)");
        return head.concat([tail ? { translate: tail } : { text: " (continued)" }]);
      }
    }
    const plus = /^\\+ §r([\\s\\S]+)$/.exec(s);
    if (plus) {
      const head = one(plus[1]);
      if (head && head.some((e) => e && e.translate)) return [{ text: "+ §r" }, ...head];
    }
    // "§8|||||||||| §7LOCKED"：进度条后面的状态词。前面没有单词时，把这个词换成译文。
    const tailWord = /((?:\\u00a7.)*)([A-Za-z]{4,16})$/.exec(s);
    if (tailWord && m.get(tailWord[2])) {
      const pre = s.slice(0, s.length - tailWord[0].length);
      if (!/\\p{L}/u.test(pre.replace(/\\u00a7./g, ""))) {
        const els = [];
        if (pre) els.push({ text: pre });
        if (tailWord[1] && !pre.endsWith(tailWord[1])) els.push({ text: tailWord[1] });
        els.push({ translate: m.get(tailWord[2]) });
        return els;
      }
    }
    if (long) return null;
    // 前面带序号（"01  Unstable Sneeze · Practice 1"）：序号原样，后面的整句再找
    const ix = /^((?:\\u00a7.)*\\d{1,3}[\\s.)]+)(\\S[^\\n]*)$/.exec(s);
    if (ix && /\\p{L}/u.test(ix[2])) {
      const kk = m.get(ix[2]);
      const r5 = kk ? [{ translate: kk }] : (pat(ix[2]) || patF(ix[2]));
      if (r5) return [{ text: ix[1] }, ...r5];
    }
    // 句式两端多了颜色码（如 "§c" + reason）
    if (mm && mm[2] !== s && mm[2] && (r = pat(mm[2]))) {
      if (mm[1]) r.unshift({ text: mm[1] });
      if (mm[3]) r.push({ text: mm[3] });
      return r;
    }
    // 数值 + 名称（如 "+2.5 skill xp"、"12 xp"）：名称认识时只翻名称，数字和符号原样保留
    const nm = /^((?:\\u00a7.|[\\s\\d+\\-.,%:\\/()\\ue000-\\uf8ff])*)([\\s\\S]*?)((?:\\u00a7.|[\\s\\d+\\-.,%:\\/()\\ue000-\\uf8ff])*)$/.exec(s);
    if (nm && nm[2] && nm[2] !== s && /\\d/.test(nm[1] + nm[3]) && (k = m.get(nm[2]))) {
      const r3 = [{ translate: k }];
      if (nm[1]) r3.unshift({ text: nm[1] });
      if (nm[3]) r3.push({ text: nm[3] });
      return r3;
    }
    // 颜色码被代码替换过（如浅色背景下把 §7 换成 §8）：忽略颜色码再比一次，用原文的颜色
    const core = mm ? mm[2] : s;
    const sf = F(core);
    if (sf && /[^\\s\\d\\p{P}]/u.test(sf)) {
      if (!cf) { cf = new Map(); for (const [t, kk] of m) { const f = F(t); if (f && !cf.has(f)) cf.set(f, kk); } }
      if ((k = cf.get(sf))) {
        const r2 = [{ translate: k }];
        // 原文自带颜色码，两端只补回空白
        const w1 = mm ? F2(mm[1]) : "", w3 = mm ? F2(mm[3]) : "";
        if (w1) r2.unshift({ text: w1 });
        if (w3) r2.push({ text: w3 });
        return r2;
      }
    }
    // "标签: 数值"（"Hit radius: 1.25 blocks"）：标签认识时翻译标签，后面的数值部分能找到就一起换
    const lv = /^((?:\\u00a7.)*)([^:\\n]{2,40}?)(\\s*[:：]\\s*)([^\\n]+)$/.exec(s);
    if (lv && (k = m.get(lv[2].trim()))) {
      const r4 = [{ translate: k }, { text: lv[3] }];
      if (lv[1]) r4.unshift({ text: lv[1] });
      const rest = m.get(lv[4]);
      if (rest) r4.push({ translate: rest });
      else {
        const uv = /^(\\s*\\d+(?:\\.\\d+)?)(\\s+)([A-Za-z][A-Za-z ]{2,24})\\s*$/.exec(lv[4]);
        const uk = uv && m.get(uv[3]);
        if (uk) r4.push({ text: uv[1] + uv[2] }, { translate: uk });
        else {
          const pr = pat(lv[4]);
          if (pr && residue(pr) === 0) for (const el of pr) r4.push(el);
          else r4.push({ text: lv[4] });
        }
      }
      return r4;
    }
    // 同一行里有两句（折页把 "It cannot fire in water. Its reach…" 留在一行）。整行对不上时，先翻译以句号收尾的那句。
    // 多行正文交给逐行匹配，避免把标题和第一句切成一段。
    if (s.indexOf("\\n") < 0 && /(?<=\\.)\\s+(?=[A-Z])/.test(s)) {
      const bits = s.split(/(?<=\\.)\\s+(?=[A-Z])/);
      if (bits.length > 1) {
        const els = [];
        let hit = false;
        for (let i = 0; i < bits.length; i++) {
          if (i) els.push({ text: " " });
          const bit = bits[i];
          const kk = m.get(bit);
          if (kk) { els.push({ translate: kk }); hit = true; continue; }
          const sub = pat(bit);
          if (sub && residue(sub) < residue([{ text: bit }])) { els.push(...sub); hit = true; }
          else els.push({ text: bit });
        }
        if (hit && residue(els) < residue([{ text: s }])) return els;
      }
    }
    return patF(s) || (mm && mm[2] !== s && mm[2] && patF(mm[2])) || runs(s) || list(s);
  };
  // 按颜色码分段，每段都认识（或没有文字）时逐段翻译："§a+2 max health §8[flat]§r"
  const runs = (s) => {
    const parts = s.split(/(\\u00a7.)/);
    if (parts.length < 3) return null;
    const els = []; let hit = false;
    for (const x of parts) {
      if (!x) continue;
      if (/^\\u00a7.$/.test(x) || !/[^\\s\\d\\p{P}\\p{S}]/u.test(x)) { els.push({ text: x }); continue; }
      const nm2 = /^([\\s\\d+\\-.,%:\\/()]*)([\\s\\S]*?)([\\s\\d+\\-.,%:\\/()]*)$/.exec(x);
      const k2 = m.get(x) || (nm2 && m.get(nm2[2]));
      if (!k2) return null;
      hit = true;
      if (!m.get(x) && nm2[1]) els.push({ text: nm2[1] });
      els.push({ translate: k2 });
      if (!m.get(x) && nm2[3]) els.push({ text: nm2[3] });
    }
    return hit ? els : null;
  };
  // 比较用的写法：去掉颜色码；箭头 "->" 和 "→" 当成一样（有的界面字体没有 → 字形，作者会替换掉）
  // 有的界面字体只有 ASCII，作者会先把 → — · 弯引号换掉、删掉其余非 ASCII 字符再显示：比较时两边都这样折一遍
  const F = (t) => t.replace(/\u00a7./g, "").replace(/\\s*(?:\u2192|->)\\s*/g, " -> ").replace(/[\u2014\u2013\u00b7]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[^\\x20-\\x7e\\n\\p{L}\\p{N}]/gu, "").replace(/~/g, "-").replace(/[ \\t]+/g, " ").trim();
  const F2 = (t) => t.replace(/\u00a7./g, "");
  let cf = null, pf = null;
  const coverWords = new Map(), COVER_MAX = 240;
  const addExact = (text, key) => {
    if (!m.has(text) && text.length >= 4 && text.length <= COVER_MAX && !text.includes("\\n") && /\\p{L}/u.test(text)) {
      const prefix = text.slice(0, 4);
      let words = coverWords.get(prefix);
      if (!words) coverWords.set(prefix, words = []);
      words.push(text);
    }
    m.set(text, key);
  };
  const coverTail = /(?:\\u00a7.(?!\\p{L})|[^\\u00a7\\p{L}\\n])*/uy;

  let coverDepth = 0;
  const noWords = (s) => !/\\p{L}/u.test(String(s).replace(/\\u00a7./g, ""));
  // 动作栏把几段已经登记的文字直接拼成一行（"§bCélula " + 序号 + " §8• §f" + "§7Vazia"）。
  // 整句对不上句式，短句式又会把后面的句子吞进占位符。每段都对上、空隙里没有单词时，按段翻译。
  const cover = (t) => {
    if (coverDepth > 0 || t.length > COVER_MAX || t.indexOf("\\n") >= 0 || !/\\p{L}/u.test(t)) return null;
    coverDepth++;
    try {
      const spans = [];
      const isLetterAt = (i) => i >= 0 && i < t.length && t[i - 1] !== "\\u00a7" && /\\p{L}/u.test(t[i]);
      // 颜色码可以贴着下一个词（"§f" + "Bancada"）。只有字母连着字母才算词的中间。
      const bound = (i, n) => !(isLetterAt(i) && isLetterAt(i - 1)) && !(isLetterAt(i + n - 1) && isLetterAt(i + n));
      const exactEnds = new Map();
      for (let i = 0; i + 4 <= t.length; i++) {
        for (const s of coverWords.get(t.slice(i, i + 4)) || []) {
          if ((exactEnds.get(s) || 0) > i || !t.startsWith(s, i)) continue;
          exactEnds.set(s, i + s.length);
          if (bound(i, s.length)) spans.push([i, i + s.length, { translate: m.get(s) }]);
        }
      }
      // 占位符能吃任意字符。按顺序找最早的字面片段即可，缺少后缀时不做正则回溯。
      for (const [pk, , , ord, lits] of p) {
        const first = lits[0], last = lits.length - 1;
        if (!first) continue;
        let end = 0, start;
        while ((start = t.indexOf(first, end)) >= 0) {
          end = start + first.length;
          const caps = [];
          for (let i = 1; i <= last; i++) {
            const lit = lits[i];
            if (i === last && !lit) {
              coverTail.lastIndex = end;
              const tail = coverTail.exec(t)[0];
              caps.push(tail);
              end += tail.length;
              continue;
            }
            const next = t.indexOf(lit, end);
            if (next < 0) break;
            caps.push(t.slice(end, next));
            end = next + lit.length;
          }
          if (caps.length !== last) break;
          if (bound(start, end - start)) spans.push([start, end, { translate: pk }, caps, ord]);
        }
      }
      if (spans.length < 2) return null;
      spans.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]) || a[0] - b[0]);
      const chosen = [];
      for (const sp of spans) {
        if (chosen.some((c) => sp[0] < c[1] && c[0] < sp[1])) continue;
        chosen.push(sp);
      }
      if (chosen.length < 2) return null;
      chosen.sort((a, b) => a[0] - b[0]);
      let at = 0;
      for (const [st, en] of chosen) {
        if (!noWords(t.slice(at, st))) return null;
        at = en;
      }
      if (!noWords(t.slice(at))) return null;
      // 只翻译最终采用的占位符。重叠候选和无法盖住整行的输入都不递归查词。
      const els = [];
      const Tfree = (v) => { const d = coverDepth; coverDepth = 0; try { return T(v == null ? "" : v); } finally { coverDepth = d; } };
      at = 0;
      for (const [st, en, el, caps, ord] of chosen) {
        if (st > at) els.push({ text: t.slice(at, st) });
        if (caps) {
          let args = caps;
          if (ord && ord.length) {
            args = [];
            ord.forEach((g, i) => { if (args[g - 1] === undefined) args[g - 1] = caps[i]; });
          }
          el.with = { rawtext: args.map(Tfree) };
        }
        els.push(el);
        at = en;
      }
      if (at < t.length) els.push({ text: t.slice(at) });
      return els;
    } finally { coverDepth--; }
  };
  // 句式比较用：和 F 一样折成 ASCII，但不去首尾空白（保持片段边界）
  const G = (t) => t.replace(/§./g, "").replace(/\\s*(?:→|->)\\s*/g, " -> ").replace(/[—–·]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\\x20-\\x7e\\n\\p{L}\\p{N}]/gu, "").replace(/~/g, "-");
  // 用逗号 / 分号 / 竖线等拼起来的列表（如 names.join(", ")）：每一项都认识时逐项翻译
  // join("§7 or §f") 这类带文字的分隔符（静态扫描时登记）
  const seps = [];
  const list = (s) => {
    const alt = seps.filter((x) => s.indexOf(x) >= 0).map(esc);
    const parts = s.split(new RegExp("(" + (alt.length ? alt.join("|") + "|" : "") + "(?:\\\\s|\\u00a7.)*[,;|&\\u00b7\\u2022\\\\/\\uff0c\\u3001](?:\\\\s|\\u00a7.)*)"));
    if (parts.length < 3) return null;
    const els = [];
    for (let i = 0; i < parts.length; i++) {
      const x = parts[i];
      if (i % 2) {
        if (/[A-Za-z\\u00c0-\\uffff]{2,}/.test(x.replace(/\\u00a7./g, ""))) { const t = one(x); if (t) { els.push(...t); continue; } }
        els.push({ text: x }); continue;
      }
      if (!x) continue;
      let k = m.get(x), y = null;
      // 分隔符吃掉了这一项开头的颜色码（", \\u00a7eMagic connector"）：带上颜色码再找
      const lead = i > 0 ? (/(?:\\u00a7.)+$/.exec(parts[i - 1]) || [""])[0] : "";
      if (!k && lead && (k = m.get(lead + x))) {
        const last = els[els.length - 1];
        if (last && typeof last.text === "string" && last.text.endsWith(lead)) last.text = last.text.slice(0, -lead.length);
        else k = null;
      }
      if (k) y = [{ translate: k }];
      else {
        const mm = /^((?:\\u00a7.|\\s)*)([\\s\\S]*?)((?:\\u00a7.|\\s)*)$/.exec(x);
        if (mm && (k = m.get(mm[2]))) { y = [{ translate: k }]; if (mm[1]) y.unshift({ text: mm[1] }); if (mm[3]) y.push({ text: mm[3] }); }
      }
      if (!y) return null;
      els.push(...y);
    }
    return els;
  };
  // 资源包界面拿来比较的文字（标题等于 'Magic' 时用自定义界面）：保持原文
  // 界面按前缀识别的数据（"inspecting:" + 方块名…）：前缀原样保留，后面的文字照常翻译
  const kept = new Set(), prefixes = [];
  const keep = (a, p) => { for (const x of a || []) kept.add(x); for (const x of p || []) if (prefixes.indexOf(x) < 0) prefixes.push(x); cache.clear(); };
  // 名字后面跟着等级、时间、数量（"Illumination III (0:44)"、"Speed II 1:30"）：只翻译名字，后面原样保留
  const tailOne = (s) => {
    const t = /^([\\s\\S]*?[^\\s\\u00a7])((?:\\s+(?:\\u00a7.)*(?:[IVXLCDM]+|[\\d:.,%+\\-\\/\\u00d7x]+|\\([\\d:.,%+\\-\\/\\s]+\\))(?:\\u00a7.)*)+\\s*)$/.exec(s);
    if (!t || !/[A-Za-z\\u00c0-\\uffff]{2,}/.test(t[1])) return null;
    const h = one(t[1]);
    return h ? [...h, { text: t[2] }] : null;
  };
  // " §8(chest/legs)"、"§a> Disable"：括号、斜杠、箭头等分开的几个词，每个都登记过 → 逐段换成译文
  const pieces = (s) => {
    if (s.length > 160 || !/[()\\[\\]\\/,·|<>«»•*:]/.test(s)) return null;
    const parts = s.split(/(\\u00a7.|[()\\[\\]\\/,·|<>«»•*:]+)/);
    const els = []; let hit = false;
    for (const part of parts) {
      if (!part) continue;
      if (!/\\p{L}/u.test(part) || /^\\u00a7.$/.test(part)) { els.push({ text: part }); continue; }
      const core = part.trim(), x = one(core);
      if (!x) return null;
      const a = part.indexOf(core);
      if (a > 0) els.push({ text: part.slice(0, a) });
      els.push(...x); hit = true;
      if (a + core.length < part.length) els.push({ text: part.slice(a + core.length) });
    }
    return hit ? els : null;
  };
  const resolved = new WeakSet();
  const translated = (rawtext) => {
    const v = { rawtext };
    resolved.add(v);
    return v;
  };
  const lookup = (s) => {
    if (cache.has(s)) return cache.get(s);
    if (kept.size && kept.has(s.replace(/^(?:\u00a7.|\\s)+|(?:\u00a7.|\\s)+$/g, ""))) { cache.set(s, null); return null; }
    for (const p of prefixes) {
      if (s.length > p.length && s.startsWith(p)) {
        const tail = lookup(s.slice(p.length));
        const r = tail ? translated([{ text: p }, ...tail.rawtext]) : null;
        cache.set(s, r);
        return r;
      }
    }
    // 按固定宽度排版的表单正文（"textures/...png" + 制表符补齐 + 进度 + 制表符补齐 + 描述）：只翻译最后一段，前面的位置不动
    let r = null;
    const tab = s.lastIndexOf("\\t");
    if (tab >= 0 && tab < s.length - 1 && !m.has(s)) {
      const tail = lookup(s.slice(tab + 1));
      if (tail) r = [{ text: s.slice(0, tab + 1) }, ...tail.rawtext];
    }
    if (!r) r = one(s);
    if (!r) r = tailOne(s);
    if (!r && tab < 0 && s.indexOf("\\n") >= 0) {
      // 自动换行过的文字（作者按宽度把空格换成了换行）：换行还原成空格再找
      const un = (t) => t.indexOf("\\n") >= 0 ? one(t.replace(/\\n/g, " ")) : null;
      const lines = (t, els, endR) => {
        let hit = false;
        const ls = t.split("\\n");
        // #177: the first parameter is a player name, not untranslated prose.
        // Accept only the registered power-limit notice at its actual 62-column wrap.
        const wrappedLimit = (nodes, left, right) => {
          if (nodes.length !== 1 || !left.endsWith(" ") || !right) return false;
          const node = nodes[0], args = node.with?.rawtext;
          if (args?.length !== 2 || !args[0]?.text || /[\\u00a7\\r\\n]/.test(args[0].text) || !/^\\d+$/.test(args[1]?.text)) return false;
          const lits = srcPat.get(node.translate)?.[0];
          if (!powerLimit(lits)) return false;
          const col = left.replace(/\\u00a7./g, "").length;
          return col <= 63 && col + right.split(" ", 1)[0].length > 62 && back(node) === left + right;
        };
        // 作者把几段拼成一页（"标题\\n\\n" + 说明 + "\\n\\n结尾"）：先找连续几行合起来正好是一条登记文字的（只查表，不做模糊匹配）
        const exactRun = (x) => {
          let k = m.get(x) || m.get(N(x));
          if (k) return [{ translate: k }];
          const mm = /^((?:\\u00a7.)*)([\\s\\S]*?)((?:\\u00a7.)*)$/.exec(x);
          if (mm && mm[2] !== x && mm[2] && (k = m.get(mm[2]))) return [mm[1] ? { text: mm[1] } : null, { translate: k }, mm[3] ? { text: mm[3] } : null].filter(Boolean);
          return null;
        };
        for (let i = 0; i < ls.length; i++) {
          if (i) els.push({ text: "\\n" });
          let run = null, end = i;
          if (ls.length > 2) {
            for (let j = Math.min(ls.length - 1, i + 40); j > i; j--) {
              if (!ls[j]) continue;
              const x = exactRun(ls.slice(i, j + 1).join("\\n"));
              if (x) { run = x; end = j; break; }
            }
          }
          if (run) { hit = true; els.push(...run); i = end; continue; }
          // 能力档案按 62 列把空格换成换行。连续非空行用空格拼回去，整段对上就用最长的一段。
          let span = null, spanJ = i;
          for (let j = i; j <= Math.min(ls.length - 1, i + 10); j++) {
            if (j > i && !String(ls[j]).replace(/\\u00a7./g, "").trim()) break;
            if (j === i) continue;
            const joined = ls.slice(i, j + 1).join(" ").replace(/[ \\t]{2,}/g, " ");
            const hitJ = exactRun(joined) || one(joined);
            if (hitJ && (residue(hitJ) === 0 || (j === i + 1 && wrappedLimit(hitJ, ls[i], ls[j])))) {
              // 每一行自己就能译完时，不要用跨行的短句式把它们粘成一行（学习监控的进度条）。
              let apart = true;
              for (let k = i; k <= j; k++) {
                const part = one(String(ls[k]));
                if (!part || residue(part) !== 0) { apart = false; break; }
              }
              if (!apart) { span = hitJ; spanJ = j; }
            }
          }
          if (span) { hit = true; els.push(...span); i = spanJ; continue; }
          const l = ls[i];
          if (!l) continue;
          const x = one(l) || tailOne(l) || (endR && i === ls.length - 1 && one(l + "\\u00a7r")) || pieces(l);
          if (x) { hit = true; els.push(...x); } else els.push({ text: l });
        }
        return hit;
      };
      // 把换行还原成空格再匹配，是为了对上被按宽度折行的同一句。
      // "% learned" 这类以占位符开头的短句式会在换行变成空格后吞掉整页，学习监控的进度条就被拉到说明同一行。
      // 逐行留下的原文不多于整页匹配时，保留作者原来的换行。
      if (s.indexOf("\\u00a7r\\n") < 0) {
        const u = un(s);
        const lineEls = [];
        const lineHit = lines(s, lineEls, false);
        const ur = u ? residue(u) : 1e9, lr = lineHit ? residue(lineEls) : 1e9;
        if (lineHit && lr <= ur) r = lineEls;
        else if (u && ur <= 40) r = u;
      }
      if (!r) {
        // 多条拼在一起的（动作栏 "§r\\n" 分隔）：逐条找，每条再试还原换行、逐行
        const blocks = s.split("\\u00a7r\\n");
        const els = []; let hit = false;
        blocks.forEach((b, i) => {
          if (i) els.push({ text: "\\u00a7r\\n" });
          if (!b) return;
          // 句尾的 §r 被当成了分隔符的一部分：补回来再找一次
          const u = un(b);
          const x = blocks.length > 1 ? (one(b) || (i < blocks.length - 1 && one(b + "\u00a7r")) || (u && residue(u) <= 40 ? u : null)) : null;
          if (x) { hit = true; els.push(...x); return; }
          if (lines(b, els, i < blocks.length - 1)) hit = true;
        });
        if (hit) r = els;
      }
    }
    if (!r && tab < 0 && s.indexOf("\\n") < 0) r = pieces(s);
    r = r ? translated(r) : null;
    // 满了只丢最早的一批，不整个清空（每帧都变的字符串不会把常用文本挤掉）
    if (cache.size >= 2000) { let n = 0; for (const x of cache.keys()) { cache.delete(x); if (++n >= 500) break; } }
    cache.set(s, r);
    return r;
  };
  // 作者自己拼的 RawMessage（{translate:"eb.bar.mode", with:["Wall"]}）：with 里的文字参数也按登记表换成译文
  const R = (v, d, args = false) => {
    if (d > 6 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v.rawtext)) {
      let ch = false;
      const a = [];
      for (const e of v.rawtext) {
        const plain = e && typeof e.text === "string" && Object.keys(e).length === 1;
        // Lookup may have run already for an inline {text: expression}. Never
        // splice an authored group or split a single with.rawtext argument.
        const hit = plain ? lookup(e.text) : resolved.has(e) ? e : null;
        if (hit && !args && Array.isArray(hit.rawtext) && Object.keys(hit).length === 1) {
          ch = true;
          for (const part of hit.rawtext) a.push(part);
        } else {
          const x = hit || (plain ? e : R(e, d + 1));
          if (x !== e) ch = true;
          a.push(x);
        }
      }
      return ch ? Object.assign({}, v, { rawtext: a }) : v;
    }
    if (typeof v.translate === "string" && v.with) {
      if (Array.isArray(v.with)) return v.with.some((x) => typeof x === "string" && lookup(x)) ? Object.assign({}, v, { with: { rawtext: v.with.map(T) } }) : v;
      const w = R(v.with, d + 1, true);
      return w !== v.with ? Object.assign({}, v, { with: w }) : v;
    }
    return v;
  };
  const M = (v) => (typeof v === "string" ? lookup(v) || v : R(v, 0));
  const formKeys = new Map();
  const regForm = (entries) => {
    for (const [id, key, originals] of entries) {
      if (!formKeys.has(id)) formKeys.set(id, new Map());
      for (const original of originals) formKeys.get(id).set(original, key);
    }
  };
  const formLocales = new Map();
  const regFormLocales = (routes) => {
    for (const [key, locales, fallbacks] of routes) formLocales.set(key, { locales, fallbacks });
  };
  const soldierText = (message, lang, dictionary, player) => {
    const own = (table, key) => Object.prototype.hasOwnProperty.call(table || {}, key) ? table[key] : undefined;
    let locale = "";
    try { locale = String(player?.clientSystemInfo?.locale || "").toLowerCase().replace(/-/g, "_"); } catch { }
    const resolve = x => {
      if (x == null || typeof x === "string" || typeof x === "number") return { text: String(x ?? "") };
      const id = x.__t || x.translate;
      const authored = id && own(dictionary[lang], id);
      const source = authored ?? (id && own(dictionary.en, id));
      if (x.__t || typeof source === "string") {
        const input = x.__t ? x.a : (Array.isArray(x.with) ? x.with : x.with?.rawtext);
        const args = (input || []).map(resolve);
        const key = formKeys.get(id)?.get(source);
        const route = formLocales.get(key);
        // Older Script API versions cannot expose the game locale. The client
        // selects the qualified key whose resource rows carry the author fallback.
        const fallback = authored != null && lang === "es" ? "es" : "en";
        const nativeKey = locale ? (route?.locales.includes(locale) ? key : null) : route?.fallbacks[fallback];
        if (nativeKey) return args.length ? { translate: nativeKey, with: { rawtext: args } } : { translate: nativeKey };
        // Author fallback can contain a native translation as an argument.
        const template = source ?? id;
        const parts = template.split(/%([1-9][0-9]*)/);
        if (!args.length || parts.length === 1) return { text: template };
        return { rawtext: parts.map((part, i) => i % 2 ? args[Number(part) - 1] ?? { text: "%" + part } : { text: part }) };
      }
      if (Array.isArray(x.rawtext)) {
        const rawtext = x.rawtext.map(resolve);
        return rawtext.every((node, i) => node === x.rawtext[i]) ? x : { ...x, rawtext };
      }
      if (x.translate && x.with) {
        if (Array.isArray(x.with)) {
          if (x.with.every(arg => typeof arg === "string")) return x;
          return { ...x, with: { rawtext: x.with.map(resolve) } };
        }
        if (Array.isArray(x.with.rawtext)) {
          const withArgs = resolve(x.with);
          return withArgs === x.with ? x : { ...x, with: withArgs };
        }
      }
      return x.translate || x.text !== undefined ? x : { text: "" };
    };
    return resolve(message);
  };
  const panelTitle = (text) => {
    if (typeof text !== "string" || !text.startsWith("§r§r§r") || !text.includes("\\n")) return M(text);
    const rawtext = [];
    let translated = false;
    for (const [i, line] of text.split("\\n").entries()) {
      if (i) rawtext.push({ text: "\\n" });
      const mapped = lookup(line);
      if (mapped) {
        translated = true;
        rawtext.push(...mapped.rawtext);
      } else if (line) rawtext.push({ text: line });
    }
    return translated ? { rawtext } : text;
  };
  const currentJob = (text, id) => {
    if (typeof text !== "string") return text;
    const line = numberedLine(text, id);
    return line ? { rawtext: line } : text;
  };
  const MA = (a) => (Array.isArray(a) ? a.map(M) : a);
  const J = (v) => JSON.stringify(String(v)).slice(1, -1);
  const TJ = (v) => JSON.stringify(T(v));
  const C = (cmd) => {
    if (typeof cmd !== "string") return cmd;
    const t = /^([\\s\\S]*?(?:^|[\\s\\/]))title(\\s+(?:@[a-z]+(?:\\[[^\\]]*\\])?|"[^"]*"|\\S+)\\s+(?:title|subtitle|actionbar)\\s+)([\\s\\S]+)$/.exec(cmd);
    if (t && (t[1] === "" || /(?:^\\/?|\\srun\\s)$/.test(t[1]))) {
      const r = lookup(t[3].trim());
      return r ? t[1] + "titleraw" + t[2] + JSON.stringify(r) : cmd;
    }
    if (/\\b(?:tellraw|titleraw)\\b/.test(cmd)) {
      return cmd.replace(/"text"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"/g, (all, raw) => {
        let s; try { s = JSON.parse('"' + raw + '"'); } catch (e) { return all; }
        const k = m.get(s);
        return k ? '"translate":' + JSON.stringify(k) : all;
      });
    }
    return cmd;
  };
  // 键 → 原文（第一条登记的是源语言）：读回 lore 时还原
  const srcText = new Map(), srcPat = new Map();
  const back = (e) => {
    if (e == null) return "";
    if (typeof e === "string") return e;
    if (typeof e.text === "string") return e.text;
    if (Array.isArray(e.rawtext)) { let o = ""; for (const x of e.rawtext) { const y = back(x); if (y == null) return null; o += y; } return o; }
    if (typeof e.translate !== "string") return null;
    const w = e.with && Array.isArray(e.with.rawtext) ? e.with.rawtext.map(back) : (Array.isArray(e.with) ? e.with.map(String) : []);
    if (w.some((x) => x == null)) return null;
    const sp = srcPat.get(e.translate);
    if (sp) {
      const [lits, ord] = sp;
      let o = lits[0];
      for (let i = 1; i < lits.length; i++) { const g = ord && ord.length ? ord[i - 1] : i; o += (w[g - 1] == null ? "" : w[g - 1]) + lits[i]; }
      return o;
    }
    return srcText.has(e.translate) ? srcText.get(e.translate) : null;
  };
  const GL = (it, opt) => {
    if (opt && (it == null || typeof it.getLore !== "function")) return undefined;
    if (it == null || typeof it.getLore !== "function") return it.getLore();   // 和原来一样抛错，让外面的 catch 接住
    try {
      if (typeof it.getRawLore === "function") {
        const r = it.getRawLore();
        if (Array.isArray(r) && r.length) { const out = r.map(back); if (out.every((x) => x != null)) return out; }
      }
    } catch (e) { /* 读不了就用原来的 */ }
    return it.getLore();
  };
  const reg = (exact, pats, sp, srcs) => {
    cf = null; upper = null; pf = null;
    for (const [k, lits] of srcs || []) if (!srcPat.has(k)) srcPat.set(k, [lits, null]);
    if (sp) for (const x of sp) if (seps.indexOf(x) < 0) seps.push(x);
    for (const [s, k] of exact) {
      if (!m.has(s)) addExact(s, k);
      if (!srcText.has(k)) srcText.set(k, s);
      if (s.indexOf("\\n") >= 0 && !m.has(N(s))) addExact(N(s), k);
    }
    for (const [k, lits, ord] of pats) {
      if (!srcPat.has(k)) srcPat.set(k, [lits, ord]);
      // 两头都是占位符、中间只有一个词的句式（"%1$s %2$sSettings%3$s"）会吞掉整段正文：不参与模糊匹配
      const wd = lits.join(" ").replace(/\\u00a7./g, " ").match(/\\p{L}[\\p{L}'’-]*/gu) || [];
      if (lits.length > 2 && !/\\p{L}/u.test(lits[0]) && !/\\p{L}/u.test(lits[lits.length - 1]) && wd.length <= 1 && !/[^\\s\\p{L}'’-]/u.test(lits.join("").replace(/\\u00a7./g, ""))) continue;
      const len = lits.join("").length;
      // 句式本身不跨行时，占位符也不跨行：不然整页正文里一个句式会把别的几行吞进参数（显示串行）
      const cap = lits.some((x) => x.indexOf("\\n") >= 0) ? "([\\\\s\\\\S]*?)" : "([^\\\\n]*?)";
      p.push([k, new RegExp("^" + lits.map(esc).join(cap) + "$"), len, ord, lits]);
    }
    p.sort((a, b) => b[2] - a[2]);
    cache.clear();
  };
  // 把 ID 拼成英文名的函数（"minecraft:iron_sword" → "Iron Sword"）：记下这段文字对应的翻译键
  const ids = new Map(), ents = new Map();
  const H = (id, text) => {
    if (id && typeof id === "object" && typeof id.typeId === "string") id = id.typeId;   // 传的是 ItemStack / 方块
    if (typeof id === "string" && typeof text === "string" && text) {
      const full = id.indexOf(":") >= 0 ? id : "minecraft:" + id;
      const k = ids.get(full) || ents.get(full);
      if (k && m.get(text) !== k) {
        addExact(text, k);
        cf = null; // 冒号标签也可能已经建过折叠索引，动态名称要在下次查找时加入。
        cache.delete(text);
      }
      if (k && !srcText.has(k)) srcText.set(k, text);
    }
    return text;
  };
  const regIds = (a, b) => {
    for (const k in a || {}) ids.set(k, a[k]);
    for (const k in b || {}) ents.set(k, b[k]);
  };
  // 固定写入某种语言（名字标签等只认纯文字的位置）：按键查预先写入的译文，拼成纯文字
  const baked = new Map();
  const bake = (o) => { for (const k in o || {}) baked.set(k, o[k]); };
  const render = (els, tb) => {
    tb = tb || baked;
    let out = "";
    for (const e of els || []) {
      if (!e) continue;
      if (typeof e.text === "string") { out += e.text; continue; }
      if (Array.isArray(e.rawtext)) { const r = render(e.rawtext, tb); if (r == null) return null; out += r; continue; }
      if (typeof e.translate !== "string") return null;
      const v = tb.get(e.translate);
      if (v == null) return null;
      const w = e.with && Array.isArray(e.with.rawtext) ? e.with.rawtext : (Array.isArray(e.with) ? e.with.map((x) => ({ text: String(x) })) : []);
      const args = w.map((x) => render([x], tb));
      if (args.some((a) => a == null)) return null;
      let i = 0;
      out += v.replace(/%(\\d+)\\$[sd]|%[sd]|%%/g, (m0, n) => m0 === "%%" ? "%" : n ? (args[n - 1] ?? "") : (args[i++] ?? ""));
    }
    return out;
  };
  const bakeWith = (tb, s) => {
    if (typeof s !== "string" || !tb || !tb.size) return s;
    const r = lookup(s);
    let t = r ? render(r.rawtext, tb) : null;
    if (t != null) return t;
    // 最先匹配上的句式在这种语言里没有译文（同一句在别处又登记了一个键）：只在有译文的句式里再找一次
    for (const [pk, re, , ord] of p) {
      if (!tb.has(pk)) continue;
      const x = re.exec(s);
      if (!x) continue;
      let caps = x.slice(1);
      if (ord && ord.length) { const a = []; ord.forEach((g, i) => { if (a[g - 1] === undefined) a[g - 1] = caps[i]; }); for (let i = 0; i < a.length; i++) if (a[i] === undefined) a[i] = ""; caps = a; }
      t = render([{ translate: pk, with: { rawtext: caps.map((c) => { const y = bakeWith(tb, c); return { text: y }; }) } }], tb);
      if (t != null) return t;
    }
    // 整句对不上（"\\u00a7fIron Sword \\u00a76x64"）：按颜色码 / 换行切开，逐段换
    let hit = false;
    const out = s.split(/(\\u00a7.|\\n)/).map((seg) => {
      if (!seg || /^(\\u00a7.|\\n)$/.test(seg)) return seg;
      const m = /^(\\s*)([\\s\\S]*?)(\\s*)$/.exec(seg);
      const x = m[2] ? lookup(m[2]) : null;
      const y = x ? render(x.rawtext, tb) : null;
      if (y == null) return seg;
      hit = true;
      return m[1] + y + m[3];
    }).join("");
    return hit ? out : s;
  };
  const B = (s) => bakeWith(baked, s);
  // 按玩家语言写入（包作者自己的 localizeText(player, …) 只认几种语言、只能返回纯文字的地方）：
  // 每种语言一张 键→译文 表，按 player.clientSystemInfo.locale 选表
  const bakedL = new Map(), locCache = new Map();
  const bakeL = (o) => {
    for (const l in o || {}) {
      let t = bakedL.get(l);
      if (!t) bakedL.set(l, (t = new Map()));
      for (const k in o[l]) t.set(k, o[l][k]);
    }
    locCache.clear();
  };
  const tableFor = (loc) => {
    if (locCache.has(loc)) return locCache.get(loc);
    const L = loc.toLowerCase().replace("-", "_");
    let t = null;
    for (const [l, tb] of bakedL) if (l.toLowerCase() === L) t = tb;
    if (!t) { const pre = L.split("_")[0]; const c = [...bakedL].filter(([l]) => l.toLowerCase().split("_")[0] === pre); if (c.length) t = c[0][1]; }
    locCache.set(loc, t);
    return t;
  };
  const BL = (pl, s) => {
    if (typeof s !== "string" || !bakedL.size) return s;
    let loc = "";
    try { loc = String((pl && pl.clientSystemInfo && pl.clientSystemInfo.locale) || ""); } catch (e) { return s; }
    const tb = loc ? tableFor(loc) : null;
    return tb ? bakeWith(tb, s) : s;
  };
  const BA = (a) => (Array.isArray(a) ? a.map(B) : a);
  return (g[K] = { T, M, MA, J, TJ, C, currentJob, panelTitle, soldierText, regForm, regFormLocales, reg, regNumbered, H, regIds, keep, bake, B, BA, GL, bakeL, BL });
})();
`;
    }

    // ---------------------------------------------------------------
    //  主处理
    // ---------------------------------------------------------------

    /**
     * @param {string} source
     * @param {string} file
     * @param {ExtractContext} ctx
     * @param {object} opts { info, formSinksEnabled, collidingMethods:Set, runtimeKey, injectRuntime }
     */
    /**
     * 跨文件预扫描：函数参数被拼进显示文本（模板字符串）时，
     * 它的默认值和各处调用传入的字符串字面量也是玩家可见的文字，
     * 如 cancelEvent(source, player, e, sourceName = 'item') 里的 'item' / 'block'。
     * 返回 Map(定义所在文件 → [文字…])，在该文件里登记到运行时映射。
     */
    /**
     * 固定长度 ASCII 数据包式 HUD（PalCraft 等）：脚本把各字段拼成一串纯 ASCII 字符，
     * 资源包界面按字符位置截取显示。非 ASCII 字符会被替换、长度被截断，翻译键（rawtext）也塞不进去，
     * 所以流进这些字段的文字无法本地化。
     * 识别：
     *   ① 去掉非 ASCII 的函数（函数体里有 /[^\x20-\x7e]/ 这类正则）→ 调用它时参数里的文字；
     *   ② 和这类函数在同一文件的字段宽度表 [['name', 20], ['hint', 28], …] → 所有文件里以这些字段名为键的对象属性值里的文字
     *      （值里调用了同文件函数的，连同那个函数 return 的文字）。
     * 返回 Map(文字 → Set(文件))
     */
    function collectAsciiPacketTexts(infos) {
        const out = new Map();
        const sanitizers = new Set();
        const fields = new Set();
        const ASCII_RE = /\[\^(?:\\x20-\\x7e|\\x00-\\x7f|\\x20-~| -~)/i;
        const fnOf = (n) => /Function/.test(n.type) ? n : null;
        const fnName = (f) => {
            if (f.id && f.id.name) return f.id.name;
            const q = f.parent;
            if (q && q.type === 'VariableDeclarator' && q.id.type === 'Identifier') return q.id.name;
            if (q && q.type === 'Property' && q.key) return q.key.name || q.key.value;
            return '';
        };
        for (const [, info] of infos) {
            if (!info.ok || !info.ast) continue;
            let hasSan = false;
            walk(info.ast, (n) => {
                const f = fnOf(n);
                if (!f) return;
                let hit = false;
                walk(f.body, (x) => { if (!hit && x.type === 'Literal' && x.regex && ASCII_RE.test(x.regex.pattern)) hit = true; });
                if (hit) { const nm = fnName(f); if (nm) { sanitizers.add(nm); hasSan = true; } }
            });
            if (!hasSan) continue;
            // 字段宽度表：至少 5 行 ['字段名', 数字]
            walk(info.ast, (n) => {
                if (n.type !== 'ArrayExpression') return;
                const rows = n.elements.filter(e => e && e.type === 'ArrayExpression' && e.elements.length === 2 && isStr(e.elements[0]) && e.elements[1] && e.elements[1].type === 'Literal' && typeof e.elements[1].value === 'number');
                if (rows.length >= 5) for (const r of rows) fields.add(r.elements[0].value);
            });
        }
        if (!sanitizers.size) return out;
        const gather = (expr, file, fns, depth) => {
            const stack = [expr];
            while (stack.length) {
                const x = stack.pop();
                if (!x) continue;
                const v = isStr(x) ? x.value : (x.type === 'TemplateLiteral' && !x.expressions.length ? x.quasis[0].value.cooked : null);
                if (v != null) { if (v.trim()) { if (!out.has(v)) out.set(v, new Set()); out.get(v).add(file); } continue; }
                if (/Function/.test(x.type)) continue;
                if (x.type === 'CallExpression' && x.callee.type === 'Identifier' && depth < 1 && fns.has(x.callee.name)) {
                    walk(fns.get(x.callee.name).body, (r) => { if (r.type === 'ReturnStatement' && r.argument) gather(r.argument, file, fns, depth + 1); });
                }
                stack.push(...childrenOf(x));
            }
        };
        for (const [file, info] of infos) {
            if (!info.ok || !info.ast) continue;
            const fns = new Map();
            walk(info.ast, (n) => { const f = fnOf(n); if (f) { const nm = fnName(f); if (nm && !fns.has(nm)) fns.set(nm, f); } });
            walk(info.ast, (n) => {
                if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && sanitizers.has(n.callee.name)) {
                    for (const a of n.arguments) gather(a, file, fns, 0);
                } else if (fields.size && n.type === 'Property' && !n.computed && n.parent && n.parent.type === 'ObjectExpression') {
                    const k = n.key.name || n.key.value;
                    if (typeof k === 'string' && fields.has(k) && !/Function/.test(n.value.type)) gather(n.value, file, fns, 0);
                }
            });
        }
        return out;
    }

    function collectParamTexts(infos) {
        const defs = new Map();   // 函数名 → [{ file, index }]
        const out = new Map();
        const add = (file, s) => {
            if (typeof s !== 'string' || !/^[A-Za-z][A-Za-z '-]{1,40}$/.test(s) || looksLikeCommand(s)) return;
            if (/^[a-z]+[A-Z][A-Za-z]*$/.test(s)) return;   // weatherChange、isSprinting：代码里的名字
            if (!out.has(file)) out.set(file, new Set());
            out.get(file).add(s);
        };
        const textTemplateUses = (body, name) => {
            let hit = false;
            walk(body, (n) => {
                if (hit || n.type !== 'TemplateLiteral') return;
                const at = n.expressions.findIndex(e => e.type === 'Identifier' && e.name === name);
                if (at < 0) return;
                // `axe_throw_${side}_${type}`、`guide.${cat}.title`：参数紧贴 ID 字符，是拼 ID 用的，不是显示
                const before = n.quasis[at].value.cooked || '', after = (n.quasis[at + 1] && n.quasis[at + 1].value.cooked) || '';
                if (/[\w:.\/-]$/.test(before) || /^[\w:\/]|^\.\w/.test(after)) return;
                // console.warn(`[temperature:${e}]`, …)：调试输出，不算显示
                const c = n.parent;
                if (c && c.type === 'CallExpression' && c.callee.type === 'MemberExpression' && c.callee.object.type === 'Identifier' && c.callee.object.name === 'console') return;
                // debugPearl(owner, `fail: ${reason}`)：调试函数
                if (c && c.type === 'CallExpression' && c.callee.type === 'Identifier' && DEBUG_ID.test(c.callee.name)) return;
                const lit = n.quasis.map(q => q.value.cooked || '').join(' ');
                if (/\bdebug\b/i.test(lit)) return;   // `[Bladeworks Debug] ${x} queued`
                if (looksLikeText(lit, 'loose') && !looksLikeCommand(n.quasis.map(q => q.value.cooked || '').join('0'))) hit = true;
            });
            return hit;
        };
        const nameCount = new Map();
        for (const [file, info] of infos) {
            if (!info || !info.ok) continue;
            walk(info.ast, (n) => {
                let name = null, fn = null;
                if (n.type === 'FunctionDeclaration' && n.id) nameCount.set(n.id.name, (nameCount.get(n.id.name) || 0) + 1);
                else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') nameCount.set(n.id.name, (nameCount.get(n.id.name) || 0) + 1);
                if (n.type === 'FunctionDeclaration' && n.id) { name = n.id.name; fn = n; }
                else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && /Function/.test(n.init.type)) { name = n.id.name; fn = n.init; }
                if (!fn || !fn.params) return;
                fn.params.forEach((pa, index) => {
                    const id = pa.type === 'AssignmentPattern' ? pa.left : pa;
                    if (id.type !== 'Identifier' || !textTemplateUses(fn.body, id.name)) return;
                    if (pa.type === 'AssignmentPattern' && isStr(pa.right)) add(file, pa.right.value);
                    if (!defs.has(name)) defs.set(name, []);
                    defs.get(name).push({ file, index });
                });
            });
        }
        if (defs.size) for (const info of infos.values()) {
            if (!info || !info.ok) continue;
            walk(info.ast, (n) => {
                if (n.type !== 'CallExpression') return;
                const nm = n.callee.type === 'Identifier' ? n.callee.name : propName(n.callee);
                const ds = defs.get(nm) || [];
                // 打包压缩过的脚本里短函数名（E、se）在各模块重复定义：对不上是哪一个，不认
                if (nameCount.get(nm) > 1) return;
                for (const d of ds) if (isStr(n.arguments[d.index])) add(d.file, n.arguments[d.index].value);
            });
        }
        return new Map([...out].map(([f, set]) => [f, [...set]]));
    }

    /**
     * 跨文件的语言字典：同一目录下按语言命名的脚本（en.js / es.js / ru.js / uk.js / zh_cn.js…），
     * 各自导出一个大对象（同样的键路径，不同语言的文字）。同一路径的各语言版本共用一个翻译键：
     * 原文用英文写进源语言 lang，其他语言写进对应 lang；运行时任何一种语言的文字都对应到这个键。
     * 返回 Map(文件 → { exact, patterns, nodes })，由 processScript 登记。
     */
    function collectCrossFileDicts(infos, ctx) {
        const out = new Map();
        const FILE_LANG = { it: 'it_IT' };
        const byDir = new Map();
        for (const [file, info] of infos) {
            if (!info || !info.ok) continue;
            const m = /^(.*\/)?([^/]+)\.(m?js)$/.exec(file);
            if (!m) continue;
            const lang = localeOfKey(m[2]) || FILE_LANG[m[2].toLowerCase()];
            if (!lang) continue;
            const dir = m[1] || '';
            if (!byDir.has(dir)) byDir.set(dir, []);
            byDir.get(dir).push({ file, lang, info });
        }
        for (const [dir, files] of byDir) {
            if (files.length < 2 || new Set(files.map(f => f.lang)).size < 2) continue;
            // 每个文件里最大的对象字面量（字符串叶子最多）
            const countLeaves = (o) => { let n = 0; walk(o, (x) => { if (isStr(x)) n++; }); return n; };
            const dicts = [];
            for (const f of files) {
                let best = null, bestN = 0;
                walk(f.info.ast, (n) => {
                    if (n.type !== 'VariableDeclarator' || !n.init || n.init.type !== 'ObjectExpression') return;
                    if (n.parent && n.parent.parent && !/Program|ExportNamedDeclaration/.test(n.parent.parent.type)) return;
                    const c = countLeaves(n.init);
                    if (c > bestN) { best = n.init; bestN = c; }
                });
                if (best && bestN >= 5) dicts.push({ ...f, obj: best, n: bestN });
            }
            if (dicts.length < 2) continue;
            const byPath = new Map();
            const collect = (node, d, path) => {
                if (isStr(node)) {
                    if (!byPath.has(path)) byPath.set(path, new Map());
                    byPath.get(path).set(d.lang, { node, file: d.file });
                } else if (node && node.type === 'ObjectExpression') {
                    for (const p of node.properties) { const k = p.type === 'Property' && !p.computed ? (p.key.name != null ? p.key.name : p.key.value) : null; if (k != null) collect(p.value, d, path ? `${path}.${k}` : String(k)); }
                } else if (node && node.type === 'ArrayExpression') node.elements.forEach((e, i) => collect(e, d, `${path}[${i}]`));
            };
            for (const d of dicts) collect(d.obj, d, '');
            const prefix = 'script.' + sanitizeKeyPart(dir.replace(/\/$/, '').split('/').pop() || 'langs');
            const add = (file, kind, v) => {
                if (!out.has(file)) out.set(file, { exact: [], patterns: [], nodes: new Set() });
                out.get(file)[kind].push(v);
            };
            const PH = /%(\d+)\$[sd]|%[sd]/g;
            // 字典自己的引用语法（RPG 等）：
            //   @路径      → 运行时换成字典里另一条（如 "@tile.sert:press"、"@items.$item"）
            //   $变量 / $变量#  → 换成传入的值（# 结尾时连同后面一个空格一起替换）
            // 这些在 lang 里无法解析，改成 %1$s 占位，运行时把作者解析好的整句按句式匹配，引用部分单独翻译
            // @引用至少带一个 . 或 :（排除 @s、@a 这类目标选择器）
            const REF = /@[A-Za-z0-9_\-$#]*[.:][A-Za-z0-9_.:\-$#]*[A-Za-z0-9_\-#]|\$#?[A-Za-z0-9_]+#?/g;
            const refsOf = (v) => {
                const toks = [];
                for (const mm of v.matchAll(REF)) {
                    let a = mm.index, b = a + mm[0].length;
                    if (mm[0].startsWith('$#') && a > 0) a--;
                    if (mm[0].endsWith('#') && v[b] === ' ') b++;
                    toks.push({ tok: mm[0], a, b });
                }
                return toks;
            };
            const refValue = (v, numOf) => {
                const toks = refsOf(v);
                const lits = [''], order = [];
                let last = 0, out = '';
                for (const t of toks) {
                    const lit = v.slice(last, t.a);
                    lits[lits.length - 1] += lit;
                    out += NS.pctArgs(lit);
                    let n = numOf(t.tok);
                    if (!n) { lits[lits.length - 1] += v.slice(t.a, t.b); out += v.slice(t.a, t.b); last = t.b; continue; }
                    order.push(n);
                    lits.push('');
                    out += `%${n}$s`;
                    last = t.b;
                }
                lits[lits.length - 1] += v.slice(last);
                out += NS.pctArgs(v.slice(last));
                return { lits, order, value: out };
            };
            let groups = 0, reused = 0, vanilla = 0;
            const dotVariants = (v) => { const out = []; let t = v; while (t.length > 1 && t.endsWith('.') && out.length < 4) { t = t.slice(0, -1); if (/\S/.test(t)) out.push(t); } return out; };
            for (const [path, m] of byPath) {
                const src = m.get('en_US') || m.get('en_GB') || [...m.values()].find(x => !/[^\u0000-ɏ\s\p{P}\p{S}\p{N}]/u.test(x.node.value)) || [...m.values()][0];
                let value = src.node.value;
                for (const x of m.values()) out.has(x.file) || add(x.file, 'exact', null), out.get(x.file).nodes.add(x.node);
                if (!looksLikeText(value, 'loose') && ![...m.values()].some(x => hasCJK(x.node.value))) continue;
                // 带 @引用 / $变量 的条目
                const srcToks = PH.test(value) ? [] : refsOf(value);
                PH.lastIndex = 0;
                if (srcToks.length) {
                    if (/^@/.test(srcToks[0].tok) || srcToks.some(t => t.tok[0] === '@')) out.refSyntax = true;
                    const nums = new Map();
                    for (const t of srcToks) if (!nums.has(t.tok)) nums.set(t.tok, nums.size + 1);
                    const conv = refValue(value, (tok) => nums.get(tok));
                    // 整条只是引用（"@quests.defaultRewardDescription"、"@tile.a & @tile.b"）：显示的就是被引用条目，不单独提取
                    if (!conv.lits.some(l => /\p{L}/u.test(l))) continue;
                    const key = ctx.alloc(`${prefix}.${path.replace(/[^A-Za-z0-9_.:\-]/g, '_')}`, conv.value, { file: src.file, kind: 'script', scope: 'xdict:' + prefix + ':' + path });
                    groups++;
                    for (const [lang, x] of m) {
                        const c = x === src ? conv : refValue(x.node.value, (tok) => nums.get(tok));
                        ctx.addTranslation(key, lang, c.value);
                        add(x.file, 'patterns', [key, c.lits, c.order]);
                        // 作者的 translate() 会去掉结尾的一个句点
                        const lastLit = c.lits[c.lits.length - 1];
                        if (lastLit.endsWith('.')) add(x.file, 'patterns', [key, [...c.lits.slice(0, -1), lastLit.slice(0, -1)], c.order]);
                    }
                    continue;
                }
                // 资源包 lang 里已经有同路径、同内容的键（作者把字典也导出成了 lang）：直接用它，不再新建重复的键
                // 也认游戏自己的命名：mobs.<id> ↔ entity.<id>.name、tile.<id> ↔ tile.<id>.name、items.<id> ↔ item.<id>(.name)
                const cands = [path, `${path}.name`];
                const idm = /^(mobs|entities|tile|blocks|items?)\.(.+)$/.exec(path);
                if (idm) {
                    const id = idm[2];
                    if (/^(mobs|entities)$/.test(idm[1])) cands.push(`entity.${id}.name`);
                    else if (/^(tile|blocks)$/.test(idm[1])) cands.push(`tile.${id}.name`);
                    else cands.push(`item.${id}.name`, `item.${id}`, `tile.${id}.name`);
                }
                const same = (k) => { const ex = ctx.existingValues && ctx.existingValues.get(k); return ex && (ex.has(value) || ex.has(value.replace(/\r?\n/g, '\\n'))); };
                let reuse = cands.find(same);
                // 原版物品 / 方块 / 生物：用游戏自带的翻译键（所有语言都有），英文内容一致才用
                if (!reuse && idm && NS.vanillaKeyFor) reuse = NS.vanillaKeyFor(idm[2], /^(mobs|entities)$/.test(idm[1]) ? 'entity' : /^(tile|blocks)$/.test(idm[1]) ? 'block' : 'item', value);
                if (reuse && !cands.includes(reuse)) {
                    vanilla++;
                    for (const x of m.values()) {
                        add(x.file, 'exact', [x.node.value, reuse]);
                        dotVariants(x.node.value).forEach(v => add(x.file, 'exact', [v, reuse]));
                    }
                    continue;
                }
                if (reuse) {
                    ctx.ref(reuse, src.file);
                    reused++;
                    for (const x of m.values()) {
                        add(x.file, 'exact', [x.node.value, reuse]);
                        dotVariants(x.node.value).forEach(v => add(x.file, 'exact', [v, reuse]));
                    }
                    continue;
                }
                const key = ctx.alloc(`${prefix}.${path.replace(/[^A-Za-z0-9_.:\-]/g, '_')}`, value, { file: src.file, kind: 'script', scope: 'xdict:' + prefix + ':' + path });
                groups++;
                for (const [lang, x] of m) {
                    ctx.addTranslation(key, lang, x.node.value);
                    if (PH.test(x.node.value)) {
                        PH.lastIndex = 0;
                        const lits = [''], order = [];
                        let last = 0, seq = 0;
                        for (const mm of x.node.value.matchAll(PH)) {
                            lits[lits.length - 1] += x.node.value.slice(last, mm.index);
                            order.push(mm[1] ? +mm[1] : ++seq);
                            lits.push('');
                            last = mm.index + mm[0].length;
                        }
                        lits[lits.length - 1] += x.node.value.slice(last);
                        add(x.file, 'patterns', [key, lits, order]);
                    } else {
                        add(x.file, 'exact', [x.node.value, key]);
                        // 作者的 translate() 每调用一次去掉结尾的一个句点（有时调用不止一次）
                        dotVariants(x.node.value).forEach(v => add(x.file, 'exact', [v, key]));
                    }
                    PH.lastIndex = 0;
                }
            }
            for (const v of out.values()) v.exact = v.exact.filter(Boolean);
            ctx.warn(`${dir || '(根目录)'}：识别到按语言分文件的翻译字典（${dicts.map(d => d.file.split('/').pop() + '=' + d.lang).join('、')}），合并 ${groups} 组${reused ? `；另有 ${reused} 组资源包 lang 里已有同名同内容的键，直接沿用` : ''}${vanilla ? `；${vanilla} 组是原版物品 / 生物名，改用游戏自带的翻译键` : ''}`);
        }
        return out;
    }

    // #335. A track name can be identical to a translated control. Follow
    // its binding to the display argument, not all uses of 'name' or 'title'.
    function songDisplaySlots({locals, helpers, resolve, scopeOf, directNew, isWrite}) {
        const slots = new Map();
        const display = ref => {
            const tpl = ref.parent, call = tpl.parent;
            if (tpl.type === 'TemplateLiteral' && tpl.expressions[0] === ref &&
                call.type === 'CallExpression' && call.arguments[0] === tpl &&
                call.callee.type === 'MemberExpression' && !call.callee.computed) return call.callee;
        };
        const action = m => propName(m) === 'setActionBar' && propName(m.object) === 'onScreenDisplay';
        const field = (b, name) => b.refs.some(r => r.parent.object === r && propName(r.parent) === name);
        for (const d of locals) {
            if (d.parent.kind !== 'const' || d.parent.parent.type !== 'BlockStatement') continue;
            const fallback = d.init?.type === 'LogicalExpression' && d.init.operator === '??' && isStr(d.init.right);
            const value = fallback ? d.init.left : d.init;
            if (propName(value) !== 'currentSongName' || value.computed) continue;
            const owner = resolve(value.object), binding = resolve(d.id);
            if (!owner || binding?.declaration !== d || owner.refs.some(isWrite) ||
                !['currentSongEvents','songInterval','songTick'].every(key => field(owner,key))) continue;
            for (const ref of binding.refs) {
                const m = display(ref);
                if (action(m) || propName(m) === 'label' && directNew(resolve(m.object)?.declaration.init,'CustomForm')) {
                    slots.set(ref, fallback ? d : null);
                }
            }
        }
        // The download callback displays the same title that the helper
        // uses for chunk storage. Neither the ID nor the progress is a name.
        for (const fn of helpers) {
            if (!fn.id || fn.params.length !== 3 || !fn.params.every(n => n.type === 'Identifier')) continue;
            const [,name,progress] = fn.params.map(p => resolve(p, fn));
            if (!progress?.refs.some(r => r.parent.type === 'CallExpression' &&
                propName(r.parent.callee) === 'sendMidiRequest' && r.parent.arguments.at(-1) === r)) continue;
            if (!name?.refs.some(r => {
                const tpl = r.parent, call = tpl.parent;
                if (tpl.type !== 'TemplateLiteral' || call.type !== 'CallExpression' ||
                    propName(call.callee) !== 'setDynamicProperty' || call.arguments[0] !== tpl) return false;
                const api = resolve(call.callee.object)?.declaration;
                return api?.type === 'ImportSpecifier' && api.imported.name === 'world' && api.parent.source.value === '@minecraft/server';
            })) continue;
            const helper = resolve(fn.id,fn.parent);
            if (helper?.declaration !== fn) continue;
            for (const ref of helper.refs) {
                const c = ref.parent;
                if (c.type !== 'CallExpression' || c.callee !== ref || c.arguments.length !== 3) continue;
                const [id,title,cb] = c.arguments;
                if (propName(id) !== 'id' || propName(title) !== 'title' || cb.type !== 'ArrowFunctionExpression') continue;
                const row = resolve(title.object);
                if (!row || row !== resolve(id.object) || row.refs.some(isWrite)) continue;
                for (const r of row.refs) {
                    const member = r.parent;
                    if (member.object === r && propName(member) === 'title' && scopeOf(r,false) === cb &&
                        action(display(member))) slots.set(member,null);
                }
            }
        }
        return slots;
    }

    // #337. In this two-line HUD only the first line contains words.
    // Its two possible exports take one and four arguments respectively.
    function playbackSite(info, source) {
        if (!info.ast || !source.includes('currentSongName') || !source.includes('setActionBar')) return;
        info.nativeDisplays = collectNativeDisplays(info.ast, source);
        if (!info.nativeDisplays?.songs?.size) return;
        let count = 0;
        walk(info.ast, n => {
            if (n.type === 'CallExpression' && propName(n.callee) === 'setActionBar') count++;
        });
        if (count !== 1) return;
        for (const [ref, decl] of info.nativeDisplays.songs) {
            const tpl = ref.parent;
            if (!decl || propName(tpl.parent.callee) !== 'setActionBar' || tpl.expressions.length !== 4) continue;
            const [,bar,elapsed,duration] = tpl.expressions;
            if (bar.type !== 'Identifier' || elapsed.type !== 'CallExpression' || duration.type !== 'CallExpression' ||
                elapsed.callee.type !== 'Identifier' || elapsed.callee.name !== duration.callee.name) continue;
            const parts = flattenConcat(tpl), lines = splitLines(parts);
            if (lines.length !== 2 || lines[0].length !== 2 || lines[0][1].expr !== ref ||
                !wordy(litText(lines[0])) || wordy(litText(lines[1])) || /%/.test(litText(parts)) ||
                parts.at(-1).expr !== duration) continue;
            const value = row => partsToValue(row).replace(/^(?:§.|\s)+/, '');
            return {ref, whole:value(parts), title:value(lines[0])};
        }
    }
    NS.playbackSite = playbackSite;

    // #187. A captured dragon changes the orb's variant and lore, not its name.
    // Only accept a stack passed unchanged to the nearby player's inventory.
    NS.orbPickup = function (ast, orb) {
        const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers);
        const native = (name, local) => imports.some(s => s.imported?.name === name && s.local.name === local);
        const vars = body => body.flatMap(n => n.kind === 'const' ? n.declarations : []);
        const call = (n, name, arg) => n?.type === 'CallExpression' && propName(n.callee) === name && n.arguments[0]?.value === arg;
        for (const st of ast.body) {
            const sub = st.expression, event = sub?.callee?.object;
            if (sub?.type !== 'CallExpression' || propName(sub.callee) !== 'subscribe' ||
                propName(event) !== 'scriptEventReceive' || propName(event.object) !== 'afterEvents' ||
                !native('system',event.object.object.name)) continue;
            const fn = sub.arguments[0], param = fn?.params?.[0]?.name;
            if (!param || fn.body.type !== 'BlockStatement') continue;
            const body = fn.body.body, bindings = vars(body);
            const field = name => bindings.find(d => propName(d.init) === name && d.init.object.name === param)?.id.name;
            const msg = field('message'), id = field('id'), sender = field('sourceEntity');
            if (!msg || !id || !sender) continue;
            const sw = body.find(n => n.type === 'SwitchStatement' && n.discriminant.name === msg);
            const steps = sw?.cases.find(c => c.test?.value === 'pickup')?.consequent;
            const guard = steps?.[0], test = guard?.test;
            if (guard?.type !== 'IfStatement' || guard.consequent.type !== 'ReturnStatement' ||
                !['!=','!=='].includes(test.operator) || test.left.name !== id || test.right.value !== orb) continue;
            const [variant, item, player, inv] = vars(steps);
            const attr = variant?.init, expr = item?.init, ctor = expr?.consequent;
            if (propName(attr) !== 'value' || !call(attr.object,'getComponent','minecraft:variant') ||
                attr.object.callee.object.name !== sender || expr?.type !== 'ConditionalExpression' ||
                expr.test.operator !== '===' || expr.test.left.name !== variant.id.name || expr.test.right.value !== 1 ||
                ctor.type !== 'NewExpression' || !native('ItemStack',ctor.callee.name) || ctor.arguments[0]?.value !== orb) continue;
            const nearest = player?.init?.object, bag = inv?.init;
            if (player?.init?.property?.value !== 0 || propName(nearest?.callee) !== 'getPlayers' ||
                propName(nearest.callee.object) !== 'dimension' || nearest.callee.object.object.name !== sender ||
                propName(bag) !== 'container' || !call(bag.object,'getComponent','minecraft:inventory') ||
                bag.object.callee.object.name !== player.id.name || !inv.id.name || !item.id.name) continue;
            const add = steps.find(n => propName(n.expression?.callee) === 'addItem')?.expression;
            if (add?.type !== 'CallExpression' || add.callee.object.name !== inv.id.name ||
                add.arguments[0]?.name !== item.id.name) continue;
            let unsafe = false;
            walk(fn, n => {
                if (n.type === 'Identifier' && n.name === ctor.callee.name &&
                    !(n.parent.type === 'NewExpression' && n.parent.callee === n)) unsafe = true;
            });
            // The only intervening exit is a full inventory. A different
            // return could specifically exclude the filled variant.
            for (const step of steps.slice(1, steps.findIndex(s => s.expression === add))) walk(step,n => {
                if (['BreakStatement','ThrowStatement','ContinueStatement'].includes(n.type)) unsafe = true;
                if (n.type === 'ReturnStatement') {
                    const cond = n.parent.test, left = cond?.left?.expression;
                    if (n.parent.consequent !== n || cond?.operator !== '===' || cond.right.value !== 0 ||
                        propName(left) !== 'emptySlotsCount' || left.object.name !== inv.id.name) unsafe = true;
                }
                if (n.type !== 'Identifier' || n.name !== item.id.name || n === item.id || n === add.arguments[0]) return;
                if (n.parent.object !== n || !['setLore','setDynamicProperty'].includes(propName(n.parent)) ||
                    n.parent.parent.callee !== n.parent) unsafe = true;
            });
            if (!unsafe) return true;
        }
        return false;
    };

    // #187. Firing the hook swaps the held item for a locked, unnamed
    // stack in the same slot. The projectile's own inventory is unrelated.
    NS.hookSlot = function (ast, id) {
        const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers);
        const api = (name, local) => imports.some(s => s.imported?.name === name && s.local.name === local);
        const vars = body => body.flatMap(n => n.declarations || []);
        const globals = vars(ast.body), find = name => ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
        const literal = value => globals.find(d => d.init?.value === value)?.id.name;
        const held = literal(id), hook = literal('cc_bv:hook');
        if (!held || !hook) return false;
        const registered = new Map();
        walk(ast, n => {
            if (n.type === 'CallExpression' && propName(n.callee) === 'registerCustomComponent' &&
                propName(n.callee.object) === 'itemComponentRegistry' && n.arguments[1]?.name)
                registered.set(n.arguments[0]?.name,n.arguments[1].name);
        });
        if (!registered.has(hook) || !registered.has(held)) return false;
        const handler = globals.find(d => d.id.name === registered.get(hook))?.init;
        const use = handler?.properties?.find(p => propKey(p) === 'onUse')?.value;
        const fn = use?.name && find(use.name);
        if (!fn?.params[0]?.name) return false;
        const body = fn.body.body, local = vars(body);
        const [bind] = body.at(-2)?.declarations || [], wrap = bind?.init, item = wrap?.arguments?.[0];
        if (!bind?.id.name || wrap?.type !== 'CallExpression' || item?.type !== 'NewExpression' ||
            !api('ItemStack',item.callee.name) || item.arguments[0]?.name !== held) return false;
        const copy = wrap.callee.name && find(wrap.callee.name);
        const clone = copy?.body.body[0]?.declarations?.[0], returned = copy?.body.body.at(-1)?.argument;
        if (!clone?.id.name || propName(clone.init?.callee) !== 'clone' ||
            clone.init.callee.object.name !== copy.params[0]?.name || returned?.expressions?.at(-1)?.name !== clone.id.name) return false;
        let unsafe = false;
        walk(copy, n => { if (propName(n) === 'nameTag') unsafe = true; });
        if (unsafe) return false;
        const player = local.find(d => propName(d.init) === 'source' && d.init.object.name === fn.params[0].name)?.id.name;
        const slot = local.find(d => propName(d.init) === 'selectedSlotIndex' && d.init.object.name === player)?.id.name;
        const actions = body.at(-1)?.expression?.expressions;
        if (!player || !slot || actions?.length !== 3) return false;
        const [lock, link, write] = actions, call = write.type === 'ChainExpression' ? write.expression : write;
        const inv = call.callee?.object?.object;
        const components = inv?.arguments?.[0]?.object?.name;
        if (!api('EntityComponentTypes',components) || [...fn.params, ...local.map(d => d.id)].some(n =>
            [item.callee.name, components, held, wrap.callee.name].includes(n.name))) return false;
        return propName(lock.left) === 'lockMode' && lock.left.object.name === bind.id.name &&
            propName(link.callee) === 'setDynamicProperty' && link.callee.object.name === bind.id.name &&
            link.arguments[0]?.value === 'linked.entity.id' && propName(call.callee) === 'setItem' &&
            call.arguments[0]?.name === slot && call.arguments[1]?.name === bind.id.name &&
            propName(call.callee.object) === 'container' && propName(inv?.callee) === 'getComponent' &&
            inv.callee.object.name === player && propName(inv.arguments[0]) === 'Inventory';
    };

    // #187. Match the actual drive component registered at startup, not
    // a debug command or a test of a disk already held by the player.
    function driveDiskLabels(ast, imports, stacks, drives, add) {
        const systems = new Set(imports.filter(s => s.imported?.name === 'system').map(s => s.local.name));
        const handlers = new Map();
        for (const st of ast.body) for (const d of st.declarations || []) {
            if (d.init?.type !== 'ObjectExpression') continue;
            const fn = d.init.properties.find(p => propKey(p) === 'onPlayerBreak' && p.method);
            if (fn && d.id.name) handlers.set(d.id.name,fn.value);
        }
        // The bundle joins consecutive calls with commas.
        const expressions = body => body.flatMap(st => st.expression?.type === 'SequenceExpression'
            ? st.expression.expressions : [st.expression || st]);
        for (const sub of expressions(ast.body)) {
            if (propName(sub.callee) !== 'subscribe' || propName(sub.callee.object) !== 'startup' ||
                propName(sub.callee.object.object) !== 'beforeEvents' || !systems.has(sub.callee.object.object.object.name)) continue;
            const cb = sub.arguments[0], event = cb?.params?.[0]?.name;
            if (!event || cb.body.type !== 'BlockStatement') continue;
            for (const call of expressions(cb.body.body)) {
                if (propName(call.callee) !== 'registerCustomComponent' || propName(call.callee.object) !== 'blockComponentRegistry' ||
                    call.callee.object.object.name !== event) continue;
                const id = drives.get(call.arguments[0]?.value), fn = handlers.get(call.arguments[1]?.name);
                if (!id || !fn?.params[0]?.name) continue;
                const [read,guard] = fn.body.body, data = read?.declarations?.[0];
                const block = n => propName(n) === 'block' && n.object.name === fn.params[0].name;
                if (!data?.id.name || !block(data.init?.arguments?.[0]) || guard?.type !== 'IfStatement' ||
                    !(guard.test.name === data.id.name || propName(guard.test) === 'length' && guard.test.object.name === data.id.name) ||
                    guard.consequent.type !== 'BlockStatement') continue;
                const [make,...body] = expressions(guard.consequent.body), item = make?.declarations?.[0];
                const drop = body.pop(), ctor = item?.init;
                if (make?.kind !== 'const' || make.declarations.length !== 1 || !item.id.name ||
                    ctor?.type !== 'NewExpression' || !stacks.has(ctor.callee.name) || ctor.arguments[0]?.value !== id ||
                    [fn.params[0].name,data.id.name,item.id.name].includes(ctor.callee.name) ||
                    propName(drop?.callee) !== 'spawnItem' || propName(drop.callee.object) !== 'dimension' ||
                    !block(drop.callee.object.object) || drop.arguments[0]?.name !== item.id.name ||
                    propName(drop.arguments[1]) !== 'location' || !block(drop.arguments[1].object)) continue;
                // Allow a single property copy or a loop copying fluid entries.
                // A rename, reassignment or passing the item elsewhere is unsafe.
                let copied = false, escaped = false;
                for (const st of body) walk(st, n => {
                    if (n.type !== 'Identifier' || n.name !== item.id.name) return;
                    if (n.parent.object === n && propName(n.parent) === 'setDynamicProperty' && n.parent.parent.callee === n.parent) copied = true;
                    else escaped = true;
                });
                if (copied && !escaped) add(id);
            }
        }
    }

    // #187. A backpack divides each fluid level into three eight-unit
    // segments. Follow the generated IDs to a complete, hoverable row.
    NS.backpackTankLabels = function (ast,rows,add) {
        const stacks = new Set(ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers).filter(s => s.imported?.name === 'ItemStack').map(s => s.local.name));
        for (const d of ast.body.flatMap(n => n.declarations || [])) {
            const cls = d.init?.type === 'NewExpression' && d.init.callee;
            if (cls?.type !== 'ClassExpression') continue;
            const method = key => cls.body.body.find(n => n.type === 'MethodDefinition' && !n.computed && n.key.name === key)?.value;
            const write = method('changeItemSlot'), update = method('updateTanks'), render = method('spawnBackpackEntity');
            if (!write || !update || !render || write.params.length !== 3 || write.body.body.length !== 3) continue;
            const [inventory,item,send] = write.body.body, inv = inventory.declarations?.[0], stack = item.declarations?.[0];
            const get = inv?.init?.object, set = send.expression;
            // A second declarator or argument could rename the stack before setItem.
            if (inventory.declarations?.length !== 1 || item.declarations?.length !== 1 ||
                get?.arguments?.length !== 1 || stack?.init?.arguments?.length !== 2 ||
                stack.init.arguments[1].value !== 1 || set?.arguments?.length !== 2) continue;
            if (!inv?.id.name || propName(inv.init) !== 'container' || propName(get?.callee) !== 'getComponent' ||
                get.callee.object.name !== write.params[0].name || get.arguments[0]?.value !== 'inventory' ||
                !stack?.id.name || stack.init?.type !== 'NewExpression' || !stacks.has(stack.init.callee.name) ||
                write.params.some(p => !p.name || p.name === stack.init.callee.name) ||
                stack.init.arguments[0]?.name !== write.params[2].name || propName(set?.callee) !== 'setItem' ||
                set.callee.object.name !== inv.id.name || set.arguments[0]?.name !== write.params[1].name ||
                set.arguments[1]?.name !== stack.id.name) continue;
            const fluids = new Set();
            walk(update,n => {
                if (['water','lava'].includes(n.value?.value) && propKey(n) === 'minecraft:'+n.value.value+'_bucket')
                    fluids.add(n.value.value);
            });
            let container;
            walk(render,n => {
                if (propName(n.left) === 'nameTag' && n.right?.value === 'screen.backpack' &&
                    propName(n.left.object.right?.callee) === 'spawnEntity' &&
                    n.left.object.right.arguments[0]?.value === 'rc:backpack_container') container = n.left.object.left?.name;
            });
            if (!container) continue;
            walk(render,decl => {
                if (decl.type !== 'VariableDeclarator' || propName(decl.init?.callee) !== 'map' || !decl.id.name) return;
                const fn = decl.init.arguments[0], level = fn?.params?.[0]?.name, empty = fn?.body, full = empty?.alternate;
                const condition = (node,num) => node?.test?.operator === '===' && node.test.left.value === num &&
                    node.test.right.name === level;
                const a = full?.consequent,b = full?.alternate;
                if (!level || !condition(empty,0) || empty.consequent?.value !== 'rc:empty_tank' || !condition(full,8) ||
                    a?.type !== 'TemplateLiteral' || b?.type !== 'TemplateLiteral' ||
                    a.quasis.map(q=>q.value.cooked).join('|') !== 'rc:|_tank_full' ||
                    b.quasis.map(q=>q.value.cooked).join('|') !== 'rc:|_tank_|' ||
                    propName(a.expressions[0]) !== 'type' || propName(b.expressions[0]) !== 'type' ||
                    a.expressions[0].object.name !== b.expressions[0].object.name || b.expressions[1]?.name !== level) return;
                const body = decl.parent.parent.body;
                if (!Array.isArray(body)) return;
                const at = body.indexOf(decl.parent), row = decl.init.callee.object.name, loop = body[at-1];
                const clamp = loop?.body?.expression, fill = clamp?.consequent?.expressions, rest = clamp?.alternate?.expressions;
                const vars = body[at-2]?.declarations, init = loop?.init?.declarations?.[0], index = init?.id.name;
                const amount = vars?.[0]?.id.name, tank = a.expressions[0].object.name;
                const writes = op => op?.operator === '=' && op.left.computed &&
                    op.left.object.name === row && op.left.property.name === index;
                if (!tank || !amount || !row || !index || vars.length !== 2 || propName(vars[0].init) !== 'amount' ||
                    vars[0].init.object.name !== tank || vars[1].id.name !== row || vars[1].init?.elements?.length !== 3 ||
                    loop.type !== 'ForStatement' || loop.init.declarations.length !== 1 || init.init?.value !== 0 ||
                    loop.test?.operator !== '<' || loop.test.left.name !== index || loop.test.right.value !== 3 ||
                    loop.update?.operator !== '++' || loop.update.argument.name !== index ||
                    clamp?.test?.operator !== '>' || clamp.test.left.name !== amount || clamp.test.right.value !== 8 ||
                    fill?.length !== 2 || !writes(fill[0]) || fill[0].right.value !== 8 ||
                    fill[1].operator !== '-=' || fill[1].left.name !== amount || fill[1].right.value !== 8 ||
                    rest?.length !== 2 || !writes(rest[0]) || rest[0].right.name !== amount ||
                    rest[1].operator !== '=' || rest[1].left.name !== amount || rest[1].right.value !== 0) return;
                const calls = body[at+1]?.expression?.expressions;
                if (!calls || ![...rows].some(start => [0,1,2].every(i => {
                    const call = calls[i], item = call?.arguments?.[2];
                    return propName(call?.callee) === 'changeItemSlot' && call.callee.object.type === 'ThisExpression' &&
                        call.arguments[0]?.name === container && call.arguments[1]?.value === start+i &&
                        item?.object?.name === decl.id.name && item.property?.value === i;
                }))) return;
                add('rc:empty_tank');
                for (const fluid of fluids) for (let i=1; i<=8; i++) add('rc:'+fluid+'_tank_'+(i===8?'full':i));
            });
        }
    };

    // #187. The no-ammo sling replaces the held stack until use stops.
    NS.slingshotSwap = function (ast,loaded,empty) {
        const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers);
        const api = (name,local) => imports.some(s => s.imported?.name === name && s.local.name === local);
        const handlers = new Map();
        for (const st of ast.body) for (const sub of st.expression?.expressions || [st.expression]) {
            if (propName(sub?.callee) !== 'subscribe' || propName(sub.callee.object.object) !== 'afterEvents' ||
                !api('world',sub.callee.object.object.object.name)) continue;
            const event = propName(sub.callee.object);
            if (!['itemStartUse','itemStopUse'].includes(event)) continue;
            const handler = sub.arguments[0], first = handler?.body?.body?.[0]?.declarations?.[0];
            if (!first?.init?.name || first.init.name !== handler.params?.[0]?.name) continue;
            const source = first.id.properties?.find(p => propKey(p) === 'source')?.value.name;
            if (!source) continue;
            const [from,to] = event === 'itemStartUse' ? [loaded,empty] : [empty,loaded];
            walk(handler,call => {
                if (call.type === 'CallExpression' && call.callee.name && call.arguments[0]?.name === source &&
                    call.arguments[1]?.value === from && call.arguments[2]?.value === to) handlers.set(event,call.callee.name);
            });
        }
        const swap = handlers.get('itemStartUse');
        if (!swap || handlers.get('itemStopUse') !== swap) return false;
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === swap);
        if (!fn || fn.params.length !== 3 || fn.params.some(p => !p.name)) return false;
        const [get,loop] = fn.body.body, inv = get?.declarations?.[0], call = inv?.init?.object;
        if (!inv?.id.name || propName(inv.init) !== 'container' || propName(call?.callee) !== 'getComponent' ||
            call.callee.object.name !== fn.params[0].name || call.arguments[0]?.value !== 'minecraft:inventory' ||
            loop?.type !== 'ForStatement' || loop.body.type !== 'BlockStatement') return false;
        const [read,guard] = loop.body.body, item = read?.declarations?.[0], index = loop.init?.declarations?.[0]?.id.name;
        const test = guard?.test?.left?.expression;
        if (!index || !item?.id.name || propName(item.init?.callee) !== 'getItem' ||
            item.init.callee.object.name !== inv.id.name || item.init.arguments[0]?.name !== index ||
            propName(test) !== 'typeId' || test.object.name !== item.id.name || !['==','==='].includes(guard.test.operator) ||
            guard.test.right.name !== fn.params[1].name || guard.consequent?.type !== 'BlockStatement') return false;
        const body = guard.consequent.body, replacement = body.at(-2)?.declarations?.[0], ctor = replacement?.init;
        const actions = body.at(-1)?.argument?.expressions, write = actions?.at(-1)?.argument;
        if (!replacement?.id.name || ctor?.type !== 'NewExpression' || !api('ItemStack',ctor.callee.name) ||
            ctor.arguments[0]?.name !== fn.params[2].name || propName(write?.callee) !== 'setItem' ||
            write.callee.object.name !== inv.id.name || write.arguments[0]?.name !== index ||
            write.arguments[1]?.name !== replacement.id.name) return false;
        let safe = true;
        walk(fn, n => {
            if (n.id?.name === ctor.callee.name || n.params?.some(p => p.name === ctor.callee.name) ||
                propName(n) === 'nameTag') safe = false;
        });
        return safe;
    };

    // #187. The quarry registers its description inline, the Tesseract by
    // module variable. Only an unnamed default button uses its item label.
    NS.machineButtonLabels = function (ast, machines, buttons, add) {
        const expressions = body => body.flatMap(st => st.expression?.type === 'SequenceExpression'
            ? st.expression.expressions : [st.expression || st]);
        const field = (obj,key) => {
            if (obj?.type !== 'ObjectExpression' || obj.properties.some(p => !propKey(p))) return;
            const found = obj.properties.filter(p => propKey(p) === key);
            if (found.length === 1 && found[0].kind === 'init') return found[0].value;
        };
        const worlds = new Set(ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers).filter(s => s.imported?.name === 'world').map(s => s.local.name));
        const values = new Map(ast.body.flatMap(n => n.declarations || []).map(d => [d.id.name,d.init]));
        const register = new Set();
        for (const fn of ast.body) {
            if (fn.type !== 'FunctionDeclaration' || !fn.params[0]?.name) continue;
            const last = fn.body.body.at(-1)?.expression, send = last?.operator === '!' ? last.argument : last;
            if (propName(send?.arguments?.[0]) !== 'RegisterMachine' || !send.arguments[1]?.name) continue;
            const msg = fn.body.body.flatMap(n => n.declarations || []).find(d => d.id.name === send.arguments[1].name);
            const desc = field(msg?.init,'uiElements')?.expression;
            if (propName(desc) === 'elements' && propName(desc.object) === 'ui' &&
                propName(desc.object.object) === 'description' && desc.object.object.object.name === fn.params[0].name) register.add(fn.id.name);
        }
        for (const sub of expressions(ast.body)) {
            if (propName(sub.callee) !== 'subscribe' || propName(sub.callee.object) !== 'worldInitialize' ||
                propName(sub.callee.object.object) !== 'afterEvents' || !worlds.has(sub.callee.object.object.object.name)) continue;
            const cb = sub.arguments[0];
            if (cb?.params?.length !== 0 || cb.body.type !== 'BlockStatement' ||
                cb.body.body.some(n => n.type !== 'ExpressionStatement')) continue;
            for (const call of expressions(cb.body.body)) {
                if (!register.has(call.callee?.name) || call.arguments.length !== 1) continue;
                const arg = call.arguments[0], machine = arg.type === 'Identifier' ? values.get(arg.name) : arg;
                const description = field(machine,'description'), id = field(description,'id')?.value;
                const elements = field(field(description,'ui'),'elements'), slots = machines.get(id);
                const callable = fn => fn?.type === 'FunctionExpression' || fn?.type === 'ArrowFunctionExpression';
                if (!slots || !callable(field(field(machine,'events'),'onButtonPressed'))) continue;
                // A computed property, spread or call can supply custom button labels.
                // The verified updater returns only an energy bar.
                if (machine.properties.some(p => propKey(p) === 'handlers')) {
                    const handlers = field(machine,'handlers'), update = field(handlers,'updateUi');
                    if (!callable(update)) continue;
                    const body = update.body;
                    const result = body.type === 'BlockStatement' && body.body.length === 1 &&
                        body.body[0].type === 'ReturnStatement' ? body.body[0].argument : body;
                    if (result?.type !== 'ObjectExpression' || result.properties.some(p => propKey(p) !== 'storageBars')) continue;
                }
                for (const [item,key] of buttons) {
                    if ((id === 'rc:quarry') !== item.startsWith('rc:')) continue;
                    const button = field(elements,key), defaults = field(button,'defaults');
                    if (field(button,'type')?.value === 'button' && slots.has(field(button,'index')?.value) &&
                        field(defaults,'itemId')?.value === item && defaults.properties.length === 1) add(item);
                }
            }
        }
    };

    // #187. Only follow unrenamed drops and ItemStacks placed directly into a storage button.
    NS.hiddenItemDisplays = function (ast, slots, add, driveDrops = new Map()) {
        const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server')
            .flatMap(n => n.specifiers);
        const stacks = new Set(imports.filter(s => s.imported?.name === 'ItemStack').map(s => s.local.name));
        const namespaces = new Set(imports.filter(s => s.type === 'ImportNamespaceSpecifier').map(s => s.local.name));
        if (driveDrops.size) driveDiskLabels(ast, imports, stacks, driveDrops, add);
        const prefix = 'fluffyalien_asn:storage_viewer_ui_';
        const labels = new Map();
        for (const n of ast.body) for (const d of n.declarations || []) {
            if (isStr(d.init) && d.init.value.startsWith(prefix)) labels.set(d.id.name,d.init.value);
        }
        let stackButton = false, cycles = false;
        for (const fn of ast.body) {
            const sub = fn.expression;
            if (propName(sub?.callee) === 'subscribe' && propName(sub.callee.object) === 'entitySpawn' &&
                propName(sub.callee.object.object) === 'afterEvents' &&
                propName(sub.callee.object.object.object) === 'world' &&
                namespaces.has(sub.callee.object.object.object.object.name)) {
                walk(sub, n => {
                    if (n.type !== 'VariableDeclarator' || !n.id.name || n.parent.kind !== 'const' ||
                        n.parent.declarations.length !== 1 || n.init?.type !== 'NewExpression' ||
                        propName(n.init.callee) !== 'ItemStack' || !namespaces.has(n.init.callee.object.name) ||
                        n.init.arguments[0]?.value !== 'vtng_pb:honey_treat_type') return;
                    const statements = n.parent.parent.body;
                    if (!Array.isArray(statements)) return;
                    for (const st of statements) {
                        if (st.start < n.end) continue;
                        const call = st.expression;
                        if (propName(call?.callee) === 'spawnItem' && propName(call.callee.object) === 'dimension' &&
                            call.arguments[0]?.name === n.id.name) { add(n.init.arguments[0].value); break; }
                        // The handler copies lore, but never passes the stack
                        // to another helper or changes its display name.
                        let escaped = false;
                        walk(st, v => {
                            if (v.type !== 'Identifier' || v.name !== n.id.name) return;
                            if (v.parent.object !== v || !['getLore','setLore'].includes(propName(v.parent))) escaped = true;
                        });
                        if (escaped) break;
                    }
                });
            }
            if (!slots.size || fn.type !== 'FunctionDeclaration') continue;
            const inv = fn.body.body.flatMap(n => n.declarations || []).find(d => propName(d.init) === 'container' &&
                propName(d.init.object.callee) === 'getComponent' && d.init.object.arguments[0]?.value === 'inventory');
            if (!inv?.id.name) continue;
            // Reject ambiguous references in this renderer. A local name may hide
            // either the module's item ID or the native ItemStack constructor.
            const local = new Set();
            const bind = pattern => {
                if (!pattern) return;
                if (pattern.type === 'Identifier') local.add(pattern.name);
                else if (pattern.type === 'AssignmentPattern') bind(pattern.left);
                else if (pattern.type === 'RestElement') bind(pattern.argument);
                else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(bind);
                else if (pattern.type === 'ObjectPattern') pattern.properties.forEach(p => bind(p.value || p));
            };
            walk(fn, n => {
                if (n.id) bind(n.id);
                if (n.params) n.params.forEach(bind);
                if (n.type === 'CatchClause') bind(n.param);
                if (n.type === 'AssignmentExpression') bind(n.left);
            });
            walk(fn.body, n => {
                if (n.type !== 'CallExpression' || propName(n.callee) !== 'setItem' || n.callee.object.name !== inv.id.name) return;
                const [slot,item] = n.arguments;
                if (!slots.has(slot?.value) || item?.type !== 'NewExpression' ||
                    !stacks.has(item.callee.name) || local.has(item.callee.name)) return;
                const record = value => {
                    if (value?.type === 'ConditionalExpression') { record(value.consequent); record(value.alternate); }
                    else if (value?.type === 'Identifier' && !local.has(value.name) && labels.has(value.name)) add(labels.get(value.name));
                    else if (value?.type === 'TemplateLiteral' && value.quasis.length === 2 &&
                        value.quasis[0].value.cooked === prefix + 'stack_size_' && value.quasis[1].value.cooked === '' &&
                        propName(value.expressions[0].callee) === 'toString' &&
                        propName(value.expressions[0].callee.object) === 'stackSize') {
                        stackButton = true;
                    }
                };
                record(item.arguments[0]);
            });
        }
        // The dynamic suffix is emitted only for the seven values in the
        // viewer's 1 → 2 → ... → 64 → 1 click cycle.
        if (stackButton) walk(ast, n => {
            if (n.type !== 'AssignmentExpression' || propName(n.left) !== 'stackSize' ||
                n.right.type !== 'ConditionalExpression') return;
            const {test,consequent,alternate} = n.right;
            const same = v => propName(v) === 'stackSize' && v.object.name === n.left.object.name;
            if (test.operator === '>=' && same(test.left) && test.right.value === 64 &&
                consequent.value === 1 && alternate.operator === '*' && alternate.left.value === 2 && same(alternate.right)) cycles = true;
        });
        if (cycles) for (let size = 1; size <= 64; size *= 2) add(prefix + 'stack_size_' + size);
    };

    // #433：只处理原生表单的显示位置。输入控件保留可写对象，事件名按玩家原文回显。
    function moonFormSlots(ast, file, { imports, resolve, isWrite, isForm, knownForm, directNew, helpers }) {
        if (!/(?:^|\/)scripts\/no_moon\/(?:block_components|config)\.js$/.test(file)) return;
        const captions = new Map(), fields = new Set(), descriptions = new Map(), echoed = new Set();
        const ui = imports.get('CustomForm');
        // 这个分页函数还对外导出，外部传入的非原生表单不能改用消息对象。
        const tab = ui && helpers.find(fn => fn.id.name === 'addMobSpawningTab' && fn.params[0]?.type === 'Identifier');
        let forwarded;
        if (tab) {
            const target = resolve(tab.id, tab.parent), param = resolve(tab.params[0], tab);
            if (target?.declaration === tab && param?.declaration === tab && !param.refs.some(isWrite) &&
                target.refs.some(ref => ref.parent.type === 'CallExpression' && ref.parent.callee === ref &&
                    ref.parent.arguments[0] && knownForm(ref.parent.arguments[0]))) forwarded = param;
        }
        walk(ast, n => {
            if (isForm(n) && n.arguments[1]?.value === 'TERMINAL' && n.arguments.length <= 3) {
                captions.set(n.arguments[1], 'terminal');
            }
            if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.computed ||
                n.arguments.some(a => a.type === 'SpreadElement')) return;
            const method = propName(n.callee), form = n.callee.object;
            const extra = forwarded && resolve(form) === forwarded && resolve(ui.local, n)?.declaration === ui;
            if (!extra && !knownForm(form)) return;
            const [label, input] = n.arguments;
            if (method === 'textField' && input) {
                fields.add(n);
                if (label.value === 'password') captions.set(label, 'password');
                const variable = resolve(input)?.declaration;
                if (input.name === 'className' && directNew(variable?.init, 'ObservableString')) {
                    const binding = resolve(input);
                    for (const ref of binding.refs) {
                        const call = ref.parent.parent;
                        if (propName(ref.parent) !== 'subscribe' || call.type !== 'CallExpression' ||
                            !/Function/.test(call.arguments[0]?.type)) continue;
                        walk(call.arguments[0], node => {
                            if (node.type !== 'AssignmentExpression' || node.left.name !== 'eventName') return;
                            const value = resolve(node.left);
                            if (value?.declaration?.init?.value === '') value.refs.forEach(r => echoed.add(r));
                        });
                    }
                }
            }
            if (method === 'button' && label?.value === 'enter') captions.set(label, 'enter');
            const index = method === 'slider' ? 4 : ['textField','toggle'].includes(method) ? 2 : -1;
            const options = n.arguments[index];
            if (options?.type !== 'ObjectExpression') return;
            for (const p of options.properties) {
                if (propKey(p) !== 'description' || p.kind !== 'init' || p.shorthand) continue;
                const v = p.value;
                const variable = resolve(v)?.declaration;
                if (isStr(v) || v.type === 'TemplateLiteral' ||
                    (isStr(variable?.init) && variable.parent.kind === 'const')) {
                    descriptions.set(v, extra ? form.name + ' instanceof ' + ui.local.name : '');
                }
            }
        });
        return { captions, fields, descriptions, echoed };
    }

    // Only local, read-only Ore UI flows can change their Observable type. In
    // particular, a method on an object says nothing about its other callers.
    function collectNativeDisplays(ast, source, file = '') {
        const imports = new Map();
        for (const node of ast.body) {
            if (node.type !== 'ImportDeclaration' || node.source.value !== '@minecraft/server-ui') continue;
            for (const spec of node.specifiers) {
                if (spec.type === 'ImportSpecifier') imports.set(spec.imported.name || spec.imported.value, spec);
            }
        }
        const music = /currentSongName|sendMidiRequest/.test(source) &&
            ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server');
        if (!imports.has('CustomForm') && !music) return null;

        const isFunction = node => !!node.params && /Function/.test(node.type);
        const scopeOf = (node, lexical) => {
            for (let p = node.parent; p; p = p.parent) {
                if (p === ast || isFunction(p) || p.type === 'StaticBlock' ||
                    (lexical && /^(BlockStatement|ForStatement|ForInStatement|ForOfStatement|SwitchStatement|CatchClause)$/.test(p.type))) return p;
            }
            return ast;
        };
        const scopes = new Map(), declarations = new Set();
        const bind = (pattern, scope, declaration) => {
            if (!pattern) return;
            const bindChild = child => bind(child, scope, declaration);
            switch (pattern.type) {
                case 'Identifier': {
                    declarations.add(pattern);
                    if (!scopes.has(scope)) scopes.set(scope, new Map());
                    const names = scopes.get(scope);
                    names.set(pattern.name, names.has(pattern.name) ? null : { declaration, refs: [] });
                    break;
                }
                case 'AssignmentPattern': bindChild(pattern.left); break;
                case 'RestElement': bindChild(pattern.argument); break;
                case 'ArrayPattern': pattern.elements.forEach(bindChild); break;
                case 'ObjectPattern': pattern.properties.forEach(p => bindChild(p.value || p)); break;
            }
        };
        const locals = [], helpers = [], constructors = [];
        walk(ast, node => {
            if (node.type === 'VariableDeclarator') {
                const scope = scopeOf(node, node.parent.kind !== 'var');
                bind(node.id, scope, node);
                if (node.id.type === 'Identifier') locals.push(node);
            } else if (isFunction(node)) {
                if (node.type === 'FunctionDeclaration') {
                    bind(node.id, scopeOf(node, true), node);
                    if (node.id) helpers.push(node);
                } else bind(node.id, node, node);
                for (const param of node.params) bind(param, node, node);
            } else if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
                bind(node.id, node.type === 'ClassDeclaration' ? scopeOf(node, true) : node, node);
            } else if (node.type === 'CatchClause') bind(node.param, node, node);
            else if (/^Import.*Specifier$/.test(node.type)) bind(node.local, ast, node);
            else if (node.type === 'NewExpression') constructors.push(node);
        });
        const resolve = (id, scope = id.parent) => {
            if (id.type !== 'Identifier') return null;
            for (let p = scope; p; p = p.parent) {
                const names = scopes.get(p);
                if (names?.has(id.name)) return names.get(id.name);
            }
            return null;
        };
        let dynamicScope = false;
        walk(ast, node => {
            if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'eval') dynamicScope = true;
            if (node.type !== 'Identifier' || declarations.has(node)) return;
            const p = node.parent;
            if ((p.type === 'MemberExpression' && p.property === node && !p.computed) ||
                ((p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') && p.key === node && !p.computed) ||
                /^Import.*Specifier$/.test(p.type) ||
                (p.type === 'ExportSpecifier' && p.local !== node) || p.label === node) return;
            resolve(node)?.refs.push(node);
        });
        if (dynamicScope) return null;

        const directNew = (node, name) => node?.type === 'NewExpression' && imports.has(name) &&
            resolve(node.callee)?.declaration === imports.get(name) &&
            node.arguments.every(arg => arg.type !== 'SpreadElement');
        const isForm = node => directNew(node, 'CustomForm');
        const isReadonly = node => {
            if (!directNew(node, 'ObservableString') || node.arguments.length < 1 || node.arguments.length > 2) return false;
            const options = node.arguments[1];
            return !options || (options.type === 'ObjectExpression' && options.properties.every(p =>
                p.type === 'Property' && !p.computed && p.kind === 'init' &&
                (isStr(p.key) ? p.key.value : p.key.name) === 'clientWritable' &&
                p.value.type === 'Literal' && p.value.value === false));
        };
        const isExported = node => /^(ExportNamedDeclaration|ExportDefaultDeclaration)$/.test(node.parent.type);
        const isWrite = ref => {
            let node = ref, p = node.parent;
            while ((p.type === 'AssignmentPattern' && p.left === node) || p.type === 'RestElement' ||
                   p.type === 'ArrayPattern' || p.type === 'ObjectPattern' ||
                   (p.type === 'Property' && p.value === node && p.parent.type === 'ObjectPattern')) {
                node = p;
                p = p.parent;
            }
            return p.type === 'UpdateExpression' ||
                ((p.type === 'AssignmentExpression' || p.type === 'ForOfStatement' || p.type === 'ForInStatement') && p.left === node);
        };
        const songs = music ? songDisplaySlots({locals,helpers,resolve,scopeOf,directNew,isWrite}) : null;
        if (!imports.has('CustomForm')) return {songs};
        const forms = new Set();
        const markForm = (binding, constructorAssignment = null) => {
            if (binding && !binding.refs.some(ref => {
                if (ref === constructorAssignment) return false;
                const member = ref.parent;
                return isWrite(ref) || (member.type === 'MemberExpression' && member.object === ref &&
                    (isWrite(member) || (member.parent.type === 'UnaryExpression' && member.parent.operator === 'delete')));
            })) forms.add(binding);
        };
        for (const d of locals) {
            if (isExported(d.parent)) continue;
            const binding = resolve(d.id);
            if (binding?.declaration !== d) continue;
            if (isForm(d.init)) markForm(binding);
            else if (!d.init && isFunction(scopeOf(d, false))) {
                // A form can be declared outside a try block and created inside it.
                // Allow one direct constructor assignment and reject any other write.
                const assignment = binding.refs.find(ref => {
                    const p = ref.parent;
                    return p.type === 'AssignmentExpression' && p.left === ref && p.operator === '=' && isForm(p.right);
                });
                if (assignment) markForm(binding, assignment);
            }
        }
        const knownForm = node => !!node && (isForm(node) || forms.has(resolve(node)));

        // Propagate through direct calls to named functions only. A returned,
        // exported or aliased function can receive a different kind of object.
        const directHelpers = new Map();
        for (const fn of helpers) {
            const binding = resolve(fn.id, fn.parent);
            if (!binding?.refs.length || isExported(fn) || binding.refs.some(ref =>
                ref.parent.type !== 'CallExpression' || ref.parent.callee !== ref ||
                ref.parent.arguments.some(arg => arg.type === 'SpreadElement'))) continue;
            directHelpers.set(binding, { fn, calls: binding.refs.map(ref => ref.parent) });
        }
        const propagateForms = () => {
            for (const { fn, calls } of directHelpers.values()) {
                fn.params.forEach((param, i) => {
                    if (param.type === 'Identifier' && calls.every(call => knownForm(call.arguments[i]))) {
                        markForm(resolve(param, fn));
                    }
                });
            }
        };
        propagateForms();
        propagateForms();

        // An options object may hold a local display callback (such as a
        // form's row builder). Follow its one direct handoff, never an
        // exported, returned, computed or aliased callback.
        for (const d of locals) {
            if (d.init?.type !== 'ObjectExpression' || !isFunction(scopeOf(d, false))) continue;
            const binding = resolve(d.id);
            if (binding?.declaration !== d) continue;
            const callbacks = new Map();
            const arrowProperties = new Set();
            if (!d.init.properties.every(p => p.type === 'Property' && !p.computed && p.kind === 'init' &&
                (p.key.name || p.key.value) !== '__proto__')) continue;
            for (const p of d.init.properties) {
                if (p.value.type === 'ArrowFunctionExpression') arrowProperties.add(p.key.name || p.key.value);
            }
            let handoff;
            const local = binding.refs.every(ref => {
                const p = ref.parent;
                if (p.type === 'MemberExpression' && p.object === ref && !p.computed && propName(p) !== '__proto__') {
                    const assign = p.parent;
                    if (assign.type !== 'AssignmentExpression' || assign.operator !== '=' || assign.left !== p) return false;
                    const key = propName(p);
                    if (callbacks.has(key) || arrowProperties.has(key)) return false;
                    callbacks.set(key, assign.right);
                    return true;
                }
                if (handoff || p.type !== 'CallExpression' || p.callee.type !== 'Identifier' ||
                    !directHelpers.has(resolve(p.callee)) || p.arguments.some(arg => arg.type === 'SpreadElement')) return false;
                handoff = p;
                return true;
            });
            if (!local || !handoff || !callbacks.size) continue;
            const { fn } = directHelpers.get(resolve(handoff.callee));
            const param = fn.params[handoff.arguments.findIndex(arg => resolve(arg) === binding)];
            if (param?.type !== 'Identifier') continue;
            const option = resolve(param, fn);
            for (const [key, callback] of callbacks) {
                const receiver = callback.params?.[0];
                if (callback.type !== 'ArrowFunctionExpression' || receiver?.type !== 'Identifier' || !option) continue;
                let invoked = false;
                const confined = option.refs.every(ref => {
                    const member = ref.parent;
                    if (member.type !== 'MemberExpression' || member.object !== ref || member.computed ||
                        isWrite(member) || (member.parent.type === 'UnaryExpression' && member.parent.operator === 'delete')) return false;
                    const use = member.parent;
                    const called = use.type === 'CallExpression' && use.callee === member;
                    const property = propName(member);
                    if (property !== key) {
                        return !called || arrowProperties.has(property) || callbacks.get(property)?.type === 'ArrowFunctionExpression' ||
                            !callbacks.has(property) && !d.init.properties.some(p => (p.key.name || p.key.value) === property);
                    }
                    if (!called) return use.type === 'LogicalExpression' && use.operator === '&&' && use.left === member;
                    invoked = true;
                    return knownForm(use.arguments[0]) && !use.arguments.some(arg => arg.type === 'SpreadElement');
                });
                if (confined && invoked) markForm(resolve(receiver, callback));
            }
        }
        propagateForms();

        const displayMethods = new Set(['label', 'button', 'header']);
        const displayArg = node => {
            const p = node.parent;
            if (isForm(p)) return p.arguments[1] === node;
            return p.type === 'CallExpression' && p.arguments[0] === node &&
                p.callee.type === 'MemberExpression' && !p.callee.computed &&
                displayMethods.has(propName(p.callee)) && knownForm(p.callee.object);
        };
        const setterArg = node => {
            const member = node.parent, call = member.parent;
            if (member.type === 'MemberExpression' && member.object === node && !member.computed &&
                propName(member) === 'setData' && call?.type === 'CallExpression' && call.callee === member &&
                call.arguments.length === 1 && call.arguments[0].type !== 'SpreadElement') return call.arguments[0];
            return null;
        };

        const titles = new Set(), initializers = new Set(), updates = new Set();
        for (const node of constructors) {
            if (isForm(node) && isStr(node.arguments[1]) && node.arguments.length <= 3) titles.add(node.arguments[1]);
            if (isReadonly(node) && displayArg(node)) initializers.add(node);
        }
        for (const d of locals) {
            if (!d.init || !isFunction(scopeOf(d, false))) continue;
            const binding = resolve(d.id);
            if (!binding || binding.declaration !== d) continue;
            const single = isReadonly(d.init);
            if (!single && !(d.init.type === 'ObjectExpression' && !d.init.properties.length)) continue;
            const inits = single ? [d.init] : [], setters = [];
            let displayed = false;
            const supported = binding.refs.every(ref => {
                const value = single ? ref : ref.parent;
                if (!single) {
                    if (value.type !== 'MemberExpression' || value.object !== ref || !value.computed) return false;
                    const p = value.parent;
                    if (p.type === 'AssignmentExpression' && p.left === value && p.operator === '=' && isReadonly(p.right)) {
                        inits.push(p.right);
                        return true;
                    }
                }
                if (displayArg(value)) { displayed = true; return true; }
                const arg = setterArg(value);
                if (!arg) return false;
                setters.push(arg);
                return true;
            });
            if (!supported || !displayed || !inits.length) continue;
            for (const init of inits) initializers.add(init);
            for (const arg of setters) updates.add(arg);
        }

        // #223. A control may also be read as a string by its callback.
        // Keep the source object. Only mirror a local field when we can
        // account for every update, including rows kept in a button array.
        const views = new Map(), setters = new Map(), options = new Set();
        const field = (obj, name) => {
            if (obj?.type !== 'ObjectExpression' || obj.properties.some(p =>
                p.type !== 'Property' || p.computed || p.kind !== 'init')) return;
            const props = obj.properties.filter(p => (p.key.name || p.key.value) === name);
            if (props.length === 1) return props[0].value;
        };
        const local = id => {
            const b = resolve(id), d = b?.declaration;
            if (d?.type === 'VariableDeclarator' && d.parent.kind === 'const' &&
                isFunction(scopeOf(d, false)) && d.id.type === 'Identifier') return b;
        };
        const members = (binding, name) => {
            const found = [];
            for (const ref of binding.refs) {
                const m = ref.parent;
                if (m.type !== 'MemberExpression' || m.object !== ref || m.computed) return null;
                if (propName(m) === name) found.push(m);
            }
            return found;
        };
        const observe = (arg, init, uses) => {
            if (!uses || !isReadonly(init) || initializers.has(init)) return;
            const calls = [];
            for (const use of uses) {
                if (use === arg) continue;
                const m = use.parent;
                if (m.object !== use || m.computed || m.optional || m.parent.type !== 'CallExpression' ||
                    m.parent.callee !== m || m.parent.optional) return;
                if (setterArg(use)) calls.push(m.parent);
                else if (!['getData','subscribe','unsubscribe'].includes(propName(m))) return;
            }
            views.set(arg, init.arguments[0]);
            for (const call of calls) setters.set(call, calls);
        };
        const record = (arg, key) => {
            if (arg?.type !== 'MemberExpression' || arg.computed || propName(arg) !== key) return;
            const owner = local(arg.object);
            if (!owner) return;
            const init = field(owner.declaration.init, key), uses = members(owner, key);
            if (key !== 'items') return observe(arg, init, uses);
            // Only the native dropdown reads these rows. Preserve numeric IDs.
            if (uses?.length !== 1 || init?.type !== 'ArrayExpression' || !init.elements.every(item => {
                const id = field(item, 'value');
                return id?.type === 'Literal' && typeof id.value === 'number' && isStr(field(item, 'label'));
            })) return;
            for (const item of init.elements) options.add(field(item, 'label'));
        };
        const button = arg => {
            const b = local(arg);
            if (!b || !isReadonly(b.declaration.init) || b.refs.length !== 2) return;
            const prop = b.refs.find(ref => ref !== arg)?.parent;
            if (prop?.type !== 'Property' || prop.value.name !== arg.name ||
                field(prop.parent, 'title') !== prop.value) return;
            const push = prop.parent.parent, member = push.callee;
            if (push.type !== 'CallExpression' || propName(member) !== 'push' || member.computed ||
                push.arguments.length !== 1) return;
            const array = local(member.object), init = array?.declaration.init;
            if (init?.type !== 'ArrayExpression' || init.elements.length) return;
            const uses = [];
            for (const ref of array.refs) {
                const access = ref.parent;
                if (access === member) continue;
                let row;
                if (access.type === 'ForOfStatement' && access.right === ref) {
                    row = access.left.declarations?.[0];
                } else if (access.type === 'MemberExpression' && access.computed && access.object === ref) {
                    const p = access.parent;
                    if (p.type === 'MemberExpression' && !p.computed && p.object === access && propName(p) !== 'title') continue;
                    if (p.type === 'VariableDeclarator' && p.init === access) row = p;
                }
                const alias = row && local(row.id);
                const group = alias && members(alias, 'title');
                if (!group) return;
                uses.push(...group);
            }
            observe(arg, b.declaration.init, uses);
        };
        for (const form of forms) {
            const d = form.declaration;
            if (!isForm(d.init) || d.parent.kind !== 'const') continue;
            const calls = form.refs.map(r => r.parent).filter(m => m.type === 'MemberExpression' &&
                !m.computed && m.parent.type === 'CallExpression' && m.parent.callee === m);
            const methods = new Set(calls.map(propName));
            if (!(methods.has('dropdown') && methods.has('textField') ||
                methods.has('slider') && methods.has('toggle'))) continue;
            for (const m of calls) {
                const name = propName(m), args = m.parent.arguments;
                if (args.some(a => a.type === 'SpreadElement')) continue;
                if (name === 'button' && args[0]?.type === 'Identifier') button(args[0]);
                if (!['label','button','toggle','dropdown','textField'].includes(name)) continue;
                record(args[0], 'title');
                if (name === 'dropdown') record(args[2], 'items');
                if (name === 'dropdown' || name === 'textField') {
                    record(field(args[name === 'dropdown' ? 3 : 2], 'description'), 'description');
                }
            }
        }
        const forwarded = id => {
            const fn = resolve(id)?.declaration;
            if (fn?.type !== 'FunctionDeclaration' || !fn.id) return [];
            const helper = directHelpers.get(resolve(fn.id, fn.parent));
            const i = fn.params.findIndex(n => n.type === 'Identifier' && n.name === id.name);
            if (i < 0 || !helper || resolve(fn.params[i]) !== resolve(id)) return [];
            return helper.calls.map(c => c.arguments[i]).filter(Boolean);
        };
        // #223. A live score line is appended to a local string just before
        // display. Follow the field and its counter, not arbitrary substrings.
        const feedback = (call, literal) => {
            const id = call.arguments[0], body = call.parent.parent;
            if (id.type !== 'Identifier' || body.type !== 'BlockStatement') return;
            const binding = resolve(id), def = binding?.declaration;
            if (def?.type !== 'VariableDeclarator' || def.id.type !== 'Identifier' ||
                literal(def.init) !== '' || binding.refs.some(r => r !== id && !(r.parent.type === 'AssignmentExpression' &&
                    r.parent.left === r && r.parent.operator === '+='))) return;
            const last = body.body[body.body.indexOf(call.parent)-1]?.expression, row = last?.right;
            if (last?.operator !== '+=' || resolve(last.left) !== binding || row?.type !== 'TemplateLiteral' ||
                row.quasis[0].value.cooked !== '\n' || !row.quasis[1]?.value.cooked.startsWith('\n')) return;
            const slot = row.expressions[0], field = slot.left;
            if (slot.type !== 'LogicalExpression' || slot.operator !== '??' || literal(slot.right) !== '' ||
                !propName(field) || field.computed) return;
            const owner = resolve(field.object), rules = new Map(), counts = new Map();
            if (!owner || owner.refs.some(isWrite)) return;
            let stats;
            for (const ref of owner.refs) {
                const use = ref.parent;
                if (use === field || use.object !== ref || propName(use) !== propName(field)) continue;
                const set = use.parent;
                if (set.type !== 'AssignmentExpression' || set.left !== use || set.operator !== '=') return;
                if (literal(set.right) === '') continue;
                const stmt = set.parent, list = stmt.parent.body;
                if (stmt.type !== 'ExpressionStatement' || !Array.isArray(list)) return;
                const next = list[list.indexOf(stmt)+1]?.expression;
                const count = next?.argument, group = count?.object, name = propName(count);
                if (next?.type !== 'UpdateExpression' || next.operator !== '++' || !name || count.computed ||
                    !propName(group) || group.computed || resolve(group.object) !== owner ||
                    stats && stats !== propName(group)) return;
                stats = propName(group);
                const part = set.right, pad = part.left, repeat = pad?.callee?.object;
                if (part.type !== 'BinaryExpression' || part.operator !== '+' ||
                    pad?.type !== 'CallExpression' || propName(pad.callee) !== 'replaceAll' ||
                    pad.arguments.length !== 2 || literal(pad.arguments[0]) !== ' ' ||
                    repeat?.type !== 'CallExpression' || propName(repeat.callee) !== 'repeat' ||
                    literal(repeat.callee.object) !== ' ' || repeat.arguments.length !== 1) return;
                const size = repeat.arguments[0].value, space = literal(local(pad.arguments[1])?.declaration.init);
                const label = literal(part.right), word = label?.match(/^§[0-9a-f]([^§\r\n]+)$/i)?.[1];
                if (!Number.isInteger(size) || size < 1 || size > 256 || !/^[^\S\r\n]$/.test(space) ||
                    !word || !wordy(word)) return;
                const line = space.repeat(size) + label;
                const id = sanitizeKeyPart(name);
                if (!id || rules.has(line) && rules.get(line).name !== name || counts.has(id) && counts.get(id) !== line) return;
                rules.set(line, {name,word});
                counts.set(id,line);
            }
            const depth = row.quasis.slice(1).reduce((n,q) =>
                n + (q.value.cooked.match(/\n/g) || []).length,0);
            if (depth && rules.size > 1) return {rules,depth};
        };
        // Also keep the actual labels of native sliders and toggles in
        // this module. Missing translations can displace their neighbours.
        const controls = new Map();
        if (views.size && options.size) for (const d of locals) {
            if (d.parent.kind !== 'const' || !(isForm(d.init) || directNew(d.init, 'ModalFormData'))) continue;
            const b = resolve(d.id);
            if (b?.declaration !== d || b.refs.some(ref => isWrite(ref) || isWrite(ref.parent))) continue;
            for (const ref of b.refs) {
                const m = ref.parent, call = m.parent, name = propName(m);
                if (m.object !== ref || m.computed || !['slider','toggle'].includes(name) ||
                    call.type !== 'CallExpression' || call.callee !== m || !isStr(call.arguments[0])) continue;
                if (!controls.has(name)) controls.set(name, new Set());
                const labels = controls.get(name);
                labels.add(call.arguments[0].value);
                const tip = field(call.arguments.at(-1), 'tooltip');
                if (isStr(tip)) labels.add(tip.value);
            }
        }
        // #382. After color removal, "/function name (help)" resembles a JS
        // function declaration. Only reconsider private constants shared by
        // direct messages to the same native players who own the forms.
        const notices = [], owners = new Set();
        for (const form of forms) {
            const init = form.declaration.init;
            if (!isForm(init) || !init.arguments.length) continue;
            const player = resolve(init.arguments[0]);
            if (player && !player.refs.some(isWrite)) owners.add(player);
        }
        for (const d of locals) {
            if (!owners.size || d.parent.kind !== 'const' || d.parent.parent !== ast) continue;
            const n = d.init, text = isStr(n) ? n.value :
                n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null;
            if (!text?.includes('/function ') || /[\r\n{};]/.test(text) || NS.hasKeyRefs(text) ||
                looksLikeText(text,'strict') || !looksLikeText(NS.stripFormatting(text)
                    .replace(/\s\/function +\w+ +(?=\()/g,' command '),'strict')) continue;
            const binding = resolve(d.id);
            if (binding?.declaration !== d || binding.refs.length < 2) continue;
            if (binding.refs.every(ref => {
                const call = ref.parent, m = call.callee;
                return call.type === 'CallExpression' && !call.optional && call.arguments.length === 1 &&
                    call.arguments[0] === ref && propName(m) === 'sendMessage' && !m.computed && !m.optional &&
                    owners.has(resolve(m.object));
            })) notices.push({text,refs:binding.refs,name:d.id.name});
        }
        const moon = moonFormSlots(ast, file, { imports, resolve, isWrite, isForm, knownForm, directNew, helpers });
        return { songs, ore:{titles, initializers, updates, options, views, setters, forwarded, controls, feedback, notices, moon} };
    }

    // #190. These four native forms put display text in a single translate node.
    // Only use keys already allocated for their own literals and template.
    function adventureFormEdits(ast, src, ctx, opts, exact, patterns, overrides, RT) {
        const table = 'LORE_TRANSLATIONS_INCANTATIONS';
        const imported = (path, match) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === path && n.specifiers.some(match));
        if (!imported('@minecraft/server-ui', s => s.type === 'ImportNamespaceSpecifier' && s.local.name === 'ui')) return '';
        const literal = n => isStr(n) ? n.value :
            n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null;
        const field = (o,k) => o?.properties?.find(p => propKey(p) === k)?.value;
        const code = n => n && src.slice(n.start,n.end);
        const message = (call, method) => {
            if (call?.type !== 'CallExpression' || propName(call.callee) !== method) return;
            const arg = call.arguments[0], parts = field(arg,'rawtext')?.elements, node = parts?.[0];
            if (arg?.properties?.length === 1 && parts?.length === 1 && node?.properties?.length === 1)
                return field(node,'translate');
        };
        const form = name => {
            const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === name)?.declaration;
            const body = fn?.body?.body;
            if (!Array.isArray(body)) return;
            const decl = body.flatMap(s => s.declarations || []).find(d => d.id.name === 'form');
            const chain = [];
            let node = decl?.init;
            while (node?.type === 'CallExpression') { chain.unshift(node); node = node.callee.object; }
            if (node?.type !== 'NewExpression' || code(node.callee) !== 'ui.ActionFormData') return;
            return {body,chain,title:message(chain[0],'title')};
        };
        const display = s => {
            if (!s || ctx.isKey(s) || NS.hasKeyRefs(s)) return false;
            const bare = NS.stripFormatting(s).trim();
            return !opts.uiCompared?.has(s) && !opts.uiCompared?.has(bare) &&
                ![...(opts.uiPrefixes || []), ...(opts.uiMarkers || [])].some(p => bare.startsWith(p));
        };
        const key = s => display(s) && exact.find(([text]) => text === s)?.[1];
        const replace = n => {
            const text = literal(n), k = key(text);
            if (k && /\s/.test(text)) overrides.set(n, () => JSON.stringify(k));
        };
        const guide = form('guidebookFormMain');
        if (guide && propName(guide.chain[3]?.callee) === 'divider' &&
            [1,2].every(i => message(guide.chain[i],'button') && isStr(guide.chain[i].arguments[1]))) {
            replace(guide.title);
            for (const [index,name] of [[1,'changeLog2'],[2,'changeLog1']]) {
                const button = message(guide.chain[index],'button'), title = form(name)?.title;
                if (literal(title) && literal(button)?.startsWith(literal(title) + '\n')) {
                    replace(button);
                    replace(title);
                }
            }
        }

        const wand = form('openWandIncantationSelectionMenu');
        if (!wand || !imported('./spells_v2/definitions.js', s => s.imported?.name === table && s.local.name === table)) return '';
        const mapping = opts.incantationDefinitions.body.flatMap(n => n.type === 'ExportNamedDeclaration' ?
            n.declaration?.declarations || [] : []).find(d => d.id.name === table)?.init;
        if (mapping?.type !== 'ObjectExpression') return '';
        const names = mapping.properties.filter(p => propKey(p) && isStr(field(p.value,'infused')))
            .map(p => literal(field(p.value,'selected'))).filter(Boolean);
        if (!names.length) return '';
        const body = message(wand.chain[1],'body');
        if (body?.type !== 'TemplateLiteral' || body.expressions.length !== 2) return '';
        const [slots,choice] = body.expressions;
        if (body.quasis[2].value.cooked || !body.quasis[1].value.cooked?.includes('\n') ||
            code(slots) !== 'wandData.availableIncantationSlots' || choice.type !== 'ConditionalExpression' ||
            code(choice.test.left) !== 'wandData.selectedIncantation' || choice.test.operator !== '===' ||
            choice.test.right?.value !== 'none' || code(choice.alternate) !== table + '[wandData.selectedIncantation]?.selected') return '';
        replace(wand.title);
        let button;
        for (const stmt of wand.body) {
            const loop = stmt.consequent?.body?.[0], call = loop?.body?.body?.[0]?.expression;
            const value = message(call,'button');
            if (!value || call.callee.object.name !== 'form' || call.arguments.length !== 2) continue;
            if (loop.type === 'ForStatement' && loop.test?.right?.name === 'remainingSlots' && isStr(call.arguments[1])) replace(value);
            if (loop.type === 'ForOfStatement' && code(loop.right) === 'wandData.infusedIncantations' &&
                loop.left.declarations?.[0]?.id.name === 'incantation' && call.arguments[1].expressions?.[0]?.name === 'incantation' &&
                value.type === 'TemplateLiteral' && value.quasis.every(q => !q.value.cooked) &&
                value.expressions.length === 1 && code(value.expressions[0]) === table + '[incantation]?.selected') button = value;
        }
        const lits = body.quasis.map(q => q.value.cooked), none = key(literal(choice.consequent));
        const pattern = patterns.find(([,parts]) => parts.length === lits.length && parts.every((s,i) => s === lits[i]))?.[0];
        if (opts.injectRuntime === false || !button || !none || !pattern || !display(lits.join('x'))) return '';
        const pick = RT + '_incantation';
        overrides.set(button.parent.parent, () => `${pick}(${code(button)})`);
        const selected = `${code(choice.test)} ? {translate:${JSON.stringify(none)}} : ${pick}(String(${code(choice.alternate)}))`;
        overrides.set(body.parent.parent, () =>
            `{translate:${JSON.stringify(pattern)},with:{rawtext:[{text:String(${code(slots)})},${selected}]}}`);
        return `const ${pick} = value => {
    const hit = ${JSON.stringify(names.filter(display))}.includes(value) && ${RT}.T(value).rawtext;
    return hit?.length === 1 && hit[0].translate && !hit[0].with ? hit[0] : {translate:value};
};\n`;
    }

    // #178, #179. These book fields are already laid out as rows. Rejoining
    // them as wrapped prose lets an unrelated template span several fields.
    function bookRows(ast, file) {
        const rows = new Map();
        const adaptive = /(?:^|\/)scripts\/powers\/adaptive\.js$/.test(file);
        if (!adaptive && !/(?:^|\/)scripts\/core\/masteryUi\.js$/.test(file)) return rows;
        const imports = (path, name) => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === path && n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        if (!imports('@minecraft/server-ui','ActionFormData')) return rows;
        const functions = ast.body.map(s => s.declaration || s).filter(s => s.type === 'FunctionDeclaration');
        const find = name => functions.find(f => f.id?.name === name);
        const inspect = (fn, check) => {
            if (!fn) return;
            walk(fn.body, n => {
                if (n.type !== 'CallExpression' || propName(n.callee) !== 'body' || n.arguments.length !== 1) return;
                const title = n.callee.object, form = title?.callee?.object;
                if (propName(title?.callee) === 'title' && form?.type === 'NewExpression' &&
                    form.callee.name === 'ActionFormData') check(n.arguments[0]);
            });
        };
        if (adaptive) {
            const manage = find('manage');
            if (!manage) return rows;
            let list;
            walk(manage.body, n => {
                if (n.type !== 'VariableDeclarator' || n.id.name !== 'requirements') return;
                const join = n.init, map = join?.callee?.object, source = map?.callee?.object;
                if (propName(join?.callee) === 'join' && join.arguments[0]?.value === '\n\n' &&
                    propName(map?.callee) === 'map' && propName(source?.callee) === 'entries' &&
                    source.callee.object.name === 'Object' && source.arguments[0]?.name === 'TYPES') list = n;
            });
            if (list) rows.requirements = list.init;
            if (list) inspect(manage, body => {
                if (body.type !== 'BinaryExpression' || body.operator !== '+' || list.end > body.start) return;
                walk(body, n => {
                    if (n.type === 'Identifier' && n.name === 'requirements' && n.parent.operator === '+') rows.set(n,'list');
                });
            });
            return rows;
        }
        const guide = find('openMasteryGuide'), declarations = guide?.body.body.flatMap(s => s.declarations || []) || [];
        const init = id => declarations.find(d => d.id.name === id)?.init;
        const page = init('page');
        if (imports('./masteryGuide.js','buildPowerGuide') && init('pages')?.callee?.name === 'buildPowerGuide' &&
            page?.computed && page.object?.name === 'pages') inspect(guide, body => {
            if (body.type !== 'TemplateLiteral') return;
            const parts = body.expressions;
            if (!parts.some(n => n.object?.name === 'page' && propName(n) === 'title')) return;
            for (const n of parts) if (n.object?.name === 'page' && propName(n) === 'body') rows.set(n,'guide');
        });
        if (imports('./masteryUiLayout.js','formatMasteryBody') && find('bodyText')?.body.body.some(n =>
            n.type === 'ReturnStatement' && n.argument?.callee?.name === 'formatMasteryBody')) {
            inspect(find('openMasteryBook'), body => {
                if (body.callee?.name === 'bodyText' && body.arguments[0]?.name === 'player' &&
                    body.arguments[1]?.name === 'entry') rows.set(body,'book');
            });
        }
        return rows;
    }

    // #459. The phone adapter stores body for the optional skin. Only the
    // native, unskinned path can consume a RawMessage without coercion.
    function cameraEditorBodies(ast, forms) {
        const imports = (tree,path,name) => tree.body.find(n => n.type === 'ImportDeclaration' &&
            n.source.value === path)?.specifiers.find(s => s.imported?.name === name)?.local.name;
        const base = imports(forms,'@minecraft/server-ui','ActionFormData');
        if (!base || imports(ast,'../smartphone/forms.js','ActionFormData') !== 'ActionFormData') return;
        const cls = forms.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.id?.name === 'ActionFormData')?.declaration;
        const skin = forms.body.find(n => n.kind === 'const' && n.declarations.length === 1 &&
            n.declarations[0].id.name === 'phoneSkin')?.declarations[0];
        const fields = skin?.init?.properties;
        if (cls?.superClass?.name !== base || fields?.length !== 1 ||
            propKey(fields[0]) !== 'enabled' || fields[0].value.value !== false) return;
        const forwards = (name,slot) => {
            const methods = cls.body.body.filter(m => m.key?.name === name);
            const fn = methods[0]?.value, arg = fn?.params?.[0]?.name, steps = fn?.body?.body;
            if (methods.length !== 1 || methods[0].static || !arg || fn.params.length !== 1 ||
                fn.async || fn.generator || steps?.length !== 2) return;
            const put = steps[0].expression, call = steps[1].argument;
            return put?.operator === '=' && propName(put.left) === slot && put.left.object.type === 'ThisExpression' &&
                put.right.name === arg && steps[1].type === 'ReturnStatement' && propName(call?.callee) === name &&
                call.callee.object.type === 'Super' && call.arguments.length === 1 && call.arguments[0].name === arg && put.left;
        };
        const body = forwards('body','phoneBody');
        if (!body || !forwards('title','phoneTitle') || cls.body.body.some(m => m.computed ||
            m.type !== 'MethodDefinition' || m.key.type !== 'Identifier')) return;
        const enabled = n => propName(n) === 'enabled' && n.object.name === 'phoneSkin';
        // A replacement body method or an unguarded consumer of the
        // wrapper's cached string invalidates the native-path proof.
        const replaces = n => n.type === 'AssignmentExpression' && ['body','title'].includes(propName(n.left));
        const init = cls.body.body.find(m => m.kind === 'constructor')?.value;
        let safe = true;
        walk(forms,n => {
            if (replaces(n) || init && n.type === 'ReturnStatement' && n.start > init.start && n.end < init.end) safe = false;
            if (n.type === 'Identifier' && n.name === 'phoneSkin' && n !== skin.id) {
                const m = n.parent, p = m.parent;
                if (m.object !== n || !['enabled','prefix','statusBar'].includes(propName(m)) ||
                    p.left === m && p.type === 'AssignmentExpression' || p.type === 'UpdateExpression' || p.operator === 'delete') safe = false;
            }
            if (n === body || !['phoneBody','phoneNativeBody'].includes(propName(n))) return;
            for (let v = n; v.parent; v = v.parent) {
                const p = v.parent;
                if (p.type === 'IfStatement' && p.consequent === v && (enabled(p.test) ||
                    p.test.operator === '&&' && enabled(p.test.left))) return;
            }
            safe = false;
        });
        const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'editorForm');
        if (!safe || fn?.params[0]?.name !== 'draft') return;
        const list = fn.body.body;
        const form = list.find(n => n.kind === 'const' && n.declarations[0].id.name === 'form')?.declarations[0].init;
        const title = form?.callee?.object, ctor = title?.callee?.object;
        if (propName(title?.callee) !== 'title' || ctor?.type !== 'NewExpression' || ctor.callee.name !== 'ActionFormData') return;
        const next = list.find(n => n.type === 'IfStatement' && n.test.name === 'frame')?.consequent.expression;
        if (next?.callee?.object?.name !== 'form') return;
        walk(ast,n => {
            if (replaces(n) || propName(n) === 'phoneBody' || n.type === 'Identifier' &&
                n.name === 'ActionFormData' && n !== ctor.callee && n.start >= fn.start && n.end <= fn.end) safe = false;
        });
        const nodes = [form,next].map(call => propName(call.callee) === 'body' &&
            call.arguments.length === 1 && call.arguments[0]);
        if (!safe || !nodes.every((n,i) => {
            if (n?.type !== 'TemplateLiteral' || n.expressions.length !== (i ? 9 : 5)) return false;
            const [name,mark] = n.expressions;
            return propName(name) === 'name' && name.object.name === 'draft' && mark.type === 'ConditionalExpression' &&
                propName(mark.test) === 'dirty' && mark.test.object.name === 'draft' &&
                mark.consequent.value === ' *' && mark.alternate.value === '' &&
                !n.quasis[0].value.cooked && !n.quasis[1].value.cooked && n.quasis[2].value.cooked === '\n';
        })) return;
        // Only the selected-frame body has the optional clock, hold and
        // cut labels. The same helper also feeds buttons, so leave it intact.
        const badge = list.find(n => n.kind === 'const' && n.declarations[0].id.name === 'badge')?.declarations[0].init;
        const call = nodes[1].expressions[7], parts = badge?.body;
        const field = (v,k) => propName(v) === k && v.object.name === badge.params[0]?.name;
        const flags = parts?.expressions;
        const status = call.type === 'CallExpression' && call.callee.name === 'badge' && call.arguments.length === 1 && call.arguments[0].name === 'frame' &&
            badge?.type === 'ArrowFunctionExpression' && parts.type === 'TemplateLiteral' &&
            flags.length === 3 && parts.quasis.every(q => !q.value.cooked) &&
            flags.every(q => q.type === 'ConditionalExpression' && q.alternate.value === '' &&
                (isStr(q.consequent) ? q.consequent.value : q.consequent.quasis?.[0].value.cooked)?.startsWith(' | ')) &&
            field(flags[0].consequent.expressions?.[0]?.arguments?.[0],'actorTime') &&
            field(flags[1].consequent.expressions?.[0],'holdSeconds') && field(flags[2].test,'cutAfter') && call;
        return {nodes,status,buttons:status && cameraListButton(ast,forms,cls,fn)};
    }

    // #461. A frame-list row is assembled before the generic add() helper.
    // Only its badge is UI text. The name can also be a real menu label.
    function cameraListButton(ast, forms, cls, fn) {
        if (cls.body.body.some(m => m.key?.name === 'button')) return;
        const add = fn.body.body.find(n => n.kind === 'const' && n.declarations.length === 1 &&
            n.declarations[0].id.name === 'add')?.declarations[0];
        const handler = add?.init, branch = handler?.body?.body;
        if (handler?.type !== 'ArrowFunctionExpression' || handler.async || branch?.length !== 1 ||
            branch[0].type !== 'IfStatement' || branch[0].alternate) return;
        const [id,label,on] = handler.params, steps = branch[0].consequent.body;
        const call = (n,obj,key) => n?.type === 'CallExpression' &&
            propName(n.callee) === key && n.callee.object.name === obj && n.arguments.length === 1;
        const push = steps?.[0]?.expression, button = steps?.[1]?.expression;
        if (handler.params.length !== 3 || !id.name || !label.name || on.type !== 'AssignmentPattern' ||
            !on.left.name || on.right.value !== true || branch[0].test.name !== on.left.name ||
            steps?.length !== 2 || !call(push,'choices','push') || push.arguments[0].name !== id.name ||
            !call(button,'form','button') || button.arguments[0].name !== label.name) return;
        let safe = true, row;
        const check = n => {
            if (n.type === 'AssignmentExpression' && propName(n.left) === 'button') safe = false;
        };
        walk(forms, check);
        walk(ast, n => {
            check(n);
            if (n.start < fn.start || n.end > fn.end || n.type !== 'Identifier' || n.name !== 'add' || n === add.id) return;
            const c = n.parent;
            if (c.type !== 'CallExpression' || c.callee !== n) { safe = false; return; }
            const [key,text] = c.arguments;
            if (isStr(text)) return;
            if (text?.type !== 'TemplateLiteral') { safe = false; return; }
            if (key?.type !== 'BinaryExpression' || key.operator !== '+' || key.left.value !== 100) return;
            if (row || c.arguments.length !== 2 || key.right.name !== 'i') safe = false;
            row = text;
        });
        if (!safe || !row || row.expressions.length !== 5 ||
            !['','. ','\n',' | ','s',''].every((s,i) => row.quasis[i].value.cooked === s)) return;
        const [index,name,time,duration,badge] = row.expressions;
        const frame = n => n?.computed && n.property.name === 'i' && propName(n.object) === 'frames' &&
            n.object.object.name === 'draft';
        const start = time.arguments?.[0];
        if (index.type !== 'BinaryExpression' || index.operator !== '+' || index.left.name !== 'i' || index.right.value !== 1 ||
            propName(name) !== 'name' || !frame(name.object) ||
            time.type !== 'CallExpression' || time.callee.name !== 'stamp' || time.arguments.length !== 1 ||
            propName(start) !== 'start' || !start.object.computed || start.object.object.name !== 'times' ||
            start.object.property.name !== 'i' || propName(duration) !== 'duration' || !frame(duration.object) ||
            badge.type !== 'CallExpression' || badge.callee.name !== 'badge' ||
            badge.arguments.length !== 1 || !frame(badge.arguments[0])) return;
        return {row, label:button.arguments[0]};
    }

    function cameraBadge(n,render,RT) {
        // A single greedy lookup can swallow the next status into
        // the time slot, moving translated suffixes past the cut.
        return '(s=>s?{rawtext:s.split(/(?= \\| )/).map(x=>' + RT + '.T(x))}:{text:""})(`${' + render(n) + '}`)';
    }

    // #459. An old export can contain two copies of the clean source
    // and no unsaved source. Prefer its actual translated entry, never an
    // adjacent key. A Chinese-only row needs a unique matching signature.
    function cameraHistory(nodes, ctx, base) {
        const formats = new Map();
        const keys = [...ctx.prevKeys].filter(k => k === base || k.startsWith(base + '_'));
        const signature = s => {
            const lines = s.split('\\n');
            return [lines.length,lines[0].includes('*'),...(s.match(/%\d+\$s/g) || []).sort()].join('/');
        };
        let whole = true;
        for (const node of nodes) {
            const parts = flattenConcat(node);
            let matched = false;
            for (const lit of [' *','']) {
                parts[1] = {lit};
                const text = partsToValue(parts), original = NS.toLangValue(text);
                const exact = [], translated = [], single = [];
                for (const key of keys) {
                    const values = [...(ctx.existingValues.get(key) || [])];
                    const langs = ctx.keyLangs.get(key);
                    if (values.includes(original)) {
                        exact.push(key);
                        if (values.some(v => v && v !== original)) translated.push(key);
                    } else if (langs?.size === 1 && langs.has('zh_CN') && values.length === 1 &&
                        NS.hasCJK(values[0]) && signature(values[0]) === signature(original)) single.push(key);
                }
                const hits = translated.length === 1 ? translated : single.length === 1 && !translated.length ? single : exact;
                formats.set(text,hits);
                if (hits.length) matched = true;
            }
            if (!matched) whole = false;
        }
        // Whole-body registration also emits individual lines. Keep both
        // when switching an existing full translation to line display.
        return {formats, whole};
    }

    // Use the patterns registered by this exact call, never the text of a
    // rendered name or a guessed ordinal. Keep template coercion in order.
    function cameraBody(node, patterns, exact, ctx, render, status, RT) {
        const q = node.quasis.map(x => x.value.cooked);
        const keyOf = lits => patterns.find(([,p]) => p.length === lits.length &&
            p.every((s,i) => s === lits[i]))?.[0];
        const translated = key => {
            const lits = patterns.find(([k]) => k === key)?.[1];
            if (!lits || !ctx.prevKeys.has(key)) return false;
            const original = NS.toLangValue(lits.map((s,i) => (i ? '%' + i + '$s' : '') + s).join(''));
            return [...(ctx.existingValues.get(key) || [])].some(v => v && v !== original);
        };
        const elements = [];
        const message = (key,args) => '{translate:' + key + ',with:{rawtext:[' + args.join(',') + ']}}';
        const refs = node.expressions.map((_,i) => 'v[' + i + ']');
        const dirty = keyOf(['',' *\n',...q.slice(3)]), clean = keyOf(['','\n',...q.slice(3)]);
        const split = ctx.splitNewlines || !translated(dirty) && !translated(clean) &&
            patterns.some(([key,lits]) => !lits.some(s => s.includes('\n')) && translated(key));
        if (!split) {
            if (!dirty || !clean || dirty === clean) return;
            elements.push(message('v[1].text?' + JSON.stringify(dirty) + ':' + JSON.stringify(clean),[refs[0],...refs.slice(2)]));
        } else {
            elements.push(refs[0],refs[1]);
            let offset = 2;
            for (const line of splitLines(flattenConcat(node)).slice(1)) {
                const lits = [''], args = [];
                for (const part of line) {
                    if ('lit' in part) lits[lits.length-1] += part.lit;
                    else { lits.push(''); args.push(refs[offset++]); }
                }
                const key = keyOf(lits);
                if (!key) return;
                elements.push(JSON.stringify({text:'\n'}),message(JSON.stringify(key),args));
            }
        }
        return () => {
            const text = n => '{text:`${' + render(n) + '}`}';
            const args = node.expressions.map((n,i) => {
                if (n === status) return cameraBadge(n,render,RT);
                if (i === refs.length - 1) {
                    // Only translate literal defaults. A real group can have
                    // exactly the same name as the "not selected" label.
                    const or = n.type === 'LogicalExpression' && n.operator === '||';
                    const fallback = or ? n.right : n.type === 'ConditionalExpression' && n.alternate;
                    if (isStr(fallback)) {
                        const value = fallback.value, prefix = split && value.startsWith('\n') ? '\n' : '';
                        const key = exact.find(([s]) => s === value.slice(prefix.length))?.[1];
                        if (key) {
                            const label = JSON.stringify(prefix ? {rawtext:[{text:prefix},{translate:key}]} : {translate:key});
                            if (or) return '(x=>x?{text:`${x}`}:' + label + ')((' + render(n.left) + '))';
                            return '(' + render(n.test) + ')?' + text(n.consequent) + ':' + label;
                        }
                    }
                }
                return text(n);
            });
            return '((...v)=>({rawtext:[' + elements.join(',') + ']}))(' + args.join(',') + ')';
        };
    }

    function processScript(source, file, ctx, opts = {}) {
        // 动作栏先按技能名切掉消息开头。第二条正则没有词边界，"Blink" 会切进 "Blinked"，玩家看到 "ed 5 blocks!"。
        let hudBoundary = false;
        if (source.includes('withoutRepeatedAbility')) {
            const next = source.replace(/(\[✦✖⚡\]\\\\s\*"\+escaped\+")\\\\s\*/g, '$1(?![A-Za-z])\\\\s*');
            hudBoundary = next !== source;
            source = next;
        }
        const info = hudBoundary ? collectScriptInfo(source) : (opts.info || collectScriptInfo(source));
        if (!info.ok) {
            ctx.warn(`${file}: 脚本解析失败（${info.error}），已跳过`);
            return { content: source, changed: false };
        }
        const ast = info.ast;
        const fb = fileBaseOf(file);
        const injectRuntime = opts.injectRuntime !== false;
        const btaHudTitle = btaHudTitleArgument(ast, file);
        const shopNames = injectRuntime ? btaShopNameNodes(ast, file) : new Map();
        const shopOwners = new Map();
        for (const { id, label } of shopNames.values()) {
            if (!shopOwners.has(label)) shopOwners.set(label, new Set());
            shopOwners.get(label).add(id);
        }
        const factionNodes = new Map();
        const gangNodes = injectRuntime && opts.btaReputationBod ? btaGangNameNodes(ast) : new Map();
        const factionKeys = [], gangKeys = [];
        const btaTemplates = injectRuntime ? collectBtaDisplayTemplates(ast, file, opts.btaDailyDictionary, opts.btaReputationDictionary, factionNodes, opts.btaHiredDictionary, opts.btaWalletDictionary, opts.btaDutyDictionary, opts.btaWantedDictionary) : [];
        const btaTemplateNodes = new Map(btaTemplates.map(rule => [
            rule.node, rule.dailyLocale || rule.reputationId ? 'bta-daily' : rule.hiredLocale || rule.walletLocale || rule.dutyLocale || rule.wantedLocale ? 'bta-hired' : true,
        ]));
        const singleSlotNodes = new Map(injectRuntime ? (opts.btaSingleSlotSites || []).flatMap(site =>
            (site.coinFace ? [] : btaSingleSlotNodes(ast, site, file === site.sharedDictionary || file.endsWith('/' + site.sharedDictionary)))
                .map(node => [node, site.slotStyle || site.numbered || true])) : []);
        const btaRoleNodes = new Map(btaTemplates.flatMap(rule => (rule.jobs || [])
            .filter(role => role.canOwnKey).concat(rule.reasons || []).map(role => [role.node, role])));
        const btaKeys = new Map();
        const btaJobLocalizer = /(?:^|\/)scripts\/bta\/jobs\.js$/.test(file) && ast.body
            .find(n => n.type === 'ImportDeclaration' && n.source.value === './i18n.js')
            ?.specifiers.find(s => s.imported?.name === 't')?.local.name;
        const colliding = opts.collidingMethods || new Set();
        const formEnabled = opts.formSinksEnabled !== false;

        // ---- 调试输出：只在调试开关 / 调试标签 / 调试函数下执行的代码，文本不提取 ----
        const debugFile = DEBUG_FILE.test(file);
        const debugMemo = new Map();
        // logCannon(c, msg) { debugCannon(`… ${msg}`) }：只把参数转给调试函数 / console 的包装函数也算调试输出
        const debugWrappers = new Set();
        {
            // 只认“除了调试输出几乎什么也不做”的小函数：里面的调用只能是 console / 调试函数 / 别的调试包装，
            // 以及取时间、格式化这类无副作用的调用
            const PURE_OBJ = /^(system|Math|JSON|Date|String|Number|Object|Array)$/;
            const PURE_M = /^(toFixed|join|map|filter|slice|toString|padStart|padEnd|trim|floor|round|ceil|stringify|keys|values|entries|has|get|now)$/;
            const fns = [];
            walk(ast, (n) => {
                let name = null, f = null;
                if (n.type === 'FunctionDeclaration' && n.id) { name = n.id.name; f = n; }
                else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && /Function/.test(n.init.type)) { name = n.id.name; f = n.init; }
                if (!f || DEBUG_ID.test(name) || !f.params.length) return;
                let con = false, bad = false;
                const calls = new Set();
                walk(f.body, (x) => {
                    if (bad || x.type !== 'CallExpression') return;
                    const c = x.callee;
                    if (c.type === 'Identifier') { if (DEBUG_ID.test(c.name)) con = true; else if (!/^(format|fmt|describe|stringify|toStr|round|pad|vec|loc)/i.test(c.name)) calls.add(c.name); }
                    else if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'console') con = true;
                    else if (c.type === 'MemberExpression' && ((c.object.type === 'Identifier' && PURE_OBJ.test(c.object.name)) || PURE_M.test(propName(c) || ''))) { /* 无副作用 */ }
                    else bad = true;
                });
                if (!bad) fns.push({ name, con, calls });
            });
            // logCannonEvery → logCannon → debugCannon：一层层转给调试函数的也算
            for (let changed = true; changed;) {
                changed = false;
                for (const x of fns) if (!debugWrappers.has(x.name) && [...x.calls].every(c => debugWrappers.has(c) || DEBUG_ID.test(c)) && (x.con || [...x.calls].some(c => debugWrappers.has(c)))) { debugWrappers.add(x.name); changed = true; }
            }
        }
        const mentionsDebug = (e) => {
            // 不进函数体：foo(() => {…debug…}).then(cb) 不算
            const stack = [e];
            while (stack.length) {
                const x = stack.pop();
                if (x.type === 'Literal' && typeof x.value === 'string' && DEBUG_STR.test(x.value)) return true;
                if (x.type === 'Identifier' && (DEBUG_ID.test(x.name) || debugWrappers.has(x.name))) return true;
                if (/Function/.test(x.type)) continue;
                stack.push(...childrenOf(x));
            }
            return false;
        };
        const fnName = (f) => {
            if (f.id && f.id.name) return f.id.name;
            const q = f.parent;
            if (!q) return '';
            if (q.type === 'VariableDeclarator' && q.id.type === 'Identifier') return q.id.name;
            if ((q.type === 'Property' || q.type === 'MethodDefinition') && q.key) return q.key.name || q.key.value || '';
            if (q.type === 'AssignmentExpression') return q.left.type === 'Identifier' ? q.left.name : (propName(q.left) || '');
            return '';
        };
        const isNeg = (t) => t.type === 'UnaryExpression' && t.operator === '!';
        const isExit = (st) => {
            if (st && st.type === 'BlockStatement' && st.body.length === 1) st = st.body[0];
            return !!st && /^(ContinueStatement|ReturnStatement|BreakStatement)$/.test(st.type);
        };
        // 父节点 p 让子节点 c 处在调试分支里吗
        const debugEdge = (p, c) => {
            switch (p.type) {
                case 'IfStatement': case 'ConditionalExpression':
                    if (c === p.test || !mentionsDebug(p.test)) return false;
                    return c === p.consequent ? !isNeg(p.test) : isNeg(p.test);
                case 'LogicalExpression':
                    return p.operator === '&&' && c === p.right && !isNeg(p.left) && mentionsDebug(p.left);
                case 'ForOfStatement': case 'ForInStatement':
                    return c === p.body && mentionsDebug(p.right);
                case 'ForStatement': case 'WhileStatement': case 'DoWhileStatement':
                    return c === p.body && !!p.test && mentionsDebug(p.test);
                case 'CallExpression':
                    // world.getPlayers({tags:["debug"]}).forEach(p => …)、debugLog("…")
                    return c !== p.callee && mentionsDebug(p.callee);
                case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
                    return DEBUG_ID.test(fnName(p)) || debugWrappers.has(fnName(p));
                // throw new ReferenceError("…")：开发者看的错误信息。new Error("…") 可能被送进聊天，不在这里排除。
                case 'NewExpression':
                    return c !== p.callee && p.callee.type === 'Identifier' && /Error$/.test(p.callee.name) && p.callee.name !== 'Error';
                // const errors = { DURABILITY_MISSING: `Item must have …` }：错误信息表
                case 'VariableDeclarator':
                    return c === p.init && p.id.type === 'Identifier' && /^(errors?|errs?|error_?messages?|errorMsgs?)$/i.test(p.id.name);
                case 'BlockStatement': case 'Program': case 'SwitchCase': {
                    // if (!player.hasTag("debug_x")) continue; 之后的语句
                    const list = p.type === 'SwitchCase' ? p.consequent : p.body;
                    const i = list.indexOf(c);
                    for (let j = 0; j < i; j++) {
                        const st = list[j];
                        if (st.type === 'IfStatement' && !st.alternate && isNeg(st.test) && isExit(st.consequent) && mentionsDebug(st.test)) return true;
                    }
                    return false;
                }
                default: return false;
            }
        };
        const inDebug = (node) => {
            if (debugFile) return true;
            const path = [];
            let c = node, res = false;
            while (c) {
                if (debugMemo.has(c)) { res = debugMemo.get(c); break; }
                path.push(c);
                const p = c.parent;
                if (!p) break;
                if (debugEdge(p, c)) { res = true; break; }
                c = p;
            }
            for (const x of path) debugMemo.set(x, res);
            return res;
        };
        let debugSkipped = 0, uiDataKept = 0, loreWarned = false, nameTagWarned = false;
        const nameTemplates = new Map(), nameTables = new Map(), simpleNames = new Set();
        const itemNames = new Map(), summonNames = new Map();
        if (info.nameSites || source.includes('nameTag')) for (const site of info.nameSites || NS.manualNameSites(ast)) {
            if (inDebug(site.node) || site.reads?.some(inDebug)) continue;
            if (site.summon) {
                if (!site.identity) summonNames.set(site.node,site);
                else ctx.warn(file + ' ' + site.id + ' 也用于名字匹配，保留原文');
                continue;
            }
            const template = site.node.type === 'TemplateLiteral';
            const simple = template && /^(?:%1\$s [a-z]{2,}|[a-z]{2,} %1\$s)$/.test(site.text);
            if ((!simple && !looksLikeText(site.text.replace('%1$s', ''))) || ctx.isKey(site.text)) continue;
            if (template) nameTemplates.set(site.node, site.identity ? null : site.text);
            for (const read of site.reads || []) {
                if (!nameTables.has(read)) nameTables.set(read, Object.create(null));
                if (!site.identity) nameTables.get(read)[site.type] = site.text;
            }
            if (site.identity) {
                ctx.warn(file + ' .nameTag ' + site.id + ' 也用于名字匹配或存档，保留原文');
                continue;
            }
            if (simple) simpleNames.add(site.text);
            if (site.prefix) itemNames.set(site.node, site);
            (ctx.manualNames ||= []).push({
                file, where:'.nameTag ' + site.id, text:site.text, nameSite:site.id,
                reason:site.prefix ? '物品的纯文本名称，请勿加入分隔符 | 或物品 ID' :
                    template ? '名称标签仅支持纯文本，保留玩家名 %1$s、换行和颜色码' : '按实体类型显示的名称标签，仅支持纯文本',
            });
        }
        const skipDebug = (node) => { walk(node, (x) => { if (isStr(x) && !handled.has(x) && looksLikeText(x.value, 'loose')) debugSkipped++; handled.add(x); }); };

        // 选一个文件中没出现过的运行时变量名
        let RT = '__i18n';
        while (source.includes(RT)) RT += '_';

        // ---- 收集表单变量 / 表单类别名 ----
        // 作者自己写的同名包装类（RPG 的 systems/ui.js 导出 ActionFormData，内部再拼字符串调原生表单）不算原生表单：
        // 从本地文件导入的、文件里自己声明的同名类都排除，只认 @minecraft/server-ui
        const formClassNames = new Set(FORM_CLASSES);
        const formVars = new Set();
        const localNs = new Set();      // import * as f from "./functions.js"
        walk(ast, (n) => {
            if (n.type === 'ImportDeclaration') {
                const fromUi = n.source && n.source.value === '@minecraft/server-ui';
                for (const sp of n.specifiers) {
                    if (sp.type === 'ImportSpecifier') {
                        const im = sp.imported && (sp.imported.name || sp.imported.value);
                        if (!FORM_CLASSES.has(im)) continue;
                        if (fromUi) formClassNames.add(sp.local.name);
                        else formClassNames.delete(sp.local.name);
                    } else if (sp.type === 'ImportNamespaceSpecifier' && !fromUi) localNs.add(sp.local.name);
                }
            }
            if ((n.type === 'ClassDeclaration' || n.type === 'ClassExpression') && n.id && FORM_CLASSES.has(n.id.name)) formClassNames.delete(n.id.name);
        });
        const isFormNew = (n) => n && n.type === 'NewExpression' &&
            ((n.callee.type === 'Identifier' && formClassNames.has(n.callee.name)) ||
             (n.callee.type === 'MemberExpression' && FORM_CLASSES.has(propName(n.callee)) && !(n.callee.object.type === 'Identifier' && localNs.has(n.callee.object.name))));
        // new ActionFormData().title(…) 这种链式调用的结果也是表单
        const chainIsFormNew = (e) => {
            for (let g = 0; g < 200 && e; g++) {
                if (isFormNew(e)) return true;
                if (e.type === 'CallExpression' && e.callee.type === 'MemberExpression') e = e.callee.object;
                else if (e.type === 'ParenthesizedExpression') e = e.expression;
                else return false;
            }
            return false;
        };
        // this.form / this.#form（私有字段）
        // 按所在的类区分：两个类都有 #form，一个是原生表单、一个是作者的包装类
        const classOf = (n) => { let c = n; while (c && c.type !== 'ClassBody') c = c.parent; return c ? c.start : -1; };
        const thisProp = (m) => {
            const nm = m && m.type === 'MemberExpression' && !m.computed && m.property.type === 'PrivateIdentifier' ? '#' + m.property.name : propName(m);
            return nm ? classOf(m) + ':' + nm : null;
        };
        const formThisProps = new Set();   // this.form = new ActionFormData()
        walk(ast, (n) => {
            if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && chainIsFormNew(n.init)) formVars.add(n.id.name);
            if (n.type === 'AssignmentExpression' && chainIsFormNew(n.right)) {
                if (n.left.type === 'Identifier') formVars.add(n.left.name);
                else if (n.left.type === 'MemberExpression' && n.left.object.type === 'ThisExpression' && thisProp(n.left)) formThisProps.add(thisProp(n.left));
            }
        });
        const rootIsForm = (expr) => {
            let e = expr;
            for (let g = 0; g < 200 && e; g++) {
                if (e.type === 'MemberExpression' && e.object.type === 'ThisExpression' && formThisProps.has(thisProp(e))) return true;
                if (e.type === 'CallExpression') e = e.callee;
                else if (e.type === 'MemberExpression') e = e.object;
                else if (e.type === 'ParenthesizedExpression') e = e.expression;
                else break;
            }
            return isFormNew(e) || (e && e.type === 'Identifier' && formVars.has(e.name));
        };

        const definitelyActionRecv = actionFormChecker(ast);

        // ---- 改写表 ----
        const overrides = new Map();   // node → () => string
        // 套在表达式本身外面、又不影响别的改写（M(…) 等）的包装：H(id, 拼出来的名字)
        const innerWrap = new Map();
        const handled = new Set();     // 已作为显示参数处理过的节点（不再登记为候选）
        const exact = [];              // [原文, 键]
        const patterns = [];           // [键, [字面量片段…]]
        const srcPats = [];            // [键, [字面量片段…]]：只用来把读回的 lore 还原成原文
        let usesGL = false;
        const deferredLore = [];
        let usesRuntime = false;

        // 流进固定长度 ASCII HUD 数据包的文字（跨文件预扫描得到）：无法本地化，不提取；
        // 对照表里的一行（如 ['Sin companero', 'No partner']）有一项命中就整行跳过
        if (opts.asciiTexts && opts.asciiTexts.size) {
            const reported = new Set();
            const isPlain = (x) => !!x && (isStr(x) || (x.type === 'TemplateLiteral' && !x.expressions.length));
            const valOf = (x) => isStr(x) ? x.value : x.quasis[0].value.cooked;
            walk(ast, (n) => {
                if (!isPlain(n)) return;
                const from = opts.asciiTexts.get(valOf(n));
                if (!from) return;
                // 别的文件里只认对照表的一行（["Sin companero", "No partner"]），单独出现的同样文字可能用在聊天里
                const inRow = n.parent && n.parent.type === 'ArrayExpression' && n.parent.elements.length >= 2 && n.parent.elements.length <= 4 && n.parent.elements.every(isPlain);
                if (!from.has(file) && !inRow) return;
                const row = inRow ? n.parent.elements : [n];
                for (const e of row) {
                    handled.add(e);
                    const v = valOf(e);
                    // 改了就会坏（界面按字符位置截取、只认 ASCII）：不列入“需人工翻译”免得误导，只在日志里说明
                    reported.add(v);
                }
            });
            if (reported.size) ctx.warn(`${file}: ${reported.size} 段文字写进固定长度的 ASCII HUD 字段（界面按字符位置截取），无法翻译也不能改，保持原文`);
        }
        const warnedCollide = new Set();
        const src = source;

        // ---- 把 ID 拼成英文名的函数：(id) => id.split(":").pop().split("_").map(首字母大写).join(" ") ----
        // 文字在运行时才生成，没有可提取的原文；给返回值套上 H(id, 文字)，运行时按 ID 记下对应的翻译键
        // （原版用游戏自带键，包里自定义的物品 / 方块 / 实体用 item.<id>.name 等），之后显示时就能翻译
        let humanizers = 0, bakeSites = 0, localizerSites = 0, bakedLore = false;
        const humanizerNames = new Set();
        walk(ast, (n) => {
            if (!/Function/.test(n.type) || !n.params.length || n.params[0].type !== 'Identifier') return;
            const body = src.slice(n.body.start, n.body.end);
            // 下划线 → 空格：split("_") 或 replace(/[._\-]+/g, " ") 这类；首字母大写：toUpperCase 或 .map(某个函数)
            const underscore = /\.split\(\s*(?:"_"|'_'|\/[^/]*_[^/]*\/g?)\s*\)/.test(body) || /\.replace(?:All)?\(\s*\/[^/]*_[^/]*\/g?\s*,\s*(?:" "|' ')\s*\)/.test(body)
                // new RegExp("(?<=\\w)[\\s_.]+(?=\\w)") 存进变量再 .split(i)
                || (/new RegExp\(\s*(?:"[^"]*_[^"]*"|'[^']*_[^']*')/.test(body) && /\.split\(\s*[A-Za-z_$][\w$]*\s*\)/.test(body));
            const capital = /toUpperCase\(\)/.test(body) || /\.map\(\s*[A-Za-z_$][\w$]*\s*\)/.test(body);
            // 也认按单词替换首字母的写法：.replace(/\w\S*/g, t => t.charAt(0).toUpperCase() + …)、.replace(/\b\w/g, …)
            const joined = /\.join\(\s*(?:" "|' ')\s*\)/.test(body) || /\.replace\(\s*\/\\[bw][^/]*\/g\s*,/.test(body);
            if (body.length > 600 || !underscore || !capital || !joined) return;
            // 关闭注入仍要识别函数名，后面靠它提取固定列表中的显示文本。
            const par = n.parent;
            const nm = n.type === 'FunctionDeclaration' && n.id ? n.id.name
                : par && par.type === 'VariableDeclarator' && par.id.type === 'Identifier' ? par.id.name
                : par && (par.type === 'MethodDefinition' || par.type === 'Property') && par.key ? (par.key.name || par.key.value) : null;
            if (nm) humanizerNames.add(nm);
            if (!injectRuntime) return;
            const pn = n.params[0].name;
            const wrap = (e) => { const prev = overrides.get(e); overrides.set(e, () => ` ${RT}.H(${pn}, (${prev ? prev() : renderOrig(e)}))`); };
            if (n.body.type !== 'BlockStatement') wrap(n.body);
            else walk(n.body, (r) => {
                if (r.type !== 'ReturnStatement' || !r.argument) return;
                let f = r.parent;
                while (f && !/Function/.test(f.type)) f = f.parent;
                if (f === n) wrap(r.argument);
            });
            humanizers++;
            usesRuntime = true;
        });
        // 包作者自己的 localizeText(player, text)：只认作者做过的几种语言 → 结果外面套 BL(player, …)
        if (opts.localizers && opts.localizers.size && injectRuntime) {
            walk(ast, (n) => {
                if (n.type !== 'CallExpression' || n.arguments.length < 2) return;
                const nm = n.callee.type === 'Identifier' ? n.callee.name : n.callee.type === 'MemberExpression' ? propName(n.callee) : null;
                if (!nm || !opts.localizers.has(nm)) return;
                const a = n.arguments[0];
                if (!(a.type === 'Identifier' || (a.type === 'MemberExpression' && !a.computed && /^(Identifier|ThisExpression|MemberExpression)$/.test(a.object.type)))) return;
                for (let f = n.parent; f; f = f.parent) {
                    const fn = f.type === 'FunctionDeclaration' && f.id ? f.id.name : (/Function/.test(f.type) && f.parent && f.parent.type === 'VariableDeclarator' && f.parent.id.type === 'Identifier' ? f.parent.id.name : null);
                    if (fn && opts.localizers.has(fn)) return;
                }
                const pSrc = src.slice(a.start, a.end);
                innerWrap.set(n, (r) => `${RT}.BL(${pSrc}, ${r})`);
                localizerSites++;
                usesRuntime = true;
            });
        }
        // 不写成函数、直接在表达式里拼的：item.typeId.replace(/^.*:/, "").replace(/_/g, " ") → 同样套上 H(item.typeId, …)
        if (injectRuntime) walk(ast, (n) => {
            if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression') return;
            const par = n.parent;
            if (par && par.type === 'MemberExpression' && par.object === n) return;   // 只看链条最外层
            let b = n, under = false;
            while (b && (b.type === 'CallExpression' || b.type === 'ChainExpression') && (b.type === 'ChainExpression' ? (b = b.expression) : true)) {
                if (b.type !== 'CallExpression' || b.callee.type !== 'MemberExpression') break;
                const m = propName(b.callee), a = b.arguments;
                if (/^(replace|replaceAll)$/.test(m) && a[0] && ((a[0].regex && /_/.test(a[0].regex.pattern)) || (isStr(a[0]) && a[0].value === '_')) && isStr(a[1]) && a[1].value === ' ') under = true;
                if (m === 'split' && a[0] && ((isStr(a[0]) && a[0].value === '_') || (a[0].regex && /_/.test(a[0].regex.pattern)))) under = true;
                b = b.callee.object;
            }
            if (!under || !b || b.type !== 'MemberExpression' || !/^(typeId|id)$/.test(propName(b) || '')) return;
            for (let f = n.parent; f; f = f.parent) if (/Function/.test(f.type) && humanizerNames.has(f.id && f.id.name)) return;
            const idSrc = src.slice(b.start, b.end);
            innerWrap.set(n, (r) => ` ${RT}.H(${idSrc}, (${r}))`);
            humanizers++;
            usesRuntime = true;
        });
        if (humanizers) ctx.warn(`${file}: 发现 ${humanizers} 个把 ID 拼成英文名的函数，运行时按 ID 换成翻译键`);

        const renderOrig = (node) => {
            const out = [];
            let pos = node.start;
            const collect = (n) => {
                for (const c of childrenOf(n)) {
                    if (overrides.has(c) || innerWrap.has(c)) {
                        out.push(src.slice(pos, c.start), overrides.has(c) ? overrides.get(c)() : renderOrig(c));
                        pos = c.end;
                    } else if (c.end > pos) collect(c);
                }
            };
            collect(node);
            out.push(src.slice(pos, node.end));
            const r = out.join('');
            return innerWrap.has(node) ? innerWrap.get(node)(r) : r;
        };
        const render = (node) => overrides.has(node) ? overrides.get(node)() : renderOrig(node);
        const renderPart = (p) => {
            let code;
            if (p.expr) code = render(p.expr);
            else if (p.prefixNode) code = render(p.prefixNode);
            else {
                // 拼接链左侧多个非字符串操作数（如 a + b + "文字"）：保持原样整体求值
                const { start, end } = p.prefixExpression;
                code = `(${src.slice(start, end)})`;
            }
            return p.pct ? `(${code}+"%")` : code;
        };
        // 标记已静态改写的节点。模板 ${…} 里的表达式、拼接里的非字面量部分会原样保留（运行时 T() 翻译），
        // 其中的字符串（如 ${kit ? " Starter kit added." : ""}）仍要登记到运行时映射，所以不往里标记。
        const markHandled = (node) => {
            const skip = new Set();
            walk(node, (n) => {
                if (skip.has(n)) { walk(n, (x) => skip.add(x)); return; }
                handled.add(n);
                if (n.type === 'TemplateLiteral') n.expressions.forEach(e => { if (!isStr(e)) skip.add(e); });
                else if (n.type === 'BinaryExpression' && n.operator === '+')
                    [n.left, n.right].forEach(e => { if (!isStr(e) && e.type !== 'TemplateLiteral' && !(e.type === 'BinaryExpression' && e.operator === '+')) skip.add(e); });
            });
        };

        const seedLayout = opts.seedSources?.palette && src.includes('vsmh:') && seedMapLayout(ast, opts.seedSources.palette);
        const seedMap = injectRuntime && seedLayout;
        const camera = opts.cameraForms && cameraEditorBodies(ast, opts.cameraForms);
        const keyBase = (hint) => `script.${fb}.${hint}`;
        const priorCamera = camera && cameraHistory(camera.nodes,ctx,keyBase('fmt'));
        const keepCamera = priorCamera?.whole;
        const native = injectRuntime ? info.nativeDisplays || collectNativeDisplays(ast, source, file) : null;
        const ore = native?.ore;
        const moonFile = /(?:^|\/)scripts\/no_moon\/(?:block_components|config|crash)\.js$/.test(file);
        // 关闭注入时也要保留上轮登记的标题和标签，不向脚本加代码。
        let moonPanel = moonFile ? ore : null;
        if (moonFile && !injectRuntime && ctx.prevKeys.size) moonPanel = collectNativeDisplays(ast, source, file)?.ore;
        if (moonPanel?.titles.size) (ctx.moonForms ||= new Map()).set(file, keyBase(''));
        const meta = hint => ({ file, kind: 'script', scope: 'script', hint,
            cameraFormats: hint === 'fmt' && priorCamera?.formats,
            matchLangLines: (!!camera && hint === 'fmt') || (!!seedMap && hint === 'str') || !!ctx.moonForms?.has(file) || !!ctx.bookTables?.has(file) });
        if (ore?.titles.size && (ore.initializers.size || ore.views.size && ore.options.size)) {
            (ctx.orePanels ||= new Map()).set(file, keyBase(''));
            if (ctx.seriesLog && ore.views.size && ore.options.size) {
                // #340. In a mixed native panel the other layout may have
                // allocated the same controls in a different order. Replay it
                // only on a failed match, in a separate allocation context.
                const prior = new Map(ctx.dedupe);
                const alternate = () => {
                    const probe = new NS.ExtractContext({
                        knownKeys:ctx.knownKeys, existingValues:ctx.existingValues,
                        keyLangs:ctx.keyLangs, prevKeys:ctx.prevKeys,
                        recordSeries:true, splitNewlines:!ctx.splitNewlines
                    });
                    probe.dedupe = prior;
                    processScript(source, file, probe, {...opts,info});
                    return probe.seriesLog;
                };
                (ctx.oreDropdowns ||= new Map()).set(file, {
                    choices:new Set([...ore.options].map(n => n.value)), controls:ore.controls, headers:new Set(), alternate
                });
            }
        }
        const layout = ctx.alignPlan?.get('#nativeLayout')?.get(file);
        const keepWhole = text => layout?.keep.has(NS.dedentCode(text));

        // `potion.${id}.splash.name`、`item.${ns}:${id}.name`：拼出来的是翻译键 / ID，不是文字
        const isKeyTemplate = (parts) => {
            const t = parts.map(p => ('lit' in p) ? p.lit : 'x').join('');
            if (/^[\w:-]+(\.[\w:-]+)+$/.test(t) || /^[a-z0-9_]+:[\w./-]+$/.test(t) || /^[\w-]+(\/[\w.-]+)+$/.test(t)) return true;
            // `@attributes.${id}.name: ${v}%`：去掉键名片段后没剩文字（只有标点、数字、占位）→ 是拼出来的引用，不是句子
            const rest = t.replace(/[@%]?[A-Za-z_][\w:-]*(\.[\w:-]+)+/g, ' ').replace(/\bx\b/g, ' ');
            return /[@%][A-Za-z_][\w:-]*\.[\w:-]/.test(t) && !/[A-Za-z]{2,}/.test(rest);
        };
        /**
         * 显示时插进去的变量，取值是文件里一组对象的同名属性（{ slot: 'head' }, { slot: 'ring' } … → `Slot: ${slot}`）：
         * 这些 ID 会原样显示给玩家，登记成可翻译的词（只在显示处查表，不影响拿 ID 做判断的代码）
         */
        let propVals = null;
        const ID_PROP_SKIP = /^(id|ids|type|typeid|identifier|tag|tags|key|keys|icon|texture|sound|event|item|block|entity|path|file|namespace|component|permutation|state|states)$/i;
        const registeredIdProps = new Set();
        function registerIdDisplay(p) {
            const x = p.expr;
            if (!x) return;
            const name = x.type === 'Identifier' ? x.name : (x.type === 'MemberExpression' && !x.computed && x.property.type === 'Identifier' ? x.property.name : null);
            if (!name || ID_PROP_SKIP.test(name) || registeredIdProps.has(name)) return;
            if (!propVals) {
                propVals = new Map();
                walk(ast, (n) => {
                    if (n.type !== 'Property' || n.computed || !isStr(n.value)) return;
                    const k = n.key.type === 'Identifier' ? n.key.name : (isStr(n.key) ? n.key.value : null);
                    if (!k) return;
                    if (!propVals.has(k)) propVals.set(k, new Set());
                    propVals.get(k).add(n.value.value);
                });
            }
            const vals = propVals.get(name);
            if (!vals || vals.size < 3 || ![...vals].every(v => /^[a-z][a-z0-9_]{1,30}$/.test(v))) return;
            registeredIdProps.add(name);
            for (const v of vals) if (!exact.some(([t]) => t === v)) exact.push([v, ctx.alloc(keyBase(sanitizeKeyPart(name)), v, meta(name))]);
            usesRuntime = true;
        }

        const harvest = source.includes('SOUL_MAPPING') && harvestSlots(ast, ctx);
        const blueprint = injectRuntime && blueprintLabels(ast, file);
        if (ctx.seriesLog && harvest?.book && ast.body.some(n => n.id?.name === 'handleEnchantmentTableInteraction')) {
            (ctx.enchantmentSeries ||= new Map()).set(keyBase('sendmessage'), file);
        }
        const structured = injectRuntime && bookRows(ast,file);
        const slotText = (part, value) => structured && structured.has(part.expr)
            ? `${RT}_rows(${value},"${structured.get(part.expr)}")` : `${RT}.T(${value})`;
        function messageSlot(part) {
            const value = renderPart(part), normal = slotText(part,value);
            if (ore?.moon?.echoed.has(part.expr)) return '{text:String(' + value + ')}';
            if (blueprint && part.expr === blueprint.facing) {
                const names = {};
                for (const id of ['north','east','south','west']) {
                    names[id] = ctx.alloc(keyBase('blueprint.facing.' + id), id, {file, kind:'script', nameAlias:false});
                }
                return `(v => {const k = ${JSON.stringify(names)}[v]; return typeof k === "string" ? {translate:k} : {text:String(v)}})(${value})`;
            }
            const slot = injectRuntime && harvest && harvest.slots.get(part.expr);
            if (slot === 'entity') {
                for (const key of Object.values(harvest.names)) ctx.ref(key, file);
                const names = JSON.stringify(harvest.names);
                return `(k => typeof k === "string" ? {translate:k} : ${normal})(${names}[${value}])`;
            }
            if (slot === 'rarity') {
                const label = id => JSON.stringify(ctx.alloc(keyBase('soul_type.' + id), id,
                    {file, kind:'script', nameAlias:false}));
                return `{translate:${value} === "rare" ? ${label('rare')} : ${label('common')}}`;
            }
            if (!native?.songs?.has(part.expr)) return normal;
            const text = '{text:`${' + value + '}`}';
            const d = native.songs.get(part.expr);
            if (!d) return text;
            // Save the original read exactly once. The default label of a
            // missing name is still translatable, even if a song shares it.
            const raw = RT + '_track' + d.start;
            overrides.set(d.id, () => `${raw} = ${renderOrig(d.init.left)}, ${d.id.name}`);
            overrides.set(d.init.left, () => raw);
            return `(${raw} == null ? ${normal} : ${text})`;
        }

        /** rawtext 元素代码。null 表示不处理，空数组表示只提取键，保留原表达式。 */
        function buildElements(parts, hint) {
            parts = absorbLiteralPercent(parts);
            const playback = hint === 'setactionbar' && info.playback && !ctx.referenced.has(info.playback.key) &&
                parts.some(p => p.expr === info.playback.ref) ? info.playback : null;
            let split = playback?.split ?? ctx.splitNewlines;
            // 两个弹窗复用同一行。沿用旧稿的拆行方式，让参数只出现一次。
            if (moonPanel?.titles.size && hint === 'label' && file.endsWith('/crash.js')) {
                const key = keyBase('label'), full = partsToValue(parts);
                const first = /^([^\n%]+)\n\n%1\$s$/.exec(full)?.[1];
                if (first && ctx.prevKeys.has(key) && !ctx.authorKeys?.has(key)) {
                    const values = ctx.existingValues.get(key);
                    const previous = values instanceof Set ? [...values] : [values];
                    const langs = ctx.keyLangs.get(key);
                    if (langs?.has('en_US')) {
                        if (previous.includes(NS.toLangValue(full)) && !previous.includes(first)) split = false;
                        if (previous.includes(first) && !previous.includes(NS.toLangValue(full))) split = true;
                    } else if (langs?.size === 1 && langs.has('zh_CN') && previous.length === 1 && previous[0]) {
                        const args = previous[0].match(/%\d+\$[sd]/g) || [];
                        if (!args.length) split = true;
                        else if (args.join(',') === '%1$s') split = false;
                    }
                }
            }
            const lines = split ? splitLines(parts) : [parts];
            const els = [];
            let translated = false, hadRef = false, refRuntime = false;
            lines.forEach((line, li) => {
                if (li > 0) els.push(JSON.stringify({ text: '\n' }));
                if (!line.length) return;
                const lit = litText(line);
                const dyn = line.some(p => !('lit' in p));
                // 带 "%stats.total" 这类键引用：游戏显示 {text} 时会按键翻译，写进 lang 后 % 被转义就失效了 → 原样保留
                if (NS.hasKeyRefs(lit)) {
                    if (wordy(lit)) ctx.report(file, hint || '文本', lit, '含 %键 引用（游戏按键翻译），写进 lang 会失效，保持原样');
                    hadRef = true;
                    for (const p of line) {
                        if ('lit' in p) els.push(JSON.stringify({ text: p.lit }));
                        else { refRuntime = true; els.push(`${RT}.T(${renderPart(p)})`); }
                    }
                    return;
                }
                if (dyn && injectRuntime) usesRuntime = true;
                if (dyn && isKeyTemplate(line)) { els.push(...line.map(p => ('lit' in p) ? JSON.stringify({ text: p.lit }) : `${RT}.T(${renderPart(p)})`)); return; }
                if ((looksLikeText(lit, 'loose') || (dyn && wordy(lit))) && !(line.length === 1 && ctx.isKey(lit))) {
                    if (injectRuntime) line.forEach(p => { if (!('lit' in p)) registerIdDisplay(p); });
                    // 剥离首尾格式码
                    const first = line[0], last = line[line.length - 1];
                    let lead = '', tail = '';
                    const body = line.map(p => ({ ...p }));
                    if ('lit' in first) {
                        const m = /^(?:§.|\s)*/.exec(first.lit)[0];
                        lead = m; body[0].lit = first.lit.slice(m.length);
                    }
                    const lb = body[body.length - 1];
                    if ('lit' in lb) {
                        const m = /(?:§.|\s)*$/.exec(lb.lit)[0];
                        if (m && m.length < lb.lit.length) { tail = m; lb.lit = lb.lit.slice(0, lb.lit.length - m.length); }
                    }
                    const cleaned = body.filter(p => !('lit' in p) || p.lit);
                    const value = partsToValue(cleaned);
                    const key = ctx.alloc(keyBase(hint), value, playback ? {...meta(hint),playback} : meta(hint));
                    const args = cleaned.filter(p => !('lit' in p));
                    if (args.length) { const lits = ['']; for (const p of cleaned) { if ('lit' in p) lits[lits.length - 1] += p.lit; else lits.push(''); } srcPats.push([key, lits]); }
                    if (lead) els.push(JSON.stringify({ text: lead }));
                    if (args.length) {
                        els.push(`{"translate":${JSON.stringify(key)},"with":{"rawtext":[${args.map(messageSlot).join(',')}]}}`);
                    } else {
                        els.push(JSON.stringify({ translate: key }));
                        if (!line.some(p => !('lit' in p))) exact.push([litText(cleaned), key]);
                    }
                    if (tail) els.push(JSON.stringify({ text: tail }));
                    translated = true;
                } else {
                    for (const p of line) {
                        if ('lit' in p) els.push(JSON.stringify({ text: p.lit }));
                        else els.push(slotText(p,renderPart(p)));
                    }
                }
            });
            const hasDynamic = parts.some(p => !('lit' in p));
            if (!translated && !hasDynamic) return null;
            // 整段只有键引用、没有要翻译的文字：保持作者原来的写法（游戏按键翻译），不改成 rawtext
            if (!translated && hadRef) return null;
            // 动态消息也按原顺序分配键，避免开关变化时后续静态消息换号。
            if (hasDynamic && !injectRuntime) return [];
            if (refRuntime) usesRuntime = true;
            return els;
        }

        /**
         * 发给自定义界面的数据（"Hp:${hp}HpImage:${img}…"）：界面按前缀判断、按字符位置截取，
         * 翻译或换成 rawtext 都会让界面读错 → 原样保留
         * 判断：标题 / 动作栏的界面会截取文字，或开头是界面用来判断的前缀；并且字面部分都是“标签:”这类，没有成句的文字
         */
        function isUiData(parts, hint) {
            const lits = parts.filter(p => 'lit' in p).map(p => NS.stripFormatting(p.lit));
            const dyn = parts.length - lits.length;
            if (dyn < 2) return false;
            if (lits.some(l => /\p{L}{2,}[ \t]+\p{L}{2,}/u.test(l))) return false;
            const head = (lits[0] || '').trim();
            const prefixed = [...(opts.uiPrefixes || []), ...(opts.uiCompared || [])].some(x => x && head.startsWith(x.trim()));
            const channel = opts.uiDataChannels && opts.uiDataChannels.has(hint);
            return prefixed || (channel && dyn >= 3);
        }

        /**
         * ACHV§l Progress（资源包界面靠标题里的 ACHV 路由到成就表单）：ACHV 和后面的格式码留成不可译的 {"text"} 节点，
         * 只把可见文字交给语言键。条件不满足一律返回 false，由调用方按旧路径处理。
         */
        function achvSplit(e) {
            if (!isStr(e) || !opts.achvTitles) return false;
            const m = /^ACHV((?:\u00a7.|\s)+)(\S[\s\S]*)$/.exec(e.value);
            if (!m) return false;
            const tag = 'ACHV' + m[1], body = m[2];
            if (/(?:\u00a7.|\s)$/.test(body) || /[\r\n]/.test(body) || !looksLikeText(body, 'loose')) return false;
            const use = opts.achvTitles.uses.get(e.value);
            if (!use || use.other > 0) return false;   // 整段文字在别处（任何脚本、包括静态拼接）也出现：它们共用一个键，不拆
            // 可见文字也被同一 title 系列里的普通标题使用：拆分后两个键的值都是正文，旧键不能凭文字认领（见 allocMarked）
            const contested = (opts.achvTitles.titleTexts.get(fb) || new Set()).has(body);
            const units = opts.achvTitles.titleUnits.get(fb);
            const r = ctx.allocMarked(keyBase('title'), tag, body, meta('title'), contested ? { consumers: units && !units.multi ? [...units.set].map(x => x.replace(/^ACHV(?:\u00a7.|\s)+/, '')) : [] } : null);
            if (!r.split) return false;
            markHandled(e);
            // 不登记精确表：运行时拿到整段 "ACHV§l …" 时不能映射到不含标记的译文
            overrides.set(e, () => `{"rawtext":[${JSON.stringify({ text: 'ACHV' })},${JSON.stringify({ text: m[1] })},${JSON.stringify({ translate: r.key })}]}`);
            return true;
        }

        // #218. The resource pack subtracts each of these tokens from the
        // form text. Even the view names are operands in button predicates.
        const questUI = /(?:^|\/)scripts\/quests\.js$/.test(file) &&
            ['§4Quest','§4Achievements','§category','§view','§ignore','§done','§hide','§reward','§update']
                .every(s => opts.uiCompared?.has(s)) &&
            ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './achievements.js' &&
                n.specifiers.some(s => s.imported?.name === 'categories' && s.local.name === 'categories'));
        let questHistory = false;
        function questField(call, name) {
            const arg = call.arguments[0];
            if (!arg || !definitelyActionRecv(call.callee.object)) return false;
            let fn = call;
            while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
            if (!['note','achievements_page','ignored_achievements_page'].includes(fn?.id?.name)) return false;
            const code = n => src.slice(n.start,n.end);
            const join = n => n.type === 'BinaryExpression' && n.operator === '+';
            const field = (n,object,key) => n.object?.name === object && propName(n) === key;
            const text = s => JSON.stringify({text:s});
            const label = (id, s) => JSON.stringify({translate:ctx.alloc(keyBase('action.' + id),s,
                {file,kind:'script',nameAlias:false})});
            const dynamic = node => `${RT}.T(${code(node)})`;
            let nodes, runtime = false;
            if (name === 'title') {
                if (join(arg) && arg.left.value === '§4Quest ' && field(arg.right,'ach','title')) {
                    nodes = [text(arg.left.value),dynamic(arg.right)];
                    runtime = true;
                } else if (join(arg) && join(arg.left) && arg.left.left.value === '§4Achievements - ' &&
                    field(arg.left.right,'selected_category','name') && arg.right.name === 'version') {
                    nodes = [text(arg.left.left.value),dynamic(arg.left.right),'{text:String(version)}'];
                    runtime = true;
                } else if (isStr(arg)) {
                    const match = /^§4([^§\r\n]+) (§4Achievements)$/.exec(arg.value);
                    if (match) nodes = [text('§4'),label('heading',match[1]),text(' ' + match[2])];
                }
            } else if (name === 'button') {
                if (isStr(arg) && arg.value.startsWith('§view ') && opts.uiCompared.has(arg.value.slice(6))) {
                    markHandled(arg);
                    return true;
                }
                if (!join(arg)) return false;
                const {left,right} = arg, token = left.value;
                if (['§update','§hide','§reward'].includes(token) && isStr(right) && /^[A-Za-z]+$/.test(right.value)) {
                    nodes = [text(token),label(token.slice(1) + '.' + right.value.toLowerCase(),right.value)];
                } else if (token === '§update' && right.name === 'button_text' ||
                    token === '§category ' && field(right,'category','name') ||
                    token === '§ignore' && field(right,'ach','title')) {
                    nodes = [text(token),dynamic(right)];
                    runtime = true;
                } else if (left.type === 'ConditionalExpression' && left.test.name === 'is_ignored' &&
                    left.consequent.value === '§ignore' && left.alternate.name === 'is_done' && field(right,'ach','title')) {
                    nodes = [`{text:${code(left)}}`,dynamic(right)];
                    runtime = true;
                }
            } else if (name === 'body' && arg.type === 'CallExpression' && field(arg.callee,'player','getDynamicProperty') &&
                arg.arguments[0]?.value === 'ach_view') {
                markHandled(arg);
                return true;
            }
            if (!nodes) return false;
            retainProtocolHistory();
            markHandled(arg);
            if (!runtime || injectRuntime) {
                if (runtime) usesRuntime = true;
                overrides.set(arg, () => `{rawtext:[${nodes.join(',')}]}`);
            }
            return true;
        }
        function retainProtocolHistory() {
            if (!questHistory) {
                questHistory = true;
                // The old mixed templates cannot be split safely after translation.
                // Preserve those rows for manual review without binding them to a new action.
                let kept = 0;
                for (const k of ctx.prevKeys) if (k.startsWith(keyBase('')) &&
                    /^(title|button)(?:_\d+)?$/.test(k.slice(keyBase('').length))) {
                    ctx.claimed.add(k);
                    kept++;
                }
                if (kept) ctx.warn(`${file}: 保留 ${kept} 条包含界面标记的旧稿，请核对任务菜单及地图译文。`);
            }
        }

        // The map screen reads fixed character offsets, including leading
        // zeros, from two buttons. The payload is never a display label.
        const mapPanel = /(?:^|\/)scripts\/treasure_map\.js$/.test(file) &&
            opts.uiCompared?.has('Treasure Map') &&
            ast.body.find(f => f.type === 'FunctionDeclaration' && f.id.name === 'show_map');
        function mapCoordinate(call) {
            const value = call.arguments[0], receiver = call.callee.object;
            if (value?.type !== 'TemplateLiteral' || receiver.name !== 'map' ||
                !definitelyActionRecv(receiver) || call.start < mapPanel.start || call.end > mapPanel.end) return false;
            const layout = value.quasis.map(q => q.value.cooked).join('{}');
            if (layout !== 'T x{}{}z{}' && layout !== 'P d{}x{}{}z{}') return false;
            markHandled(value);
            retainProtocolHistory();
            return true;
        }

        const protocol = protocolLists(ast, src);
        /** 处理一个“显示参数”表达式 */
        function transformSinkExpr(e, hint, achvOK) {
            if (!e || e.type === 'SpreadElement') return;
            if (inDebug(e)) { skipDebug(e); return; }   // p.sendMessage(DEBUG ? "…" : "…") 的调试分支
            // 资源包界面拿来比较的文字（form.title("Magic") 时显示自定义界面）：保持原文
            if (opts.uiCompared && isStr(e) && opts.uiCompared.has(e.value.replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, ''))) { handled.add(e); return; }
            if (achvOK && achvSplit(e)) return;
            if (isStr(e) || e.type === 'TemplateLiteral' || (e.type === 'BinaryExpression' && e.operator === '+')) {
                const parts = isStr(e) ? [{ lit: e.value }] : flattenConcat(e);
                if (parts && isUiData(parts, hint)) { markHandled(e); uiDataKept++; return; }
                if (parts) {
                    if (!parts.some(p => 'lit' in p)) { wrapM(e); return; }
                    const els = buildElements(parts, hint);
                    if (els) {
                        markHandled(e);
                        if (els.length) overrides.set(e, () => `{"rawtext":[${els.join(',')}]}`);
                    } else if (isStr(e)) protocol.labels.get(e.value)?.push(e);
                    return;
                }
            }
            if (e.type === 'ConditionalExpression') {
                transformSinkExpr(e.consequent, hint);
                transformSinkExpr(e.alternate, hint);
                return;
            }
            if (e.type === 'ParenthesizedExpression') { transformSinkExpr(e.expression, hint); return; }
            if (e.type === 'ObjectExpression' || e.type === 'Literal' || e.type === 'ArrowFunctionExpression' ||
                e.type === 'FunctionExpression' || e.type === 'ArrayExpression') return;
            if (e.type === 'Identifier') protocol.labels.get(protocol.constants.get(e))?.push(e);
            wrapM(e);
        }

        function wrapM(e) {
            if (!injectRuntime) return;
            usesRuntime = true;
            if (structured.get(e) === 'book') {
                overrides.set(e, () => `${RT}_rows(${renderOrig(e)},"book")`);
                return;
            }
            if (e === btaHudTitle) {
                overrides.set(e, () => `${RT}.panelTitle(${renderOrig(e)})`);
                return;
            }
            const jobId = e.parent?.type === 'ConditionalExpression' && e.parent.test.type === 'Identifier' &&
                e.parent.parent?.type === 'CallExpression' && propName(e.parent.parent.callee) === 'body' &&
                btaCurrentJobArgument(e, btaJobLocalizer);
            overrides.set(e, () => jobId && e.parent.test.name === jobId
                ? `${RT}.currentJob(${renderOrig(e)}, ${jobId})` : `${RT}.M(${renderOrig(e)})`);
        }

        // #192. A whole tellraw node can be the message of a randomly
        // selected effect. Require a local literal table and the matching
        // addEffect call. An arbitrary object's message may be player text.
        function effectMessage(template) {
            if (template.type !== 'TemplateLiteral' || template.expressions.length !== 1 ||
                template.quasis[0].value.cooked !== 'tellraw @s {"rawtext":[{"text":"' ||
                template.quasis[1].value.cooked !== '"}]}') return;
            const value = template.expressions[0], selected = value.object?.name;
            const command = template.parent, stmt = command.parent, block = stmt.parent;
            if (!selected || propName(value) !== 'message' || propName(command.callee) !== 'runCommand' ||
                stmt.type !== 'ExpressionStatement' || block?.type !== 'BlockStatement') return;
            const i = block.body.indexOf(stmt), effect = block.body[i-1]?.expression;
            const member = (n, name) => n?.object?.name === selected && propName(n) === name;
            if (propName(effect?.callee) !== 'addEffect' || !effect.callee.object.name ||
                effect.callee.object.name !== command.callee.object.name ||
                !member(effect.arguments[0], 'name') || !member(effect.arguments[1], 'duration')) return;
            const declaration = (n) => n?.kind === 'const' && n.declarations.length === 1 && n.declarations[0];
            const pick = declaration(block.body[i-2]), table = declaration(block.body[i-3]);
            if (pick?.id?.name !== selected || !pick.init?.computed || !table?.id?.name ||
                pick.init.object?.name !== table.id.name || table.init?.type !== 'ArrayExpression') return;
            const rows = table.init.elements;
            if (rows.length && rows.every(row => row?.type === 'ObjectExpression' &&
                row.properties.every(p => propKey(p) && p.kind === 'init' && p.value.type === 'Literal') &&
                row.properties.some(p => propKey(p) === 'message' && isStr(p.value)))) return value;
        }

        /** 处理 runCommand 的参数 */
        function transformCommandExpr(e) {
            const site = summonNames.get(e);
            if (site) {
                markHandled(e);
                const {id, text, quoted, summonFixed:fixed} = site;
                (ctx.manualNames ||= []).push({file, where:'.nameTag ' + id, text, nameSite:id, quoted, summonFixed:fixed,
                    reason:'召唤实体的纯文本名称，保留颜色码，勿加入双引号、反斜杠或换行'});
                if (fixed) {
                    overrides.set(site.tail, () => site.renderName(fixed));
                    bakeSites++;
                }
                return;
            }
            const parts = (e.type === 'TemplateLiteral' || (e.type === 'BinaryExpression' && e.operator === '+')) ? flattenConcat(e) : null;
            // #357. Author text can spell the same tokens used below for expressions.
            // Join adjacent literals, keep real expressions apart, and account for
            // JSON escapes that are decoded by tellraw/titleraw after JS cooking.
            const literal = isStr(e) ? e.value : parts?.map(p => p.lit ?? ' ').join('');
            const collision = literal && /\ue000\d+\ue001|\ue002\d+\ue003|\ue004\d+\ue005/.test(
                literal.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
            // Keep the old extraction slot for zh-only playback, but never
            // render an author's literal as an expression index.
            if (isStr(e)) {
                const r = translateCommand(e.value, ctx, keyBase('command'), file);
                if (collision) { markHandled(e); return; }
                if (r.changed) { markHandled(e); overrides.set(e, () => JSON.stringify(r.cmd)); }
                else handled.add(e);   // 原样执行的命令字符串，不是显示文本
                return;
            }
            if (parts) {
                const exprs = [];
                const cmd = parts.map(p => ('lit' in p) ? p.lit : `${exprs.push(p) - 1}`).join('');
                const r = translateCommand(cmd, ctx, keyBase('command'), file);
                if (collision) { markHandled(e); return; }
                if (!r.changed && injectRuntime) {
                    const value = effectMessage(e);
                    if (value) {
                        markHandled(e);
                        usesRuntime = true;
                        overrides.set(value, () => `${RT}.J(${renderOrig(value)})`);
                        overrides.set(e, () => `${RT}.C(${renderOrig(e)})`);
                    }
                }
                if (r.changed) {
                    markHandled(e);
                    // #354: 从纯文本命令搬入 JSON 的参数保持原值，不通过 TJ
                    // 把对象解释成 RawMessage，或把同名玩家替换成已登记的翻译键。
                    if (r.literalArgs) {
                        const kept = Array.from(r.cmd.matchAll(NS.SENTINEL_RE), m => +(m[1] ?? m[2]));
                        if (kept.length !== exprs.length || kept.some((n,i) => n !== i)) return;
                    }
                    const cmdOut = r.literalArgs ? r.cmd : r.cmd.replace(/\{"text":"(?:(\d+)|(\d+))"\}/g, (all, a, b) => `${a || b}`);
                    // 只有目标等原位插值时仍可改写。需要 TJ 或 J 时保留整个命令表达式。
                    const dynamicJSON = cmdOut !== r.cmd || /\d+/.test(r.cmd);
                    if (!injectRuntime) {
                        // 用模板替换 + 时，对象从默认转换变成字符串转换，可能改变命令目标。
                        if (dynamicJSON || (e.type === 'BinaryExpression' && exprs.length)) return;
                        // 调整显示内容时，求值次数和顺序必须与作者模板一致。
                        const kept = Array.from(cmdOut.matchAll(/(\d+)/g), m => +m[1]);
                        if (kept.length !== exprs.length || kept.some((n,i) => n !== i)) return;
                    } else if (dynamicJSON) usesRuntime = true;
                    overrides.set(e, () => {
                        const argument = p => {
                            const code = renderPart(p);
                            if (!r.literalArgs) return code;
                            // 模板请求 string，字符串加法请求 default。括号还要
                            // 保住逗号表达式，避免 J(a,b) 只取第一个值。
                            return p.expr?.parent?.type === 'TemplateLiteral'
                                ? '`${(' + code + ')}`' : '"" + (' + code + ')';
                        };
                        const out = cmdOut.split(/(\d+|\d+|\d+)/).map(seg => {
                            let m;
                            if ((m = /^(\d+)$/.exec(seg))) return '${' + RT + '.TJ(' + renderPart(exprs[+m[1]]) + ')}';
                            if ((m = /^(\d+)$/.exec(seg))) return '${' + argument(exprs[+m[1]]) + '}';
                            if ((m = /^(\d+)$/.exec(seg))) return '${' + RT + '.J(' + argument(exprs[+m[1]]) + ')}';
                            return templateEscape(seg);
                        }).join('');
                        return '`' + out + '`';
                    });
                }
                return;
            }
            if (injectRuntime && e.type !== 'Literal') {
                usesRuntime = true;
                overrides.set(e, () => `${RT}.C(${renderOrig(e)})`);
            }
        }

        const chatPrefixes = new Map();
        const chatImports = injectRuntime && colliding.has('sendMessage') ? ast.body.filter(node =>
            node.type === 'ImportDeclaration' && node.source.value === '@minecraft/server') : [];
        const worldNames = new Set(chatImports.flatMap(node => node.specifiers
            .filter(spec => spec.imported?.name === 'world').map(spec => spec.local.name)));
        const chatHelper = `${RT}_playerChat`;
        let usesChatHelper = false;
        if (chatImports.length) for (const statement of ast.body) {
            const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
            if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
            for (const { id, init } of declaration.declarations) {
                if (id.type === 'Identifier' && isStr(init) && /^\[[^\[\]\r\n]+\][ \t]+$/.test(NS.stripFormatting(init.value))) {
                    chatPrefixes.set(id.name, init.value);
                }
            }
        }

        // ---- 第一遍：显示类 API ----
        walk(ast, (n) => {
            if (n.type === 'CallExpression') {
                const name = calleeName(n);
                const spec = name && Object.prototype.hasOwnProperty.call(SINKS, name) ? SINKS[name] : null;
                if (spec && inDebug(n)) { n.arguments.forEach(skipDebug); return; }
                if (spec && n.callee.type === 'MemberExpression') {
                    const definitelyForm = spec.kind === 'form' && rootIsForm(n.callee.object);
                    if (spec.kind === 'form' && !definitelyForm && !formEnabled) return;
                    if (!definitelyForm && colliding.has(name)) {
                        const receiver = n.callee.object, arg = n.arguments[0];
                        if (name === 'sendMessage' && chatImports.length && receiver.type === 'Identifier' && !worldNames.has(receiver.name) &&
                            n.arguments.length === 1 && arg.type !== 'SpreadElement' && arg.type !== 'ObjectExpression') {
                            // The pack also calls mock or custom recipients. Keep the original
                            // argument for those, and map text only for a native Player.
                            const prefix = arg.type === 'BinaryExpression' && arg.operator === '+' &&
                                arg.left.type === 'Identifier' ? chatPrefixes.get(arg.left.name) : undefined;
                            const prefixArg = prefix ? ', ' + JSON.stringify(prefix) : '';
                            overrides.set(arg, () => `${chatHelper}(${receiver.name}, (${renderOrig(arg)})${prefixArg})`);
                            usesRuntime = usesChatHelper = true;
                            return;
                        }
                        if (!warnedCollide.has(name)) {
                            warnedCollide.add(name);
                            ctx.warn(`${file}: 脚本中自定义了同名方法 ${name}()，为避免误改，未处理无法确认类型的 .${name}() 调用`);
                        }
                        return;
                    }
                    const hint = name.toLowerCase();
                    if (spec.kind === 'cmd') {
                        if (n.arguments[0]) transformCommandExpr(n.arguments[0]);
                        return;
                    }
                    if (mapPanel && name === 'button' && mapCoordinate(n)) return;
                    if (questUI && spec.kind === 'form' && questField(n,name)) return;
                    const achvOK = name === 'title' && spec.kind === 'form' && !!(opts.uiMarkers && opts.uiMarkers.has('ACHV')) && definitelyActionRecv(n.callee.object);
                    (spec.args || []).forEach(i => {
                        if (i === 1 && ore?.moon?.fields.has(n)) return;
                        transformSinkExpr(n.arguments[i], hint, achvOK);
                    });
                    (spec.arrays || []).forEach(i => {
                        const a = n.arguments[i];
                        if (!a) return;
                        if (a.type === 'ArrayExpression') a.elements.forEach(el => transformSinkExpr(el, hint));
                        else if (injectRuntime && a.type !== 'SpreadElement') {
                            usesRuntime = true;
                            overrides.set(a, () => `${RT}.MA(${renderOrig(a)})`);
                        }
                    });
                    if (spec.optKeys) {
                        n.arguments.forEach((a, i) => {
                            if (i === 0 || !a || a.type !== 'ObjectExpression') return;
                            for (const prop of a.properties) {
                                if (prop.type === 'Property' && !prop.computed && spec.optKeys.includes(prop.key.name || prop.key.value)) {
                                    transformSinkExpr(prop.value, hint);
                                    // In a shorthand property the key and value have the same source span.
                                    if (prop.shorthand && overrides.has(prop.value)) {
                                        const key = src.slice(prop.key.start, prop.key.end);
                                        overrides.set(prop, () => `${key}: ${render(prop.value)}`);
                                    }
                                }
                            }
                        });
                    }
                    if (name === 'setTitle' && injectRuntime) {
                        const installed = btaInstalledTitleOptions(n, file);
                        if (installed) {
                            const opt = installed.name;
                            overrides.set(installed, () => `${opt}?.subtitle == null ? ${opt} : { ...${opt}, subtitle: ${RT}.M(${opt}.subtitle) }`);
                            usesRuntime = true;
                        }
                        const forwarded = forwardedTitleOptions(n);
                        if (forwarded) {
                            const opt = forwarded.name;
                            overrides.set(forwarded, () => `{ ...${opt}, subtitle: ${RT}.M(${opt}.subtitle) }`);
                            usesRuntime = true;
                        }
                    }
                }
                // @minecraft/server 2.2.0 起 setLore 接受 RawMessage：按显示文字处理
                if (name === 'setLore' && opts.rawLore && injectRuntime && n.callee.type === 'MemberExpression' && n.arguments[0] && !inDebug(n)) {
                    const a = n.arguments[0];
                    if (a.type === 'ArrayExpression') a.elements.forEach(el => {
                        if (!el) return;
                        // setLore([...old, ...lines])：展开的数组逐行按显示文字处理
                        if (el.type === 'SpreadElement') { const x = el.argument; if (x.type !== 'ArrayExpression') { usesRuntime = true; overrides.set(x, () => `${RT}.MA(${renderOrig(x)})`); } else x.elements.forEach(y => y && y.type !== 'SpreadElement' && transformSinkExpr(y, 'lore')); return; }
                        // 数组版本过去只登记模板。先按原顺序认领 fmt，再改写显示处，避免丢失旧译文。
                        if (opts.deferLoreKeys && el.type === 'TemplateLiteral') deferredLore.push(el);
                        else transformSinkExpr(el, 'lore');
                    });
                    else if (a.type !== 'Literal' && a.type !== 'SpreadElement') { usesRuntime = true; overrides.set(a, () => `${RT}.MA(${renderOrig(a)})`); }
                    return;
                }
                // 不支持 RawMessage 的 setLore，又没选固定写入：lore 只能是原文，提醒一次（字面量的已在需人工翻译里列出）
                if (name === 'setLore' && !opts.rawLore && !opts.bakeOf && n.arguments[0] && !inDebug(n) && !isStr(n.arguments[0]) && !(n.arguments[0].type === 'ArrayExpression' && n.arguments[0].elements.every(e => !e || isStr(e))) && !loreWarned) {
                    loreWarned = true;
                    ctx.warn(`${file}: 用 setLore 写物品描述，@minecraft/server 低于 2.2.0 时不支持翻译键，描述会保持原文；需要中文可勾选“固定写入简体中文”`);
                }
                // 不支持 RawMessage 的 setLore：选了“按简体中文固定写入”时逐行换成译文
                if (name === 'setLore' && !opts.rawLore && opts.bakeOf && injectRuntime && n.callee.type === 'MemberExpression' && n.arguments[0] && !inDebug(n)) {
                    const a = n.arguments[0];
                    if (!(a.type === 'ArrayExpression' && a.elements.every(e => isStr(e)) && !a.elements.length)) {
                        const rows = opts.equipmentLore;
                        if (rows && a.arguments?.[0] === rows) {
                            bakedLore = true;
                            overrides.set(rows, () => `${RT}_lore(${renderOrig(rows)})`);
                        } else overrides.set(a, () => `${RT}.BA(${renderOrig(a)})`);
                        usesRuntime = true;
                        bakeSites++;
                    }
                }
                // 读回 lore（脚本按英文原文判断哪几行是自己加的，再整体重写）：lore 已经写成翻译键，
                // getLore() 读到的不再是原文 → 改成按 getRawLore() 还原成原文，否则每次都会再追加一遍
                if (name === 'getLore' && opts.rawLore && injectRuntime && !n.arguments.length && n.callee.type === 'MemberExpression' &&
                    !inDebug(n) && (/\.setLore\b/.test(source) || opts.linkedLoreReads?.has(n))) {
                    const obj = n.callee.object;
                    const opt = !!(n.optional || n.callee.optional);   // x.getLore?.() / x?.getLore()：对象不存在时返回 undefined
                    const call = () => `${RT}.GL(${renderOrig(obj)}${opt ? ', 1' : ''})`;
                    // b.setLore(a.getLore())：复制 lore → 还原成原文后再按显示文字换成键
                    usesRuntime = true;
                    // A linked reader uses the writer's registered source
                    // patterns. Don't register unrelated messages in this file.
                    if (!opts.linkedLoreReads?.has(n)) usesGL = true;
                    overrides.set(n, overrides.has(n) ? () => `${RT}.MA(${call()})` : call);
                    return;
                }
                // 无法翻译的显示位置：记录
                if (name && Object.prototype.hasOwnProperty.call(UNTRANSLATABLE_CALLS, name)) {
                    const args = name === 'addObjective' ? [n.arguments[1]] :
                        (n.arguments[0] && n.arguments[0].type === 'ArrayExpression' ? n.arguments[0].elements : [n.arguments[0]]);
                    for (const a of args) {
                        if (isStr(a) && looksLikeText(a.value)) ctx.report(file, `${name}()`, a.value, `${UNTRANSLATABLE_CALLS[name]}不支持翻译键`);
                    }
                }
            }
            if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' &&
                UNTRANSLATABLE_ASSIGN.has(propName(n.left)) && isStr(n.right) && looksLikeText(n.right.value)) {
                ctx.report(file, `.${propName(n.left)} =`, n.right.value, '名称标签只能是纯文本，不支持翻译键');
            }
            if (opts.gangTag && n.type === 'AssignmentExpression' && n.right === opts.gangTag.value) {
                const v = n.right, fallback = s => opts.bakeOf ? `${RT}.B(${s})` : s;
                const display = s => `${RT}_gangTag(${s})`;
                if (v.type === 'ConditionalExpression') {
                    // Only the saved-label arm belongs to this formatter.
                    overrides.set(v, () => `${render(v.test)} ? ${fallback(render(v.consequent))} : ${display(render(v.alternate))}`);
                } else overrides.set(v, () => display(renderOrig(v)));
                if (opts.bakeOf || opts.gangTag.fields) usesRuntime = true;
                if (opts.bakeOf) bakeSites++;
                return;
            }
            if (opts.collectionTag && n.type === 'AssignmentExpression' && opts.collectionTag.writes.has(n.right)) return;
            if (opts.equipmentTag && n === opts.equipmentTag.call.parent && !inDebug(n)) {
                if (opts.equipmentTag.identity) {
                    ctx.warn(file + ' 装备名称另有读取用途，保留原始 nameTag');
                    return;
                }
                const call = n.right;
                overrides.set(call, () => `${RT}_equipmentTag(${renderOrig(call)}, ${call.arguments[0].name})`);
                return;
            }
            // 没选固定写入：变量赋给 nameTag（物品 / 实体名）只能是原文，提醒一次
            if (!opts.bakeOf && !nameTagWarned && n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'MemberExpression' &&
                UNTRANSLATABLE_ASSIGN.has(propName(n.left)) && !isStr(n.right) && n.right.type !== 'Literal' && !inDebug(n) && /[A-Z_]{3,}|name|label|title/i.test(src.slice(n.right.start, n.right.end))) {
                nameTagWarned = true;
                ctx.warn(`${file}: 脚本给物品 / 实体设置 nameTag，名称标签不支持翻译键，会保持原文；需要中文可勾选“固定写入简体中文”`);
            }
            // 固定写入简体中文：名字标签赋值的是运行时拼出来的文字时，按译文换成纯文字
            if (opts.bakeOf && injectRuntime && n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'MemberExpression' &&
                UNTRANSLATABLE_ASSIGN.has(propName(n.left)) && !isStr(n.right) && !(n.right.type === 'Literal') && !inDebug(n)) {
                const rt0 = n.right;
                // The linked caller owns this label. Do not translate it again by value.
                if (info.itemNameInputs?.has(rt0)) return;
                if (nameTemplates.get(rt0) === null) return;
                if (nameTemplates.has(rt0)) {
                    // Never look up the player as a word, even if it matches a
                    // dictionary label. An explicit manual edit takes priority.
                    overrides.set(rt0, () => {
                        const original = nameTemplates.get(rt0);
                        const match = patterns.find(([, parts]) => parts.length === 2 && parts.join('%1$s') === original);
                        const translated = match && opts.bakeOf(match[0]);
                        if (!NS.validNameEdit(original, translated) || translated === original) return renderOrig(rt0);
                        const literal = JSON.stringify(original);
                        return `(function __lfmcNameTag(fmt, name) {
  return (fmt === ${literal} ? ${JSON.stringify(translated)} : fmt).replace("%1$s", () => name);
})(${literal}, String(${renderOrig(rt0.expressions[0])}))`;
                    });
                } else if (nameTables.has(rt0)) {
                    overrides.set(rt0, () => `(function __lfmcEntityTag(__labels, __id) {
  const __value = __labels[__id];
  return (${JSON.stringify(nameTables.get(rt0))})[__id] === __value ? ${RT}.B(__value) : __value;
})(${renderOrig(rt0.object)}, ${renderOrig(rt0.property)})`);
                } else overrides.set(rt0, () => `${RT}.B(${renderOrig(rt0)})`);
                usesRuntime = true;
                bakeSites++;
            }
        });

        // ---- 自定义状态效果的 ID（registerEffect("ns:illumination") / getEffect(e, ID)…）：拼名函数会把它显示成 "Illumination" ----
        // 这类名字游戏里没有翻译键，先按同样的规则拼出英文名提取出来，运行时显示时就能查到
        if (humanizers && injectRuntime) {
            const consts = new Map();
            walk(ast, (n) => { if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && isStr(n.init)) consts.set(n.id.name, n.init.value); });
            const effIds = new Set();
            walk(ast, (n) => {
                if (n.type !== 'CallExpression') return;
                const nm = n.callee.type === 'MemberExpression' ? propName(n.callee) : (n.callee.type === 'Identifier' ? n.callee.name : '');
                if (!nm || !/^(register|add|get|remove|has|apply|set)\w*Effect$/i.test(nm)) return;
                for (const a of n.arguments) {
                    const v = isStr(a) ? a.value : (a && a.type === 'Identifier' ? consts.get(a.name) : null);
                    if (typeof v === 'string' && /^[a-z0-9_]+:[a-z][a-z0-9_]*$/.test(v) && !v.startsWith('minecraft:')) effIds.add(v);
                }
            });
            const ownIds = opts.idKeys ? new Map(opts.idKeys()) : new Map();
            for (const id of effIds) {
                if (ownIds.has(id)) continue;
                const name = id.split(':').pop().split(/[_.]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
                if (!/[A-Za-z]{3,}/.test(name)) continue;
                exact.push([name, ctx.alloc(keyBase('effect.' + id.split(':').pop()), name, meta('effect'))]);
                usesRuntime = true;
            }
        }

        // ---- 一条条 push 进数组、最后再交给 {rawtext: arr} 的元素：arr.push({ translate: `- ${名字} (${a}-${b})` }) ----
        // translate / text 是拼出来的文字（不是键）：按显示文字处理，换成翻译键 + 参数
        if (injectRuntime) walk(ast, (n) => {
            if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || !/^(push|unshift)$/.test(propName(n.callee) || '')) return;
            if (inDebug(n)) return;
            for (const el of n.arguments) {
                if (!el || el.type !== 'ObjectExpression' || el.properties.length !== 1 || handled.has(el) || overrides.has(el)) continue;
                const p = el.properties[0];
                if (p.type !== 'Property' || p.computed || !/^(text|translate)$/.test(p.key.name || p.key.value)) continue;
                const v = p.value;
                if (!(v.type === 'TemplateLiteral' && v.expressions.length) && !(v.type === 'BinaryExpression' && v.operator === '+')) continue;
                const parts = flattenConcat(v);
                if (!parts || !parts.some(x => 'lit' in x)) continue;
                // 动态键必须作为一个 translate 节点交给客户端，拆成 text 会直接显示键名。
                if ((p.key.name || p.key.value) === 'translate' && isKeyTemplate(parts)) {
                    markHandled(el);
                    continue;
                }
                const els = buildElements(parts, 'rawtext');
                if (!els || !els.length) continue;
                markHandled(el);
                overrides.set(el, () => els.join(','));
            }
        });

        // ---- 第二遍：脚本里手写的 RawMessage 对象 {rawtext:[{text:"..."}]} ----
        walk(ast, (n) => {
            if (n.type !== 'Property' || n.computed) return;
            const k = n.key.name || n.key.value;
            if (k === 'translate' && isStr(n.value)) { ctx.ref(n.value.value, file); markHandled(n.value); return; }
            if (k !== 'rawtext' || n.value.type !== 'ArrayExpression') return;
            if (inDebug(n)) { skipDebug(n.value); return; }
            for (const el of n.value.elements) {
                if (!el || el.type !== 'ObjectExpression' || el.properties.length !== 1) continue;
                const p = el.properties[0];
                if (p.type !== 'Property' || p.computed || (p.key.name || p.key.value) !== 'text') continue;
                if (!isStr(p.value)) {
                    // { text: message }：文字来自变量 / 表达式 → 运行时翻译（查不到时原样显示）
                    if (!injectRuntime || p.value.type === 'Literal' || handled.has(el) || overrides.has(el) || overrides.has(p.value)) continue;
                    usesRuntime = true;
                    overrides.set(el, () => `${RT}.T(${renderOrig(p.value)})`);
                    continue;
                }
                const parts = ctx.rawParts(p.value.value, keyBase('rawtext'), meta('rawtext'));
                if (!parts) continue;
                markHandled(el);
                overrides.set(el, () => parts.map(x => JSON.stringify(x)).join(','));
                const tr = parts.filter(x => x.translate);
                if (tr.length === 1 && parts.length === 1) exact.push([p.value.value, tr[0].translate]);
            }
        });

        // ---- 脚本自带的多语言表：同一句话的各语言版本共用一个键 ----
        const lf = opts.langFields || { mode: 'auto', map: new Map(), fileMaps: [] };
        const fileMap = new Map(lf.map);
        for (const [pat, m] of lf.fileMaps || []) {
            if (file.endsWith('/' + pat) || file === pat || file.split('/').pop() === pat) for (const [k, v] of m) fileMap.set(k, v);
        }
        // 跨文件语言字典（en.js / es.js…）：预先合并好的键
        if (opts.crossDict) {
            for (const nd of opts.crossDict.nodes) handled.add(nd);
            exact.push(...opts.crossDict.exact);
            patterns.push(...opts.crossDict.patterns);
        }
        const tables = collectTranslationGroups(ast, { mode: lf.mode === 'manual' && !fileMap.size ? 'auto' : lf.mode, map: fileMap, fileHint: langHintFromFile(file) });
        const sandoDictionary = injectRuntime && (/(?:^|\/)scripts\/bod\/sando\/lang\.js$/.test(file) ? 'STR'
            : /(?:^|\/)scripts\/bod\/sando\/ext\/lang_ext\.js$/.test(file) ? 'EXT' : null);
        const choices = injectRuntime && !fileMap.size && languageChoices(ast);
        const namedTable = choices && namedMessageTable(ast);
        const trackerFields = namedTable && /(?:^|\/)scripts\/gh\/i18n\.js$/.test(file) && new Map();
        const soldierEntries = [];
        let tableEntries = 0;
        // 原文优先用英文；没有英文时用拉丁字母语言（方便译者），最后才用其他文字
        const pickSource = (g) => {
            for (const l of ['en_US', 'en_GB']) if (g.has(l)) return [l, g.get(l)];
            const latin = [...g.entries()].find(([, nd]) => !/[^\u0000-\u024f\u1e00-\u1eff\s\p{P}\p{S}\p{N}]/u.test(nd.value));
            return latin || [...g.entries()][0];
        };
        for (const nd of tables.ignoredNodes || []) handled.add(nd);
        // 句式规则：英文句式与译文句式共用一个键，运行时两种原文都能匹配
        const toValue = (parts) => parts.map(x => x.lit != null ? NS.pctArgs(x.lit) : `%${x.g}$s`).join('');
        const toLits = (parts) => {
            const lits = [''], order = [];
            for (const x of parts) { if (x.lit != null) lits[lits.length - 1] += x.lit; else { order.push(x.g); lits.push(''); } }
            return { lits, order };
        };
        // 占位符：${name}（模板字面量写法）或 {0}（运行时 replaceAll 填入）
        // 也认 %s / %1$s（作者自己的 applyTemplate 按顺序填入）
        const PH = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{(\d{1,2})\}|%(?:(\d)\$)?s/g;
        const phNames = (text) => { let seq = 0; return [...text.matchAll(PH)].map(m => m[1] || (m[2] != null ? '#' + m[2] : '%' + (m[3] || ++seq))); };
        for (const g of tables.groups) {
            const nodes = [...g.values()].filter(nd => !handled.has(nd));
            if (nodes.length < (g.fromDict ? 1 : 2)) continue;
            // 字符串里带 ${name} 占位符（脚本运行时才填入）→ 按句式登记，按占位符名字对齐参数
            const srcEntry = pickSource(g);
            const names = phNames(srcEntry[1].value);
            if (names.length) {
                const uniq = [...new Set(names)];
                const toParts = (text) => {
                    const parts = [];
                    let last = 0, seq = 0;
                    for (const m of text.matchAll(PH)) {
                        if (m.index > last) parts.push({ lit: text.slice(last, m.index) });
                        const gi = uniq.indexOf(m[1] || (m[2] != null ? '#' + m[2] : '%' + (m[3] || ++seq))) + 1;
                        if (!gi) return null;
                        parts.push({ g: gi });
                        last = m.index + m[0].length;
                    }
                    if (last < text.length) parts.push({ lit: text.slice(last) });
                    return parts;
                };
                const all = [...g].map(([l, nd]) => [l, nd, toParts(nd.value)]);
                if (all.some(([, , ps]) => !ps)) continue;
                // 只有 %s 占位（lang 本身就认 %s）：值原样保留、键名和以前一样，放回的旧译文照样对得上
                const pctOnly = names.every(n => n[0] === '%');
                const key = pctOnly ? ctx.alloc(keyBase('str'), srcEntry[1].value, meta('str')) : ctx.alloc(keyBase('fmt'), toValue(all.find(([l]) => l === srcEntry[0])[2]), meta('fmt'));
                for (const [l, nd, ps] of all) {
                    ctx.addTranslation(key, l, pctOnly ? nd.value : toValue(ps));
                    const t = toLits(ps);
                    patterns.push([key, t.lits, t.order]);
                    handled.add(nd);
                }
                tableEntries++;
                continue;
            }
            // 以英文为原文（没有英文时用第一列）
            const [firstLang, firstNode] = pickSource(g);
            // 字典条目按路径分配。普通句子仍用整个脚本做去重，这里不改那条路径。
            const authorEntry = sandoDictionary && sandoFormEntry(firstNode, sandoDictionary);
            const dynamic = namedMessagePatterns(namedTable, g, firstNode);
            const numbered = dynamic?.style || (authorEntry && [...g.values()].some(nd =>
                NS.numberedValue(nd.value, 'sando') !== nd.value) ? 'sando' : false);
            const slot = singleSlotNodes.get(firstNode);
            const ballSlot = slot === 'bta-narrator' || slot === 'bta-joined' || slot === 'bta-selection';
            const key = ctx.alloc(keyBase('str'), firstNode.value, g.entryId
                ? { file, kind: 'script', scope: 'dict:' + file + '\0' + g.entryId, hint: 'str',
                    matchLangLines: !!ctx.bookTables?.has(file), numbered: numbered || (ballSlot && slot) }
                : meta('str'));
            if (authorEntry) {
                soldierEntries.push([authorEntry, key, [...g.values()].map(nd => nd.value)]);
                ctx.soldierFormKeys.add(key);
            }
            if (numbered) ctx.numberedScriptKeys.set(key, numbered);
            if (trackerFields && firstNode.parent?.parent) trackerFields.set(firstNode.parent.parent,key);
            if (dynamic) for (const [lits, order] of dynamic.patterns) patterns.push([key,lits,order]);
            // Keep the original source slot and the numbering of every
            // following dictionary row. Other choices follow their own IDs.
            const separate = choices?.size === g.size && nodes.length === g.size && nodes.every(nd => choices.has(nd));
            if (separate && ctx.prevKeys.has(key)) {
                // Older exports wrote the local option (instead of the source
                // option) in each author locale. Migrate only these exact defaults.
                const oldLabels = new Map([...g].map(([l,n]) => [l,n.value]));
                oldLabels.delete(firstLang);
                ctx.sourceOverride.set(key, { value:firstNode.value, olds:[...oldLabels.values()], oldLabels });
                ctx.entries.set(key, { value:firstNode.value, file, kind:'script' });
            }
            for (const [lang, nd] of g) {
                const choice = separate && lang !== firstLang
                    ? ctx.alloc(keyBase('language.' + choices.get(nd)), nd.value, { file, kind:'script' })
                    : key;
                ctx.addTranslation(choice, lang, nd.value);
                exact.push([nd.value, choice]);
                handled.add(nd);
            }
            tableEntries++;
        }
        for (const r of tables.sentenceRules || []) {
            const key = ctx.alloc(keyBase('fmt'), toValue(r.src.parts), meta('fmt'));
            ctx.addTranslation(key, 'en_US', toValue(r.src.parts));
            ctx.addTranslation(key, r.lang, toValue(r.tr.parts));
            const a = toLits(r.src.parts), b = toLits(r.tr.parts);
            patterns.push([key, a.lits, a.order]);
            if (b.order.length || b.lits[0]) patterns.push([key, b.lits, b.order]);
            walk(r.node, (c) => handled.add(c));
            tableEntries++;
        }
        tables.notes.forEach(nt => ctx.warn(`${file}: ${nt}`));

        // ---- 玩家输入匹配表：只导出供补充其他语言的说法 ----
        if (!opts.offlineLanguage) {
            for (const r of opts.questionInputs?.extra.get(file) || []) ctx.inputTables.push(r);
            for (const r of collectInputTables(ast, file, opts.questionInputs)) ctx.inputTables.push(r);
        }

        // ---- 第三遍：登记其余“像玩家文本”的字符串到运行时映射 ----
        // 属于玩家输入归一化表（INPUT_TERMS、WHOLE_INPUT、aliases…）的字符串不登记
        const INPUT_OWNER = /input|alias|synonym|keyword|pattern|trigger|fold|normali[sz]e|intent/i;
        const inputOwned = (node) => {
            let c = node.parent;
            for (let i = 0; i < 8 && c; i++, c = c.parent) {
                if (c.type === 'VariableDeclarator' && c.id && c.id.type === 'Identifier') return INPUT_OWNER.test(c.id.name);
                if (c.type === 'AssignmentExpression' && c.left.type === 'Identifier') return INPUT_OWNER.test(c.left.name);
                if (/Function|Statement|Program/.test(c.type)) return false;
            }
            return false;
        };
        // const COMMAND = "function flamethrower"; … runCommand(COMMAND)：拿去执行的命令
        // 只认名字唯一、不像压缩后短名的变量（压缩过的脚本里 r、n 在不同函数里反复用）
        const cmdVars = new Set(), declCount = new Map();
        walk(ast, (n) => {
            if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') declCount.set(n.id.name, (declCount.get(n.id.name) || 0) + 1);
            if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && /^runCommand(Async)?$/.test(propName(n.callee) || '') && n.arguments[0] && n.arguments[0].type === 'Identifier') cmdVars.add(n.arguments[0].name);
        });
        for (const v of [...cmdVars]) if (v.length < 4 || declCount.get(v) !== 1) cmdVars.delete(v);
        const isTechPosition = (node) => {
            if (protocol.skip.has(node)) return true;
            const p = node.parent;
            if (!p) return false;
            if (inputOwned(node)) return true;
            if (p.type === 'VariableDeclarator' && p.init === node && p.id.type === 'Identifier' && cmdVars.has(p.id.name)) return true;
            switch (p.type) {
                case 'ImportDeclaration': case 'ExportAllDeclaration': case 'ExportNamedDeclaration':
                case 'ImportExpression': case 'TaggedTemplateExpression':
                    return true;
                case 'Property': case 'PropertyDefinition': case 'MethodDefinition': {
                    if (p.key === node) return true;
                    const k = p.key && (p.key.name || p.key.value);
                    if (typeof k === 'string' && TECH_PROPS.test(k)) return true;
                    // 后缀只管不带空格的值：语言表里 noMatchingTags: "§cThese blocks cannot be connected" 照常提取
                    if (typeof k === 'string' && (TECH_SUFFIX.test(k) || TECH_PROPS_WORD.test(k)) && isStr(node) && !/\s/.test(node.value.trim())) return true;
                    // { username: "Steve", printName: "§dSteve" }：玩家名单，同一对象里的文字都是名字
                    if (p.parent && p.parent.type === 'ObjectExpression' && p.parent.properties.some(x => x.type === 'Property' && !x.computed && /^(username|userName|playerName|gamertag|xuid)$/i.test(x.key.name || x.key.value || ''))) return true;
                    // 字段本身或外层对象的字段名是开发备注
                    for (let q = p, d = 0; q && d < 6; q = q.parent, d++) {
                        if (q.type === 'Property' && !q.computed) {
                            const qk = q.key.name || q.key.value;
                            if (typeof qk === 'string' && DEV_NOTE_KEY.test(qk)) return true;
                        } else if (q.type !== 'ObjectExpression' && q.type !== 'ArrayExpression') break;
                    }
                    return false;
                }
                case 'SwitchCase':
                    return p.test === node;
                case 'AssignmentExpression': {
                    if (p.right !== node || p.left.type !== 'MemberExpression') return false;
                    // TypeScript 枚举：l[l.NOOP = 0] = "NOOP"（数字枚举的反向映射）、e.Consume = "Consume"（字符串枚举）
                    if (p.left.computed && p.left.property.type === 'AssignmentExpression') return true;
                    const pn = !p.left.computed ? p.left.property.name : (isStr(p.left.property) ? p.left.property.value : null);
                    return isStr(node) && pn === node.value;
                }
                case 'MemberExpression':
                    return p.property === node;
                case 'BinaryExpression':
                    return ['===', '==', '!==', '!=', 'in', 'instanceof'].includes(p.operator);
                case 'ExpressionStatement':
                    return !!p.directive;
                case 'ArrayExpression': {
                    // [/正则/, "替换成的内部标记"] —— 输入归一化表，不是显示文本
                    if (p.elements.some(e => e && e.type === 'Literal' && e.regex)) return true;
                    // [InputButton.Attack, "Attack", "Break"]：和枚举成员混在一起的字符串是枚举值
                    if (p.elements.some(e => e && e.type === 'MemberExpression' && !e.computed && e.object.type === 'Identifier' && /^[A-Z][A-Za-z]+$/.test(e.object.name) && /^[A-Z]/.test(e.property.name || ''))) return true;
                    // { command: ["function a", …], tags: ["x"] }：技术字段的数组值
                    const pp = p.parent;
                    if (pp && pp.type === 'Property' && pp.value === p && !pp.computed) {
                        const k = pp.key && (pp.key.name || pp.key.value);
                        if (typeof k === 'string' && TECH_PROPS.test(k)) return true;
                    }
                    return false;
                }
                case 'CallExpression': case 'NewExpression': {
                    if (p.callee === node) return false;
                    const nm = p.type === 'NewExpression'
                        ? (p.callee.type === 'Identifier' ? p.callee.name : propName(p.callee))
                        : calleeName(p);
                    if (nm && TECH_CALLS.has(nm)) return true;
                    // hashString(`${dim}:${x}:${y}:${theme}`)：拿去算哈希 / 随机种子的字符串
                    if (nm && /hash|checksum|crc32|digest|^seed/i.test(nm)) return true;
                    if (p.callee.type === 'MemberExpression' && p.callee.object.type === 'Identifier' && p.callee.object.name === 'console') return true;
                    return false;
                }
                default:
                    return false;
            }
        };

        // 状态机等用对象键当名字：{ Idle: {…}, Freeze: { onEnter() {} } }，代码里再写 transition("Idle") / e("Idle")
        const stateKeys = new Set();
        walk(ast, (n) => {
            if ((n.type === 'Property' || n.type === 'MethodDefinition') && !n.computed && n.key && n.key.type === 'Identifier' && /^[A-Z]/.test(n.key.name)
                && n.value && (/^(FunctionExpression|ArrowFunctionExpression)$/.test(n.value.type)
                    || (n.value.type === 'ObjectExpression' && (!n.value.properties.length || n.value.properties.some(q => q.type === 'Property' && (q.method || /Function/.test(q.value.type))))))) stateKeys.add(n.key.name);
        });
        // 打包进脚本的库带来的文字：许可证全文、编译器辅助函数的报错、模拟实现的提示、日志前缀等
        const isCodeNoise = (line) => {
            const t = String(line).trim();
            if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(t)) return true;                       // MELEE、BACKSTEP、NOOP：枚举值
            if (/^\[[^\]]*\]$/.test(t)) return true;                                          // [SPARK LOG]、[karthuul fsm (root)]：日志标签
            if (/^\/\*|\*\/$|^\/\//.test(t)) return true;                                  // /* class：代码注释片段
            if (/^[A-Za-z_$][\w$]*<[^<>]*>$/.test(t)) return true;                               // Vector2<%1$s, %2$s>：toString
            if (/Copyright \(c\)|Permission is hereby granted|THE SOFTWARE IS PROVIDED|All rights reserved\.|\bMIT License\b|Licensed under the/i.test(t)) return true;
            if (/^(?:Cannot %s|Cannot %1\$s|read from private field|write to private field|access private method|Cannot add the same private member more than once|Object expected|Object not disposable|An error was suppressed during disposal|Symbol\.(?:async)?[Dd]ispose is not defined\.?|Cannot (?:add|read|write) private member.*|Private (?:field|method|accessor) .*|Class extends value .*|Generator is already executing\.?|Iterator result .* is not an object|Super constructor .*)$/.test(t)) return true;
            if (/\bis being mocked\b|\bit is a noop\b|\bnot implemented\b|\bis deprecated\b/i.test(t)) return true;
            return false;
        };
        // #435：两表共用的语言选择提示始终包含三种语言。保留已标记稿的整段或拆行布局。
        let splitLiterals = ctx.splitNewlines && !keepCamera;
        if (ctx.bookTables?.has(file) && ctx.prevKeys.size) {
            const field = (o,k) => o?.properties?.find(p => propKey(p) === k)?.value;
            const data = ast.body.find(n => ['ACK','GUIDE'].includes(n.declaration?.declarations?.[0]?.id.name));
            const label = field(field(field(data?.declaration.declarations[0].init,'en'),'ui'),'lang_body');
            if (isStr(label) && label.value.includes('\n')) {
                const full = NS.toLangValue(label.value), first = label.value.split(/\r?\n/)[0].trim();
                for (const k of ctx.prevKeys) {
                    if (!/^script\.(ack|guide)_data\.str(?:_\d+)?$/.test(k)) continue;
                    const values = ctx.existingValues.get(k);
                    if (values?.has(full)) { splitLiterals = false; break; }
                    if (values?.has(first)) splitLiterals = true;
                }
            }
        }
        const registerExact = (text, fromSplit = false, sourceNode) => {
            if (opts.uiCompared && opts.uiCompared.has(String(text).replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, ''))) return;
            if (opts.refSyntax && (DICT_REF.lastIndex = 0, DICT_REF.test(text))) { DICT_REF.lastIndex = 0; registerPattern([{ lit: text }]); return; }
            if (isCodeNoise(text)) return;
            if (NS.hasKeyRefs(text)) return;   // 带 %键 引用：游戏按键翻译，写进 lang 会被转义
            const lines = splitLiterals && !keepWhole(text) ? text.split(/\r?\n/) : [text];
            for (const line of lines) {
                // "§a [READY]"：动作栏状态。去掉颜色码后是 [READY]，strict 当成没有空格的标识，这里仍是给玩家看的。
                const hud = /^(?:\u00a7.)+\s*\[[A-Za-z][A-Za-z0-9 ]{1,24}\]$/.test(String(line).trim());
                // "(continued)"：续页标题的后缀，去掉括号后只剩一个小写词
                const parenWord = /^\([A-Za-z][A-Za-z ]{2,24}\)$/.test(String(line).trim());
                // " §7ready"、"LOCKED"、"RETAINED"：动作栏和学习监控的状态。去掉颜色码后只剩一个词，strict 不收。
                const statusBare = String(line).replace(/\u00a7./g, '').trim();
                const statusWord = /^(?:ready|LOCKED|RETAINED)$/.test(statusBare);
                if (!looksLikeText(line, 'strict') && !hud && !parenWord && !statusWord) continue;
                if (statusWord) {
                    if (requestHeaderValue(sourceNode)) continue;
                    if (!ctx.isKey(statusBare) && !exact.some(([x]) => x === statusBare)) exact.push([statusBare, ctx.alloc(keyBase('word'), statusBare, meta('word'))]);
                    continue;
                }
                if (ctx.isKey(line)) continue;
                // WaterGun、MeleeAttack 这种没有空格的驼峰词：代码里的标识符
                if (/^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/.test(line.trim())) continue;
                if (isCodeNoise(line) || stateKeys.has(line.trim())) continue;
                // 拆行时每行去掉代码缩进；原样和去空白后的写法都登记
                const multi = lines.length > 1 || fromSplit || line.indexOf('\n') >= 0;
                const t = (lines.length > 1 || fromSplit || !multi) ? line.trim() : line;
                if (requestHeaderValue(sourceNode)) {
                    // Consume the historical position, but omit its runtime
                    // registration. A real display use can still own this key.
                    ctx.oreDropdowns?.get(file)?.headers.add(t);
                    if (ctx.seriesLog && !ctx.splitNewlines && ast.body.some(n => n.type === 'ImportDeclaration' &&
                        n.source.value === '@minecraft/server-ui' && ['CustomForm','ObservableString'].every(name =>
                            n.specifiers.some(s => s.imported?.name === name)))) {
                        const panels = ctx.requestForms ||= new Map(), base = keyBase('str');
                        if (!panels.has(base)) panels.set(base,{file,values:new Set()});
                        panels.get(base).values.add(t);
                    }
                    ctx.alloc(keyBase('str'), t, { ...meta('str'), requestHeader:true });
                    continue;
                }
                const numbered = btaTemplateNodes.get(sourceNode);
                const shopName = shopNames.get(sourceNode);
                const shopOwner = shopName && shopOwners.get(shopName.label).size === 1 && !ctx.dedupe.has('script\u0000' + t);
                const role = !ctx.dedupe.has('script\u0000' + t) && btaRoleNodes.get(sourceNode);
                const ownName = !ctx.dedupe.has('script\u0000' + t) && (factionNodes.has(sourceNode) || gangNodes.has(sourceNode));
                const slotStyle = numbered || singleSlotNodes.get(sourceNode);
                const binding = slotStyle ? { ...meta('str'), numbered: slotStyle } : meta('str');
                const directory = ctx.btaDirectoryNodes?.get(sourceNode);
                if (directory && !directory.shared || ctx.btaChoiceNames?.get(file)?.has(t)) binding.nameAlias = false;
                if (harvest?.book && loreComparison(sourceNode)) {
                    binding.nameAlias = false;
                    if (ctx.seriesLog) (ctx.enchantmentSeries ||= new Map()).set(keyBase('str'), file);
                }
                const alias = shopOwner && t === shopName.label && ctx.btaCatalogAliases?.get(sourceNode);
                if (alias) ctx.dedupe.set('script\u0000' + t, alias);
                const k = ctx.alloc(keyBase('str'), t, binding);
                // Preserve shared entity/block registrations and the directory's
                // own translation for later translation-only imports.
                if (directory?.retain && k === directory.shared && ctx.prevKeys.has(directory.key)) {
                    ctx.claimed.add(directory.key);
                }
                // Keep the literal's own registration and allocation order. A
                // CustomForm title or a display-only dropdown label accepts
                // UIRawMessage directly. Never borrow a key from a fragment.
                if ((ore?.titles.has(sourceNode) || ore?.options.has(sourceNode)) && !multi && t === text) {
                    overrides.set(sourceNode, () => `{translate:${JSON.stringify(k)}}`);
                }
                if (numbered === true) btaKeys.set(sourceNode, k);
                if (typeof numbered === 'string' && (k === keyBase('str') || k.startsWith(keyBase('str') + '_')) &&
                    ctx.keyFiles.get(k)?.size === 1 &&
                    (ctx.entries.get(k)?.value === t || ctx.existingValues.get(k)?.has(t) ||
                        ctx.existingValues.get(k)?.has(NS.numberedValue(t, numbered)))) btaKeys.set(sourceNode, k);
                if (ownName && sourceNode.value === t && (k === keyBase('str') || k.startsWith(keyBase('str') + '_')) &&
                    ctx.keyFiles.get(k)?.size === 1 &&
                    (ctx.entries.get(k)?.value === t || ctx.existingValues.get(k)?.has(t))) {
                    if (gangNodes.has(sourceNode)) gangKeys.push([gangNodes.get(sourceNode), [t, k]]);
                    else factionKeys.push([factionNodes.get(sourceNode), [t, k]]);
                }
                // Record provenance when the literal itself owns this existing allocation.
                if (shopOwner && t === shopName.label && (k === keyBase('str') || k.startsWith(keyBase('str') + '_')) &&
                    ctx.keyFiles.get(k)?.size === 1) shopName.key = k;
                if (role && (k === keyBase('str') || k.startsWith(keyBase('str') + '_')) && ctx.keyFiles.get(k)?.size === 1) {
                    // A translation-only positional claim is insufficient without a verified historical key.
                    const langs = ctx.keyLangs.get(k);
                    const verifiedHistory = k === role.historicalKey && ctx.prevKeys.has(k) &&
                        langs?.size === 1 && langs.has('zh_CN');
                    if (!ctx.knownKeys.has(k) || ctx.existingValues.get(k)?.has?.(t) || verifiedHistory) {
                        btaKeys.set(sourceNode, k);
                    }
                }
                // 别处代码会取“xxx: 数值”冒号前那段单独显示（"Applies to: " + 前半段）：前半段也登记
                if (opts.colonPrefix) {
                    // 升级说明会把冒号前半段单独拿出来显示（"Applies to: " + 前半段）。
                    // 数值 + 箭头，或用 "2 to 3" 代替箭头，或 "25 resource" 这种数值加单位。普通“标签: 一句话”不登记。
                    const cp = /^((?:\u00a7.)*)([A-Za-z][^:\n]{2,58}?)\s*:\s+([^\n]+)$/.exec(t);
                    const rest = cp && cp[3].trim();
                    // "I → II" 用罗马数字，没有阿拉伯数字，同样是升级说明的前半段
                    const upgrade = !!rest && ((/\d/.test(rest) && ((/\u2192|->/.test(rest)) || (/\d[^:\n]*\bto\b[^:\n]*\d/.test(rest)) || (/^\d+(?:\.\d+)?(?:\s+[A-Za-z][A-Za-z ]{0,24})?$/.test(rest)))) || (/(?:\u2192|->)/.test(rest) && /\b[IVXLC]{1,8}\b/.test(rest)));
                    if (cp && upgrade && /\s/.test(cp[2]) && !/\d/.test(cp[2]) && !exact.some(([x]) => x === cp[2].trim())) exact.push([cp[2].trim(), ctx.alloc(keyBase('str'), cp[2].trim(), meta('str'))]);
                }
                if (multi) { exact.push([line, k]); if (t !== line) exact.push([t, k]); }
                // 单行首尾空格（如 " Starter kit added."）：lang 里存去空格的文字，运行时找到后再把空格补回
                else exact.push([t, k]);
                // 档案一页放不下整段，页尾从句子开头显示。整段对不上时，以句号分开的句子还能对上。
                if (!fromSplit && t.length > 48 && /\. [A-Z]/.test(t)) {
                    for (const part of t.split(/(?<=\.)\s+(?=[A-Z])/)) {
                        if (part && part !== t) registerExact(part, true);
                    }
                }
                // "句子\n" 被拼进多行正文：显示时换行已经被拆掉，按去掉首尾空白的每一行再登记
                if (line.includes('\n')) {
                    for (const part of line.split(/\r?\n/)) {
                        const p = part.trim();
                        if (!p || p === t || p === line || !looksLikeText(p, 'strict') || ctx.isKey(p) || exact.some(([x]) => x === p)) continue;
                        exact.push([p, ctx.alloc(keyBase('str'), p, meta('str'))]);
                    }
                }
                // "How long {x} lasts before ending."：运行时才把 {x} 换成具体词，整句对不上带花括号的原文
                if (!multi && /\{[A-Za-z_]\w*\}/.test(t)) {
                    const bits = [];
                    let last = 0;
                    for (const m of t.matchAll(/\{[A-Za-z_]\w*\}/g)) {
                        if (m.index > last) bits.push({ lit: t.slice(last, m.index) });
                        bits.push({ expr: true });
                        last = m.index + m[0].length;
                    }
                    if (last < t.length) bits.push({ lit: t.slice(last) });
                    const bare = t.replace(/\{[A-Za-z_]\w*\}/g, 'x');
                    if (bits.some(b => !('lit' in b)) && looksLikeText(bare, 'strict')) registerPattern(bits, true);
                }
            }
        };
        // ${cond ? " only" : " · gate"}、或 const kind = cond ? … : …; `${where}${kind}`：
        // 分支全是字符串时展开成几种固定写法分别登记（译者看到完整句子，运行时也能整句匹配）
        const literalChoices = (e, depth = 0) => {
            if (!e || depth > 3) return null;
            if (isStr(e)) return [e.value];
            if (e.type === 'TemplateLiteral' && !e.expressions.length) return [e.quasis[0].value.cooked || ''];
            if (e.type === 'ConditionalExpression') {
                const a = literalChoices(e.consequent, depth + 1), b = literalChoices(e.alternate, depth + 1);
                return a && b ? [...a, ...b] : null;
            }
            if (e.type === 'Identifier' && depth === 0) {
                // 同一函数里 const x = 条件 ? "…" : "…"
                let fn = e.parent;
                while (fn && !/Function/.test(fn.type) && fn.type !== 'Program') fn = fn.parent;
                if (!fn) return null;
                let init = null, count = 0;
                walk(fn.body || fn, (d) => { if (d.type === 'VariableDeclarator' && d.id.type === 'Identifier' && d.id.name === e.name) { count++; init = d.init; } });
                if (count !== 1 || !init || init.type !== 'ConditionalExpression') return null;
                const c = literalChoices(init, depth + 1);
                if (c) for (const lit of (function f(x) { return x.type === 'ConditionalExpression' ? [...f(x.consequent), ...f(x.alternate)] : [x]; })(init)) handled.add(lit);
                return c;
            }
            return null;
        };
        const expandChoices = (parts) => {
            let variants = [[]];
            let expanded = false;
            for (const p of parts) {
                const ch = ('expr' in p) ? literalChoices(p.expr) : null;
                if (ch && ch.length <= 6 && variants.length * ch.length <= 12) {
                    expanded = true;
                    variants = variants.flatMap(v => [...new Set(ch)].map(c => [...v, { lit: c }]));
                } else variants = variants.map(v => [...v, p]);
            }
            if (!expanded) return null;
            // 合并相邻字面量
            return variants.map(v => v.reduce((acc, p) => {
                const last = acc[acc.length - 1];
                if ('lit' in p && last && 'lit' in last) last.lit += p.lit; else if (!('lit' in p) || p.lit) acc.push({ ...p });
                return acc;
            }, []));
        };

        const UNIT_WORD = /^(?:seconds|second|blocks|block|hearts|heart|health|resource|energy|degrees|targets|rays)$/;
        const pushPattern = (key, lits) => {
            patterns.push([key, lits]);
            // 档案页把连续空格收成一个（"  /  "、"   |   "）。再记一份收过空格的，折页后的标题才能对上。
            if (lits.some(s => /[ \t]{2,}/.test(s))) patterns.push([key, lits.map(s => s.replace(/[ \t]{2,}/g, ' '))]);
        };
        const registerPattern = (parts, relaxed = false) => {
            parts = absorbLiteralPercent(parts);
            if (isKeyTemplate(parts)) return;
            if (NS.hasKeyRefs(parts.map(x => 'lit' in x ? x.lit : ' ').join(''))) return;   // 带 %键 引用：游戏按键翻译，不登记
            if (isCodeNoise(parts.map(x => 'lit' in x ? x.lit : '%s').join(''))) return;
            // 字典带 @引用 的包：代码里的 "@common.exp: §g" + n 这类拼接，引用部分当占位
            if (opts.refSyntax && !parts.refSplit) {
                const sp = splitDictRefs(parts);
                if (sp) {
                    sp.refSplit = true;
                    const lines = ctx.splitNewlines ? splitLines(sp) : [sp];
                    for (const line of lines) {
                        if (!line.length || !line.some(x => 'ref' in x)) { if (line.length) registerPattern(Object.assign(line, { refSplit: true }), relaxed); continue; }
                        const lits = [''];
                        for (const x of line) { if ('lit' in x) lits[lits.length - 1] += x.lit; else lits.push(''); }
                        if (lits.every(l => !l.trim())) continue;   // 只有引用和变量，没有自己的文字
                        const key = ctx.alloc(keyBase('fmt'), partsToValue(line), meta('fmt'));
                        pushPattern(key, lits);
                    }
                    return;
                }
            }
            if (!relaxed) {
                const vs = expandChoices(parts);
                if (vs) {
                    // "§a" + 名字 + " challenges"：去掉颜色码后只剩一个小写词，loose 会当成标识符。中间有空格就是给玩家看的短语。
                    const phrasey = (t) => wordy(t) && /\s/.test(NS.stripFormatting(t));
                    if (!looksLikeText(litText(parts), 'loose') && !vs.some(v => looksLikeText(litText(v), 'loose') || phrasey(litText(v)))) return;
                    for (const v of vs) {
                        if (!v.length) continue;
                        if (!v.some(p => !('lit' in p))) {
                            const t = litText(v).trim();
                            if (wordy(t) && !ctx.isKey(t) && !exact.some(([x]) => x === t)) exact.push([t, ctx.alloc(keyBase('str'), t, meta('str'))]);
                        } else registerPattern(v, true);
                    }
                    return;
                }
            }
            const split = ctx.splitNewlines && !keepCamera && !(layout?.keep.size && keepWhole(partsToValue(parts)));
            const lines = split ? splitLines(parts) : [parts];
            for (const line of lines) {
                if (!line.length) continue;
                const hasExpr = line.some(p => !('lit' in p));
                if (!hasExpr) { registerExact(litText(line), lines.length > 1); continue; }
                // 字面量片段：表达式之间的文字（相邻表达式之间为空串）
                const lits = [''];
                for (const p of line) {
                    if ('lit' in p) lits[lits.length - 1] += p.lit;
                    else lits.push('');
                }
                // "§7 [" + 秒数 + "s]"：动作栏冷却。字面量本身不像句子，整段仍是状态。
                const hudPat = /^(?:\u00a7.)+\s*\[[^\n]*\]$/.test(lits.join('').trim());
                const words = lits.join(' ').replace(/\u00a7./g, ' ').match(/\p{L}[\p{L}'’-]*/gu) || [];
                // `${DOT} ${A}Settings${R}`：两头都是变量、中间只有一个词的句式能匹配几乎任何含这个词的文字，
                // 运行时会把整段正文吞进占位符；只登记这个词本身（显示时按分隔符逐段翻译）
                if (!/\p{L}/u.test(lits[0]) && !/\p{L}/u.test(lits[lits.length - 1]) && words.length <= 1 && !/[^\s\p{L}'’-]/u.test(lits.join('').replace(/\u00a7./g, ''))) {
                    if (words.length && words[0].length >= 3 && !ctx.isKey(words[0]) && !exact.some(([x]) => x === words[0])) exact.push([words[0], ctx.alloc(keyBase('str'), words[0], meta('str'))]);
                    continue;
                }
                // prefix + "_seconds"、kind + "Push"：字面量贴在编号上，没有空格，是内部键不是句子
                const gluedId = (lit) => { const plain = lit.replace(/\u00a7./g, ''); return /\p{L}/u.test(plain) && !/\s/.test(plain); };
                if (!hudPat && lits.some(gluedId) && lits.every(lit => !/\p{L}/u.test(lit.replace(/\u00a7./g, '')) || gluedId(lit))) continue;
                const unitWords = words;
                // "3" + " health"、number(v / 20) + " seconds"：单位是小写单词，strict 不收，但数值后面就是它
                const unitPat = unitWords.length > 0 && unitWords.every(w => UNIT_WORD.test(w.toLowerCase()));
                // number + "% learned"：百分号被收进参数后，剩下的 " learned" 是小写单词，strict 不收
                const percentWord = line.some(p => p.pct) && /[A-Za-z]{3,}/.test(litText(line));
                if ((relaxed ? !wordy(litText(line)) : !looksLikeText(litText(line), 'strict')) && !hudPat && !unitPat && !percentWord) continue;
                if (unitPat) for (const w of unitWords) {
                    const u = w.toLowerCase();
                    if (!ctx.isKey(u) && !exact.some(([x]) => x === u)) exact.push([u, ctx.alloc(keyBase('str'), u, meta('str'))]);
                }
                const percentage = percentWord && line.length === 2 && line[0].pct && (line[0].expr || line[0].prefixNode);
                if (ctx.seriesLog && percentage && structured?.requirements && structured.size &&
                    percentage.start >= structured.requirements.start && percentage.end <= structured.requirements.end) {
                    const labels = ctx.bookProgress ||= new Map(), base = keyBase('fmt');
                    labels.set(base, labels.has(base) ? null : { file, text:partsToValue(line) });
                }
                const key = ctx.alloc(keyBase('fmt'), partsToValue(line), meta('fmt'));
                pushPattern(key, lits);
                // 整段正文是一条句式时，显示时往往按行拼起来（还可能先换掉颜色码）。每一行再单独登记，短按钮名才不会把说明吞掉。
                if (lits.some(s => s.includes('\n'))) {
                    const rows = [[]];
                    for (let i = 0; i < lits.length; i++) {
                        const bits = lits[i].split('\n');
                        for (let b = 0; b < bits.length; b++) {
                            if (b) rows.push([]);
                            if (bits[b]) rows[rows.length - 1].push({ lit: bits[b] });
                            if (b === bits.length - 1 && i < lits.length - 1) rows[rows.length - 1].push({ expr: true });
                        }
                    }
                    if (rows.length > 1) {
                        for (const row of rows) {
                            if (!row.length) continue;
                            if (!row.some(p => !('lit' in p))) {
                                const t = row.map(p => p.lit).join('').trim();
                                if (t) registerExact(t);
                            } else registerPattern(row, true);
                        }
                    }
                }
            }
        };
        const commandTexts = (cmd) => {
            // 用一个临时上下文“试运行”命令处理，取出其中的文本
            const tmp = new NS.ExtractContext({ knownKeys: ctx.knownKeys, splitNewlines: ctx.splitNewlines });
            translateCommand(cmd, tmp, 'tmp', file);
            return [...tmp.entries.values()].map(e => e.value);
        };

        // entit${n > 1 ? "ies" : "y"}：分支是粘在前一个单词上的词尾，不是独立文字
        // `5fs_br:has_${right ? "right" : "left"}_skull`：两边紧贴 ID 字符（_ : . /）的分支是 ID 的一部分
        const gluedSuffix = (q) => {
            const t = q.parent;
            if (t.type === 'TemplateLiteral') {
                const i = t.expressions.indexOf(q);
                if (i < 0) return false;
                const before = t.quasis[i].value.cooked || '', after = (t.quasis[i + 1] && t.quasis[i + 1].value.cooked) || '';
                return /[A-Za-z]$/.test(before) || /[_:.\/]$/.test(before) || /^[_:\/]|^\.\w/.test(after);
            }
            if (isStr(t.left) && t.right === q) return /[A-Za-z_:.\/]$/.test(t.left.value);
            return false;
        };
        const brand = injectRuntime && !colliding.has('sendMessage') && /(?:^|\/)scripts\/util\.js$/.test(file) && coloredChatPrefix(ast);
        let brandAdapter = '';
        // #294: select name slots by the original expressions, before concatenation
        // erases the distinction between a player, an item and an event.
        const prefixChat = injectRuntime && opts.prefixChat && ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === './util.js' && n.specifiers.some(s => s.type === 'ImportNamespaceSpecifier' && s.local.name === 'U'));
        const chatNames = (node, parts, key) => {
            const send = node.parent;
            // The free command sends a reply through a second wrapper. Preserve
            // the name *after* the author's normalization, even for "lock ready".
            if (send?.type === 'ConditionalExpression' && send.consequent === node && send.parent.callee?.name === 'reply' &&
                parts.length === 3 && parts[0].lit === 'Freed the base of ' && parts[1].expr?.name === 'name' && parts[2].lit === '.') {
                let scope = send;
                while (scope && scope.type !== 'ArrowFunctionExpression') scope = scope.parent;
                const reply = scope?.body.body?.flatMap(s => s.declarations || []).find(d => d.id.name === 'reply')?.init;
                if (reply?.type !== 'ArrowFunctionExpression' || reply.body.type !== 'BlockStatement') return;
                const route = reply.body.body[0];
                if (reply?.params[0]?.name !== 't' || route?.type !== 'IfStatement' || route.test.name !== 'p') return;
                const pair = [route.consequent.expression, route.alternate?.expression];
                if (pair.some((c, i) => c?.type !== 'CallExpression' || propName(c.callee) !== (i ? 'say' : 'tell') ||
                    c.callee.object.name !== 'U' || src.slice(c.arguments.at(-1)?.start, c.arguments.at(-1)?.end) !== 'U.PREFIX + "§f" + t')) return;
                for (const c of pair) {
                    const msg = c.arguments.at(-1);
                    overrides.set(msg, () => `t?.translate === ${JSON.stringify(key)} ? {rawtext:[${RT}.T(U.PREFIX),{text:"§f"},t]} : ${renderOrig(msg)}`);
                }
                overrides.set(node, () => `{translate:${JSON.stringify(key)},with:{rawtext:[{text:String(name)}]}}`);
                usesRuntime = true;
                return;
            }
            if (send.type !== 'CallExpression' || !['say', 'tell'].includes(propName(send.callee)) ||
                send.callee.object.name !== 'U' || send.arguments.at(-1) !== node ||
                propName(parts[0].prefixNode) !== 'PREFIX' || parts[0].prefixNode.object.name !== 'U') return;
            const player = e => propName(e) === 'name' && e.object.name === 'p';
            const owner = e => propName(e) === 'n' && e.object.name === 'victim';
            const slots = parts.filter(p => !('lit' in p));
            if (!slots.some(({ expr: e }) => player(e) || player(e?.consequent))) return;
            const arg = p => {
                const e = p.expr;
                if (player(e)) return `{text:String(${renderPart(p)})}`;
                if (e?.type === 'ConditionalExpression' && (player(e.consequent) || owner(e.consequent)) && isStr(e.alternate)) {
                    return `(${render(e.test)} ? {text:String(${render(e.consequent)})} : ${RT}.T(${render(e.alternate)}))`;
                }
                return `${RT}.T(${renderPart(p)})`;
            };
            overrides.set(node, () => `{rawtext:[{translate:${JSON.stringify(key)},with:{rawtext:[${slots.map(arg).join(',')}]}}]}`);
            usesRuntime = true;
        };
        const isPlusOperand = (n) => n.parent && n.parent.type === 'BinaryExpression' && n.parent.operator === '+';
        let onLabel;
        walk(ast, (n) => {
            if (handled.has(n)) return;
            if ((isStr(n) || n.type === 'TemplateLiteral' || (n.type === 'BinaryExpression' && n.operator === '+')) && inDebug(n)) {
                if (isStr(n) && looksLikeText(n.value, 'strict')) debugSkipped++;
                return;
            }
            if (isStr(n)) {
                if (itemNames.has(n)) {
                    const { text, prefix, id } = itemNames.get(n);
                    const key = ctx.alloc(keyBase('str'), text, { ...meta('str'), scope:null, itemPrefix:prefix });
                    ctx.tagStrip.set(key, prefix);
                    const old = injectRuntime ? opts.bakeOf?.(key) : undefined;
                    const label = old?.startsWith(prefix) ? old.slice(prefix.length) : old;
                    if (label !== text && NS.validNameEdit(text, label, id)) {
                        const original = JSON.stringify(n.value);
                        overrides.set(n, () => `(function __lfmcItemTag(s) { return s === ${original} ? ${JSON.stringify(prefix + label)} : s; })(${original})`);
                        bakeSites++;
                    } else if (label && label !== text) ctx.warn(file + ' ' + key + ' 物品名格式不兼容，保留原文');
                    return;
                }
                if (isPlusOperand(n)) return;   // 属于某个拼接句式，由拼接根节点统一登记
                if (isTechPosition(n)) return;
                const v = n.value;
                if (looksLikeCommand(v)) { commandTexts(v).forEach(registerExact); return; }
                // 已改写的显示文本里 ${cond ? "mastered" : "complete"} 这种分支：单个小写词也是给玩家看的
                const q = n.parent;
                // #231: the two-letter half of this visible toggle would fail
                // the normal word filter. Keep the existing Off registration.
                if (q?.type === 'ConditionalExpression' && q.consequent === n && v === '§aOn' &&
                    isStr(q.alternate) && q.alternate.value === '§cOff' && propName(q.test) === 'enabled' &&
                    q.parent.type === 'TemplateLiteral' && overrides.has(q.parent) &&
                    propName(q.parent.parent.callee) === 'sendMessage') onLabel = v;
                if (q && q.type === 'ConditionalExpression' && q.test !== n && q.parent && handled.has(q.parent)
                    && (q.parent.type === 'TemplateLiteral' || (q.parent.type === 'BinaryExpression' && q.parent.operator === '+'))
                    && /^[A-Za-z][A-Za-z' -]{1,40}$/.test(v) && !ctx.isKey(v) && !exact.some(([x]) => x === v)
                    && !gluedSuffix(q)) {
                    exact.push([v, ctx.alloc(keyBase('word'), v, meta('word'))]);
                    return;
                }
                registerExact(v, false, n);
                return;
            }
            const isConcatRoot = (n.type === 'TemplateLiteral' && !isPlusOperand(n) && !(n.parent && n.parent.type === 'TaggedTemplateExpression')) ||
                (n.type === 'BinaryExpression' && n.operator === '+' && !(isPlusOperand(n) && n.parent.left === n));
            if (isConcatRoot) {
                if (isTechPosition(n)) return;
                const parts = flattenConcat(n);
                if (!parts || !parts.some(p => 'lit' in p)) return;
                // 动态部分用 0 代入后整体判断（如 `setblock ${x} 69 -20 stone`）
                if (looksLikeCommand(parts.map(p => ('lit' in p) ? p.lit : '0').join(''))) return;
                if (brand && n === brand.prefix) {
                    const base = keyBase('fmt');
                    const prev = ctx.existingValues.get(base);
                    const values = prev instanceof Set ? [...prev] : [prev];
                    // Keep the original four arguments if a historical template needs them.
                    let prefixKey;
                    if (values.some(v => /%[1-4]\$s/.test(v))) {
                        const i = patterns.length;
                        registerPattern(parts);
                        prefixKey = patterns[i]?.[0];
                    } else {
                        prefixKey = ctx.alloc(base, brand.value, meta('fmt'));
                        exact.push([brand.value, prefixKey]);
                    }
                    if (!prefixKey) return;
                    for (const arg of brand.args) overrides.set(arg, () => `${RT}_chat(${arg.name})`);
                    usesRuntime = true;
                    // Whole messages can already have the prefix as their first parameter.
                    // Only split a plain string when the full pattern did not match.
                    brandAdapter = `const ${RT}_chat = (value) => {
    const first = value?.rawtext?.[0];
    const prefix = first?.with?.rawtext?.[0] ?? first;
    if (prefix?.rawtext?.[0]?.translate === ${JSON.stringify(prefixKey)}) return value;
    const result = ${RT}.M(value);
    if (typeof result !== "string" || !result.startsWith(PREFIX) || result === PREFIX) return result;
    return { rawtext: [${RT}.T(PREFIX), ${RT}.T(result.slice(PREFIX.length))] };
};\n`;
                    return;
                }
                const before = patterns.length;
                registerPattern(parts);
                if (injectRuntime && camera?.nodes.includes(n) && !overrides.has(n)) {
                    const body = cameraBody(n,patterns.slice(before),exact,ctx,render,camera.status,RT);
                    if (body) overrides.set(n,body);
                }
                if (prefixChat && patterns.length === before + 1 && !parts.some(p => p.lit?.includes('\n'))) {
                    const [key, literals] = patterns[before];
                    if (literals.length === parts.filter(p => !('lit' in p)).length + 1) chatNames(n, parts, key);
                }
            }
        });

        if (source.includes('textures/enchanting_plus/ui/enchanting/') && source.includes('stack#')) {
            for (const node of enchantingLabels(ast)) {
                const text = node.value.trim();
                let key = exact.find(([v]) => v === text)?.[1];
                // Slash-separated headings resemble paths and have no old
                // registration. Keep them outside the existing str series.
                const bare = NS.stripFormatting(text);
                let base = keyBase('str');
                if (!key && /^[A-Za-z]+\/[A-Za-z]+$/.test(bare) && propName(node.parent.callee) === 'title') {
                    base = keyBase('chest_title.' + NS.sanitizeKeyPart(bare));
                    key = ctx.alloc(base, text, {...meta('chest_title'),nameAlias:false});
                }
                if (!key || overrides.has(node)) continue;
                if (ctx.seriesLog) {
                    const panels = ctx.chestLabels ||= new Map();
                    if (!panels.has(base)) panels.set(base,{file,values:new Set()});
                    panels.get(base).values.add(text);
                }
                const rawtext = [{translate:key}];
                const pad = node.value.length - node.value.trimStart().length;
                if (pad) rawtext.unshift({text:node.value.slice(0,pad)});
                const tail = node.value.slice(pad + text.length);
                if (tail) rawtext.push({text:tail});
                overrides.set(node, () => JSON.stringify({rawtext}));
            }
        }
        for (const line of deferredLore) transformSinkExpr(line, 'lore');

        const forceText = (v, hint = 'word') => {
            if (ctx.isKey(v) || exact.some(([x]) => x === v)) return;
            exact.push([v, ctx.alloc(keyBase(hint), v, meta(hint))]);
        };
        if (onLabel) forceText(onLabel);
        // 升级配置数组里的冒号主题（statContext 按 label.slice(0, label.indexOf(":")) + replace(/^Unlock /, "") 单独显示）：
        // 仅认可靠 AST 结构（返回含 stat + label + value/event/target 对象的工厂函数调用，或直接对象字面量），不按通用函数名全局提取；
        // 按数组内同一 stat 的首次出现提取（对应 upgrades.find(u => u.stat === key)），保留现有 colonPrefix 规则。
        // 流水线模式下通过 opts.deferTopics 延后到所有脚本提取完再分配键，避免跨文件 ctx.dedupe 抢占后续文件的已有键。
        const deferredTopics = [];
        if (opts.colonPrefix) {
            const factoryCount = new Map();
            const factorySpec = new Map();
            const fnInfo = (n) => {
                if (n.type === 'FunctionDeclaration' && n.id) return [n.id.name, n];
                if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && /Function/.test(n.init.type)) return [n.id.name, n.init];
                return null;
            };
            walk(ast, (n) => {
                const info = fnInfo(n);
                if (!info) return;
                const [name, fn] = info;
                factoryCount.set(name, (factoryCount.get(name) || 0) + 1);
                let body = fn.body;
                if (body && body.type === 'BlockStatement') {
                    body = (body.body.length === 1 && body.body[0].type === 'ReturnStatement') ? body.body[0].argument : null;
                }
                if (!body || body.type !== 'ObjectExpression') return;
                const props = new Map();
                for (const p of body.properties) { const k = propKey(p); if (k) props.set(k, p.value); }
                if (!props.has('stat') || !props.has('label')) return;
                if (!props.has('value') && !props.has('event') && !props.has('target')) return;
                const lv = props.get('label'), sv = props.get('stat');
                if (!lv || lv.type !== 'Identifier') return;
                const lIdx = fn.params.findIndex(pa => pa.type === 'Identifier' && pa.name === lv.name);
                const sIdx = sv && sv.type === 'Identifier' ? fn.params.findIndex(pa => pa.type === 'Identifier' && pa.name === sv.name) : -1;
                if (lIdx >= 0) factorySpec.set(name, { lIdx, sIdx });
            });
            for (const [name, cnt] of factoryCount) if (cnt > 1) factorySpec.delete(name);
            // #176: resolve only a direct literal call to a top-level profile factory.
            // Never evaluate the template or rewrite the author's upgrade data.
            const profileArgs = new Map();
            const dynamicLabel = (el, tpl, stat) => {
                if (!stat || tpl?.type !== 'TemplateLiteral' || tpl.quasis[0].value.cooked !== '' ||
                    tpl.expressions[0]?.type !== 'Identifier' || !/^[a-z]+$/.test(stat) ||
                    !tpl.quasis[1].value.cooked?.startsWith(` ${stat}:`)) return null;
                const prop = el.parent?.parent;
                const ret = prop?.parent?.parent;
                const fn = ret?.parent?.parent;
                if (el.parent?.type !== 'ArrayExpression' || prop?.type !== 'Property' || propKey(prop) !== 'upgrades' ||
                    ret?.type !== 'ReturnStatement' || fn?.type !== 'FunctionDeclaration' || fn.parent.type !== 'Program' ||
                    fn.params.length !== 1 || fn.params[0].type !== 'Identifier' || fn.params[0].name !== tpl.expressions[0].name ||
                    factoryCount.get(fn.id.name) !== 1) return null;
                if (!profileArgs.has(fn)) {
                    const names = new Set();
                    walk(ast, call => {
                        if (call.type === 'CallExpression' && call.callee.type === 'Identifier' && call.callee.name === fn.id.name &&
                            call.arguments.length === 1 && isStr(call.arguments[0]) && !inDebug(call) &&
                            /^[A-Z][a-z]+(?: [A-Z][a-z]+)*$/.test(call.arguments[0].value)) names.add(call.arguments[0].value);
                    });
                    profileArgs.set(fn, names.size === 1 ? [...names][0] : null);
                }
                const name = profileArgs.get(fn);
                return name ? `${name} ${stat}:` : null;
            };
            const readUpgradeEntry = (el) => {
                if (!el) return null;
                if (el.type === 'ObjectExpression') {
                    let stat = null, label = null, hasMeta = false;
                    for (const p of el.properties) {
                        if (p.type === 'SpreadElement') {
                            const inner = readUpgradeEntry(p.argument);
                            if (inner) { if (!stat) stat = inner.stat; if (!label) label = inner.label; hasMeta = true; }
                        } else {
                            const k = propKey(p);
                            if (k === 'stat' && isStr(p.value)) stat = p.value.value;
                            if (k === 'label' && isStr(p.value)) label = p.value.value;
                            if (k === 'value' || k === 'event' || k === 'target') hasMeta = true;
                        }
                    }
                    return (stat && label && hasMeta) ? { stat, label } : null;
                }
                if (el.type === 'CallExpression' && el.callee.type === 'Identifier' && factorySpec.has(el.callee.name)) {
                    const { lIdx, sIdx } = factorySpec.get(el.callee.name);
                    const lArg = el.arguments[lIdx], sArg = sIdx >= 0 ? el.arguments[sIdx] : null;
                    const stat = isStr(sArg) ? sArg.value : null;
                    if (isStr(lArg)) return lArg.value ? { stat, label: lArg.value } : null;
                    const label = dynamicLabel(el, lArg, stat);
                    return label ? { stat, label, dynamic: true } : null;
                }
                return null;
            };
            // #175: only the reviewed display stat, not arbitrary internal base keys or idStat.
            // The sibling guide uses names[key] ?? words(key) before appending the value.
            const fallbackStats = new Set();
            if (opts.masteryGuide && injectRuntime) {
                const decls = opts.masteryGuide.body.flatMap(n => n.declarations || []);
                const names = decls.find(d => d.id.name === 'names')?.init;
                const words = decls.find(d => d.id.name === 'words')?.init;
                const guide = opts.masteryGuide.body.map(n => n.declaration || n).find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'settingLine');
                const label = guide?.body.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'label')?.init;
                if (names?.type === 'ObjectExpression' && names.properties.every(p => propKey(p) && propKey(p) !== 'directions') &&
                    words?.type === 'ArrowFunctionExpression' && words.body.callee?.property?.name === 'replace' &&
                    words.body.arguments[0]?.regex?.pattern === '^.' && words.body.arguments[1]?.body?.callee?.property?.name === 'toUpperCase' &&
                    guide?.params[0]?.type === 'Identifier' && label?.operator === '??' && label.left.computed &&
                    label.left.object?.name === 'names' && label.left.property?.name === guide.params[0]?.name &&
                    label.right.callee?.name === 'words' && label.right.arguments[0]?.name === guide.params[0]?.name) {
                    fallbackStats.add('directions');
                }
            }
            walk(ast, (n) => {
                if (n.type !== 'ArrayExpression' || inDebug(n)) return;
                const seenStats = new Set();
                for (const el of n.elements) {
                    const entry = readUpgradeEntry(el);
                    if (!entry) continue;
                    if (entry.stat) {
                        if (seenStats.has(entry.stat)) continue;
                        seenStats.add(entry.stat);
                        if (fallbackStats.has(entry.stat) && n.parent?.type === 'Property' && propKey(n.parent) === 'upgrades') {
                            const base = n.parent.parent.properties?.find(p => propKey(p) === 'base')?.value;
                            if (base?.properties?.some(p => propKey(p) === entry.stat && typeof p.value?.value === 'number')) {
                                const text = entry.stat[0].toUpperCase() + entry.stat.slice(1);
                                deferredTopics.push([text, keyBase('statLabel')]);
                                fallbackStats.delete(entry.stat);
                            }
                        }
                    }
                    const lbl = entry.label;
                    const ci = lbl.indexOf(':');
                    if (ci < 0) continue;
                    const rawTopic = lbl.slice(0, ci).replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, '');
                    if (!rawTopic || /[\d\u2192\n]/.test(rawTopic)) continue;
                    const topic = rawTopic.replace(/^Unlock /, '').trim();
                    if (!topic || topic.length < 2 || topic.length > 64 || !looksLikeText(topic, 'loose') || isCodeNoise(topic)) continue;
                    if (opts.deferTopics) {
                        if (!injectRuntime) continue;
                        if (!ctx.isKey(topic) && !exact.some(([x]) => x === topic) && !deferredTopics.includes(topic)) {
                            deferredTopics.push(entry.dynamic ? [topic, keyBase('topic')] : topic);
                        }
                    } else {
                        forceText(topic);
                    }
                }
            });
        }
        // { "Adaptation": 1 }：能力名是对象的键，页面标题和 "Adaptation (continued)" 用的是这个名字
        walk(ast, (n) => {
            if (n.type !== 'Property' || n.computed || !isStr(n.key) || !n.value || n.value.type !== 'Literal') return;
            if (typeof n.value.value !== 'number' || n.value.value < 1 || n.value.value > 5) return;
            if (!looksLikeText(n.key.value, 'strict')) return;
            forceText(n.key.value);
        });
        // 数据表里的名称列：{ mel: ["melee damage", "flat", 3, "added to every melee hit"], … }
        // 同一列全是互不相同的短词组、且表里另有一列是说明文字时，这列名称也是显示用的
        walk(ast, (n) => {
            if (n.type !== 'ObjectExpression' || n.properties.length < 3 || inDebug(n)) return;
            const rows = n.properties.map(p => p.value);
            if (!rows.every(r => r && r.type === 'ArrayExpression')) return;
            const len = rows[0].elements.length;
            if (len < 2 || !rows.every(r => r.elements.length === len)) return;
            const col = (i) => rows.map(r => r.elements[i]);
            const textCol = [...Array(len).keys()].some(i => { const c = col(i); return c.filter(e => isStr(e) && looksLikeText(e.value, 'loose')).length >= c.length * 0.5; });
            if (!textCol) return;
            for (let i = 0; i < len; i++) {
                const c = col(i);
                if (!c.every(e => isStr(e) && !handled.has(e) && /^[A-Za-z][A-Za-z '\-]{1,40}$/.test(e.value))) continue;
                if (new Set(c.map(e => e.value)).size < c.length * 0.8) continue;   // 单位、类型这类重复值的列不是名称
                for (const e of c) { forceText(e.value); handled.add(e); }
            }
        });
        // ` §8(${slots.join("/")})`，slots = types.filter(t => ["head", "chest", "legs"].includes(t))：
        // 拼进显示文字的固定小词登记翻译，运行时按分隔符逐段换成译文
        walk(ast, (n) => {
            if (n.type !== 'TemplateLiteral' || inDebug(n)) return;
            for (const e of n.expressions) {
                if (e.type !== 'CallExpression' || propName(e.callee) !== 'join' || e.callee.type !== 'MemberExpression' || !isStr(e.arguments[0]) || !/^[\s\/,·|&+-]+$/.test(e.arguments[0].value)) continue;
                let o = e.callee.object, arr = null;
                if (o.type === 'Identifier') {
                    let d = null;
                    walk(ast, (x) => { if (!d && x.type === 'VariableDeclarator' && x.id.type === 'Identifier' && x.id.name === o.name && x.init) d = x.init; });
                    o = d;
                }
                if (o && o.type === 'ArrayExpression') arr = o;
                else if (o && o.type === 'CallExpression' && propName(o.callee) === 'filter') {
                    const f = o.arguments[0];
                    const body = f && /Function/.test(f.type) ? (f.body.type === 'BlockStatement' ? null : f.body) : null;
                    if (body && body.type === 'CallExpression' && propName(body.callee) === 'includes' && body.callee.object.type === 'ArrayExpression') arr = body.callee.object;
                }
                if (!arr || !arr.elements.length || !arr.elements.every(x => isStr(x) && /^[A-Za-z][A-Za-z ]{1,24}$/.test(x.value))) continue;
                for (const x of arr.elements) {
                    if (ctx.isKey(x.value)) continue;
                    if (!protocol.skip.has(x)) { forceText(x.value); continue; }
                    // Keep the original ordinal for shared labels and later words.
                    // Only a separate display argument gets a runtime mapping.
                    const targets = protocol.labels.get(x.value);
                    if (!targets.length) {
                        ctx.alloc(keyBase('word'), x.value, { ...meta('word'), protocolTag:true });
                        continue;
                    }
                    forceText(x.value);
                    const key = exact.find(([v]) => v === x.value)[1];
                    for (const arg of targets) if (isStr(arg)) {
                        overrides.set(arg, () => JSON.stringify({rawtext:[{translate:key}]}));
                    }
                }
            }
        });
        // Waypoint icons and access modes share one word series. Only
        // these two dropdowns use the names as independent option labels.
        let waypoint;
        function waypointMenu(fn, entries, variable, icons) {
            const cls = fn?.parent?.parent, owner = entries.object?.name;
            if (!owner || !variable || cls?.type !== 'ClassBody' ||
                fn.parent.key.name !== 'showChangeIconPanel' ||
                !icons.properties.every(p => propKey(p) && isStr(p.value) &&
                    (!p.value.value || p.value.value.startsWith('textures/')))) return;
            const modes = cls.body.find(m => m.key?.name === 'showChangeAccessModePanel');
            if (!modes) return;
            const source = [...ctx.knownKeys].find(k => k.endsWith(':waypointSystem.ui.changeIcon.dropdown'));
            if (!source || !ctx.knownKeys.has(source.replace('changeIcon.', 'changeAccessMode.'))) return;
            let found = false, access;
            function options(method, label, check) {
                walk(method, n => {
                    if (n.type !== 'CallExpression' || propName(n.callee) !== 'dropdown' ||
                        n.arguments[0]?.arguments?.[1]?.value !== 'waypoint.ui.' + label + '.dropdown') return;
                    const list = n.arguments[1];
                    if (list?.type === 'CallExpression' && propName(list.callee) === 'map')
                        check(list.callee.object, list.arguments[0], list);
                });
            }
            options(fn, 'changeIcon', (ref, cb) => {
                const first = cb?.params?.[0]?.elements?.[0];
                if (ref.name === variable && first?.name && cb.body?.name === first.name) found = true;
            });
            options(modes, 'changeAccessMode', (ref, cb, list) => {
                if (ref.object?.name === owner && propName(ref) === 'PRIVACY_MODES' &&
                    propName(cb?.body?.callee) === 'identifierPrettier' &&
                    cb.params[0]?.name && cb.body.arguments[0]?.name === cb.params[0].name) access = list;
            });
            if (found && access) return { file, access, labels:new Set(), icons:new Map() };
        }
        // 对象的键名当选项显示：dropdown(…, Object.entries(C.ICON_TEXTURES).map(([s]) => s))，{ "Oak Sapling": "textures/…" }
        // 键名是英文名字：登记翻译（原版名字直接用游戏自带的键）
        {
            const objOf = (name) => {
                let found = null;
                walk(ast, (x) => {
                    if (found) return;
                    if (x.type === 'AssignmentExpression' && x.right.type === 'ObjectExpression' && ((x.left.type === 'MemberExpression' && propName(x.left) === name) || (x.left.type === 'Identifier' && x.left.name === name))) found = x.right;
                    else if (x.type === 'VariableDeclarator' && x.id.type === 'Identifier' && x.id.name === name && x.init && x.init.type === 'ObjectExpression') found = x.init;
                    else if (x.type === 'Property' && !x.computed && (x.key.name || x.key.value) === name && x.value.type === 'ObjectExpression') found = x.value;
                });
                return found;
            };
            let vRev = null;
            const vanillaKeyOf = (t) => {
                if (!vRev) {
                    vRev = new Map();
                    const V = NS.VANILLA;
                    if (V && V.en) for (const tb of [V.en, ...Object.values(V.intl || {})]) for (const [k, v] of Object.entries(tb)) if (/^(item|tile)\./.test(k) && !vRev.has(v)) vRev.set(v, k);
                }
                return vRev.get(t);
            };
            walk(ast, (n) => {
                if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.object.type !== 'Identifier' || n.callee.object.name !== 'Object' || !/^(keys|entries)$/.test(propName(n.callee) || '') || !n.arguments[0]) return;
                const a = n.arguments[0];
                const name = a.type === 'MemberExpression' ? propName(a) : a.type === 'Identifier' ? a.name : null;
                if (!name) return;
                // 结果要流进表单控件：直接作参数，或存进变量后在 .dropdown( / .button( 里用到
                let fn = n.parent; while (fn && !/Function/.test(fn.type)) fn = fn.parent;
                const body = fn ? src.slice(fn.start, fn.end) : '';
                const v = n.parent && n.parent.type === 'VariableDeclarator' && n.parent.id.type === 'Identifier' ? n.parent.id.name : null;
                const used = v ? new RegExp(`\\.(dropdown|button|toggle|textField)\\([^;]*\\b${v.replace(/\$/g, '\\$')}\\b`).test(body) : /\.(dropdown|button)\(/.test(src.slice(n.parent.start, n.parent.end));
                if (!used) return;
                const obj = objOf(name);
                if (!obj) return;
                const panel = name === 'ICON_TEXTURES' && propName(n.callee) === 'entries' &&
                    waypointMenu(fn, a, v, obj);
                if (panel) waypoint = panel;
                for (const pr of obj.properties) {
                    if (pr.type !== 'Property' || pr.computed) continue;
                    const t = pr.key.type === 'Identifier' ? pr.key.name : isStr(pr.key) ? pr.key.value : null;
                    if (!t || !/^[A-Z]/.test(t) || !looksLikeText(t, 'loose') || ctx.isKey(t) || exact.some(([x]) => x === t)) continue;
                    const vk = vanillaKeyOf(t);
                    const binding = meta('word');
                    if (panel && !vk) {
                        panel.labels.add(t);
                        binding.nameAlias = false;
                    }
                    const id = vk || ctx.alloc(keyBase('word'), t, binding);
                    if (panel && !vk) panel.icons.set(t, id);
                    exact.push([t, id]);
                    if (injectRuntime && vk) usesRuntime = true;
                }
            });
        }
        // const help = { pull: "How strongly…", push: "The horizontal…" }
        // 数值行的标签是 words(键)（"Pull"），说明在另一行。键名本身不是画面上的词。
        const labelOfKey = (k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
        walk(ast, (n) => {
            if (n.type !== 'VariableDeclarator' || !n.init || n.init.type !== 'ObjectExpression') return;
            const props = n.init.properties.filter(p => p.type === 'Property' && !p.computed && isStr(p.value));
            if (props.length < 4) return;
            const sentences = props.filter(p => looksLikeText(p.value.value, 'strict'));
            if (sentences.length < props.length * 0.6) return;
            for (const p of props) {
                const k = p.key.type === 'Identifier' ? p.key.name : (isStr(p.key) ? p.key.value : null);
                if (!k || !/^[a-z][A-Za-z0-9]*$/.test(k)) continue;
                const label = labelOfKey(k);
                if (looksLikeText(label, 'strict')) forceText(label);
            }
        });
        // const units = { damage: "health", range: "blocks" }; text += " " + units[key]
        // 数值后面的单位是小写单词，strict 不收，画面上会留着 "3 health"、"12 blocks"
        walk(ast, (n) => {
            if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !n.init || n.init.type !== 'ObjectExpression') return;
            const name = n.id.name;
            if (!new RegExp(`" "\\s*\\+\\s*${name.replace(/\$/g, '\\$')}\\s*\\[`).test(src)) return;
            const vals = [];
            for (const p of n.init.properties) {
                if (p.type !== 'Property' || !isStr(p.value) || !/^[a-z][a-z ]{2,16}$/.test(p.value.value)) return;
                vals.push(p.value.value);
            }
            if (vals.length < 2) return;
            for (const v of vals) forceText(v);
        });
        // template.replaceAll("{x}", families[prefix])：花括号换成对象里的词。词本身也要能翻译
        if (/\.replace(?:All)?\(\s*["']\{[A-Za-z_]\w*\}["']/.test(src)) walk(ast, (n) => {
            if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !n.init || n.init.type !== 'ObjectExpression') return;
            const name = n.id.name;
            if (!new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\s*\\[`).test(src)) return;
            const vals = [];
            for (const p of n.init.properties) {
                if (p.type !== 'Property' || !isStr(p.value)) return;
                if (!/^[A-Za-z][A-Za-z' -]{1,40}$/.test(p.value.value)) return;
                vals.push(p.value.value);
            }
            if (vals.length < 3) return;
            for (const v of vals) forceText(v);
        });
        // ["haste","speed"].map(effect => words(effect) + ": " + ...)：画面上是首字母大写的 Haste、Speed
        walk(ast, (n) => {
            if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || propName(n.callee) !== 'map') return;
            const arr = n.callee.object;
            if (!arr || arr.type !== 'ArrayExpression' || !arr.elements.length) return;
            if (!arr.elements.every(e => isStr(e) && /^[a-z][a-z]{2,20}$/.test(e.value))) return;
            const fn = n.arguments[0];
            if (!fn || !/Function/.test(fn.type)) return;
            if (!/\+\s*["']: /.test(src.slice(fn.start, fn.end))) return;
            for (const e of arr.elements) forceText(e.value.charAt(0).toUpperCase() + e.value.slice(1));
        });
        // { label: "Curve", choices: ["straight", "bezier"] }：选项值显示时常被首字母大写（cap(choice)），把大写形式登记翻译
        walk(ast, (n) => {
            if (n.type !== 'Property' || n.computed || !n.key || !/^(choices|options|values)$/.test(n.key.name || n.key.value || '') || n.value.type !== 'ArrayExpression') return;
            const el = n.value.elements;
            if (!el.length || !el.every(e => isStr(e) && /^[a-z]{3,20}$/.test(e.value))) return;
            if (!n.parent || n.parent.type !== 'ObjectExpression' || !n.parent.properties.some(q => q.type === 'Property' && /^(label|name|title)$/.test(q.key && (q.key.name || q.key.value) || ''))) return;
            for (const e of el) { const t = e.value.charAt(0).toUpperCase() + e.value.slice(1); if (!ctx.isKey(t)) forceText(t); }
        });
        // 固定 ID 列表经“ID 拼英文名”函数变成选项：PRIVACY_MODES.map(r => prettier(r)) → Public / Private / Whitelist
        // 运行时才拼出文字、也查不到物品键：按同样规则先拼好登记翻译
        if (humanizerNames.size) {
            const pretty = (id) => String(id).replace(/^[^:]*:/, '').split(/(?<=\w)[\s_.]+(?=\w)/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
            const arrays = new Map();   // 名字 → 字符串数组字面量
            walk(ast, (n) => {
                let name = null, arr = null;
                if (n.type === 'AssignmentExpression' && n.right.type === 'ArrayExpression') { name = n.left.type === 'MemberExpression' ? propName(n.left) : n.left.type === 'Identifier' ? n.left.name : null; arr = n.right; }
                else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && n.init.type === 'ArrayExpression') { name = n.id.name; arr = n.init; }
                else if (n.type === 'Property' && n.value && n.value.type === 'ArrayExpression' && n.key) { name = n.key.name || n.key.value; arr = n.value; }
                if (name && arr.elements.length && arr.elements.every(e => isStr(e) && /^[a-z][\w.:-]*$/.test(e.value))) arrays.set(name, arr.elements.map(e => e.value));
            });
            const isHum = (c) => c && c.type === 'CallExpression' && humanizerNames.has(c.callee.type === 'Identifier' ? c.callee.name : propName(c.callee) || '');
            const addIds = (ids) => { for (const id of ids || []) { const t = pretty(id); if (/[A-Za-z]{2,}/.test(t) && !ctx.isKey(t)) forceText(t); } };
            walk(ast, (n) => {
                if (inDebug(n)) return;
                if (isHum(n) && isStr(n.arguments[0])) { addIds([n.arguments[0].value]); return; }
                if (n.type !== 'CallExpression' || propName(n.callee) !== 'map' || n.callee.type !== 'MemberExpression') return;
                const f = n.arguments[0];
                const viaHum = f && ((/Function/.test(f.type) && (isHum(f.body) || (f.body.type === 'BlockStatement' && f.body.body.length === 1 && f.body.body[0].type === 'ReturnStatement' && isHum(f.body.body[0].argument))))
                    || ((f.type === 'Identifier' || f.type === 'MemberExpression') && humanizerNames.has(f.type === 'Identifier' ? f.name : propName(f))));
                if (!viaHum) return;
                const o = n.callee.object;
                if (o.type === 'ArrayExpression') addIds(o.elements.filter(isStr).map(e => e.value));
                else {
                    const ids = arrays.get(o.type === 'Identifier' ? o.name : propName(o));
                    if (n !== waypoint?.access || !ids?.length) return addIds(ids);
                    const base = keyBase('word');
                    for (const id of ids) {
                        const t = pretty(id);
                        if (!/[A-Za-z]{2,}/.test(t) || ctx.isKey(t) || exact.some(([x]) => x === t)) continue;
                        const k = ctx.alloc(base, t, { ...meta('word'), nameAlias:false });
                        exact.push([t,k]);
                        waypoint.labels.add(t);
                        if (ctx.prevKeys.has(k)) continue;
                        // An older export may have overwritten an icon's
                        // English row with this mode while retaining the
                        // original icon text in Chinese. Repair only English.
                        for (const [icon, key] of waypoint.icons) {
                            const langs = ctx.keyLangs.get(key), values = ctx.existingValues.get(key);
                            if (!ctx.prevKeys.has(key) || langs?.size !== 2 || !langs.has('zh_CN') ||
                                !langs.has('en_US') || !values?.has?.(icon) || !values.has(t)) continue;
                            ctx.entries.set(key, { value:icon, file, kind:'script' });
                            ctx.sourceOverride.set(key, { value:icon, olds:[t], oldLabels:new Map([['en_US',t]]) });
                        }
                    }
                    if (ctx.seriesLog) (ctx.waypointLabels ||= new Map()).set(base, waypoint);
                }
            });
        }
        // names.join("§7 or §f")：带文字的分隔符登记翻译，运行时据此拆分列表
        const joinSeps = [];
        walk(ast, (n) => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'join' || n.arguments.length !== 1 || !isStr(n.arguments[0])) return;
            const v = n.arguments[0].value, core = NS.stripFormatting(v).trim();
            if (!/^[A-Za-z][A-Za-z ]{0,15}$/.test(core) || core.length < 2) return;
            forceText(core);
            handled.add(n.arguments[0]);
            if (!joinSeps.includes(v)) joinSeps.push(v);
        });
        // 大写常量里的显示用标签：const FLAT = "§8[flat]";
        walk(ast, (n) => {
            if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !/^[A-Z][A-Z0-9_]+$/.test(n.id.name) || !isStr(n.init) || inDebug(n)) return;
            const v = n.init.value, plain = NS.stripFormatting(v).trim();
            if (!/[A-Za-z]{2,}/.test(plain) || plain.length > 40 || /^[\w.:\/-]+$/.test(plain) || looksLikeCommand(v) || ctx.isKey(v)) return;
            if (!/\u00a7|[\[\](){}<>]/.test(v)) return;
            forceText(plain);
            handled.add(n.init);
        });

        // 跨文件预扫描得到的参数文字（如默认值 'item'、调用处传入的 'block'）
        for (const t of opts.paramTexts || []) {
            if (ctx.isKey(t) || exact.some(([x]) => x === t)) continue;
            exact.push([t, ctx.alloc(keyBase('word'), t, meta('word'))]);
        }
        // 只接受 Object.entries(说明表) 循环中对解构出来的模板值做的占位符替换。
        // 在既有提取之后登记，流水线中延后到全部脚本处理完成，避免移动既有键。
        const bindings = new Map();
        const templateTables = new Map();
        const semiSplitTables = new Set();
        const splitBindings = new Map();
        const scopeOf = (node, blockScoped) => {
            for (let scope = node.parent; scope; scope = scope.parent) {
                if (scope.type === 'Program' || scope.type === 'StaticBlock' || /Function/.test(scope.type)) return scope;
                if (blockScoped && /^(?:BlockStatement|ForStatement|ForInStatement|ForOfStatement|SwitchStatement)$/.test(scope.type)) return scope;
            }
            return ast;
        };
        const bind = (n, declaration, scope, countGlobal = true) => {
            if (!n) return;
            const child = x => bind(x, declaration, scope, countGlobal);
            if (n.type === 'Identifier') {
                if (countGlobal) bindings.set(n.name, bindings.has(n.name) ? null : declaration);
                if (scope) {
                    let names = splitBindings.get(scope);
                    if (!names) splitBindings.set(scope, names = new Map());
                    names.set(n.name, names.has(n.name) ? null : declaration);
                }
            } else if (n.type === 'AssignmentPattern') child(n.left);
            else if (n.type === 'RestElement') child(n.argument);
            else if (n.type === 'ArrayPattern') n.elements.forEach(child);
            else if (n.type === 'ObjectPattern') n.properties.forEach(x => child(x.value || x));
        };
        const hasReplace = /\breplace(?:All)?\b/.test(src);
        const hasSemiSplit = src.includes('split');
        if (hasReplace || hasSemiSplit) {
            walk(ast, n => {
                if (n.type === 'VariableDeclarator') bind(n.id, n, hasSemiSplit ? scopeOf(n, n.parent.kind !== 'var') : null);
                else if (/Function/.test(n.type) && n.params) {
                    bind(n.id, n, hasSemiSplit ? (n.type === 'FunctionDeclaration' ? scopeOf(n, true) : n) : null);
                    n.params.forEach(p => bind(p, n, hasSemiSplit ? n : null));
                } else if (n.type === 'ClassDeclaration') bind(n.id, n, hasSemiSplit ? scopeOf(n, true) : null);
                else if (hasSemiSplit && n.type === 'ClassExpression') bind(n.id, n, n, false);
                else if (n.type === 'CatchClause') bind(n.param, n, hasSemiSplit ? n : null);
                else if (/^Import.*Specifier$/.test(n.type)) bind(n.local, n, hasSemiSplit ? ast : null);
            });
            if (hasReplace) walk(ast, n => {
                if (n.type !== 'ForOfStatement' || inDebug(n)) return;
                const { left, right } = n;
                if (left.type !== 'VariableDeclaration' || left.kind !== 'const' || right.type !== 'CallExpression') return;
                const pair = left.declarations[0].id;
                if (pair.type !== 'ArrayPattern' || pair.elements[0]?.type !== 'Identifier' || pair.elements[1]?.type !== 'Identifier') return;
                const table = right.arguments[0], callee = right.callee;
                if (table?.type !== 'Identifier' || callee.type !== 'MemberExpression' ||
                    callee.object.type !== 'Identifier' || callee.object.name !== 'Object' || bindings.has('Object') || propName(callee) !== 'entries') return;
                const declaration = bindings.get(table.name);
                if (declaration?.type !== 'VariableDeclarator' || declaration.parent.kind !== 'const' || declaration.init?.type !== 'ObjectExpression' || inDebug(declaration)) return;
                const container = declaration.parent.parent;
                const scope = container.type === 'ExportNamedDeclaration' ? container.parent : container;
                let ancestor = n.parent;
                while (ancestor && ancestor !== scope) ancestor = ancestor.parent;
                if (!ancestor) return;
                const value = pair.elements[1].name;
                if (bindings.get(value) !== left.declarations[0]) return;
                walk(n.body, ret => {
                    const call = ret.argument;
                    if (ret.type !== 'ReturnStatement' || call?.type !== 'CallExpression' || inDebug(ret)) return;
                    let parent = ret.parent;
                    while (parent !== n && !/Function/.test(parent.type)) parent = parent.parent;
                    if (parent !== n) return;
                    const member = call.callee, ph = call.arguments[0];
                    if (member.type !== 'MemberExpression' || !/^(?:replace|replaceAll)$/.test(propName(member)) ||
                        member.object.type !== 'Identifier' || member.object.name !== value ||
                        !isStr(ph) || !/^\{[A-Za-z_]\w*\}$/.test(ph.value)) return;
                    let placeholders = templateTables.get(declaration);
                    if (!placeholders) templateTables.set(declaration, placeholders = new Set());
                    placeholders.add(ph.value);
                });
            });
            // 只接受 (const表[key] ?? ...).split(";")[0] 形式截取的文本表（如 OBJECTIVES），提取分号前半段到独立 split 键系列
            const isSemiSplitTech = (node) => {
                let cur = node;
                while (cur && cur.parent) {
                    const p = cur.parent;
                    if (p.type === 'ParenthesizedExpression') { cur = p; continue; }
                    if (p.type === 'MemberExpression' && p.object === cur &&
                        /^(?:trim|trimStart|trimEnd|toLowerCase|toUpperCase)$/.test(propName(p) || '') &&
                        p.parent?.type === 'CallExpression' && p.parent.callee === p) {
                        cur = p.parent;
                        continue;
                    }
                    if (isTechPosition(cur)) return true;
                    if (p.type === 'CallExpression' && p.arguments[0] === cur &&
                        /^runCommand(?:Async)?$/.test(propName(p.callee) || '')) return true;
                    if ((p.type === 'UnaryExpression' && p.operator === '!') ||
                        ((p.type === 'IfStatement' || p.type === 'WhileStatement' || p.type === 'DoWhileStatement' || p.type === 'ConditionalExpression') && p.test === cur)) return true;
                    break;
                }
                return false;
            };
            if (hasSemiSplit) walk(ast, n => {
                if (n.type !== 'MemberExpression' || !n.computed || n.property.type !== 'Literal' || n.property.value !== 0 || inDebug(n) || isSemiSplitTech(n)) return;
                const call = n.object;
                if (!call || call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' ||
                    propName(call.callee) !== 'split' || call.arguments.length !== 1 ||
                    !isStr(call.arguments[0]) || call.arguments[0].value !== ';') return;
                const cands = [];
                const collectTables = (expr) => {
                    if (!expr) return;
                    if (expr.type === 'ParenthesizedExpression') { collectTables(expr.expression); return; }
                    if (expr.type === 'LogicalExpression' && (expr.operator === '??' || expr.operator === '||')) {
                        collectTables(expr.left);
                        const value = expr.left;
                        if (value.type !== 'Literal' || (expr.operator === '??' ? value.value == null : !value.value)) {
                            collectTables(expr.right);
                        }
                        return;
                    }
                    if (expr.type === 'MemberExpression' && expr.computed && !expr.optional &&
                        expr.object.type === 'Identifier' && expr.property.type === 'Identifier') cands.push(expr.object);
                };
                collectTables(call.callee.object);
                for (const table of cands) {
                    let scope = table.parent;
                    while (scope && !splitBindings.get(scope)?.has(table.name)) scope = scope.parent;
                    const declaration = splitBindings.get(scope)?.get(table.name);
                    if (declaration?.type === 'VariableDeclarator' && declaration.parent.kind === 'const' &&
                        declaration.init?.type === 'ObjectExpression' && !inDebug(declaration)) semiSplitTables.add(declaration);
                }
            });
        }
        for (const [declaration, tplPhs] of templateTables) {
            const props = declaration.init.properties.filter(p => p.type === 'Property' && !p.computed && isStr(p.value));
            if (props.length < 4) continue;
            const sentences = props.filter(p => looksLikeText(p.value.value, 'strict'));
            if (sentences.length < props.length * 0.6) continue;
            for (const p of props) {
                const k = p.key.type === 'Identifier' ? p.key.name : (isStr(p.key) ? p.key.value : null);
                if (!k || !/^[A-Z][a-z]{2,20}$/.test(k)) continue;
                const val = p.value.value;
                if (!looksLikeText(val, 'strict') || ![...tplPhs].some(ph => val.includes(ph))) continue;
                if (opts.deferTopics) {
                    if (!injectRuntime) continue;
                    if (!ctx.isKey(k) && !exact.some(([x]) => x === k) && !deferredTopics.some(x => (Array.isArray(x) ? x[0] : x) === k)) deferredTopics.push([k, keyBase('suffix')]);
                } else {
                    forceText(k, 'suffix');
                }
            }
        }
        for (const declaration of semiSplitTables) {
            const props = declaration.init.properties.filter(p => p.type === 'Property' && !p.computed && isStr(p.value));
            if (props.length < 4) continue;
            const sentences = props.filter(p => looksLikeText(p.value.value, 'strict'));
            if (sentences.length < props.length * 0.6) continue;
            for (const p of props) {
                const val = p.value.value, semi = val.indexOf(';');
                if (semi < 0) continue;
                const prefix = val.slice(0, semi).trim();
                if (!prefix || prefix.length < 4 || !looksLikeText(prefix, 'strict') || isCodeNoise(prefix) || looksLikeCommand(prefix) || NS.hasKeyRefs(prefix)) continue;
                if (opts.uiCompared && opts.uiCompared.has(prefix.replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, ''))) continue;
                if (opts.deferTopics) {
                    if (!injectRuntime) continue;
                    if (!ctx.isKey(prefix) && !exact.some(([x]) => x === prefix) && !deferredTopics.some(x => (Array.isArray(x) ? x[0] : x) === prefix)) deferredTopics.push([prefix, keyBase('split')]);
                } else {
                    forceText(prefix, 'split');
                }
            }
        }

        if (debugSkipped) ctx.warn(`${file}: ${debugFile ? '调试脚本' : '调试分支'}里的 ${debugSkipped} 处文本未提取`);
        if (uiDataKept) ctx.warn(`${file}: ${uiDataKept} 处发给自定义界面的数据（界面按前缀 / 字符位置读取），保持原样`);

        // Adapt the display values after extraction so the existing keys and
        // registrations stay in their original order.
        const adventure = opts.incantationDefinitions && adventureFormEdits(ast, src, ctx, opts, exact, patterns, overrides, RT);
        if (adventure) usesRuntime = true;
        // Keep the message out of the general lookup table. A user can type
        // the same text into a search field or use it as a song name.
        for (const {text,refs,name} of ore?.notices || []) {
            if (colliding.has('sendMessage') || !refs.every(ref => overrides.has(ref)) ||
                ctx.isKey(text) || opts.uiCompared?.has(NS.stripFormatting(text).trim())) continue;
            const base = keyBase('notice.' + sanitizeKeyPart(name));
            const key = ctx.alloc(base, text, {file,kind:'script',scope:base,nameAlias:false});
            for (const ref of refs) overrides.set(ref, () => '{rawtext:[{translate:' + JSON.stringify(key) + '}]}');
        }
        let oreImport = '', oreAdapter = '';
        if (ore?.initializers.size) {
            usesRuntime = true;
            const Observable = `${RT}_UIRaw`, toRaw = `${RT}_oreText`;
            oreImport = `import { ObservableUIRawMessage as ${Observable} } from "@minecraft/server-ui";\n`;
            oreAdapter = `const ${toRaw} = (value) => {
    const message = ${RT}.M(value);
    return message && typeof message === "object" &&
        (typeof message.text === "string" || typeof message.translate === "string" || Array.isArray(message.rawtext))
        ? message : { text: value == null ? "" : String(value) };
};\n`;
            const wrap = arg => {
                const original = overrides.get(arg) || (() => renderOrig(arg));
                overrides.set(arg, () => `${toRaw}((${original()}))`);
            };
            for (const node of ore.initializers) {
                overrides.set(node.callee, () => Observable);
                wrap(node.arguments[0]);
            }
            for (const arg of ore.updates) wrap(arg);
        }


        if (ore?.views.size) {
            usesRuntime = true;
            const ui = RT + '_controls', Observable = RT + '_UIRaw';
            if (!oreImport) oreImport = `import { ObservableUIRawMessage as ${Observable} } from "@minecraft/server-ui";\n`;
            // Only literals and the module's own extracted templates are UI.
            // A search term or a user-chosen title is always a text argument.
            const literal = n => isStr(n) ? n.value :
                n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null;
            const staticKey = n => exact.find(([s]) => s === literal(n))?.[1];
            const formatKey = lits => patterns.find(([,p]) =>
                p.length === lits.length && p.every((s,i) => s === lits[i]))?.[0];
            const staticMessage = s => {
                if (!s) return;
                const key = exact.find(([v]) => v === s)?.[1];
                if (key && !layout?.lines.has(key)) return {translate:key};
                if ((ctx.splitNewlines || key) && s.includes('\n')) {
                    return {rawtext:s.split(/(\n)/).filter(Boolean).map(line =>
                        line !== '\n' && staticMessage(line) || {text:line})};
                }
                const core = s.trim(), k = core && exact.find(([v]) => v === core)?.[1];
                if (!k) return;
                const i = s.indexOf(core);
                return {rawtext:[{text:s.slice(0,i)}, {translate:k}, {text:s.slice(i+core.length)}].filter(v => v.text !== '')};
            };
            const literals = n => n.quasis.map(q => q.value.cooked);
            const template = lits => {
                const whole = formatKey(lits);
                const useLines = whole ? layout?.lines.has(whole) : ctx.splitNewlines;
                if (!useLines || !lits.some(s => s.includes('\n'))) return whole;
                const rows = [[]];
                for (const s of lits) {
                    const [first,...rest] = s.split('\n');
                    rows.at(-1).push(first);
                    for (const part of rest) rows.push([part]);
                }
                const lines = [];
                for (const row of rows) {
                    if (lines.length) lines.push({text:'\n'});
                    if (row.length === 1) lines.push(staticMessage(row[0]) || {text:row[0]});
                    else {
                        const key = formatKey(row);
                        if (!key) return whole;
                        lines.push([key,row.length-1]);
                    }
                }
                return {lines};
            };
            // A read-back progress label retains the beginning of an earlier
            // message and replaces its parenthesized status with dots and a
            // percentage. Tie that variant to the setter of this very control.
            const progress = (call, group) => {
                const arg = call.arguments[0], repeat = arg.left?.right, tail = arg.right;
                if (arg.type !== 'BinaryExpression' || arg.operator !== '+' || arg.left.type !== 'BinaryExpression' ||
                    arg.left.operator !== '+' || arg.left.left.type !== 'Identifier' ||
                    repeat.type !== 'CallExpression' || propName(repeat.callee) !== 'repeat' ||
                    literal(repeat.callee.object) !== '.' || tail.type !== 'TemplateLiteral' || tail.expressions.length !== 1) return;
                const [mid,end] = literals(tail);
                if (!/^ (?:§.)?\($/.test(mid) || end !== ')') return;
                for (let child = call, p = child.parent; p; child = p, p = p.parent) {
                    if (p.type !== 'BlockStatement') continue;
                    const seed = p.body.slice(0,p.body.indexOf(child)).map(s => s.expression).filter(s => group.includes(s)).at(-1);
                    if (!seed) continue;
                    const src = seed.arguments[0];
                    if (src.type !== 'TemplateLiteral' || src.expressions.length > 1) return;
                    const parts = literals(src), last = parts.at(-1), i = last.lastIndexOf(mid);
                    const prefix = parts.length === 1 ? last.slice(0,i) : parts[0];
                    const original = parts.length === 1 ? staticKey(src) : formatKey(parts);
                    if (!original || i < 0 || parts.length === 2 && i !== 0 || !last.endsWith(end) || !prefix.trim()) return;
                    const key = ctx.alloc(original + '.progress', prefix + '%1$s' + mid + '%2$s' + end, meta('progress'));
                    return [key,[prefix,mid,end]];
                }
            };
            const pair = (n, slot = false) => {
                if (n.type === 'ConditionalExpression') {
                    return `((${render(n.test)}) ? ${pair(n.consequent,slot)} : ${pair(n.alternate,slot)})`;
                }
                if (n.type === 'TemplateLiteral' && n.expressions.length) {
                    const lits = n.quasis.map(q => q.value.cooked), args = [];
                    n.expressions.forEach((e,i) => {
                        if (/^%(?![%sd]|[0-9]+\$)/.test(lits[i+1])) {
                            lits[i+1] = lits[i+1].slice(1);
                            args.push('[`${' + render(e) + '}%`]');
                        } else args.push(pair(e,true));
                    });
                    let key = template(lits);
                    const tail = n.expressions.at(-1);
                    // Extraction expands a conditional suffix into two entries.
                    // Choose the same variant, without evaluating the test twice.
                    if (!key && !lits.at(-1) && tail.type === 'ConditionalExpression') {
                        const choices = [literal(tail.consequent),literal(tail.alternate)];
                        if (!choices.includes(null)) {
                            const variants = choices.map(s => [s,template([...lits.slice(0,-2),lits.at(-2) + s])]);
                            if (variants.every(([,k]) => k)) key = variants;
                        }
                    }
                    if (key) return `${ui}.format(${JSON.stringify(lits)}, [${args.join(',')}], ${JSON.stringify(key)})`;
                }
                if (slot) return '[`${' + render(n) + '}`]';
                if (n.type === 'Identifier') {
                    // Closed local callbacks can forward a prompt as an argument.
                    const rules = [];
                    for (const a of ore.forwarded(n)) {
                        if (staticKey(a)) rules.push([staticKey(a),[literal(a)]]);
                        if (a.type === 'TemplateLiteral' && a.expressions.length === 1) {
                            const parts = literals(a), key = formatKey(parts);
                            if (key && parts[0]) rules.push([key,parts]);
                        }
                    }
                    if (rules.length) return `${ui}.read(${render(n)},${JSON.stringify(rules)})`;
                }
                const msg = staticMessage(literal(n));
                return `[(${render(n)})${msg ? ',' + JSON.stringify(msg) : ''}]`;
            };
            for (const [arg,init] of ore.views) {
                const msg = staticMessage(literal(init));
                overrides.set(arg, () => `${ui}.bind(${renderOrig(arg)}${msg ? ', ' + JSON.stringify(msg) : ''})`);
            }
            const feedbackTables = [];
            for (const [call,group] of ore.setters) {
                const hit = ore.feedback(call,literal);
                if (hit) {
                    const rules = [...hit.rules].map(([line,{name,word}]) => {
                        const base = keyBase('feedback.' + sanitizeKeyPart(name));
                        const key = ctx.alloc(base, word, {file,kind:'script',scope:base,nameAlias:false});
                        return [line,word.length,key];
                    });
                    const index = feedbackTables.push([hit.depth,rules]) - 1;
                    overrides.set(call, () => `${ui}.set(${render(call.callee.object)}, ${ui}.feedback(${render(call.arguments[0])},${index}))`);
                    continue;
                }
                const arg = call.arguments[0], rule = progress(call, group);
                const word = literal(arg);
                if (word && /^[A-Z][a-z]$/.test(word) && !opts.uiCompared?.has(word)) forceText(word,'option');
                const data = () => rule ? `${ui}.read(${render(arg)},${JSON.stringify([rule])})` : pair(arg);
                overrides.set(call, () => `${ui}.set(${render(call.callee.object)}, ${data()})`);
            }
            const feedbackAdapter = feedbackTables.length ? `        feedback(text,index) {
            let [depth,rules] = tables[index];
            let end = text.length;
            while (depth--) {
                end = text.lastIndexOf("\\n",end-1);
                if (end < 0) return [text];
            }
            const row = text.slice(text.lastIndexOf("\\n",end-1)+1,end);
            for (const [line,len,key] of rules) if (row === line) {
                return [text,{rawtext:[{text:text.slice(0,end-len)},{translate:key},{text:text.slice(end)}]}];
            }
            return [text];
        },
` : '';
            const tables = feedbackTables.length ? '    const tables = ' + JSON.stringify(feedbackTables) + ';\n' : '';
            oreAdapter += `const ${ui} = (() => {
${tables}    const records = new WeakMap();
    const message = ([text,raw]) => raw || {text};
    return {
        bind(source,initial) {
            let state = records.get(source);
            if (!state) records.set(source,state = {});
            if (!state.view) state.view = new ${Observable}(state.data || initial || {text:source.getData()});
            return state.view;
        },
        set(source,pair) {
            const result = source.setData(pair[0]);
            if (source.getData() !== pair[0]) return result;
            const state = records.get(source);
            if (state?.view) state.view.setData(message(pair));
            else records.set(source,{data:message(pair)});
            return result;
        },
${feedbackAdapter}        read(text,rules) {
            for (const [key,lits] of rules) {
                if (lits.length === 1) {
                    if (text === lits[0]) return [text,{translate:key}];
                    continue;
                }
                if (typeof text !== 'string' || !text.startsWith(lits[0]) || !text.endsWith(lits[lits.length-1])) continue;
                const last = text.length - lits[lits.length-1].length;
                const at = lits.length === 3 ? text.lastIndexOf(lits[1],last) : last;
                if (at < lits[0].length) continue;
                const rawtext = [{text:text.slice(lits[0].length,at)}];
                if (lits.length === 3) rawtext.push({text:text.slice(at+lits[1].length,last)});
                return [text,{translate:key,with:{rawtext}}];
            }
            return [text];
        },
        format(lits,values,key) {
            const text = values.reduce((s,[v],i) => s + v + lits[i+1],lits[0]);
            if (Array.isArray(key)) {
                const suffix = values.pop()[0];
                key = key.find(([s]) => s === suffix)?.[1];
            }
            if (key?.lines) return [text,{rawtext:key.lines.map(line => Array.isArray(line) ?
                {translate:line[0],with:{rawtext:values.splice(0,line[1]).map(message)}} : line)}];
            return [text, key && {translate:key,with:{rawtext:values.map(message)}}];
        }
    };
})();
`;
        }

        // ---- 生成输出 ----
        const dailyKeys = btaTemplates.filter(rule => rule.dailyLocale && btaKeys.has(rule.node))
            .map(rule => [rule.dailyLocale, btaKeys.get(rule.node)]);
        const reputationKeys = btaTemplates.filter(rule => rule.reputationId && btaKeys.has(rule.node))
            .map(rule => [rule.reputationId, btaKeys.get(rule.node)]);
        const hiredKeys = btaTemplates.filter(rule => rule.hiredLocale && btaKeys.has(rule.node))
            .map(rule => [rule.hiredLocale, btaKeys.get(rule.node), rule.jobs.map(({ id, node }) => [id, node.value, btaKeys.get(node)])]);
        const dutyKeys = btaTemplates.filter(rule => rule.dutyLocale && btaKeys.has(rule.node))
            .map(rule => [rule.dutyLocale, btaKeys.get(rule.node), rule.jobs.map(({ id, node }) => [id, node.value, btaKeys.get(node)])]);
        const walletKeys = btaTemplates.filter(rule => rule.walletLocale && btaKeys.has(rule.node))
            .map(rule => [rule.walletLocale, btaKeys.get(rule.node), rule.node.value]);
        const wantedKeys = btaTemplates.filter(rule => rule.wantedLocale && btaKeys.has(rule.node))
            .map(rule => [rule.wantedLocale, btaKeys.get(rule.node), rule.reasons.map(({ id, node }) => [id, node.value, btaKeys.get(node)])]);
        const numbered = btaTemplates.filter(rule => !rule.dailyLocale && !rule.reputationId && !rule.hiredLocale && !rule.walletLocale && !rule.dutyLocale && !rule.wantedLocale && btaKeys.has(rule.node)).map(({ node, head, tail, jobs, clock }) => [
            btaKeys.get(node), head, tail, jobs?.map(({ id, node }) => [id, node.value, btaKeys.get(node)]) ?? null, clock,
        ]);
        for (const [key] of numbered) ctx.numberedScriptKeys.set(key, true);
        const lockBar = injectRuntime && opts.barUtil && lockBarSite(ast, opts.barUtil);
        if (lockBar) {
            usesRuntime = true;
            const { arg, prefix, status, active, color, name, seconds } = lockBar;
            overrides.set(arg, () => `{rawtext:[{text:${renderOrig(prefix)}}, ${RT}.T(${renderOrig(status)}), ` +
                `...(${renderOrig(active)} ? [{text:" §7| " + ${renderOrig(color)}}, ${RT}.T(${renderOrig(name)}), ` +
                `{text:" " + ${renderOrig(seconds)} + "s"}] : [])]}`);
        }
        const dailySite = injectRuntime && opts.btaDailySite;
        if (dailySite) {
            usesRuntime = true;
            const args = dailySite.arguments[1].arguments.slice(2);
            overrides.set(dailySite, () => `${RT}_dailyReward(p, ${args.map(renderOrig).join(', ')})`);
        }
        const reputationSite = injectRuntime && opts.btaReputationSite;
        if (reputationSite) {
            usesRuntime = true;
            const [, which, , delta] = reputationSite.arguments[1].arguments;
            overrides.set(reputationSite, () => `${RT}_reputation(p, f, ${renderOrig(which)}, ${renderOrig(delta)})`);
        }
        const hiredSite = injectRuntime && opts.btaHiredSite;
        if (hiredSite) {
            usesRuntime = true;
            overrides.set(hiredSite, () => `${RT}_jobHired(p, a)`);
        }
        const dutyProvider = injectRuntime && opts.btaDutyProvider;
        if (dutyProvider) {
            usesRuntime = true;
            overrides.set(dutyProvider, () => `${RT}_dutyProvider(p, j)`);
        }
        const wantedSite = injectRuntime && opts.btaWantedSite;
        if (wantedSite) {
            usesRuntime = true;
            overrides.set(wantedSite, () => `${RT}_wantedUp(p, lvl, reason)`);
        }
        const wantedHud = injectRuntime && opts.btaWantedHud;
        const dutyHud = injectRuntime && (wantedHud || opts.btaDutyHud);
        if (dutyHud) {
            usesRuntime = true;
            const capture = `${RT}_barCapture`;
            // Tick bookkeeping and deduplication keep using the original strings.
            overrides.set(dutyHud.parameter, () => `p, ${capture}`);
            const push = (node, row, tag) => overrides.set(node, () => `{
    if (${capture} && ${row}[${tag}]) ${capture}.push([lines.length, ${row}[${tag}]]);
    lines.push(${row}.text);
  }`);
            push(dutyHud.push, 'r', `${RT}_dutyLine`);
            if (wantedHud) {
                const param = `${RT}_wantedPayload`, tag = `${RT}_wantedLine`;
                push(wantedHud.notePush, 'n', tag);
                overrides.set(wantedHud.noteParam, () => `${renderOrig(wantedHud.noteParam)}, ${param}`);
                overrides.set(wantedHud.note, () => renderOrig(wantedHud.note).replace(/}$/, `, [${tag}]: ${param} }`));
            }
            overrides.set(dutyHud.join, () => `${capture} ? ${RT}_dutyBar(lines, ${capture}) : lines.join("\\n")`);
            overrides.set(dutyHud.arg, () => 'barText(p, [])');
        }
        const walletArg = injectRuntime && opts.btaWalletSite;
        const walletSite = walletArg && overrides.has(walletArg);
        if (walletSite) {
            usesRuntime = true;
            overrides.set(walletArg, () => `${RT}_walletButton(p, d.id)`);
        }
        if (injectRuntime && opts.btaEquipmentButton) {
            const arg = btaEquipmentButton(ast, src);
            const key = exact.find(([s]) => s === 'Equipo')?.[1];
            if (arg && overrides.has(arg) && /^script\.npcpoints\.str(?:_\d+)?$/.test(key) &&
                ctx.keyFiles.get(key)?.size === 1 && ctx.keyFiles.get(key).has(file)) {
                const local = JSON.stringify({rawtext:[{translate:key}]});
                overrides.set(arg, () => `(label => type === "merchant" && o[0] === "equipment" && label === "Equipo" ? ${local} : ${RT}.M(label))(o[1])`);
            }
        }
        const shopSite = injectRuntime && btaShopButtonSites(ast, file);
        const shop = shopSite && shopSite.uses.every(arg => overrides.has(arg)) ? shopSite : null;
        if (shop) {
            usesRuntime = true;
            overrides.set(shop.label, () =>
                `${RT}_shopButton(${shop.id}, ${renderOrig(shop.name)}, \`  -  \${${renderOrig(shop.price)}}\`)`);
            for (const arg of shop.uses) overrides.delete(arg);
            const sell = opts.btaSellButtons && btaSellButtonSite(ast);
            if (sell && sell.uses.every(arg => overrides.has(arg))) {
                overrides.set(sell.label, () =>
                    `${RT}_shopButton(${sell.id}, ${renderOrig(sell.name)}, \`  +\${${renderOrig(sell.price)}}\`)`);
                for (const arg of sell.uses) overrides.set(arg, () => `typeof txt === "string" ? ${RT}.M(txt) : txt`);
            }
        }
        const frameList = injectRuntime && camera?.buttons;
        if (frameList && overrides.has(frameList.label) && !overrides.has(frameList.row)) {
            const {row,label} = frameList;
            // M also translates text nested in RawMessage. Only the new row
            // is an object here. Other add() calls still pass plain strings.
            const original = overrides.get(label);
            overrides.set(label, () => 'typeof ' + label.name + ' === "string" ? ' + original() + ' : ' + label.name);
            overrides.set(row, () => {
                const prefix = row.expressions.slice(0,4).map((expr,i) =>
                    '${' + render(expr) + '}' + row.quasis[i+1].value.raw).join('');
                return '{rawtext:[{text:`' + prefix + '`},' + cameraBadge(row.expressions[4],render,RT) + ']}';
            });
        }
        const soldierForms = injectRuntime && sandoSoldierFormSites(ast, file);
        if (soldierForms) {
            const resolver = `${RT}_formText`;
            usesRuntime = true;
            overrides.set(soldierForms.parameter, () => `form, ${resolver} = R`);
            overrides.set(soldierForms.delegate, () => resolver);
            for (const form of soldierForms.forms) {
                overrides.set(form, () => `${renderOrig(form)}, (p, a) => ${RT}.soldierText(a, getLang(p), STR, p)`);
            }
        }
        // #172: these ActionForm buttons carry routing bytes, not just display text.
        // Match the original template slots after ordinary registration so existing
        // category, grade and hint keys keep their ownership and numbering.
        const previews = [];
        if (injectRuntime && /(?:^|\/)scripts\/system\/phone_and_shop\.js$/.test(file) && !src.includes(`${RT}_preview`)) {
            const rows = ast.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'PROGRESS_ACHIEVEMENTS')?.init;
            const raw = n => src.slice(n.start, n.end);
            if (rows?.type === 'ArrayExpression') walk(ast, call => {
                if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || propName(call.callee) !== 'button' ||
                    call.arguments[0]?.type !== 'TemplateLiteral' || !definitelyActionRecv(call.callee.object)) return;
                const arg = call.arguments[0], slots = arg.expressions.map(raw);
                const parts = arg.quasis.map(q => q.value.cooked);
                const same = (...values) => parts.length === values.length && values.every((s, i) => s === parts[i]);
                let payload;
                if (same('C:§l', '   §r§7', ' / ', '') && slots[0] === 'g.cat.name' && slots[1] === 'g.items.filter(x => x.d).length' && slots[2] === 'g.items.length') {
                    payload = `{"text":"C:§l"},${RT}.T(${slots[0]}),{"text":"   §r§7"},{"text":String(${slots[1]})},{"text":" / "},{"text":String(${slots[2]})}`;
                } else if (same('G:§7 EXP  §e ', ' EXP  ', '') && slots[0] === 'exp' && arg.expressions[1].type === 'ConditionalExpression' &&
                    slots[1].startsWith('next ? `§7Next Grade ') && slots[1].endsWith(' : "§dTop rank"')) {
                    payload = `{"text":"G:§7 "},${RT}.T("EXP"),{"text":"  §e "},{"text":String(${slots[0]})},{"text":" "},${RT}.T("EXP"),{"text":"  "},${RT}.T(${slots[1]})`;
                } else if (same('', '§l', '', '§r\n', '', '') && slots[0] === 'd ? "A:" : "L:"' && slots[1] === 'd ? "§f" : "§7"' &&
                    slots[2] === 'a.name' && slots[3] === 'd ? "§7" : "§8"' && slots[4] === 'short.length > 30 ? short.slice(0, 29) + "…" : short') {
                    const keys = new Map(exact);
                    for (const row of rows.elements) {
                        if (row?.type !== 'ObjectExpression') continue;
                        const field = k => row.properties.find(p => propKey(p) === k)?.value;
                        const id = field('id'), hint = field('hint');
                        if (!isStr(id) || !/^[a-z0-9_]+$/i.test(id.value) || !isStr(hint)) continue;
                        const first = hint.value.split('\n')[0], fullKey = keys.get(hint.value), firstKey = keys.get(first);
                        if (!fullKey || !first) continue;
                        const value = first.length > 30 ? first.slice(0, 29) + '…' : first;
                        const key = ctx.alloc(keyBase('preview_' + id.value), value, { file, kind: 'achievement-preview' });
                        (ctx.achievementPreviews ||= new Map()).set(key, { fullKey, firstKey, source: hint.value });
                        previews.push([id.value, key]);
                    }
                    if (!previews.length) return;
                    payload = `{"text":${slots[0]}},{"text":"§l"},{"text":${slots[1]}},${RT}.T(${slots[2]}),{"text":"§r\\n"},{"text":${slots[3]}},${RT}_preview.has(a.id) ? {"translate":${RT}_preview.get(a.id)} : ${RT}.T(${slots[4]})`;
                }
                if (payload) {
                    usesRuntime = true;
                    overrides.set(arg, () => `{"rawtext":[${payload}]}`);
                }
            });
        }
        // A lower-case label can look like an identifier when considered
        // alone. Keep it in its verified player-name template.
        if (injectRuntime) for (const text of simpleNames) {
            if (!patterns.some(([,p])=>p.join('%1$s') === text)) {
                patterns.push([ctx.alloc(keyBase('fmt'),text,meta('fmt')),text.split('%1$s')]);
            }
        }
        if (injectRuntime && opts.inspectionNames && inspectionRows(ast, src, opts.inspectionNames, patterns, overrides, RT,
            separator => ctx.alloc(keyBase('item_name'), '%1$s' + separator + '%2$s', meta('item_name')))) usesRuntime = true;
        // Install after extraction so that the existing language rows and
        // their order are the same. Evaluate all live arguments exactly once.
        if (opts.placement) for (const node of opts.placement.sites) {
            overrides.set(node, () => `${JSON.stringify(opts.placement.ids)}.includes(mode) ? t("eb.mode." + mode) : mode`);
        }
        if (blueprint && overrides.has(blueprint.join)) {
            const names = {};
            for (const id of blueprint.ids) {
                const vanilla = NS.VANILLA?.ids?.[id];
                if (vanilla) names[id] = vanilla;
                else if (id.startsWith('rc_bv:') && ctx.knownKeys.has('tile.' + id + '.name')) {
                    // The original tile key includes a second line with the pack name.
                    const short = id.slice(6), name = short[0].toUpperCase() + short.slice(1).replace(/_/g,' ');
                    names[id] = ctx.alloc(keyBase('blueprint.material.' + short), name, {file, kind:'script', nameAlias:false});
                }
            }
            if (Object.keys(names).length) overrides.set(blueprint.join, () => blueprintList(RT, names));
        }
        if (opts.collectionTag) for (const [node, edit] of opts.collectionTag.edits) {
            const { id, index, args = [] } = edit;
            const key = index ? JSON.stringify(id + '.') + ' + ' + index : JSON.stringify(id);
            overrides.set(node, () => `${RT}_tag(${key}, ${index ? renderOrig(node) : 'null'}${args.map(a=>', ' + render(a)).join('')})`);
        }
        if (injectRuntime && opts.bakeOf && /(?:^|\/)scripts\/rc_bv\/main\.js$/.test(file)) {
            bakeReceiverLabels(ast, exact, opts.bakeOf, overrides);
        }
        if (seedMap) seedMapLabels(ast, seedMap, ctx, exact, patterns, meta, keyBase, overrides, renderOrig, RT, opts.bakeOf);
        if (moonPanel?.moon) {
            for (const [node, name] of moonPanel.moon.captions) {
                const base = keyBase('form.' + name);
                if (overrides.has(node) || (!injectRuntime && !ctx.prevKeys.has(base))) continue;
                const key = ctx.alloc(base, node.value, meta('form'));
                if (injectRuntime) overrides.set(node, () => JSON.stringify({translate:key}));
            }
        }
        if (ore?.moon) {
            for (const [node, guard] of ore.moon.descriptions) {
                if (overrides.has(node)) continue;
                usesRuntime = true;
                overrides.set(node, () => {
                    const value = renderOrig(node);
                    const text = RT + '.M(' + value + ')';
                    return guard ? '(' + guard + ' ? ' + text + ' : ' + value + ')' : text;
                });
            }
        }
        const seedSearch = seedLayout && !opts.offlineLanguage
            ? seedSearchInputs(ast, seedLayout, opts, file, ctx.inputTables, exact, overrides, renderOrig, RT) : '';
        if (injectRuntime && opts.bakeOf && src.includes('registerCommand')) {
            bakeCommandStrings(ast, exact, patterns, opts.bakeOf, overrides, render);
        }
        const kg = ctx.kingdomGroups?.get(file);
        if (kg) groupKingdomTemplates(ctx,file,kg,exact,patterns,expandChoices);
        if (!usesGL) srcPats.length = 0;
        const hasRegistrations = exact.length > 0 || patterns.length > 0 || srcPats.length > 0 || deferredTopics.length > 0;
        if (overrides.size === 0 && !hasRegistrations) return { content: source, changed: false };

        let body = renderOrig(ast);
        let prelude = '';
        if (injectRuntime && (usesRuntime || hasRegistrations)) {
            prelude = buildRuntime(RT, opts.runtimeKey || '__ADDON_I18N__');
            if (hasRegistrations) {
                const ex = [];
                const seen = new Set();
                const collection = ctx.indexedTables?.collections?.get(file);
                for (const [s, k] of exact) {
                    if (seen.has(s)) continue;
                    seen.add(s);
                    // #290: prefer the independently translated collection name.
                    // Entity-only histories still use the entity identified by this row.
                    const entity = collection?.names.get(s);
                    if (entity && collection.source?.get(entity) === s) {
                        const translated = key => collection.targets.some(map => map.get(key)?.trim() && map.get(key) !== s);
                        if (!translated(k) && translated(entity)) { ex.push([s, entity]); continue; }
                    }
                    ex.push([s, k]);
                }
                prelude += `${RT}.reg(${JSON.stringify(ex)}, ${JSON.stringify(patterns)}${joinSeps.length || srcPats.length ? ', ' + JSON.stringify(joinSeps) : ''}${srcPats.length ? ', ' + JSON.stringify(srcPats) : ''});\n`;
            }
            if (previews.length) prelude += `const ${RT}_preview = new Map(${JSON.stringify(previews)});\n`;
            if (soldierEntries.length) prelude += `${RT}.regForm(${JSON.stringify(soldierEntries)});\n`;
            if (numbered.length) prelude += `${RT}.regNumbered(${JSON.stringify(numbered)});\n`;
            if (protocol.joined.size) prelude += `${RT}.keep(${JSON.stringify([...protocol.joined])}, []);\n`;
            if ((opts.uiCompared && opts.uiCompared.size) || (opts.uiPrefixes && opts.uiPrefixes.size)) prelude += `${RT}.keep(${JSON.stringify([...(opts.uiCompared || [])])}, ${JSON.stringify([...(opts.uiPrefixes || [])])});\n`;
            const own = {};
            if (humanizers) {
                // ID → 翻译键：包里自定义的 + 原版
                if (opts.idKeys) for (const [id, k] of opts.idKeys()) own[id] = k;
                const V = NS.VANILLA || { ids: {}, ents: {} };
                prelude += `${RT}.regIds(${JSON.stringify(Object.assign({}, V.ids, V.ench || {}, own))}, ${JSON.stringify(V.ents)});\n`;
            }
            if (opts.localeBakeOf && (localizerSites || hasRegistrations)) {
                // 这个文件登记的键在各语言的译文（给 BL 用）
                const keys = new Set();
                for (const [, k] of exact) keys.add(k);
                for (const p of patterns) keys.add(p[0]);
                const tb = {};
                for (const k of keys) { const o = opts.localeBakeOf(k); for (const l in o) (tb[l] || (tb[l] = {}))[k] = o[l]; }
                if (Object.keys(tb).length) prelude += `${RT}.bakeL(${JSON.stringify(tb)});\n`;
            }
            if (opts.bakeOf && (bakeSites || hasRegistrations || humanizers)) {
                // 这个文件登记的键（和拼英文名用到的键）的简体中文
                const keys = new Set();
                for (const [, k] of exact) keys.add(k);
                for (const p of patterns) keys.add(p[0]);
                if (humanizers) { const V = NS.VANILLA || { ids: {}, ents: {} }; for (const k of Object.values(V.ids)) keys.add(k); for (const k of Object.values(V.ench || {})) keys.add(k); for (const k of Object.values(V.ents)) keys.add(k); for (const k of Object.values(own)) keys.add(k); }
                const bk = {};
                for (const k of keys) { const v = opts.bakeOf(k); if (v != null) bk[k] = v; }
                if (Object.keys(bk).length) prelude += `${RT}.bake(${JSON.stringify(bk)});\n`;
            }
            if (bakeSites) ctx.warn(`${file}: ${bakeSites} 处名字标签按简体中文固定写入`);
        } else if (usesRuntime) {
            // 不注入运行时却用到了 → 不应发生，保险起见放弃改写
            ctx.warn(`${file}: 内部错误，未写入改动`);
            return { content: source, changed: false };
        }
        if (!injectRuntime && overrides.size === 0) return { content: source, changed: false };

        // 保留 #! 行
        let head = '';
        if (body.startsWith('#!')) {
            const nl = body.indexOf('\n');
            head = body.slice(0, nl + 1);
            body = body.slice(nl + 1);
        }
        if (adventure) body = adventure + body;
        if (seedMap) body = `const ${RT}_seedMap = (${seedMapDisplay})(${RT});\n` + seedSearch + body;
        if (structured && body.includes(RT + '_rows(')) body = `function ${RT}_rows(value, kind) {
    if (typeof value !== "string" || !value.includes("\\n") ||
        (kind === "guide" && !/\\n§7[^\\n]+§r\\n§7[^\\n]+§r/.test(value))) return ${RT}.T(value);
    const rawtext = [];
    for (const [i, line] of value.split("\\n").entries()) {
        if (i) rawtext.push({ text:"\\n" });
        if (!line) continue;
        const bar = kind === "list" && /^((?:§[a-z0-9]|\\|)+ +§[a-z0-9])(.+)$/i.exec(line);
        if (bar && bar[1].includes("|")) rawtext.push({text:bar[1]});
        const text = bar && bar[1].includes("|") ? bar[2] : line;
        const edges = kind === "book" && /^((?:§[a-z0-9])+)(\\d+ +[^§]+)§r$/i.exec(text);
        if (edges) rawtext.push({text:edges[1]});
        const node = ${RT}.T(edges ? edges[2] : text);
        rawtext.push(...(node.rawtext || [node]));
        if (edges) rawtext.push({text:"§r"});
    }
    return { rawtext };
}
` + body;
        if (brandAdapter) body = brandAdapter + body;
        if (bakedLore) body = bakedLoreHelper(RT) + body;
        if (opts.gangTag && overrides.has(opts.gangTag.value)) {
            const key = JSON.stringify(opts.gangTag.hook);
            const shared = `globalThis[${JSON.stringify(opts.runtimeKey)}]`;
            let helper = `const ${RT}_gangTag = s => ${shared}?.[${key}]?.get(s) ?? ${opts.bakeOf ? RT + '.B(s)' : 's'};\n`;
            if (opts.gangTag.fields) helper += `const ${RT}_gangLabels = /* LFMC gang labels */ [];
${RT}[${key}] = (() => {
  const rows = new Map(${RT}_gangLabels.map(r => [r[0],r]));
  const pick = r => r[2] !== r[1] ? r[2] : r[3] || r[1];
  const labels = new Map();
  for (const [id,color] of ${JSON.stringify(opts.gangTag.palette)}) {
    const name = rows.get(id);
    for (const lang of ["EN","ES"]) for (const role of ["gang","gang_leader"]) {
      const title = rows.get(lang + "." + role), prefix = color + (role === "gang" ? "" : "★ ");
      labels.set(prefix + title[1] + " · " + name[1], prefix + pick(title) + " · " + pick(name));
    }
  }
  return labels;
})();\n`;
            if (prelude) body = helper + body;
            else prelude = helper;
        }
        if (opts.collectionTag?.fields.length) {
            if (prelude) body = collectionTagHelper(RT) + body;
            else prelude = collectionTagHelper(RT);
        }
        if (opts.equipmentTag && overrides.has(opts.equipmentTag.call)) {
            // Keep the helper outside any shared runtime upgrade. When it is
            // the sole addition, mark this module as converted as well.
            if (prelude) body = equipmentTagHelper(RT) + body;
            else prelude = equipmentTagHelper(RT);
        }
        const playerAlias = `${RT}_ChatPlayer`;
        const chatImport = (usesChatHelper || dailySite || reputationSite || hiredSite) ? `import { Player as ${playerAlias} } from "@minecraft/server";\n` : '';
        const chatAdapter = usesChatHelper ? `const ${chatHelper} = (player, message, prefix) => {
    if (typeof message !== "string" || !(player instanceof ${playerAlias})) return message;
    if (prefix && message.startsWith(prefix)) {
        const text = message.slice(prefix.length);
        const mapped = ${RT}.M(text);
        return mapped === text ? message : { rawtext: [{ text: prefix }, mapped] };
    }
    return ${RT}.M(message);
};\n` : '';
        const shopAdapter = shop ? `const ${RT}_shopRows = /* LFMC shop routes */ [];
const ${RT}_shopRoutes = new Map(${RT}_shopRows.map(([id, variants, itemKey, native]) =>
    [id, { variants: new Map(variants), itemKey, native }]));
const ${RT}_shopButton = (id, name, price) => {
    const route = ${RT}_shopRoutes.get(id);
    const authorKey = route?.variants.get(name);
    const itemKey = route?.itemKey;
    if (!authorKey && !itemKey) return name + price;
    let title = itemKey
        ? (route.native ? { translate: itemKey } : { translate: itemKey, with: [name] })
        : { text: name };
    if (authorKey) {
        const fallback = itemKey ? { rawtext: [title] } : [name];
        title = { translate: authorKey, with: fallback };
    }
    return { rawtext: [title, { text: price }] };
};\n` : '';
        const dailyImport = dailySite ? `import { PREFIX as ${RT}_dailyPrefix, valid as ${RT}_dailyValid } from "./core.js";
import { getLang as ${RT}_dailyLang } from "./i18n.js";\n` : '';
        const dailyAdapter = dailySite ? `const ${RT}_dailyKeys = new Map(/* LFMC daily reward keys */ []);
const ${RT}_dailyReward = (p, amount, streak) => {
    const key = ${RT}_dailyKeys.get(${RT}_dailyLang(p));
    if (!(p instanceof ${playerAlias}) || !key || typeof amount !== "string" || !/^\\$[0-9]+(?:,[0-9]{3})*$/.test(amount) ||
        !Number.isInteger(streak) || streak < 1 || streak > 7) return send(p, t(p, "daily.got", amount, streak));
    try {
        if (${RT}_dailyValid(p)) p.sendMessage({ rawtext: [
            { text: ${RT}_dailyPrefix },
            { translate: key, with: { rawtext: [{ text: amount }, { text: String(streak) }] } },
        ] });
    } catch { }
};\n` : '';
        const reputationImport = reputationSite ? `import { PREFIX as ${RT}_repPrefix } from "./core.js";
import { getLang as ${RT}_repLang } from "./i18n.js";\n` : '';
        const reputationAdapter = reputationSite ? `const ${RT}_repRoutes = /* LFMC reputation routes */ [[], [], []];
const [${RT}_repKeys, ${RT}_repNames, ${RT}_repGangs] = ${RT}_repRoutes.map(rows => new Map(rows));
const ${RT}_reputation = (p, f, which, delta) => {
    const name = t(p, "fac." + f);
    const lang = ${RT}_repLang(p);
    const key = ${RT}_repKeys.get(lang + ":" + which);
    if (!(p instanceof ${playerAlias}) || !key || !${JSON.stringify(btaFactions)}.includes(f) ||
        typeof delta !== "string" || !/^[+-][0-9]+$/.test(delta)) return send(p, t(p, which, name, delta));
    const route = ${RT}_repNames.get(lang + ":" + f) ?? ${RT}_repGangs.get(f);
    const label = route?.[0] === name ? { translate: route[1] } : { text: name };
    try {
        if (valid(p)) p.sendMessage({ rawtext: [
            { text: ${RT}_repPrefix },
            { translate: key, with: { rawtext: [label, { text: delta }] } },
        ] });
    } catch { }
};\n` : '';
        const hiredImport = hiredSite ? `import { PREFIX as ${RT}_hiredPrefix } from "./core.js";
import { getLang as ${RT}_hiredLang } from "./i18n.js";\n` : '';
        const hiredAdapter = hiredSite ? `const ${RT}_hiredRoutes = new Map(/* LFMC hired routes */ []);
const ${RT}_jobHired = (p, id) => {
    const name = t(p, "job." + id);
    const route = ${RT}_hiredRoutes.get(${RT}_hiredLang(p));
    const role = route?.[1].find(([job]) => job === id);
    if (!(p instanceof ${playerAlias}) || !role || typeof name !== "string") return send(p, t(p, "job.hired", name));
    const label = role[1] === name && role[2] ? { translate: role[2] } : { text: name };
    try {
        if (valid(p)) p.sendMessage({ rawtext: [
            { text: ${RT}_hiredPrefix },
            { translate: route[0], with: { rawtext: [label] } },
        ] });
    } catch { }
};\n` : '';
        const walletAdapter = walletSite ? `import { getLang as ${RT}_walletLang } from "./i18n.js";
const ${RT}_walletRoutes = /* LFMC wallet routes */ [{}, []];
const [${RT}_walletTemplates, ${RT}_walletRows] = ${RT}_walletRoutes;
const ${RT}_walletButton = (p, id) => {
    const name = itemName(p, id), language = ${RT}_walletLang(p);
    const template = ${RT}_walletTemplates[language];
    const row = ${RT}_walletRows.find(([bill]) => bill === id);
    if (!template || !row || row[language === "es" ? 2 : 1] !== name) return ${RT}.M(t(p, "wallet.break", name));
    const label = row[3] ? { translate: row[3], with: [name] } : { text: name };
    return { rawtext: [{ translate: template, with: { rawtext: [label] } }] };
};\n` : '';
        const dutySymbol = dutyProvider || dutyHud ? `const ${RT}_dutyLine = Symbol.for("lfmc.bta.on_duty");\n` : '';
        const dutyImport = dutyProvider ? `import { getLang as ${RT}_dutyLang } from "./i18n.js";\n` : '';
        const dutyProviderCode = dutyProvider ? `const ${RT}_dutyRoutes = new Map(/* LFMC duty routes */ []);
const ${RT}_dutyProvider = (p, id) => {
    const name = t(p, "job." + id);
    const row = { text: "§b" + t(p, "job.on_duty", name), prio: 1 };
    const route = ${RT}_dutyRoutes.get(${RT}_dutyLang(p));
    const role = route?.[1].find(([job]) => job === id);
    if (role && typeof name === "string") {
        const label = role[1] === name && role[2] ? { translate: role[2] } : { text: name };
        row[${RT}_dutyLine] = [
            { text: "§b" }, { translate: route[0], with: { rawtext: [label] } },
        ];
    }
    return row;
};\n` : '';
        const wantedSymbol = wantedHud ? `const ${RT}_wantedLine = Symbol.for("lfmc.bta.wanted.up");\n` : '';
        const wantedImport = wantedSite ? `import { getLang as ${RT}_wantedLang } from "./i18n.js";\n` : '';
        const wantedCode = wantedSite ? `const ${RT}_wantedRoutes = new Map(/* LFMC wanted routes */ []);
const ${RT}_wantedUp = (p, level, reason) => {
    const stars = "★".repeat(level);
    const name = reason ? t(p, "crime." + reason) : "";
    const text = t(p, "wanted.up", stars) + (reason ? " §7(" + name + ")" : "");
    const route = ${RT}_wantedRoutes.get(${RT}_wantedLang(p));
    if (!route) return notify(p, text, 4, 9);
    const raw = [{ translate: route[0], with: { rawtext: [{ text: stars }] } }];
    if (reason) {
        const row = route[1].find(([id]) => id === reason);
        const label = row?.[1] === name && row[2] ? { translate: row[2] } : { text: name };
        raw.push({ text: " §7(" }, label, { text: ")" });
    }
    return notify(p, text, 4, 9, raw);
};\n` : '';
        const dutyHudCode = dutyHud ? `const ${RT}_dutyBar = (lines, captured) => {
    if (!captured.length) return ${RT}.M(lines.join("\\n"));
    const rawtext = [];
    const append = group => {
        const mapped = ${RT}.M(group.join("\\n"));
        if (typeof mapped === "string") rawtext.push({ text: mapped });
        else rawtext.push(...mapped.rawtext);
    };
    let start = 0;
    for (const [index, label] of captured) {
        if (index > start) {
            if (start > 0) rawtext.push({ text: "\\n" });
            append(lines.slice(start, index));
        }
        if (index > 0) rawtext.push({ text: "\\n" });
        rawtext.push(...label);
        start = index + 1;
    }
    if (start < lines.length) {
        rawtext.push({ text: "\\n" });
        append(lines.slice(start));
    }
    return { rawtext };
};\n` : '';
        const content = head + oreImport + chatImport + dailyImport + reputationImport + hiredImport + dutyImport + wantedImport + (prelude ? `// ---- i18n runtime (auto-generated) ----\n${prelude}// ---- end i18n runtime ----\n` : '') + oreAdapter + chatAdapter + shopAdapter + dailyAdapter + reputationAdapter + hiredAdapter + walletAdapter + dutySymbol + dutyProviderCode + wantedSymbol + wantedCode + dutyHudCode + body;
        return { content, changed: true, stats: { overrides: overrides.size, exact: exact.length, patterns: patterns.length, tables: tableEntries }, deferredTopics, trackerFields, soldierForms: !!soldierForms, dailyKeys, reputationKeys, factionKeys, gangKeys, hiredKeys, walletKeys, dutyKeys, wantedKeys, shopIds: shop?.ids, shopNames: [...shopNames.values()], rtName: RT, keyBaseWord: keyBase('word') };
    }

    /**
     * 已转换脚本：把注入的运行时换成当前版本（修复旧运行时的问题），登记的文字和改写过的代码不动。
     * 返回新内容；不是转换过的脚本或已是最新时返回 null。
     */
    function upgradeRuntime(txt) {
        const START = '// ---- i18n runtime (auto-generated) ----\n';
        const i = txt.indexOf(START);
        if (i < 0) return null;
        const from = i + START.length;
        const head = /^const ([A-Za-z_$][\w$]*) = \(\(\) => \{\n  const g = globalThis, K = ("(?:[^"\\]|\\.)*");/.exec(txt.slice(from, from + 400));
        if (!head) return null;
        const rt = head[1];
        let key;
        try { key = JSON.parse(head[2]); } catch (e) { return null; }
        const endMark = txt.indexOf('// ---- end i18n runtime ----', from);
        if (endMark < 0) return null;
        let to = txt.indexOf(`\n${rt}.reg(`, from);
        for (const fn of ['regForm', 'regFormLocales', 'regNumbered', 'regIds', 'keep', 'bake']) {
            const to2 = txt.indexOf(`\n${rt}.${fn}(`, from);
            if (to2 >= 0 && to2 < endMark && (to < 0 || to2 < to)) to = to2;
        }
        to = to >= 0 && to < endMark ? to + 1 : endMark;
        const fresh = buildRuntime(rt, key);
        if (txt.slice(from, to) === fresh) return null;
        return txt.slice(0, from) + fresh + txt.slice(to);
    }
    NS.upgradeRuntime = upgradeRuntime;
    NS.collectScriptInfo = collectScriptInfo;

    // #227: recognize paired dialogue translators first. An unimported filename
    // (or a "locales" directory) alone is not evidence of a private dictionary.
    NS.offlineLanguageFiles = function (root, modules, files, infos) {
        const translators = new Set(), helpers = new Set();
        for (const file of files) {
            if (!file.startsWith(root + 'scripts/')) return [];
            const body = infos.get(file)?.ast?.body;
            if (!body) return [];
            const exports = body.filter(n => n.type.startsWith('Export'));
            const pair = (a, b) => exports.length === 2 && [a, b].every(name =>
                exports.some(n => n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === name));
            if (pair('protectProperNames', 'enforceProperNamesInOutput')) helpers.add(file);
            if (!pair('translateInput', 'translateOutput')) continue;
            const rows = body.flatMap(n => n.kind === 'const' ? n.declarations : [])
                .find(d => d.id.name === 'DIALOGUE_DATA')?.init?.elements;
            if (rows?.length && rows.every(r => r?.properties?.length === 3 &&
                ['s', 'v', 'd'].every(k => r.properties.some(p => propKey(p) === k &&
                    (k === 'd' ? typeof p.value.value === 'boolean' : isStr(p.value)))))) translators.add(file);
        }
        if (!translators.size) return [];

        // Trace every script entry, including re-exports and literal import().
        // Ambiguous, missing or computed dependencies keep the normal extraction.
        const pending = [], reachable = new Set(), scripts = root + 'scripts/';
        for (const mod of modules) {
            if (mod?.type !== 'script') continue;
            if (typeof mod.entry !== 'string' || (mod.language && mod.language !== 'javascript')) return [];
            const file = root + mod.entry;
            if (!files.has(file)) return [];
            pending.push(file);
        }
        if (!pending.length) return [];
        const resolve = (file, spec) => {
            if (typeof spec !== 'string' || !/^\.\.?\//.test(spec)) return;
            const parts = file.slice(scripts.length).split('/');
            parts.pop();
            for (const part of spec.split('/')) {
                if (part === '.') continue;
                if (part === '..') {
                    if (!parts.length) return;
                    parts.pop();
                } else if (!part || /[\\%?#]/.test(part)) return;
                else parts.push(part);
            }
            const path = scripts + parts.join('/');
            const matches = [path, path + '.js', path + '.mjs'].filter(p => files.has(p));
            if (matches.length === 1) return matches[0];
        };
        while (pending.length) {
            const file = pending.pop();
            if (reachable.has(file)) continue;
            reachable.add(file);
            let unknown = false;
            walk(infos.get(file).ast, n => {
                if (n.type === 'ImportDeclaration' || n.type === 'ImportExpression' ||
                    (n.source && (n.type === 'ExportAllDeclaration' || n.type === 'ExportNamedDeclaration'))) {
                    const spec = n.source.value;
                    if (/^@minecraft\/[\w-]+$/.test(spec)) return;
                    const target = resolve(file, spec);
                    if (target) pending.push(target);
                    else unknown = true;
                }
                if ((n.type === 'CallExpression' || n.type === 'NewExpression') &&
                    ['require', 'eval', 'Function'].includes(n.callee.name || propName(n.callee))) unknown = true;
            });
            if (unknown) return [];
        }
        const offline = [...translators].filter(file => !reachable.has(file));
        for (const file of offline.slice()) {
            for (const imp of infos.get(file).ast.body) {
                if (imp.type !== 'ImportDeclaration' || !imp.specifiers.some(s => s.imported?.name === 'protectProperNames')) continue;
                const target = resolve(file, imp.source.value);
                if (helpers.has(target) && !reachable.has(target) && !offline.includes(target)) offline.push(target);
            }
        }
        return reachable.size + offline.length === files.size ? offline : [];
    };

    // #222: paired source rows and parallel arrays indexed by the author's language switch.
    // Require the entry point, consumer and all pure data modules. A lang_*.js name alone is not evidence.
    NS.indexedLanguageFiles = function (entry, infos) {
        const body = infos.get(entry)?.ast?.body;
        if (!body || !body.some(n => n.type === 'ImportDeclaration' && n.source.value === './lang_xk.js')) return [];
        const fn = name => body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
        const binding = name => body.flatMap(n => n.declarations || []).find(d => d.id.name === name)?.init;
        const contains = (node, test) => {
            let found = false;
            if (node) walk(node, n => { if (test(n)) found = true; });
            return found;
        };
        const calls = (node, name) => contains(node, n => n.type === 'CallExpression' && n.callee.name === name);
        const tr = fn('tr'), build = fn('buildXl');
        if (!calls(tr, 'xl') || !calls(tr, 'buildEnRx') || !calls(fn('xl'), 'buildXl') ||
            !contains(binding('buildEnRx'), n => n.type === 'MemberExpression' && n.object.name === 'EN' && propName(n) === 'map')) return [];
        const indexed = (name, key) => contains(build, n => n.type === 'MemberExpression' && n.computed &&
            n.object.name === name && n.property.name === key);
        if (!indexed('XL', 'code') || !indexed('XK', 'i') || !indexed('tbl', 'i')) return [];
        const languages = ['ES', 'TW', 'JA', 'PT'], xl = binding('XL');
        if (xl?.type !== 'ObjectExpression' || xl.properties.length !== languages.length ||
            !languages.every(id => xl.properties.some(p => !p.computed && p.key?.name === id.toLowerCase() && p.value?.name === id))) return [];
        const files = [];
        let length;
        for (const id of ['EN', 'XK', ...languages]) {
            const name = 'lang_' + id.toLowerCase() + '.js';
            const imp = body.find(n => n.type === 'ImportDeclaration' && n.source.value === './' + name);
            const spec = imp?.specifiers[0];
            if (spec?.imported?.name !== id || spec.local.name !== id || imp.specifiers.length !== 1) return [];
            const file = entry.slice(0, entry.lastIndexOf('/') + 1) + name;
            const data = infos.get(file)?.ast?.body;
            if (data?.length !== 1 || data[0].type !== 'ExportNamedDeclaration') return [];
            const decl = data[0].declaration;
            if (decl?.kind !== 'const' || decl.declarations.length !== 1 || decl.declarations[0].id.name !== id) return [];
            const rows = decl.declarations[0].init?.elements;
            if (!rows?.length) return [];
            if (id === 'EN') {
                if (!rows.every(r => r?.elements?.length === 2 && r.elements.every(isStr))) return [];
            } else {
                length ??= rows.length;
                if (rows.length !== length || !rows.every(isStr)) return [];
            }
            files.push(file);
        }
        return files;
    };

    // #173. Verify the producer and the RP slices together. Only this protocol
    // guarantees that the name slot and the variable skill tail have these bounds.
    NS.skillHudSite = function (folder, infos, gauge, life, ui) {
        const screen = JSON.stringify(ui);
        if (!screen.includes('"$rname":"((\'%.346s\'*$atext) - (\'%.310s\'*$atext))"') ||
            !screen.includes('"$skill_text":"($atext - (\'%.605s\'*$atext))"') ||
            !gauge.includes('const MARKER = "JKHUD"') || !gauge.includes('function utf8Len(ch)') ||
            !gauge.includes('bannerFields(player) + rouletteFields(player) + hpFields(player) + armorFields(player) + targetFields(player) + jfix(skillLineText.get(player.id) ?? "")') ||
            !gauge.includes('player.onScreenDisplay.setTitle(text,') || !life.includes('skillLineText.set(player.id,') ||
            !life.includes('rbytes(st.label ?? ROULETTE_NAMES[at(0)] ?? "", 36)')) return null;
        const file = folder + 'system/ce_gauge.js', producer = folder + 'system/player_lifecycle.js';
        const tree = infos.get(producer)?.ast;
        const wheel = tree?.body.flatMap(n => n.declarations || []).find(d => d.id.name === 'ROULETTE_NAMES')?.init;
        if (wheel?.type !== 'ObjectExpression' || !wheel.properties.length ||
            !wheel.properties.every(p => /^\w+$/.test(propKey(p) || '') && isStr(p.value))) return null;
        const rolls = wheel.properties.map(p => [propKey(p), p.value.value]);
        const names = new Set(), spirits = new Set();
        let prefix;
        walk(tree, n => {
            if (n.type === 'AssignmentExpression' && n.left.object?.name === 'st' && propName(n.left) === 'label' && isStr(n.right)) {
                rolls.push(['label', n.right.value]);
            }
            if (n.type === 'TemplateLiteral' && n.expressions.length === 1 && n.expressions[0].name === 'skillNameDisplay' &&
                /^§.\w+:$/.test(n.quasis[0].value.cooked) && !n.quasis[1].value.cooked) prefix = n.quasis[0].value.cooked;
            if (isStr(n) && /^§./.test(n.value) && !n.value.includes('\n') &&
                (n.parent.type === 'ConditionalExpression' || n.parent.left?.name === 'skillNameDisplay')) names.add(n.value);
        });
        for (const path of ['system/dispatch.js', 'combat/taijutsu.js', 'techniques/jurei_sousutu.js']) {
            const ast = infos.get(folder + path)?.ast;
            if (!ast) continue;
            const spirit = path.startsWith('techniques/');
            walk(ast, n => {
                if (n.type !== 'ObjectExpression' || !n.properties.some(p => propKey(p) === (spirit ? 'grade' : 'cost'))) return;
                const name = n.properties.find(p => propKey(p) === 'name')?.value;
                if (isStr(name)) (spirit ? spirits : names).add(name.value);
            });
        }
        if (!names.size) return null;
        return { file, producer, rolls, names, spirits, prefix };
    };

    // Emitted only next to the matching title sink. The original packet remains
    // the cache key. Never run a fuzzy lookup on the protocol, cooldown or player text.
    function skillHudRenderer({ names, spirits, rolls, mode, cost, prefix, prefixKey }) {
        const skills = new Map(names), summons = new Map(spirits), wheel = new Map(rolls);
        const literal = text => ({ text });
        const label = (map, s) => map.has(s) ? { translate: map.get(s) } : literal(s);
        function name(s) {
            if (skills.has(s)) return label(skills, s);
            if (s.startsWith('§f') && skills.has(s.slice(2))) return { rawtext: [literal('§f'), label(skills, s.slice(2))] };
            if (prefix && s.startsWith(prefix) && skills.has(s.slice(prefix.length))) {
                return { rawtext: [literal(prefix.slice(0, 2)), { translate: prefixKey }, label(skills, s.slice(prefix.length))] };
            }
            const spirit = /^§d(.+)§f×§e(\d+)$/.exec(s);
            if (spirit && summons.has(spirit[1])) return { rawtext: [literal('§d'), label(summons, spirit[1]), literal('§f×§e' + spirit[2])] };
            return literal(s);
        }
        return text => {
            if (!text.startsWith('JKHUD')) return text;
            let bytes = 0, i = 0, start, end;
            for (const ch of text) {
                bytes += utf8Len(ch);
                i += ch.length;
                if (bytes === 310) start = i;
                if (bytes === 346) end = i;
                if (bytes >= 605) break;
            }
            if (!start || !end || bytes !== 605) return text;
            const slot = text.slice(start, end), line = text.slice(i);
            const rawtext = wheel.has(slot) ?
                [literal(text.slice(0, start)), label(wheel, slot), literal(text.slice(end, i))] : [literal(text.slice(0, i))];
            const normal = /^§r\[(.*?)§f\](\[§(?:a0|c[\d.]+s)§f\])(?: §f\(Cursed Energy cost: §6 (-?[\d.]+)§f\))?/.exec(line);
            const melee = /^\[(.*?)§f \(Cursed Energy cost:§6 (-?[\d.]+)§f\) §r\] /.exec(line);
            if (normal) {
                rawtext.push(literal('§r['), name(normal[1]), literal('§f]' + normal[2]));
                if (normal[3] != null) rawtext.push({ translate: cost, with: { rawtext: [literal(normal[3])] } });
                if (line.length > normal[0].length) rawtext.push(literal(line.slice(normal[0].length)));
            } else if (melee) {
                rawtext.push(literal('['), { translate: mode, with: { rawtext: [name(melee[1]), literal(melee[2])] } }, literal('§r] '));
                const [tag, ...rest] = line.slice(melee[0].length).split('  ');
                if (tag) rawtext.push(label(skills, tag));
                if (rest.length) rawtext.push(literal('  ' + rest.join('  ')));
            } else if (line) {
                const [tag, ...rest] = line.split('  ');
                rawtext.push(label(skills, tag));
                if (rest.length) rawtext.push(literal('  ' + rest.join('  ')));
            }
            return rawtext.some(n => n.translate || n.rawtext) ? { rawtext } : text;
        };
    }

    NS.patchSkillHud = function (gauge, routes) {
        const sink = /player\.onScreenDisplay\.setTitle\((\w+)\.M\(text\),/;
        const rt = gauge.match(sink)?.[1];
        if (!rt || gauge.includes(rt + '_skillHud') || !gauge.includes('// ---- end i18n runtime ----')) return gauge;
        const helper = `const ${rt}_skillHud = (${skillHudRenderer})(${JSON.stringify(routes)});\n`;
        return gauge.replace(sink, () => `player.onScreenDisplay.setTitle(${rt}_skillHud(text),`)
            .replace('// ---- end i18n runtime ----', m => helper + m);
    };

    NS.collectionEntityNames = function (ast, bases, ui) {
        if (!ui.includes('export function openItem(') || !ui.includes('BRAINROTS[it[0]]') ||
            !ui.includes('b.name') || !bases.includes('.spawnEntity("bh:" + item[0],')) return null;
        const exported = ast.body.flatMap(n => n.declaration?.declarations || []);
        const rows = exported.find(d => d.id.name === 'BRAINROTS')?.init;
        const order = exported.find(d => d.id.name === 'ORDER')?.init?.elements;
        if (rows?.type !== 'ObjectExpression' || !order?.length || rows.properties.length !== order.length) return null;
        const names = new Map();
        for (const [i, p] of rows.properties.entries()) {
            if (p.value?.type !== 'ObjectExpression' || !isStr(order[i]) || propKey(p) !== order[i].value) return null;
            const field = key => p.value.properties.find(q => propKey(q) === key)?.value;
            const id = field('id'), name = field('name');
            if (!isStr(id) || id.value !== propKey(p) || !isStr(name) || names.has(name.value) ||
                !isStr(field('blurb')) || !field('tier') || !field('income') || !field('price')) return null;
            names.set(name.value, 'entity.bh:' + id.value + '.name');
        }
        return names;
    };

    // #203: trace the collection's pure label builders, not the underlying
    // config, player record or entity selectors. Only the final reads of
    // the names go through this helper. Guards still see the author's data.
    NS.collectionTagSites = function (folder, infos, names) {
        const get = id => infos.get(folder + id + '.js')?.ast;
        const fn = (file,id) => get(file)?.body.map(n => n.declaration || n)
            .find(n => n.type === 'FunctionDeclaration' && n.id?.name === id);
        const vars = body => body.flatMap(n => (n.declaration || n).declarations || []);
        const local = (body,name) => vars(body).find(d => d.id.name === name)?.init;
        const builder = fn('state','tagFor'), sign = fn('bases','baseSignText'), signs = fn('bases','updateSigns');
        if (!builder || !sign || !signs || !fn('bases','ensureLabel') || !get('econ') || !get('carry') || !get('belt')) return;
        const body = builder.body.body;
        const imports = (source, names) => get('state').body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === source && names.every(key => n.specifiers.some(s => s.imported?.name === key && s.local.name === key)));
        if (!imports('./config.js',['BRAINROTS','RARITY']) || !imports('./econ.js',['MUTS'])) return;
        const table = (name,source) => {
            const v = local(body,name);
            return v?.type === 'MemberExpression' && v.computed && v.object.name === source && v.property;
        };
        const item = table('b','BRAINROTS'), rarity = table('r','RARITY'), mutation = table('m','MUTS');
        const index = (n,i) => n?.type === 'MemberExpression' && n.computed && n.object.name === 'item' && n.property.value === i;
        if (builder.params[0]?.name !== 'item' || !index(item,0) || !index(mutation,1) ||
            propName(rarity) !== 'tier' || rarity.object.name !== 'b') return;
        const result = new Map();
        const plan = id => {
            const file = folder + id + '.js';
            if (!result.has(file)) result.set(file,{file, fields:[], edits:new Map(), writes:new Set()});
            return result.get(file);
        };
        const state = plan('state'), base = plan('bases'), carry = plan('carry');
        const config = folder + 'config.js';
        for (const [text,entity] of names) state.fields.push(['item.' + entity.slice('entity.bh:'.length,-5), text, config]);
        for (const [file,name,group] of [['config','RARITY','rarity'],['econ','MUTS','mutation']]) {
            const rows = local(get(file).body,name);
            if (rows?.type !== 'ArrayExpression') return;
            for (const [i,row] of rows.elements.entries()) {
                const v = row?.properties?.find(p=>propKey(p)==='name')?.value;
                if (!isStr(v)) return;
                if (v.value) state.fields.push([group + '.' + i,v.value,folder + file + '.js']);
            }
        }
        const refs = {b:['item','b.id'], r:['rarity','b.tier'], m:['mutation','item[1]']};
        const rates = new Map();
        walk(builder.body, n => {
            if (isStr(n) && /^\/[a-z]+$/i.test(n.value) && n.parent.right === n && n.parent.parent.type === 'ReturnStatement')
                rates.set(n,n.value);
            if (propName(n) !== 'name' || !Object.hasOwn(refs,n.object.name) ||
                n.parent.type !== 'BinaryExpression' || n.parent.operator !== '+') return;
            const [id,index] = refs[n.object.name];
            state.edits.set(n,{id, index});
        });
        if (new Set([...state.edits.values()].map(x=>x.id)).size !== 3) return;
        if (new Set(rates.values()).size === 1) {
            state.fields.push(['rate',rates.values().next().value]);
            for (const n of rates.keys()) state.edits.set(n,{id:'rate'});
        }
        const add = (site, id, node, count) => {
            const parts = isStr(node) ? [{lit:node.value}] : node && flattenConcat(node);
            if (!parts || parts.some(p=>p.prefixExpression)) return false;
            const args = parts.filter(p=>!('lit' in p)).map(p=>p.expr || p.prefixNode);
            if (args.length !== count) return false;
            site.edits.set(node,{id, args});
            site.fields.push([id,partsToValue(parts),site.file]);
            return true;
        };
        const lines = sign.body.body, status = local(lines,'st');
        const free = lines.find(n=>n.type === 'IfStatement')?.consequent?.argument;
        const title = signs.body.body.map(n=>n.expression).find(n=>n?.callee?.name==='ensureLabel' && isStr(n.arguments[2]));
        if (status?.type !== 'ConditionalExpression' || status.alternate.type !== 'ConditionalExpression' ||
            !add(base,'free',free,0) || !add(base,'offline',status.consequent,0) ||
            !add(base,'locked',status.alternate.consequent,1) || !add(base,'open',status.alternate.alternate,0) ||
            !add(base,'occupied',lines.at(-1)?.argument,6) || !add(base,'title',title?.arguments[2],0)) return;
        const args = base.edits.get(lines.at(-1).argument).args;
        if (propName(args[1]) !== 'n' || args[1].object.name !== 'd' || args[5].name !== 'st') return;
        let unsafe = false, signUsed = false, cached = false;
        const uses = new Set();
        for (const [file,info] of infos) {
            if (!file.startsWith(folder) || !info.ast) continue;
            const own = info.ast.body.some(n=>n.type === 'ImportDeclaration' && n.source.value === './state.js' &&
                n.specifiers.some(s=>s.type === 'ImportNamespaceSpecifier' && s.local.name === 'S'));
            walk(info.ast, n => {
                if (propName(n) === 'tagFor' && !uses.has(n)) unsafe = true;
                if (n.type === 'Identifier' && n.name === 'tagFor' && n !== builder.id && !uses.has(n.parent)) unsafe = true;
                if (n.type === 'Identifier' && n.name === 'baseSignText' && n !== sign.id) {
                    const call = n.parent, destination = call.parent;
                    if (call.callee === n && destination?.callee?.name === 'ensureLabel' && destination.arguments[2] === call)
                        signUsed = true;
                    else unsafe = true;
                }
                if (propName(n) !== 'nameTag') return;
                const assign = n.parent, value = assign.right;
                if (assign.operator !== '=' || assign.left !== n) { unsafe = true; return; }
                const site = result.get(file);
                if (site === base && n.object.name === 'found' && value.name === 'text') {
                    cached = true;
                    site.writes.add(value);
                    return;
                }
                const call = site === carry ? flattenConcat(value)?.[0]?.prefixNode : value;
                if (!own || call?.type !== 'CallExpression' || propName(call.callee) !== 'tagFor' || call.callee.object.name !== 'S' ||
                    !(site === base || site === carry || file === folder + 'belt.js')) { unsafe = true; return; }
                if (site === carry && (!add(carry,'carried',value,2) || propName(carry.edits.get(value).args[1]) !== 'name')) {
                    unsafe = true;
                    return;
                }
                uses.add(call.callee);
                (site || plan('belt')).writes.add(value);
            });
        }
        if (!signUsed || !cached || carry.writes.size !== 1 || base.writes.size < 2 || !result.has(folder + 'belt.js')) return;
        if (unsafe) for (const site of result.values()) {
            site.edits.clear();
            site.fields.length = 0;
            site.identity = true;
        }
        return result;
    };

    function collectionTagHelper(rt) {
        return `const ${rt}_collectionLabels = /* LFMC collection labels */ [];
const ${rt}_tag = (id, source, ...args) => {
  const row = ${rt}_collectionLabels.find(r => r[0] === id);
  if (!row || (source != null && row[1] !== source)) return source;
  const value = row[1] === row[2] && row.length > 3 ? row[3] : row[2];
  return args.length ? value.replace(/%(\\d+)\\$s/g, (_, n) => args[n-1]) : value;
};\n`;
    }

    NS.coloredChatPrefix = coloredChatPrefix;
    NS.btaDailySite = btaDailySite;
    NS.btaHiredSite = btaHiredSite;
    NS.btaWalletSite = btaWalletSite;
    NS.btaDutyProvider = btaDutyProvider;
    NS.btaDutyHud = btaDutyHud;
    NS.btaWantedSite = btaWantedSite;

    // BTA6 2.7.0: a citizen's name can be arbitrary. Mark only these two sends,
    // after extraction, so the original name read and random draw stay in place.
    NS.patchBtaNpcChat = (core, life, traffic, dictionary, owns) => {
        const prefix = '"§6[§cBTA§6]§r "';
        const rt = /const (\w+)_playerChat = \(player, message, prefix\) => \{/.exec(core)?.[1];
        if (!rt || !core.includes(`export const PREFIX = ${prefix};`)) return null;
        const helper = `${rt}_playerChat`;
        const dispatch = `export function send(p, text) { try { if (valid(p)) p.sendMessage(${helper}(p, (PREFIX + text), ${prefix})); } catch { } }`;
        const map = `const mapped = ${rt}.M(text);`;
        const unique = s => core.includes(s) && core.indexOf(s) === core.lastIndexOf(s);
        if (!unique(dispatch) || !unique(map)) return null;
        const marker = '"lfmc:bta:npc"';
        const mark = (script, horn) => {
            const call = horn ? 'send(p, "§7" + (ob.nameTag || "") + ": §f" + pick(hornLines[l]))'
                : 'send(p, "§e" + name + ": §f" + line)';
            if (!script?.includes(call) || script.indexOf(call) !== script.lastIndexOf(call)) return script;
            let ast;
            try { ast = parse(script); } catch { return script; }
            const imported = (from, name) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === from &&
                n.specifiers.some(sp => sp.imported?.name === name && sp.local.name === name));
            if (!imported('./core.js', 'send') ||
                !(horn ? imported('./core.js', 'pick') : imported('./dialogue.js', 'lineFor'))) return script;
            const owner = ast.body.find(n => horn
                ? n.type === 'FunctionDeclaration' && n.id.name === 'hornReact'
                : n.type === 'ExpressionStatement' && script.startsWith('world.afterEvents.playerInteractWithEntity.subscribe(', n.start) &&
                    script.slice(n.start, n.end).includes('emit("talkedTo", p, e)'));
            if (!owner) return script;
            const body = script.slice(owner.start, owner.end);
            if (horn ? !body.includes('const l = p.getDynamicProperty("sando:lang") === "es" ? "es" : "en";')
                : !body.includes('const name = (e.nameTag || t(p, "role.citizen")).replace(/§./g, "");') ||
                  !body.includes('const line = level(p) >= 2 ? t(p, "talk.wanted") : (Math.random() < 0.15 ? t(p, "talk." + randInt(1, LINES)) : lineFor(p, e));')) return script;
            let found = false, shadow = false;
            walk(owner, n => {
                if (n.type === 'Identifier' && (n.name === 'send' || n.name === (horn ? 'pick' : 'lineFor')) &&
                    (n.parent.type !== 'CallExpression' || n.parent.callee !== n)) shadow = true;
                if (n.type === 'CallExpression' && n.callee.name === 'send' && script.slice(n.start, n.end) === call) found = true;
            });
            return found && !shadow ? script.replace(call, () => call.slice(0, -1) + ', ' + marker + ')') : script;
        };
        const talk = mark(life, false), horn = mark(traffic, true);
        if (talk === life && horn === traffic) return null;
        // Preserve existing successful mappings. The generic folded comparison
        // can drop the cross on the short English "Vet", so keep it as text.
        const vets = dictionary?.includes('"role.vet": "Vet"')
            ? [...dictionary.matchAll(/\["Vet","(script\.i18n\.str(?:_\d+)?)"\]/g)] : [];
        const vetKey = vets.length === 1 && owns(vets[0][1]) ? JSON.stringify(vets[0][1]) : 'null';
        const patched = core.replace(dispatch, () => dispatch.replace(prefix, prefix + ', arguments[2] === ' + marker))
            .replace(`const ${helper} = (player, message, prefix)`, `const ${helper} = (player, message, prefix, npc)`)
            .replace(map, () => `${map}
        if (npc) {
            const cut = text.lastIndexOf(": §f");
            if (cut >= 2) {
                const who = text.slice(2, cut);
                const vet = who === "✚ Vet" || who === "§a✚ Vet";
                const line = ${rt}.M(text.slice(cut + 4));
                const entry = line?.rawtext?.length === 1 && line.rawtext[0];
                if (entry?.translate?.startsWith("script.") && !entry.with &&
                    (vet || !mapped?.rawtext?.some(n => n.translate === entry.translate))) {
                    const head = [{ text: prefix }];
                    const key = ${vetKey};
                    if (vet && key) head.push({ text: text.slice(0, cut - 3) }, { translate: key }, { text: ": §f" });
                    else head.push({ text: text.slice(0, cut + 4) });
                    return { rawtext: [...head, line] };
                }
            }
        }`);
        return [patched, talk, horn];
    };
    // These BTA6 2.7.0 place nodes share historical keys with other dictionary
    // fields. Reuse the checked registrations only after the runtime verifies
    // a typed place record and its backing block.
    const btaPlaceNames = [
        ['bank', 'destination', [['Bank', 'script.i18n.str_393'], ['Banco', 'script.i18n.str_1319']]],
        ['police', 'police', [['Police Station', 'script.i18n.str_989'], ['Comisaría', 'script.i18n.str_1663']]],
    ];
    // #201. Typed default names found in the 2.7.0 world. The home label
    // belongs to place.home, not the identically worded match scoreboard.
    const btaMapDefaults = [
        ['stadium', 'stadium', [['Stadium', 'script.i18n.str_752'], ['Estadio', 'script.i18n.str_1667']]],
        ['airport', 'airport', [['Airport', 'script.i18n.str_757'], ['Aeropuerto', 'script.i18n.str_1672']]],
        ['hotel', 'destination', [['Hotel', 'script.i18n.str_990']]],
        ['beach', 'destination', [['Beach', 'script.i18n.str_992'], ['Playa', 'script.i18n.str_1883']]],
        ['downtown', 'city', [['Downtown', 'script.i18n.str_993'], ['Centro', 'script.i18n.str_1884']]],
        ['home', 'destination', [['Home', 'script.i18n.str_995'], ['Casa', 'script.i18n.str_1407']]],
    ];

    function patchBtaPlaces(scripts, ownKey) {
        const { dictionary, phone, hud, missions } = scripts;
        if (![dictionary, phone, hud, missions].every(text => typeof text === 'string') ||
            [dictionary, phone, hud, missions].some(text => text.includes('__lfmcPlace'))) return null;
        const declared = ([id, , names]) => names.every(([name]) =>
            dictionary.includes(JSON.stringify('place.' + id) + ': ' + JSON.stringify(name)));
        if (!btaPlaceNames.every(declared)) return null;
        const places = btaPlaceNames.concat(btaMapDefaults.filter(declared));
        const routes = places.map(([id, type, names]) => [id, [type,
            names.map(([name, key]) => [name, ownKey(key) && dictionary.includes(JSON.stringify([name, key])) ? key : null])]]);

        const replace = (text, before, after) => {
            const at = text.indexOf(before);
            if (at < 0 || text.indexOf(before, at + before.length) >= 0) return null;
            return text.slice(0, at) + after + text.slice(at + before.length);
        };
        const rewrite = (text, changes) => {
            for (const [before, after] of changes) {
                text = replace(text, before, after);
                if (text == null) return null;
            }
            return text;
        };
        const rtFor = (text, next) => {
            const name = /const (\w+) = \(\(\) => \{/.exec(text)?.[1];
            return name ? next(name) : null;
        };

        // Only the map selection sends this confirmation. Both author languages
        // use the same one-slot text, so keep the original t() evaluation and
        // the existing {0} language entries, including on a missed lookup.
        const confirmation = text => {
            const select = 'const z = all[r.selection]; setWaypoint(p, z); ';
            const templates = [...dictionary.matchAll(/"map\.set": ("[^"\\{}\r\n]*\{0\}[^"\\{}\r\n]*")/g)];
            if (templates.length !== 2 || templates[0][1] !== templates[1][1] ||
                !text.includes('import { valid, send, sound, fmt, showForm, pget, pset, hdist, HOOKS, compass } from "./core.js";')) return text;
            const patched = replace(text, select + 'send(p, t(p, "map.set", z.name));',
                select + '__lfmcPlaceConfirm(p, t(p, "map.set", z.name), z);');
            if (!patched) return text;
            return `import { Player as __lfmcPlacePlayer } from "@minecraft/server";
import * as __lfmcPlaceCore from "./core.js";
import { __lfmcPlaceLine, __lfmcPlaceRow } from "./i18n.js";
function __lfmcPlaceConfirm(p, text, z) {
    let line;
    try {
        if (p instanceof __lfmcPlacePlayer && typeof __lfmcPlaceCore.PREFIX === "string")
            line = __lfmcPlaceRow(p, text, 0, z, ${templates[0][1]})[__lfmcPlaceLine];
    } catch { }
    if (!line?.[1].translate) return send(p, text);
    try {
        if (valid(p)) p.sendMessage({ rawtext: [{ text: __lfmcPlaceCore.PREFIX }, ...line] });
    } catch { }
}
` + patched;
        };

        const newPhone = rtFor(phone, rt => rewrite(phone, [
            ['list.map((z) => ({ name: z.name, x: z.x, y: z.y, z: z.z, label:',
                'list.map((z) => ({ name: z.name, x: z.x, y: z.y, z: z.z, [__lfmcPlaceSource]: z, label:'],
            [`${rt}.T(z.name),${rt}.T(z.label),${rt}.T(Math.round(hdist(p.location, z)))`,
                `__lfmcPlaceMapLabel(p, z, ${rt}.T),${rt}.T(z.label),${rt}.T(Math.round(hdist(p.location, z)))`],
        ]));
        const newHud = !hud.includes('const wp = gps.get(p.id); if (!wp || !valid(p)) return undefined;') ? null : rewrite(hud, [
            ['return { text: t(p, "hud.arrived", wp.name), prio: 2 };',
                'return __lfmcPlaceRow(p, t(p, "hud.arrived", wp.name), 2, wp, t(p, "hud.arrived"));'],
            ['return { text: `§b${arrowFor(p, wp)} §f${wp.name} §7${d}m`, prio: 2 };',
                'const lead = `§b${arrowFor(p, wp)} §f`, tail = ` §7${d}m`;\n  return __lfmcPlaceRow(p, lead + wp.name + tail, 2, wp, lead + "{0}" + tail);'],
        ]);
        const escort = btaSingleSlotSites.find(site => site.escort);
        const newMissions = !missions.includes(escort.entry) ? null : rewrite(missions, [
            ['if (g) return { ...g, name: z.name };', 'if (g) return { ...g, name: z.name, [__lfmcPlaceSource]: z };'],
            ['return { x: z.x, y: z.y, z: z.z, name: z.name };',
                'return { x: z.x, y: z.y, z: z.z, name: z.name, [__lfmcPlaceSource]: z };'],
        ]);
        if (!newPhone || !newHud || !newMissions || !newMissions.includes(btaEscortProvider) ||
            newMissions.indexOf(btaEscortProvider) !== newMissions.lastIndexOf(btaEscortProvider) ||
            newMissions.includes(escort.langImport) || !btaEscortCapture.test(newHud)) return null;

        // Install one provider and one HUD consumer. The language writer supplies the sentence routes later.
        const [missionDisplay, hudDisplay] = patchBtaEscort(newMissions, newHud, escort, null, true);
        const source = `
export const __lfmcPlaceSource = Symbol("LFMC source place");
export const __lfmcPlaceLine = Symbol("LFMC place display line");
const __lfmcPlaceRoutes = new Map(${JSON.stringify(routes)});
const __lfmcPlaceDefaultNames = new Set(${JSON.stringify(places.flatMap(([, , names]) => names.map(([name]) => name)))});
function __lfmcPlaceMatch(p, z) {
    const route = __lfmcPlaceRoutes.get(z.place), dimension = p.dimension;
    if (!route || z.type !== route[0] || z.d !== dimension?.id) return null;
    const key = route[1].find(([name]) => name === z.name)?.[1];
    if (!key || ![z.x, z.y, z.z].every(Number.isFinite)) return null;
    const x = Math.floor(z.x), y = Math.floor(z.y), atZ = Math.floor(z.z);
    if (z.block !== dimension.id + "|" + x + "|" + y + "|" + atZ) return null;
    try {
        return dimension.getBlock({ x, y, z: atZ })?.typeId === "bta:place_" + z.place ? key : null;
    } catch { return null; }
}
export function __lfmcPlaceLabel(p, z) {
    const source = z[__lfmcPlaceSource];
    const key = source && source.name === z.name ? __lfmcPlaceMatch(p, source) : null;
    return key ? { translate: key } : { text: String(z.name) };
}
export function __lfmcPlaceMapLabel(p, z, fallback) {
    const source = z[__lfmcPlaceSource];
    if (!source || (!__lfmcPlaceRoutes.has(source.place) && !__lfmcPlaceDefaultNames.has(z.name))) {
        return fallback(z.name);
    }
    return __lfmcPlaceLabel(p, z);
}
export function __lfmcPlaceRow(p, text, prio, z, template) {
    const row = { text, prio };
    if (!(__lfmcPlaceSource in z)) return row;
    const parts = template.split("{0}");
    if (parts.length === 2 && parts[0] + z.name + parts[1] === text) {
        row[__lfmcPlaceLine] = [{ text: parts[0] }, __lfmcPlaceLabel(p, z), { text: parts[1] }];
    }
    return row;
}
`;
        return {
            dictionary: dictionary + source,
            phone: 'import { __lfmcPlaceSource, __lfmcPlaceMapLabel } from "./i18n.js";\n' + confirmation(newPhone),
            hud: 'import { __lfmcPlaceLine, __lfmcPlaceRow } from "./i18n.js";\n' + hudDisplay,
            missions: 'import { __lfmcPlaceSource, __lfmcPlaceRow, __lfmcPlaceLabel } from "./i18n.js";\n' + missionDisplay,
        };
    }

    NS.patchBtaPlaces = patchBtaPlaces;

    // Keep the original external action-bar string and expiration. Compose only
    // the two observed combat messages at the BTA HUD's final display boundary.
    const btaCombatLabels = [
        ['script.lang.str_76', 'Ammo: %1', 'Munición: %1'],
        ['script.lang.str_74', '§c✖ HEADSHOT', '§c✖ TIRO A LA CABEZA'],
        ['script.lang.str_75', '§6☠ Kill confirmed', '§6☠ Baja confirmada'],
    ];
    const btaCombatMarker = 'const __lfmcBtaCombatKeys = /* LFMC combat labels */ null;';

    function patchBtaCombatHud(hud, authorDictionary) {
        if (typeof hud !== 'string' || typeof authorDictionary !== 'string' ||
            !authorDictionary.includes('"feed.headshot": "§c✖ HEADSHOT"') ||
            !authorDictionary.includes('"feed.kill": "§6☠ Kill confirmed"') ||
            !authorDictionary.includes('"ammo": "Ammo: %1"') ||
            !authorDictionary.includes('"ammo": "Munición: %1"') ||
            !btaCombatLabels.every(([key, ...originals]) => originals.every(value =>
                authorDictionary.includes(JSON.stringify([value, key]))))) return null;
        const bar = /function barText\(p, (\w+_barCapture)\) \{/.exec(hud);
        const anchor = 'if (ex && ex.until > now() && ex.text.trim()) lines.push(ex.text);';
        if (!bar || hud.indexOf(anchor) < 0 || hud.indexOf(anchor) !== hud.lastIndexOf(anchor) ||
            hud.includes('__lfmcBtaCombatLine')) return null;
        const [, capture] = bar, rt = capture.slice(0, -'_barCapture'.length);
        const append = `if (ex && ex.until > now() && ex.text.trim()) {
    if (${capture}) {
      const combat = __lfmcBtaCombatLine(ex.text);
      if (combat) ${capture}.push([lines.length, combat]);
    }
    lines.push(ex.text);
  }`;
        const helper = `
${btaCombatMarker}
function __lfmcBtaCombatLine(text) {
    if (!__lfmcBtaCombatKeys) return null;
    const match = /^(Ammo:|Munición:) (\\d+ \\/ \\d+)( {3})(.+)$/u.exec(text);
    if (!match) return null;
    const [, prefix, ratio, gap, feed] = match;
    const parts = feed.split(/ (?=§[c6])/u);
    const known = ${JSON.stringify(btaCombatLabels.slice(1).map(([, ...originals]) => originals))};
    const labels = parts.map(part => {
        const group = known.findIndex(values => values.includes(part));
        return group < 0 ? null : __lfmcBtaCombatKeys[group + 1][known[group].indexOf(part)];
    });
    if (labels.some(key => !key)) return null;
    const ammo = __lfmcBtaCombatKeys[0][prefix === "Ammo:" ? 0 : 1];
    return [{ translate: ammo, with: [ratio] }, { text: gap },
        ...labels.flatMap((key, index) => [...(index ? [{ text: " " }] : []), { translate: key }])];
}
`;
        return hud.replace(anchor, () => append) + helper;
    }

    // #414: color codes and digits can break alignment of plain titles
    // in a Chinese-only history. Only pin verified mission fields with
    // those edits. The shared protect/role name uses #412 instead.
    NS.btaEditedMissionNames = (ast, history, en, raw) => {
        const slots = [
            ['taxi', 653, 'Taxi Ride', 1573, 'Viaje en taxi'],
            ['delivery', 655, 'Food Delivery', 1575, 'Reparto de comida'],
            ['parcels', 659, 'Parcel Route', 1579, 'Ruta de paquetes'],
            ['race', 661, 'Street Race', 1581, 'Carrera callejera'],
            ['steal_car', 665, 'Grand Theft', 1585, 'Gran robo'],
            ['kill_leader', 667, 'Cut the Head', 1587, 'Cortar la cabeza'],
            ['escape', 671, 'Hot Pursuit', 1591, 'Persecución'],
            ['transport', 673, 'Hot Merchandise', 1593, 'Mercancía caliente'],
            ['recover_money', 677, 'Stolen Cash', 1597, 'Dinero robado'],
            ['contraband', 681, 'The Deal', 1601, 'El trato'],
            ['capture', 683, 'Manhunt', 1603, 'Cacería'],
            ['terror', 685, 'Terror Alert', 1605, 'Alerta terrorista'],
            ['escort', 691, 'VIP Escort', 1609, 'Escolta VIP'],
            ['retake_zone', 701, 'Retake the Zone', 1619, 'Recuperar la zona'],
            ['security', 723, 'Security Shift', 1640, 'Turno de seguridad'],
            ['courier', 979, 'Courier', 1873, 'Mensajero'],
            ['express', 981, 'Express Delivery', 1875, 'Entrega exprés'],
            ['hit_politician', 1024, 'The Politician', 1914, 'El Político'],
            ['hit_business', 1028, 'Hostile Takeover', 1918, 'Adquisición hostil'],
            ['capture_animal', 1173, 'Escaped Animal', 2050, 'Animal escapado'],
            ['zookeeper', 1180, 'Zookeeper for a Day', 2056, 'Cuidador del zoo por un día'],
        ];
        const result = [];
        for (const [id, ei, english, si, spanish] of slots) {
            const field = 'mis.' + id + '.t';
            for (const [lang, i, source] of [['en', ei, english], ['es', si, spanish]]) {
                const key = 'script.i18n.str_' + i, value = history.get(key);
                if (en?.has(key) || !value || !/§[0-9a-v]|\d/i.test(value) || !NS.hasCJK(value) ||
                    /[{}\r\n]|\\n|~LINEBREAK~|%[1-9]\d*\$s|%s/.test(value)) continue;
                if (raw.match(new RegExp('^\\s*script\\.i18n\\.str_' + i + '\\s*=', 'gm'))?.length !== 1) continue;
                if (btaSingleSlotNodes(ast, { field, keys: [[lang, key, source]] }).length === 1)
                    result.push([key, source]);
            }
        }
        return result;
    };

    // #412: a bilingual export can use the NPC's name in both languages.
    // A mission title edited independently must survive that shared entry.
    NS.btaProtectTitles = (ast, history, languages) => {
        const entity = 'entity.bta:bodyguard.name';
        const en = languages.get('en_US')?.map;
        const rows = [];
        for (const [lang, index, label] of [['en',679,'Bodyguard'], ['es',1599,'Guardaespaldas']]) {
            const key = 'script.i18n.str_' + index, alias = 'script.i18n.mis_protect_' + lang;
            const nodes = btaSingleSlotNodes(ast, { field: 'mis.protect.t', pairedField: 'role.bodyguard',
                keys: [[lang, key, label]] });
            // Once exported, the dedicated key is independent of the old
            // number. A split import can reuse that number for another field.
            const retained = history.has(alias);
            if (nodes.length !== 2 || en?.has(alias) && en.get(alias) !== label ||
                !retained && en?.has(key) && en.get(key) !== label) continue;
            if (!history.has(alias) && !history.has(key) &&
                ![index - 1, index + 1].every(i => history.has('script.i18n.str_' + i))) continue;
            // Old split-line imports may put the other source in this slot.
            const previous = history.get(retained ? alias : key);
            const title = previous && !['Bodyguard', 'Guardaespaldas'].includes(previous) ? previous : null;
            const name = languages.get('zh_CN')?.map.get(entity)?.trim();
            const shared = name && !['Bodyguard', 'Guardaespaldas'].includes(name) &&
                languages.get(lang === 'en' ? 'en_US' : 'es_ES')?.map.get(entity) === label &&
                [...languages].every(([locale, { map }]) => !locale.startsWith(lang + '_') ||
                    !map.has(entity) || map.get(entity) === label);
            if (title || shared) rows.push({ lang, key, label, alias, title, entity, shared, retained });
        }
        return rows;
    };

    NS.patchBtaProtectTitle = (missions, rows, resolve) => {
        if (!rows?.length || missions.includes('__lfmcBtaMissionTitle') ||
            !missions.includes('export async function missionsMenu(p, cat)')) return;
        const match = /\b(\w+)\.T\((t\(p, "mis\." \+ id \+ "\.t"\))\)/g;
        const sites = [...missions.matchAll(match)];
        if (sites.length !== 1) return;
        const [, rt, title] = sites[0];
        const titles = rows.map(row => [row.label, resolve(row)]).filter(([, key]) => key);
        if (!titles.length) return;
        const routes = titles.map(([label, key]) =>
            `        if (text === ${JSON.stringify(label)}) return { translate: ${JSON.stringify(key)} };`).join('\n');
        return missions.replace(match, () => `__lfmcBtaMissionTitle(id, ${title})`) + `
function __lfmcBtaMissionTitle(id, text) {
    if (id === "protect") {
${routes}
    }
    return ${rt}.T(text);
}
`;
    };

    // #413: the author substitutes the mission name before M sees the
    // string. Keep the title as a separate component of the translated line.
    NS.patchBtaCurrentMission = (missions, ast, resolve) => {
        if (!ast || !missions?.includes('import { getLang as __lfmcBtaMissionLang } from "./i18n.js";') ||
            !missions.includes('export async function missionsMenu(p, cat)') ||
            missions.includes('__lfmcBtaCurrentMission')) return;
        const site = /\b(\w+)\.M\(t\(p, "mis\.current", t\(p, "mis\." \+ m\.id \+ "\.t"\)\)\)/g;
        const calls = [...missions.matchAll(site)];
        if (calls.length !== 1) return;
        const rt = calls[0][1], routes = {};
        for (const [lang, key, source] of [['en','script.i18n.str_588','Active: {0}'],
            ['es','script.i18n.str_1509','Activa: {0}']]) {
            if (btaSingleSlotNodes(ast, { field:'mis.current', keys:[[lang, key, source]] }).length !== 1) continue;
            const route = resolve(lang, key, source);
            if (route) routes[lang] = route;
        }
        if (!Object.keys(routes).length) return;
        const title = missions.includes('function __lfmcBtaMissionTitle(id, text) {')
            ? '__lfmcBtaMissionTitle(id, text)' : `${rt}.T(text)`;
        return missions.replace(site, () => '__lfmcBtaCurrentMission(p, m.id)') + `
function __lfmcBtaCurrentMission(p, id) {
    const field = "mis." + id + ".t", text = t(p, field);
    const route = ${JSON.stringify(routes)}[__lfmcBtaMissionLang(p)];
    if (!route || text === field) return ${rt}.M(t(p, "mis.current", text));
    const arg = id === "protect" && route.role && text === route.role.label
        ? { translate: route.role.key } : ${title};
    return { rawtext: [{ translate: route.key, with: { rawtext: [arg] } }] };
}
`;
    };

    function patchBtaLockedLabel(missions, dictionary, alloc) {
        if (typeof missions !== 'string' || typeof dictionary !== 'string' ||
            !dictionary.includes('"mis.locked": "locked"') || !dictionary.includes('"mis.locked": "bloqueada"')) return null;
        const match = /\b(\w+)\.T\(av === true \? "" : "  §4\(" \+ t\(p, "mis\.locked"\) \+ "\)"\)/g;
        if ([...missions.matchAll(match)].length !== 1) return null;
        const keys = JSON.stringify({ en: alloc('en', 'locked'), es: alloc('es', 'bloqueada') });
        return 'import { getLang as __lfmcBtaMissionLang } from "./i18n.js";\n' + missions.replace(match, () =>
            '(av === true ? { text: "" } : { rawtext: [{ text: "  §4(" }, ' +
            `{ translate: ${keys}[__lfmcBtaMissionLang(p)] }, { text: ")" }] })`);
    }

    const btaMapWelcomeSources = [
        ['en', 'script.i18n.str_1061', 'Welcome to...'],
        ['es', 'script.i18n.str_1949', 'Bienvenido a...'],
    ];
    const btaMapWelcomeAnchor = [
        'const w = t(p, "intro.welcome");',
        '    for (let i = 1; i <= w.length; i++) at_(92 + Math.round((i - 1) * 30 / w.length), () => title(p, "§e§o" + w.slice(0, i) + (i < w.length ? "§7_" : ""), "", 40, 0, 0));',
        '    at_(126, () => title(p, "§e§o" + w, "", 10, 0, 6));',
    ].join('\n');

    function patchBtaMapWelcome(intro, authorDictionary, routes) {
        if (!intro?.includes('export function playMapIntro(p)') || !intro.includes('const isEs = es(p);') ||
            !intro.includes(btaMapWelcomeAnchor) ||
            intro.indexOf(btaMapWelcomeAnchor) !== intro.lastIndexOf(btaMapWelcomeAnchor) ||
            !btaMapWelcomeSources.every(([, key, text]) => authorDictionary.includes(`"intro.welcome": ${JSON.stringify(text)}`) &&
                authorDictionary.includes(JSON.stringify([text, key])))) return null;
        return intro.replace(btaMapWelcomeAnchor, () => `const w = t(p, "intro.welcome");
    const __lfmcWelcome = (${JSON.stringify(routes)})[isEs ? "es" : "en"];
    for (let i = 1; i <= w.length; i++) at_(92 + Math.round((i - 1) * 30 / w.length), () => {
      const key = w === __lfmcWelcome.source && __lfmcWelcome.frames[i - 1];
      if (!key) { title(p, "§e§o" + w.slice(0, i) + (i < w.length ? "§7_" : ""), "", 40, 0, 0); return; }
      try {
        p.onScreenDisplay.setTitle({ rawtext: [{ text: MARK + "§e§o" }, { translate: key }] },
          { subtitle: "", fadeInDuration: 0, stayDuration: 40, fadeOutDuration: 0 });
      } catch { }
    });
    at_(126, () => title(p, "§e§o" + w, "", 10, 0, 6));`);
    }

    const btaEscortProvider = [
        '  let s = "§6► §f" + m.def.obj(p, m);',
        '  if (m.marker) s += `  §b${arrowFor(p, m.marker)} §7${Math.round(hdist(p.location, m.marker))}m`;',
        '  if (m.limit < 20000) s += `  §e${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;',
        '  return { text: s, prio: 3 };',
    ].join('\n');
    const btaEscortTag = 'Symbol.for("lfmc.bta.mis.escort")';
    const btaMissionObjective = btaEscortProvider.split('\n', 1)[0];
    const btaMissionRow = '  const row = { text: s, prio: 3 };';
    const btaProtectSeconds = 'Math.max(0, Math.ceil((1800 - (now() - m.start)) / 20))';
    const btaGuardSeconds = 'Math.max(0, Math.ceil((3500 - (now() - m.start)) / 20))';
    const btaCountdownLang = '__lfmcBtaCountdownLang';
    const btaCasinoSpinKeys = [
        ['en', 'script.lang.str_225', 'SPIN ({0})'],
        ['es', 'script.lang.str_678', 'GIRAR ({0})'],
    ];
    const btaSlotCurrentBet = {
        directory: 'casino', dictionary: 'lang.js', file: 'games/slots.js',
        entry: 'export async function playSlot(p, ent) {', field: 'bet.current', currentBet: true,
        keys: [
            ['en', 'script.lang.str_169', 'Bet: §e{0}'],
            ['es', 'script.lang.str_629', 'Apuesta: §e{0}'],
        ],
    };
    const btaCasinoBalanceKeys = [
        ['en', 'script.lang.str_161', 'Chips: §a{0}§r   Cash: §2{1}§r'],
        ['es', 'script.lang.str_620', 'Fichas: §a{0}§r   Efectivo: §2{1}§r'],
    ];
    const btaSlotBalance = {
        ...btaSlotCurrentBet, currentBet: false, slotBalance: true, field: 'balance', numbered: 'bta-daily',
        keys: btaCasinoBalanceKeys,
    };
    const btaCasinoWinKeys = [
        ['en', 'script.lang.str_171', '§a§lYOU WIN {0}!'],
        ['es', 'script.lang.str_631', '§a§l¡GANAS {0}!'],
    ];
    const btaSlotWin = {
        ...btaSlotCurrentBet, currentBet: false, slotWin: true, field: 'you_win', keys: btaCasinoWinKeys,
    };
    const btaLuckyWin = {
        directory: 'casino', dictionary: 'lang.js', file: 'games/dice.js',
        entry: 'export async function playLucky(p, ent) {', field: 'you_win', luckyWin: true, keys: btaCasinoWinKeys,
    };
    const btaLuckyMult = {
        ...btaLuckyWin, luckyWin: false, luckyMult: true, field: 'lw.mult',
        keys: [
            ['en', 'script.lang.str_389', 'Multiplier §ex{0}'],
            ['es', 'script.lang.str_833', 'Multiplicador §ex{0}'],
        ],
    };
    const btaLuckyMultLine = "last = m ? t(p, 'lw.mult', m) : t(p, 'no_win');";
    const btaLuckyDaily = {
        ...btaLuckyWin, luckyWin: false, luckyDaily: true, field: 'lw.daily_won',
        keys: [
            ['en', 'script.lang.str_387', 'Daily prize: §a{0}§r in chips!'],
            ['es', 'script.lang.str_831', 'Premio diario: ¡§a{0}§r en fichas!'],
        ],
    };
    const btaLuckyDailyLine = "last = t(p, 'lw.daily_won', fmt(ret));";
    const btaCoinResultSites = [
        ['cf.result', 383, 827, 'Result: §e{0}', 'Resultado: §e{0}'],
        ['cf.heads', 381, 825, 'Heads ($)', 'Cara ($)'],
        ['cf.tails', 382, 826, 'Tails (Star)', 'Cruz (Estrella)'],
        ['you_win', 171, 631, '§a§lYOU WIN {0}!', '§a§l¡GANAS {0}!'],
        ['you_lose', 172, 632, '§cYou lost {0}.', '§cPerdiste {0}.'],
        ['pays_x', 176, 636, 'pays x{0}', 'paga x{0}'],
    ].map(([field, en, es, enText, esText]) => ({
        directory: 'casino', dictionary: 'lang.js', file: 'games/dice.js',
        entry: 'export async function playCoin(p, ent) {', field,
        coinResult: true, coinFace: field === 'cf.heads' || field === 'cf.tails',
        coinOutcome: field === 'you_win' || field === 'you_lose',
        keys: [['en', 'script.lang.str_' + en, enText], ['es', 'script.lang.str_' + es, esText]],
    }));
    btaCoinResultSites.push({
        ...btaCoinResultSites[0], field: 'balance', coinBalance: true, numbered: 'bta-daily', keys: btaCasinoBalanceKeys,
    });
    const btaCoinInitial = "let last = t(p, 'cf.ready');";
    const btaCoinResultLine = "last = t(p, 'cf.result', t(p, res === 0 ? 'cf.heads' : 'cf.tails')) + '\\n' + outcome(p, ret, bet);";
    const btaCoinOutcome = "const outcome = (p, ret, bet) => ret > bet ? t(p, 'you_win', fmt(ret)) : ret === bet ? t(p, 'returned', fmt(ret)) : t(p, 'you_lose', fmt(bet - ret));";
    const btaCoinOdds = "t(p, 'pays_x', CFG.coin.pay)";
    const btaCoinMenu = /(const c = await menu\(p, t\(p, 'game\.coin_flip'\), balanceLine\(p\)[\s\S]*?\[t\(p, 'exit'\), ICON\.exit\]\])\);/g;
    const btaCoinResultCall = (script, site) => script?.includes(site.entry) &&
        [btaCoinInitial, btaCoinResultLine].every(anchor =>
            script.includes(anchor) && script.indexOf(anchor) === script.lastIndexOf(anchor)) &&
        (!site.coinOutcome || script.includes(btaCoinOutcome)) &&
        [...script.matchAll(btaCoinMenu)].length === 1 &&
        (site.field !== 'pays_x' || [...script.matchAll(btaCoinMenu)][0][1].includes(btaCoinOdds));
    const btaLuckyWinAnchors = [
        "let last = t(p, 'lw.ready'), free = false;",
        "const usedFree = a === 'spin' && free;",
        "last += '\\n' + (ret ? t(p, 'you_win', fmt(ret)) : '');",
    ];
    const btaLuckyMenu = /(const c = await menu\(p, t\(p, 'game\.lucky_wheel'\), [\s\S]*?, btn)\);/g;
    const btaLuckyResultCall = (script, site) => script?.includes(site.entry) &&
        [...btaLuckyWinAnchors, ...(site.luckyMult ? [btaLuckyMultLine] : []),
            ...(site.luckyDaily ? [btaLuckyDailyLine] : [])].every(anchor =>
            script.includes(anchor) && script.indexOf(anchor) === script.lastIndexOf(anchor)) &&
        [...script.matchAll(btaLuckyMenu)].length === 1;
    const btaSlotWinAnchors = [
        "let last = t(p, 'slot.ready');",
        'if (c === 0) last = await spin(p, ent, kind, cfg, bet);',
        'async function spin(p, ent, kind, cfg, bet) {',
        "return line + '\\n\\n' + t(p, 'you_win', fmt(win));",
    ];
    const btaSlotWinCall = script => btaSlotBetCall(script) && btaSlotWinAnchors.every(anchor =>
        script.includes(anchor) && script.indexOf(anchor) === script.lastIndexOf(anchor));
    const btaBalanceLine = "export function balanceLine(p) { return t(p, 'balance', fmt(chips(p)), fmt(cash(p))); }";
    const btaSlotBetLine = "let body = balanceLine(p) + '\\n' + t(p, 'bet.current', fmt(bet)) + '\\n';";
    const btaSlotBetMenu = /const c = await menu\(p, t\(p, 'game\.slot_' \+ kind\), body, \[[\s\S]*?\[t\(p, 'exit'\), ICON\.exit\]\]\);/g;
    const btaSlotBetBody = /(export async function menu\(p, titleText, body, buttons)\) \{(\r?\n  const f = new ActionFormData\(\)\.title\(\w+\.M\(titleText\)\)\.body\()(\w+\.M\(body\))(?=\);)/g;
    function btaSlotBetCall(script) {
        return script?.includes(btaSlotCurrentBet.entry) &&
            script.includes(btaSlotBetLine) && script.indexOf(btaSlotBetLine) === script.lastIndexOf(btaSlotBetLine) &&
            [...script.matchAll(btaSlotBetMenu)].length === 1;
    }
    const btaCasinoStatsBody = /(\.title\(\w+\.M\(t\(p, 'st\.title'\)\)\)\.body\()(\w+\.M\(lines\.join\('\\n'\)\))(?=\)\.button\()/g;
    const btaCasinoStatsSetup = "const net = (s.returned ?? 0) - (s.wagered ?? 0);";
    const btaCasinoStatsFields = [
        ['played', 212, 665, 'Games played: §e{0}', 'Partidas: §e{0}', 's.played ?? 0'],
        ['wins', 213, 666, 'Wins: §a{0}', 'Victorias: §a{0}', 's.wins ?? 0'],
        ['losses', 214, 667, 'Losses: §c{0}', 'Derrotas: §c{0}', 's.losses ?? 0'],
        ['pushes', 215, 668, 'Pushes: §7{0}', 'Empates: §7{0}', 's.pushes ?? 0'],
        ['wagered', 216, 669, 'Total bet: §e{0}', 'Total apostado: §e{0}', 'fmt(s.wagered ?? 0)', true],
        ['returned', 217, 670, 'Total paid to you: §e{0}', 'Total cobrado: §e{0}', 'fmt(s.returned ?? 0)', true],
        ['best', 219, 672, 'Best win: §a{0}', 'Mejor premio: §a{0}', 'fmt(s.best ?? 0)', true],
        ['net', 218, 671, 'Net result: {0}', 'Resultado: {0}', "(net >= 0 ? '§a+' : '§c-') + fmt(Math.abs(net)) + '§r'"],
    ].map(([name, enKey, esKey, en, es, statsValue, statsAmount]) => ({
        directory: 'casino', dictionary: 'lang.js', file: 'stats.js',
        entry: 'export async function showStats(p) {', field: 'st.' + name,
        statsAmount, statsValue, statsRow: `t(p, 'st.${name}', ${statsValue})`,
        keys: [['en', 'script.lang.str_' + enKey, en], ['es', 'script.lang.str_' + esKey, es]],
    }));
    const btaPaytableBonusSite = {
        directory: 'casino', dictionary: 'lang.js', file: 'games/slots.js', field: 'slot.bonus',
        slotStyle: 'bta-slot-bonus', paytableNote: 'bonus', slots: 3,
        keys: [
            ['en', 'script.lang.str_229', '§e{0}§r anywhere: 2 = x{1}, 1 = x{2}'],
            ['es', 'script.lang.str_681', '§e{0}§r en cualquier lugar: 2 = x{1}, 1 = x{2}'],
        ],
    };
    const btaPaytableWildSite = {
        directory: 'casino', dictionary: 'lang.js', file: 'games/slots.js', field: 'slot.video_rules',
        slotStyle: true, paytableNote: 'wild', slots: 1,
        keys: [
            ['en', 'script.lang.str_231', 'Match 3, 4 or 5 symbols from the left. §e{0}§r is WILD.'],
            ['es', 'script.lang.str_683', 'Junta 3, 4 o 5 símbolos desde la izquierda. §e{0}§r es COMODÍN.'],
        ],
    };
    const btaPaytableJackpotSite = {
        directory: 'casino', dictionary: 'lang.js', file: 'games/slots.js', field: 'slot.jackpot_rules',
        slotStyle: 'bta-slot-jackpot', paytableNote: 'jackpot', slots: 1,
        keys: [
            ['en', 'script.lang.str_230', '{0}% of every bet goes to the Mega Jackpot. 3 crowns win it all!'],
            ['es', 'script.lang.str_682', 'El {0}% de cada apuesta va al Mega Jackpot. ¡3 coronas se lo llevan todo!'],
        ],
    };
    // #318: only the array expanded into the roulette form. The same
    // dictionary also supplies plain strings for results and game logic.
    NS.btaRouletteOptions = (game, dict, source, baked = false) => {
        if (!game || !dict) return;
        const imported = (name,path) => game.body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        if (!imported('t','../core.js') || !imported('ModalFormData','@minecraft/server-ui')) return;
        const anchor = "types.map(k => t(pp, 'rl.t.' + k))";
        if (source.indexOf(anchor) < 0 || source.indexOf(anchor) !== source.lastIndexOf(anchor)) return;
        let found = false;
        walk(game, n => {
            if (n.type !== 'SpreadElement' || source.slice(n.argument.start,n.argument.end) !== anchor) return;
            const array = n.parent, call = array.parent;
            if (array.type !== 'ArrayExpression' || call?.arguments?.[1] !== array || propName(call.callee) !== 'dropdown') return;
            let callback = call.parent;
            while (callback && callback.type !== 'ArrowFunctionExpression') callback = callback.parent;
            const loop = callback?.parent;
            if (loop?.type !== 'CallExpression' || propName(loop.callee) !== 'forEach' ||
                loop.callee.object.name !== 'R_GROUPS' || loop.arguments[0] !== callback ||
                callback.params[0]?.elements?.[1]?.name !== 'types') return;
            let fn = loop.parent;
            while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
            if (fn?.id?.name !== 'playRoulette' || call.callee.object?.name !== 'f' ||
                call.parent?.parent !== callback.body || loop.parent?.type !== 'ExpressionStatement') return;
            // The form and the loop must share a block. Reject local aliases,
            // rebindings or parameters that hide the imports or group table.
            const block = loop.parent.parent;
            const form = block?.body?.flatMap?.(s => s.kind === 'const' ? s.declarations : []).find(d => d.id.name === 'f');
            let init = form?.init;
            if (init?.type === 'CallExpression' && propName(init.callee) === 'title') init = init.callee.object;
            if (init?.type !== 'NewExpression' || init.callee.name !== 'ModalFormData' || form.start >= loop.start) return;
            found = true;
            walk(fn, id => {
                if (id.type !== 'Identifier') return;
                const p = id.parent;
                if (id.name === 't' && !(p.type === 'CallExpression' && p.callee === id)) found = false;
                if (id.name === 'ModalFormData' && id !== init.callee) found = false;
                if (id.name === 'R_GROUPS' && !(p.object === id && propName(p) === 'forEach')) found = false;
                if (id.name === 'f' && id !== form.id && p.object !== id && p.type !== 'ReturnStatement' &&
                    !(p.type === 'CallExpression' && p.callee.name === 'show' && p.arguments[1] === id)) found = false;
            });
        });
        if (!found) return;
        const decl = (ast,id) => ast.body.flatMap(n => (n.declaration || n).declarations || []).find(d => d.id.name === id)?.init;
        const codes = decl(game,'R_GROUPS')?.elements?.flatMap(g => g?.elements?.[1]?.elements?.map(s=>s?.value) || []);
        const pairs = {red:[312,758],black:[108,574],even:[313,759],odd:[314,760],
            dozen1:[315,761],dozen2:[316,762],dozen3:[317,763],col1:[318,764],col2:[319,765],col3:[320,766]};
        if (codes?.length !== 12 || ![...Object.keys(pairs),'low','high'].every(k=>codes.includes(k))) return;
        const fields = [];
        for (const [i,lang] of ['en','es'].entries()) {
            const table = decl(dict,lang);
            const value = name => {
                const props = table?.properties?.filter(p => propKey(p) === name);
                if (props?.length === 1 && isStr(props[0].value)) return props[0].value.value;
            };
            if (value('rl.t.red') !== value('color.red') || value('rl.t.black') !== value('color.black') ||
                value('rl.t.black') !== value('col.black') || !['low','high'].every(k=>/^\d+-\d+$/.test(value('rl.t.'+k)))) return;
            for (const [id,keys] of Object.entries(pairs)) {
                const label = value('rl.t.'+id);
                if (!label || !baked && fields.some(row => row.source === label)) return;
                fields.push({key:'script.lang.str_'+keys[i], source:label});
            }
        }
        return {fields,anchor,tickets:!!btaTicketSite(game,dict,source)};
    };

    // Some older bilingual exports used the two resource aliases
    // immediately before the menu. Verify both dictionaries before
    // retaining those aliases on a Chinese-only return.
    NS.btaMenuAliases = (ast, history, author) => {
        if (!ast) return;
        const prop = (o,name) => {
            const rows = o?.properties?.filter(p => !p.computed && propKey(p) === name);
            if (rows?.length === 1) return rows[0].value;
        };
        const dict = ast.body.flatMap(n => (n.declaration || n).declarations || [])
            .find(d => d.id.name === 'STR')?.init;
        const names = new Map();
        for (const [id,value] of [['thompson','Thompson'],['glock','Glock']]) {
            const alias = 'item.sando:'+id;
            if (!author.has(alias) || !history.get(alias)?.trim() ||
                !['en','es'].every(lang => {
                    const row = prop(prop(dict,lang),'w.'+id);
                    return isStr(row) && row.value === value;
                })) return;
            names.set(value,alias);
        }
        return names;
    };

    // #316/#318: A previous bilingual export may have used a resource name
    // instead of a script key. Reproduce that choice only for the original
    // language and the corresponding ID, never from an arbitrary equal value.
    NS.btaMenuHistory = (sando, casino, en, es, previous, authorNames, roulette) => {
        if (!sando || !casino || !en || !es) return;
        const property = (obj, field) => {
            const found = obj?.properties?.filter(p => propKey(p) === field);
            if (found?.length === 1) return found[0].value;
        };
        const literal = (obj, field) => {
            const value = property(obj,field);
            return isStr(value) ? value.value : null;
        };
        const decl = ast => ast.body.flatMap(n => (n.declaration || n).declarations || []);
        const top = (ast,name) => decl(ast).find(d => d.id.name === name)?.init;
        const a = top(casino,'en'), b = top(casino,'es'), items = property(top(sando,'STR'),'en');
        const key = n => 'script.lang.str_' + n;
        if (items?.type !== 'ObjectExpression' || !a || !b || literal(a,'stats') !== 'My stats' || literal(a,'rules') !== 'Rules' ||
            ![94,95,560,561].some(n => previous.has(key(n)))) return;
        // A different, already shifted export can have the same English file.
        // Multiline bodies at both a standalone paytable label and a short
        // guide prompt contradict this layout. Keep normal alignment there.
        const multiline = (table,field,n) => {
            const source = literal(table,field);
            const hasBreak = s => /\\n|[\r\n]/.test(s);
            return source && !hasBreak(source) && hasBreak(previous.get(key(n)) || '');
        };
        if ((multiline(a,'paytable',96) || multiline(b,'paytable',562)) &&
            (multiline(a,'guide.games_body',447) || multiline(b,'guide.games_body',888))) return;
        const rows = [
            ['game.roulette','table_roulette',201,659],
            ['game.fortune_wheel','fortune_wheel',207,660],
            ['game.horse_race','horse_race',208,661],
            ['game.lucky_wheel','lucky_wheel',209,662],
            ['game.coin_flip','coin_flip',210,663],
            ['game.lucky_dice','lucky_dice',211,664],
            ['game.slot_classic','slot_classic',null,654],
            ['game.slot_fruit','slot_fruit',null,656],
            ['game.slot_jackpot','slot_jackpot',null,657],
            ['game.slot_mob','slot_mob',null,658],
            ['npc.exchange','npc_exchange',390,834],
            ['press.title','money_press',411,855],
        ];
        const names = [], controls = [], itemNames = new Map(), itemControls = [];
        for (const [field,id,english,spanish] of rows) {
            const alias = (field === 'press.title' ? 'tile.' : 'entity.') + 'sando:' + id + '.name';
            for (const [table,lang,n] of [[a,en,english],[b,es,spanish]]) {
                if (!n) continue;
                const value = literal(table,field);
                if (!value || !authorNames.has(alias) || lang.get(alias) !== value || (en.has(key(n)) && en.get(key(n)) !== value)) return;
                names.push({ k:key(n), alias, value });
            }
        }
        // The earlier dictionary shares this series. Its paired form keys
        // record whether the last export used a resource ID or a script key.
        const shared = {spas_12:78, revolver:79, thompson:92, glock:93};
        const linked = [];
        for (const [id,n] of Object.entries(shared)) {
            const alias = 'item.sando:' + id, value = literal(items,'w.'+id);
            if (value && authorNames.has(alias) && en.get(alias) === value) linked.push({k:key(n),alias,value});
        }
        // Missing translations alone cannot distinguish a partial edit from
        // a legacy export. Without form metadata require the complete gap.
        const missing = k => !previous.has(k) && !en.has(k);
        const formPair = k => ['en','es'].every(l => previous.has(k+'.lfmc_form_'+l));
        const legacy = !linked.some(({k}) => formPair(k)) &&
            (linked.some(({k,alias}) => missing(k) && formPair(alias)) ||
             names.concat(linked).every(({k}) => missing(k)));
        const menu = new Map();
        for (const { k, alias, value } of names) {
            if (menu.has(value)) return;
            const used = legacy && missing(k) && previous.get(alias)?.trim();
            menu.set(value,used ? alias : null);
            if (!used) controls.push([k,value]);
        }
        // These fields are adjacent to the aliases. Both author languages
        // use a single key for each of the identical titles.
        const bind = (table,field,n) => {
            const value = literal(table,field);
            if (!value || menu.has(value)) return;
            menu.set(value,null);
            controls.push([key(n),value]);
        };
        for (const [field,i,j] of [['stats',94,560],['rules',95,561],['game.slot_video',196,655]]) {
            bind(a,field,i);
            bind(b,field,j);
        }
        for (const [field,i] of [['game.slot_classic',195],['game.slot_fruit',197],
                ['game.slot_jackpot',198],['game.slot_mob',199]]) bind(a,field,i);
        for (const [field,i] of [['game.blackjack',200],['game.poker',202],['game.baccarat',203],
                ['game.craps',204],['game.war',205],['game.bingo',206]]) {
            if (literal(a,field) === literal(b,field)) bind(a,field,i);
        }
        // English "Red" also occurs in Spanish as an unrelated entity name.
        if (['rl.t.red','color.red'].every(f => literal(a,f) === 'Red' && literal(b,f) === 'Rojo')) {
            menu.set('Red',null);
            controls.push([key(312),'Red']);
        }
        // A deleted label must not be matched to the next option.
        if (roulette?.fields.some(({key:k}) => !en.has(k)) &&
            roulette.fields.every(({key:k,source}) => !en.has(k) || en.get(k) === source)) {
            for (const {key:k, source} of roulette.fields) if (!menu.has(source)) {
                menu.set(source,null);
                controls.push([k,source]);
            }
        }
        for (const { k, alias, value } of linked) {
            const used = legacy && missing(k) && previous.get(alias)?.trim();
            itemNames.set(value,used ? alias : null);
            if (!used) itemControls.push([k,value]);
        }
        // Formatting in these translations differs from the source. The
        // ordinary series alignment can otherwise put them in the name gaps.
        for (const [table,field,n] of [[a,'quick.placed',119],[b,'quick.placed',582],
                [a,'round_in',177],[b,'round_in',637],[items,'sando.msg.kill',41]]) {
            const k = key(n), value = literal(table,field), old = previous.get(k);
            if (!value || (en.has(k) && en.get(k) !== value)) continue;
            const args = text => (text.match(/\{\d+\}|%\d+(?:\$s)?/g) || []).sort().join();
            if (args(value) && (!old || args(value) === args(old))) (table === items ? itemControls : controls).push([k,value]);
        }
        return {menu, items:itemNames, controls, itemControls};
    };

    // #199: only hand a mapper to the menu that consumed this balance. No
    // player cache, second economy read, or scan for numbers in player text.
    const btaBalanceConsumers = {
        'games/cards.js': ['playBlackjack', 'playBaccarat', 'playWar'],
        'games/dice.js': ['playCraps', 'playLuckyDice'],
        'games/poker.js': ['playPoker', 'humanAct'],
        'games/shared.js': ['sharedLoop'],
        'npcs.js': ['exchangeMenu', 'bankMenu', 'vaultMenu', 'pressMenu', 'guideMenu', 'npcInteract'],
    };
    // #199: the same deal label is shared by two author fields. Require
    // both of them before using the historic pair for either button.
    const dealKeys = [[251,'DEAL ({0})'], [701,'REPARTIR ({0})']];
    const btaButtonFields = {
        'bj.deal': dealKeys, 'war.deal': dealKeys,
        'quick.repeat': [[112,'REPEAT BETS ({0})'], [577,'REPETIR APUESTAS ({0})']],
        'bj.double': [[254,'Double (+{0})'], [704,'Doblar (+{0})']],
        'bj.split': [[255,'Split (+{0})'], [705,'Dividir (+{0})']],
        'war.go': [[277,'Go to WAR (+{0})'], [725,'Ir a la GUERRA (+{0})']],
        'pk.play': [[283,'Play (blinds {0}/{1})'], [731,'Jugar (ciegas {0}/{1})']],
        'pk.call': [[298,'Call {0}'], [744,'Igualar {0}']],
        'pk.raise': [[301,'Raise +{0}'], [747,'Subir +{0}']],
        'waiter.buy': [[420,'Buy cocktail ({0})'], [864,'Comprar cóctel ({0})']],
    };
    const btaMenuAmounts = [
        ['games/cards.js', 'playBlackjack', 'bj.deal', 'cards', 'fmt(bet)'],
        ['games/cards.js', 'bjRound', 'bj.double', 'bet', 'fmt(hand.bet)'],
        ['games/cards.js', 'bjRound', 'bj.split', 'cards', 'fmt(hand.bet)'],
        ['games/cards.js', 'playBaccarat', 'quick.repeat', 'cards', 'fmt(total)'],
        ['games/cards.js', 'playWar', 'war.deal', 'cards', 'fmt(bet)'],
        ['games/cards.js', 'warRound', 'war.go', 'cards', 'fmt(bet)'],
        ['games/dice.js', 'playLuckyDice', 'quick.repeat', 'spin', 'fmt(prev.reduce((a, i) => a + AMOUNTS[i], 0))'],
        ['games/shared.js', 'sharedLoop', 'quick.repeat', 'spin', 'fmt(prev.total)'],
        ['games/poker.js', 'playPoker', 'pk.play', 'cards', 'fmt(st[0][0]), fmt(st[0][1])'],
        ['games/poker.js', 'playPoker', 'pk.play', 'cards', 'fmt(st[1][0]), fmt(st[1][1])'],
        ['games/poker.js', 'humanAct', 'pk.call', 'bet', 'fmt(toCall)'],
        ['games/poker.js', 'humanAct', 'pk.raise', 'bet', 'fmt(size)'],
        ['npcs.js', 'npcInteract', 'waiter.buy', 'drink', 'fmt(price)'],
    ].map(([file, fn, field, icon, args]) => ({
        directory: 'casino', dictionary: 'lang.js', file, fn, field,
        menuAmount: `[t(p, '${field}', ${args}), ICON.${icon}]`,
        pairedField: field === 'bj.deal' ? 'war.deal' : field === 'war.deal' ? 'bj.deal' : null,
        numbered: field === 'pk.play' && 'bta-daily',
        keys: btaButtonFields[field].map(([id,s],i) => [i ? 'es' : 'en','script.lang.str_' + id,s]),
    }));
    NS.btaMenuAmountSites = async (folder, infos, fs) => {
        const hits = new Map();
        for (const file of new Set(btaMenuAmounts.map(site => site.file))) {
            const path = folder + file, ast = infos.get(path)?.ast;
            if (!ast) continue;
            const rel = file.includes('/') ? '../' : './';
            const imports = (name, src) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === rel + src &&
                n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
            if (!imports('t','core.js') || !imports('menu','ui.js')) continue;
            const script = await fs.readText(path);
            if (script.includes('__lfmcMenuAmount')) continue;
            const rows = btaMenuAmounts.filter(site => site.file === file);
            walk(ast, n => {
                if (n.type !== 'ArrayExpression' || n.elements.length !== 2 || n.elements[0]?.callee?.name !== 't') return;
                const anchor = script.slice(n.start,n.end), site = rows.find(r => r.menuAmount === anchor);
                if (!site || script.indexOf(anchor) !== script.lastIndexOf(anchor)) return;
                let fn = n.parent;
                while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
                if (fn?.id?.name === site.fn) hits.set(site,script);
            });
        }
        return hits;
    };
    NS.btaMenuAmountKeys = (sites, ast) => {
        const pairs = new Map();
        if (ast) for (const site of sites?.keys() || []) {
            const n = site.pairedField ? 4 : 2;
            if (btaSingleSlotNodes(ast, site).length === n) pairs.set(site.keys[0][1],site);
        }
        return pairs.values();
    };
    // #398: use the value returned by earn, including a partial final payment.
    const btaSalaryPaid = {
        file: 'jobs.js', entry: 'on("missionDone", (p, id, got, isJob) => {', field: 'job.salary_paid',
        langImport: '__lfmcSalaryLang', chatValue: 'pay', salaryPaid: true,
        chat: '  const j = job(p); if (!j || !JOBS[j].includes(id)) return;\n' +
            '  const pay = earn(p, SALARY[j], "salary:" + j);\n' +
            '  stat(p, "jobTasks", 1); emit("jobTask", p);\n' +
            '  if (pay) send(p, t(p, "job.salary_paid", pay));',
        keys: [
            ['en', 'script.i18n.str_566', '§aSalary: +${0}'],
            ['es', 'script.i18n.str_1488', '§aSalario: +${0}'],
        ],
    };
    NS.btaSalaryFields = (ast, jobs, dictionary, core) => {
        if (!ast || !dictionary || !core?.includes('export const PREFIX = ') ||
            !core.includes('export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }') ||
            jobs.includes('__lfmcSalaryPrefix') || jobs.includes(btaSalaryPaid.langImport)) return [];
        const imports = (from, ...names) => names.every(name => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(s => s.imported?.name === name && s.local.name === name)));
        const call = btaSalaryPaid.entry + '\n' + btaSalaryPaid.chat;
        if (!imports('./core.js', 'on', 'emit', 'valid', 'send') || !imports('./i18n.js', 't') ||
            !imports('./economy.js', 'earn', 'stat') || jobs.indexOf(call) !== jobs.lastIndexOf(call) ||
            !ast.body.some(n => n.type === 'ExpressionStatement' && n.expression.callee?.name === 'on' &&
                jobs.startsWith(call, n.start)) || !dictionary.body.some(n => n.type === 'ExportNamedDeclaration' &&
                n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'getLang')) return [];
        return btaSalaryPaid.keys.flatMap(row =>
            btaSingleSlotNodes(dictionary, { ...btaSalaryPaid, keys: [row] }).length === 1 ? [row.slice(1)] : []);
    };
    // #403: a cash award and returned change use the same deposit logic, but
    // each notice must format its own remainder after the bank write.
    const btaOverflowNotices = [
        {
            file: 'economy.js', cashOverflow: 'takeCash', field: 'eco.change_bank',
            entry: 'export function takeCash(p, amount) {',
            chat: 'if (lost > 0) { setBank(p, bank(p) + lost); send(p, t(p, "eco.change_bank", fmt(lost))); }',
            langImport: '__lfmcChangeLang', chatValue: 'fmt(lost)',
            keys: [
                ['en', 'script.i18n.str_327', '§eYour change ({0}) did not fit: deposited in your bank.'],
                ['es', 'script.i18n.str_1252', '§eTu cambio ({0}) no cabía: se depositó en tu banco.'],
            ],
        },
        {
            file: 'economy.js', cashOverflow: 'giveCash', field: 'eco.reward_bank',
            entry: 'export function giveCash(p, amount, { bankOverflow = true } = {}) {',
            chat: 'if (rest > 0 && bankOverflow) { setBank(p, bank(p) + rest); send(p, t(p, "eco.reward_bank", fmt(rest))); }',
            langImport: '__lfmcCashLang', chatValue: 'fmt(rest)',
            keys: [
                ['en', 'script.i18n.str_328', '§eInventory full: {0} deposited in your bank.'],
                ['es', 'script.i18n.str_1253', '§eInventario lleno: {0} depositados en tu banco.'],
            ],
        },
    ];
    NS.btaOverflowSites = (ast, code, dictionary, core) => {
        if (!ast || !dictionary?.body.some(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'getLang') ||
            !core?.includes('export const PREFIX = ') ||
            !core.includes('export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }')) return [];
        const imports = (from, ...names) => names.every(name => ast.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === from && n.specifiers.some(s => s.imported?.name === name && s.local.name === name)));
        if (!imports('./core.js', 'send', 'fmt', 'valid') || !imports('./i18n.js', 't')) return [];
        return btaOverflowNotices.filter(site => {
            const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
                n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === site.cashOverflow &&
                code.startsWith(site.entry, n.start))?.declaration;
            if (!fn || code.includes(site.langImport) || code.includes(site.langImport.replace(/Lang$/, 'Prefix')) ||
                code.indexOf(site.chat) !== code.lastIndexOf(site.chat)) return false;
            // Require an actual branch in this function, not a comment or nested handler.
            const statements = fn.body.body;
            const block = site.cashOverflow === 'giveCash' ? fn.body : statements.find(n =>
                n.type === 'IfStatement' && code.startsWith('if (change > 0) {', n.start))?.consequent;
            if (!block?.body?.some(n => n.type === 'IfStatement' && code.slice(n.start, n.end) === site.chat)) return false;
            const refs = [];
            walk(fn.body, n => { if (n.type === 'Identifier') refs.push(n.name); });
            return ['send','fmt','valid','t'].every(name => refs.filter(id => id === name).length === 1) &&
                btaSingleSlotNodes(dictionary, site).length > 0;
        });
    };
    NS.btaOverflowHistory = (sites, ast, history, en) => ['en', 'es'].map(lang => sites.flatMap(site => {
        const row = site.keys.find(k => k[0] === lang);
        return btaSingleSlotNodes(ast, { ...site, keys: [row] }).length === 1 ? [row.slice(1)] : [];
    })).filter(rows => rows.length === 2 && rows.some(([key, source]) =>
        history.has(key) && NS.numberedValue(history.get(key), true) !== NS.numberedValue(source, true)) &&
        rows.every(([key]) => !en?.has(key)));
    // #465. All four games join the finished result and the recent
    // rounds into one menu body. Keep the original strings in the game.
    const btaSharedMenu = [
        ['fw.result', 130, 593, 'The wheel stopped on §6{0}', 'La rueda paró en §6{0}'],
        ['rl.result', 331, 777, 'Roulette: §e{0} {1}', 'Ruleta: §e{0} {1}'],
        ['hr.result', 132, 595, 'Winner: §6{0}. {1}', 'Ganador: §6{0}. {1}'],
        ['bg.end_win', 360, 807, 'Bingo! Winner: §6{0}§r in {1} balls. Your prize: §a{2}', '¡Bingo! Ganador: §6{0}§r en {1} bolas. Tu premio: §a{2}'],
        ['bg.end_none', 363, 810, 'Bingo ended after {1} balls with no line.', 'El bingo terminó tras {1} bolas sin línea.'],
        ['bg.card_n', 357, 804, '§6Card {0}', '§6Cartón {0}'],
        ['rl.history', 323, 769, 'Last numbers: {0}', 'Últimos números: {0}'],
        ['fw.history', 332, 779, 'Last results: {0}', 'Últimos resultados: {0}'],
        ['hr.history', 339, 786, 'Last winners: {0}', 'Últimos ganadores: {0}'],
        ['bg.last', 349, 796, 'Last balls: {0}', 'Últimas bolas: {0}'],
    ].map(([field,en,es,a,b]) => ({
        field, keys:[['en','script.lang.str_'+en,a],['es','script.lang.str_'+es,b]]
    })).concat(btaCoinResultSites.filter(s => s.coinOutcome)).map(({field,keys}) => ({
        directory:'casino', dictionary:'lang.js', file:'games/shared.js', field, keys,
        // Both receipt and result templates accept positions {0} through {2}.
        sharedMenu:true, slotStyle:field.startsWith('you_') ? true : 'bta-receipt',
        slots:[...keys[0][2].matchAll(/\{(\d)\}/g)].map(m => '%'+(+m[1]+1)+'$s')
    }));
    const btaSharedCall = "menu(p, t(p, 'game.' + game), body, btn";
    const btaSharedGames = [
        ['fortune_wheel','playFortune','spinFortune','fw.history','fw.result'],
        ['roulette','playRoulette','spinRoulette','rl.history','rl.result'],
        ['horse_race','playHorses','race','hr.history','hr.result'],
        ['bingo','playBingo','runBingo','bg.last','bg.end_win','bg.end_none','bg.card_n']
    ];
    NS.btaSharedMenuSites = (script, game, dict) => {
        if (!game || !dict || script.includes('__lfmcRoundBody') ||
            script.split(btaSharedCall+')').length !== 2 ||
            !script.includes("[balanceLine(p), s.phase !== 'open' ? t(p, 'quick.in_progress') : '', historyText(p, s), '', last].join('\\n')") ||
            !script.includes('const res = await waitResult(s, p.id);') ||
            !script.includes("last = res ?? t(p, 'quick.hint');")) return;
        const imports = (name,file) => game.body.some(n => n.type === 'ImportDeclaration' &&
            n.source.value === '../'+file+'.js' && n.specifiers.some(s => s.local.name === name && s.imported?.name === name));
        if (!imports('t','core') || !imports('menu','ui')) return;
        const table = dict.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        if (table?.properties?.length !== 2 || !['en','es'].every(lang =>
            table.properties.some(p => propKey(p) === lang && p.value.name === lang && !p.computed))) return;
        const functions = new Map(game.body.map(n => n.declaration || n)
            .filter(n => n.type === 'FunctionDeclaration').map(n => [n.id?.name,n]));
        const loop = functions.get('sharedLoop');
        if (!loop || !script.slice(loop.start,loop.end).includes(btaSharedCall)) return;
        const seen = new Set();
        const calls = (node,player,fields) => walk(node,n => {
            if (n.callee?.name !== 't' || n.arguments[0]?.name !== player) return;
            const arg = n.arguments[1];
            const keys = arg?.type === 'ConditionalExpression' ? [arg.consequent,arg.alternate] : [arg];
            for (const k of keys) if (fields.includes(k?.value)) seen.add(k.value);
        });
        for (const [id,play,end,history,...results] of btaSharedGames) {
            if (!functions.has(play) || !functions.has(end)) continue;
            walk(functions.get(play),n => {
                if (n.callee?.name === 'sharedLoop' && n.arguments[2]?.value === id &&
                    n.arguments[4]?.type === 'ArrowFunctionExpression') calls(n.arguments[4],'pp',[history]);
            });
            if (!seen.has(history)) continue;
            walk(functions.get(end),n => {
                if (propName(n.callee) === 'set' && n.callee.object.name === 'texts' &&
                    n.arguments[0]?.name === 'pid' && n.arguments[1]) {
                    calls(n.arguments[1],'p',results.concat('you_win','you_lose'));
                }
            });
        }
        const counts = new Map();
        walk(dict,n => { if (isStr(n)) counts.set(n.value,(counts.get(n.value) || 0)+1); });
        return new Set(btaSharedMenu.filter(site => seen.has(site.field) &&
            site.keys.every(([,,src]) => counts.get(src) === 1) && btaSingleSlotNodes(dict,site).length === 2));
    };

    const btaSingleSlotSites = [
        btaSalaryPaid,
        ...btaOverflowNotices,
        {
            file: 'shops.js', entry: 'async function doBuy(p, id, qty, price, method, kind) {', field: 'shop.bought',
            receipt: true, count: 'qty', amount: 'fmt(price * qty)', numbered: 'bta-receipt',
            chat: 'send(p, t(p, "shop.bought", qty, itemName(p, id), fmt(price * qty)));',
            keys: [
                ['en', 'script.i18n.str_368', '§aBought {0}x {1} for {2}.'],
                ['es', 'script.i18n.str_1293', '§aCompraste {0}x {1} por {2}.'],
            ],
        },
        {
            file: 'shops.js', entry: 'async function sellMenu(p, kind, s) {', field: 'shop.sold',
            receipt: true, count: '1', amount: 'fmt(back)', numbered: 'bta-receipt',
            chat: 'send(p, t(p, "shop.sold", 1, itemName(p, id), fmt(back)));',
            keys: [
                ['en', 'script.i18n.str_369', '§aSold {0}x {1} for {2}.'],
                ['es', 'script.i18n.str_1294', '§aVendiste {0}x {1} por {2}.'],
            ],
        },
        {
            directory: 'ball', file: 'core.js', slotStyle: 'bta-joined', joined: true,
            keys: [['c_joined', 'script.i18n.str_148', '§a[Blockball] You now play for {t}', '§a[Blockball] Ahora juegas en {t}']],
        },
        {
            directory: 'ball', file: 'core.js', slotStyle: 'bta-selection', selection: true,
            keys: [['f_ball_sel', 'script.i18n.str_105', '§fSelected ball: §e{b}', '§fBalón seleccionado: §e{b}']],
        },
        ...btaMenuAmounts,
        ...Object.keys(btaBalanceConsumers).map(file => ({ ...btaSlotBalance, file, menuBalance: true })),
        btaPaytableBonusSite, btaPaytableWildSite, btaPaytableJackpotSite,
        btaSlotCurrentBet,
        btaSlotBalance,
        btaSlotWin,
        btaLuckyWin,
        btaLuckyMult,
        btaLuckyDaily,
        ...btaCoinResultSites,
        {
            directory: 'ball', file: 'match.js', slotStyle: 'bta-narrator', narrator: true,
            entry: 'export function comment(type, name, force = false) {',
            keys: [
                ['tackle:0', 'script.i18n.str_260', 'Great tackle by {p}!', '¡Gran entrada de {p}!'],
                ['tackle:1', 'script.i18n.str_261', '{p} wins the ball back!', '¡{p} recupera el balón!'],
                ['tackle:2', 'script.i18n.str_262', 'Clean tackle from {p}!', '¡Robo limpio de {p}!'],
                ['handball:0', 'script.i18n.str_268', 'HANDBALL by {p}! The referee sees everything.', '¡MANO de {p}! El árbitro lo ve todo.'],
                ['handball:1', 'script.i18n.str_269', '{p} handles it! Foul.', '¡{p} la toca con la mano! Falta.'],
            ],
        },
        {
            file: 'index.js', entry: 'on("playerRespawned", (p) => {', field: 'death.fee', amount: 'fmt(paid)',
            title: 'title(p, "§4§lWASTED", paid ? t(p, "death.fee", fmt(paid)) : keep ? "" : t(p, "death.dropped"), 60);',
            keys: [
                ['en', 'script.i18n.str_821', 'Hospital bill: {0}'],
                ['es', 'script.i18n.str_1715', 'Factura del hospital: {0}'],
            ],
        },
        {
            file: 'achievements.js', entry: 'export function unlock(p, id) {', field: 'ach.unlocked', amount: 'fmt(ACH[id])',
            langImport: '__lfmcBtaAwardLang',
            title: 'title(p, "§6★ " + t(p, "ach." + id), t(p, "ach.unlocked", fmt(ACH[id])), 60);',
            keys: [
                ['en', 'script.i18n.str_771', 'Achievement · +{0}'],
                ['es', 'script.i18n.str_1686', 'Logro · +{0}'],
            ],
        },
        {
            file: 'bank.js', entry: 'export async function walletMenu(p) {', field: 'wallet.packed',
            langImport: '__lfmcBtaPackedLang',
            chat: 'if (o === "pack") { const v = packAll(p); sound(p, "sando.coin"); send(p, t(p, "wallet.packed", fmt(v))); }',
            keys: [
                ['en', 'script.i18n.str_508', '§aPacked {0}.'],
                ['es', 'script.i18n.str_1430', '§aAgrupaste {0}.'],
            ],
        },
        {
            file: 'bank.js', entry: 'export async function bankMenu(p) {', field: 'bank.deposited_bta',
            langImport: '__lfmcBtaBankReceiptLang',
            chat: 'if (bankDeposit(p, v)) { sound(p, "sando.coin"); send(p, t(p, "bank.deposited_bta", fmt(v))); }',
            keys: [
                ['en', 'script.i18n.str_499', '§aDeposited {0}.'],
                ['es', 'script.i18n.str_1421', '§aDepositaste {0}.'],
            ],
        },
        {
            file: 'bank.js', entry: 'export async function bankMenu(p) {', field: 'bank.withdrew_bta',
            langImport: '__lfmcBtaBankReceiptLang',
            chat: 'if (res === "ok") { sound(p, "sando.coin"); send(p, t(p, "bank.withdrew_bta", fmt(v))); }',
            keys: [
                ['en', 'script.i18n.str_500', '§aWithdrew {0}.'],
                ['es', 'script.i18n.str_1422', '§aRetiraste {0}.'],
            ],
        },
        {
            file: 'bank.js', entry: 'async function transferMenu(p) {', field: 'bank.sent',
            langImport: '__lfmcBtaTransferLang', numbered: 'bta-daily', chatName: 'to.name',
            chat: 'if (res === "ok") { sound(p, "sando.coin"); send(p, t(p, "bank.sent", fmt(v), to.name));',
            keys: [
                ['en', 'script.i18n.str_501', '§aSent {0} to {1}.'],
                ['es', 'script.i18n.str_1423', '§aEnviaste {0} a {1}.'],
            ],
        },
        {
            file: 'bank.js', entry: 'async function transferMenu(p) {', field: 'bank.received',
            langImport: '__lfmcBtaTransferLang', numbered: 'bta-daily', chatName: 'p.name', chatPlayer: 'to',
            chat: 'send(to, t(to, "bank.received", fmt(v), p.name)); sound(to, "sando.coin"); }',
            keys: [
                ['en', 'script.i18n.str_502', '§aYou received {0} from {1}.'],
                ['es', 'script.i18n.str_1424', '§aRecibiste {0} de {1}.'],
            ],
        },
        {
            file: 'places.js', entry: 'world.afterEvents.playerPlaceBlock.subscribe((ev) => {', field: 'place.added',
            langImport: '__lfmcBtaPlaceAddedLang', chatValue: 'defName(id.slice(10))',
            chat: '  const p = ev.player; send(p, t(p, "place.added", defName(id.slice(10))));\n  system.run(() => renameMenu(p, key(b)));',
            keys: [
                ['en', 'script.i18n.str_997', '§aNew place: {0}. Taxi, map, HUD and missions now know it.'],
                ['es', 'script.i18n.str_1887', '§aNuevo lugar: {0}. El taxi, el mapa, la HUD y las misiones ya lo conocen.'],
            ],
        },
        {
            file: 'places.js', entry: 'async function renameMenu(p, k) {', field: 'place.named',
            langImport: '__lfmcBtaPlaceNamedLang', chatValue: 'name',
            chat: 'if (x) { x.name = name; wset("bta:zones", list); send(p, t(p, "place.named", name)); }',
            keys: [
                ['en', 'script.i18n.str_1002', '§aPlace named: {0}'],
                ['es', 'script.i18n.str_1892', '§aLugar llamado: {0}'],
            ],
        },
        {
            directory: 'casino', dictionary: 'lang.js', file: 'games/slots.js',
            entry: 'export async function playSlot(p, ent) {', field: 'slot.spin', pairedField: 'lw.spin',
            langImport: '__lfmcBtaSlotLang',
            casinoButton: /t\(p, 'slot\.spin', fmt\(bet\)\)(?=, ICON\.spin\], \.\.\.betButtons\(p, 'slot' \+ kind, opts\))/g,
            keys: btaCasinoSpinKeys,
        },
        {
            directory: 'casino', dictionary: 'lang.js', file: 'games/dice.js',
            entry: 'export async function playLucky(p, ent) {', field: 'lw.spin', pairedField: 'slot.spin',
            langImport: '__lfmcBtaLuckyLang',
            casinoButton: /(?<=\[\[free \? t\(p, 'lw\.free_spin'\) : )t\(p, 'lw\.spin', fmt\(bet\)\)(?=, ICON\.wheel\], \.\.\.betButtons\(p, 'lucky', opts\))/g,
            keys: btaCasinoSpinKeys,
        },
        {
            directory: 'casino', dictionary: 'lang.js', file: 'games/dice.js',
            entry: 'export async function playLucky(p, ent) {', field: 'balance', numbered: 'bta-daily',
            balanceBody: /(menu\(p, t\(p, 'game\.lucky_wheel'\), )balanceLine\(p\) \+ '\\n\\n' \+ last(?=, btn\))/g,
            keys: btaCasinoBalanceKeys,
        },
        {
            directory: 'casino', dictionary: 'lang.js', file: 'ui.js',
            entry: 'export function betButtons(p, game, options) {', field: 'bet.up',
            langImport: '__lfmcBtaRaiseLang', buttonCore: './core.js', buttonAmount: 'fmt(cur)',
            casinoButton: /t\(p, 'bet\.up', fmt\(cur\)\)(?=, ICON\.bet\], \[t\(p, 'bet\.down'\), ICON\.bet\]\])/g,
            keys: [
                ['en', 'script.lang.str_109', 'Bet: §l{0}§r  (raise)'],
                ['es', 'script.lang.str_575', 'Apuesta: §l{0}§r  (subir)'],
            ],
        },
        ...btaCasinoStatsFields,
        {
            file: 'bank.js', entry: 'async function askAmount(p, title, max) {', field: 'all_amount',
            langImport: '__lfmcBtaBankAmountLang', sharedDictionary: 'scripts/casino/lang.js',
            dropdown: /(\[)[\w$]+\.M\(t\(p, "all_amount", fmt\(max\)\)\)(?=, \.\.\.presets\.map\(fmt\)\], \{ defaultValueIndex: 0 \}\))/g,
            keys: [
                ['en', 'script.i18n.str_318', 'All ({0})'],
                ['es', 'script.i18n.str_1243', 'Todo ({0})'],
            ],
        },
        {
            file: 'missions.js', entry: 'obj: (p, m) => t(p, "mis.escort", m.data.dest.name)',
            field: 'mis.escort', langImport: '__lfmcBtaEscortLang', escort: true,
            keys: [
                ['en', 'script.i18n.str_640', 'Escort the VIP to {0}'],
                ['es', 'script.i18n.str_1560', 'Escolta al VIP a {0}'],
            ],
        },
        {
            file: 'missions.js', entry: `obj: (p, m) => t(p, "mis.protect", ${btaProtectSeconds})`,
            field: 'mis.protect', countdown: 'protect', seconds: btaProtectSeconds,
            keys: [
                ['en', 'script.i18n.str_632', 'Protect the VIP ({0}s)'],
                ['es', 'script.i18n.str_1553', 'Protege al VIP ({0}s)'],
            ],
        },
        {
            file: 'jobs.js', entry: `obj: (p, m) => t(p, "job.guard", ${btaGuardSeconds})`,
            field: 'job.guard', countdown: 'security', seconds: btaGuardSeconds,
            keys: [
                ['en', 'script.i18n.str_570', 'Guard the post ({0}s)'],
                ['es', 'script.i18n.str_1492', 'Vigila el puesto ({0}s)'],
            ],
        },
    ];

    function btaSingleSlotNodes(ast, site, shared = false) {
        if (site.joined || site.selection) {
            const table = ast.body.flatMap(n => n.declaration?.declarations || [])
                .find(d => d.id.name === 'L')?.init;
            const property = (obj, name) => {
                if (obj?.type !== 'ObjectExpression') return;
                const fields = obj.properties.filter(p => !p.computed && propKey(p) === name);
                if (fields.length === 1) return fields[0].value;
            };
            const [[name,, en, es]] = site.keys;
            const nodes = ['en','es'].map(lang => property(property(table, lang), name));
            return nodes[0]?.value === en && nodes[1]?.value === es ? nodes : [];
        }
        if (site.narrator) {
            const declaration = ast.body.flatMap(node => node.declaration?.declarations ?? [])
                .find(node => node.id.name === 'NARR');
            const property = (object, name) => object?.type === 'ObjectExpression' &&
                object.properties.find(prop => propKey(prop) === name)?.value;
            return site.keys.flatMap(([slot, , en, es]) => {
                const [type, index] = slot.split(':');
                const nodes = ['en', 'es'].map(lang => {
                    const lines = property(property(declaration?.init, lang), type);
                    const count = type === 'handball' ? 2 : 3;
                    return lines?.type === 'ArrayExpression' && lines.elements.length === count ? lines.elements[index] : null;
                });
                return nodes[0]?.value === en && nodes[1]?.value === es ? nodes : [];
            });
        }
        const tables = ast.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : []);
        return site.keys.flatMap(([lang, , source]) => {
            const table = tables.find(node => node.id.name === (shared || site.dictionary === 'lang.js' ? lang : lang.toUpperCase()))?.init;
            if (table?.type !== 'ObjectExpression') return [];
            const names = site.pairedField ? [site.field, site.pairedField] : [site.field];
            const nodes = names.map(name => {
                const fields = table.properties.filter(prop => propKey(prop) === name);
                return fields.length === 1 && fields[0].value.value === source ? fields[0].value : null;
            });
            return nodes.every(Boolean) ? nodes : [];
        });
    }

    // #389: these dictionary slots disappear when an item or entity name
    // wins a bilingual import. In a later translation-only import the remaining
    // captions must keep their original fields, including around a missing row.
    NS.btaDirectoryHistory = (ast, history, en, languages) => {
        if (!ast?.body.some(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === 't')) return [];
        const groups = [
            ['en', 'shop', [[377, 'black_market', 'Black Market'], [378, 'restaurant', 'Restaurant'], [379, 'cafe', 'Café']]],
            ['en', 'shop', [[394, 'realestate', 'Real Estate Office'], [395, 'casino', 'Casino Cashier'],
                [396, 'jobs', 'Job Center'], [397, 'gang_boss', 'Gang Boss']]],
            ['en', 'shop', [[398, 'police_chief', 'Police Chief'], [399, 'army_officer', 'Army Officer'],
                [400, 'casino_boss', 'Casino Manager'], [401, 'coach', 'Football Coach']]],
            ['en', 'shop', [[403, 'vending', 'Vending Machine']]],
            ['es', 'shop', [[1329, 'vending', 'Máquina expendedora']]],
            ['en', 'shop', [[962, 'pick_type', 'Merchant']]],
            ['es', 'shop', [[1856, 'pick_type', 'Comerciante']]],
            ['en', 'job', [[575, 'waiter', 'Waiter'], [576, 'driver', 'Driver'], [577, 'security', 'Security guard'],
                [578, 'police', 'Police officer'], [579, 'transporter', 'Transporter'], [580, 'restaurant', 'Restaurant worker']]],
            ['es', 'job', [[1497, 'waiter', 'Mesero'], [1498, 'driver', 'Conductor'], [1499, 'security', 'Guardia de seguridad'],
                [1500, 'transporter', 'Transportista'], [1501, 'restaurant', 'Trabajador de restaurante']]],
        ];
        const shared = new Map([
            ['waiter', 'entity.sando:npc_waiter.name'],
            ['pick_type', 'entity.bta:merchant.name'],
            ['vending', 'tile.bta:vending_machine.name'],
        ]);
        const out = [];
        for (const [lang, prefix, slots] of groups) {
            const rows = slots.map(([id, field, source]) => {
                const key = 'script.i18n.str_' + id;
                const [node] = btaSingleSlotNodes(ast, { field: prefix + '.' + field, keys: [[lang, key, source]] });
                // A bilingual export may already use the matching NPC in
                // several locales. Keep it unless a dedicated translation differs.
                const npc = field === 'casino' ? 'entity.sando:npc_cashier.name' :
                    field === 'casino_boss' ? 'entity.sando:npc_manager.name' : null;
                const reuse = npc && en?.get(npc) === source &&
                    (!history.has(key) || history.get(key) === languages?.get('zh_CN')?.map.get(npc)) &&
                    [...(languages?.values() || [])].every(({ map }) =>
                        !map.has(key) || map.get(key) === source || map.get(key) === map.get(npc));
                return [key, source, node, reuse ? npc : shared.get(field)];
            });
            if (!rows.every(([key, source, node]) => node && (!en?.has(key) || en.get(key) === source))) continue;
            if (rows.some(([key]) => history.has(key))) out.push(rows);
        }
        return out;
    };

    function btaSingleSlotDictionary(dict, ast, site, shared = false) {
        if (site.narrator || site.joined || site.selection) return !!dict && !!ast && btaSingleSlotNodes(ast, site).length === 2 * site.keys.length &&
            site.keys.every(([, key, en, es]) => [en, es].every(source => dict.includes(JSON.stringify([source, key]))));
        return !!dict && !!ast && btaSingleSlotNodes(ast, site, shared).length === site.keys.length * (site.pairedField ? 2 : 1) &&
            site.keys.every(([, key, source]) => dict.includes(JSON.stringify([source, key])));
    }

    const btaJoinedCall = 'export function msgT(p, key, params) { try { p.sendMessage(__i18n_playerChat(p, (t(p, key, params)))); } catch {} }';
    const btaEscortRouteMarker = '/* LFMC escort routes */ {}';
    const btaNarratorLine = /    try \{ p\.sendMessage\(\w+_playerChat\(p, \(n\.prefix \+ arr\[idx % arr\.length\]\.replace\("\{p\}", name \?\? "\?"\)\)\)\); \} catch \{\}/g;
    NS.btaNarratorFields = (script, ast) => {
        const site = btaSingleSlotSites.find(site => site.narrator);
        const original = 'p.sendMessage(n.prefix + arr[idx % arr.length].replace("{p}", name ?? "?"));';
        return script.includes(site.entry) && script.includes(original) &&
            btaSingleSlotNodes(ast, site).length === 2 * site.keys.length ? site.keys.map(row => row.slice(1)) : [];
    };

    // #391: when only one translated receipt survives, sequence alignment can
    // swap buy and sell. Preserve both verified fields, even the untranslated one.
    NS.btaReceiptHistory = (ast, shops, core, history, en) => {
        const sites = btaSingleSlotSites.filter(site => site.receipt);
        if (!ast || !sites.every(site => NS.btaReceiptCaller(shops, core, site))) return [];
        return ['en', 'es'].map(lang => sites.flatMap(site => {
            const row = site.keys.find(([code]) => code === lang);
            return btaSingleSlotNodes(ast, { ...site, keys: [row] }).length === 1 ? [row.slice(1)] : [];
        })).filter(rows => rows.length === sites.length && rows.some(([key]) => {
            if (en?.has(key) || !history.has(key)) return false;
            const value = NS.numberedValue(history.get(key), 'bta-receipt');
            return ['%1$s', '%2$s', '%3$s'].every(slot => value.includes(slot));
        }) && rows.every(([key, source]) => !en?.has(key) ||
            NS.numberedValue(en.get(key), 'bta-receipt') === NS.numberedValue(source, 'bta-receipt')));
    };

    NS.btaReceiptCaller = (ast, core, site) => {
        if (!ast || !core?.includes('export const PREFIX = ') ||
            !core.includes('export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }')) return false;
        const fromCore = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === './core.js');
        if (!['valid','send','fmt'].every(name => fromCore.some(n => n.specifiers.some(s =>
            s.imported?.name === name && s.local.name === name)))) return false;
        const func = ast.body.find(n => n.type === 'FunctionDeclaration' && n.async &&
            n.id.name === (site.field === 'shop.bought' ? 'doBuy' : 'sellMenu'));
        if (!func) return false;
        let calls = 0;
        walk(func.body, n => {
            if (n.type === 'CallExpression' && n.callee.name === 'send' && n.arguments[0]?.name === 'p' &&
                n.arguments[1]?.callee?.name === 't' && n.arguments[1].arguments[1]?.value === site.field) calls++;
        });
        return calls === 1;
    };

    function btaSingleSlotSite(script, dictionary, ast, site, hud, missions) {
        if (site.selection) return btaSingleSlotDictionary(dictionary, ast, site);
        if (site.joined) return !!script?.includes(btaJoinedCall) &&
            script.indexOf(btaJoinedCall) === script.lastIndexOf(btaJoinedCall) &&
            script.includes('import { t } from "./i18n.js";') &&
            script.includes('import { Player as __i18n_ChatPlayer } from "@minecraft/server";') &&
            btaSingleSlotDictionary(dictionary, ast, site);
        if (site.coinResult) return btaCoinResultCall(script, site);
        if (site.luckyWin || site.luckyMult || site.luckyDaily) return btaLuckyResultCall(script, site);
        if (site.slotWin) return btaSlotWinCall(script);
        if (site.currentBet || site.slotBalance) return btaSlotBetCall(script);
        if (site.narrator) return !!script?.includes(site.entry) && [...script.matchAll(btaNarratorLine)].length === 1;
        if (site.casinoButton) return !!script?.includes(site.entry) && [...script.matchAll(site.casinoButton)].length === 1;
        if (site.balanceBody) return !!script?.includes(site.entry) && [...script.matchAll(site.balanceBody)].length === 1;
        if (site.statsRow) return !!script?.includes(site.entry) && script.includes(btaCasinoStatsSetup) &&
            script.includes(site.statsRow) && script.indexOf(site.statsRow) === script.lastIndexOf(site.statsRow) &&
            [...script.matchAll(btaCasinoStatsBody)].length === 1;
        if (!script?.includes(site.entry) ||
            (!site.receipt && !site.chatName && !site.chatValue && !btaSingleSlotDictionary(dictionary, ast, site))) return false;
        if (site.dropdown) return !script.includes(site.langImport) && [...script.matchAll(site.dropdown)].length === 1;
        if (site.escort && script.includes(btaEscortRouteMarker)) return true;
        if (site.countdown) {
            const unique = (text, anchor) => text.includes(anchor) && text.indexOf(anchor) === text.lastIndexOf(anchor);
            return missions && !missions.includes(btaCountdownLang) && unique(script, site.entry) &&
                (site.countdown !== 'security' || script.includes('MISSIONS.security = {')) && unique(missions, btaMissionObjective) &&
                ((unique(missions, btaMissionRow) && hud?.includes(btaEscortTag)) ||
                    (unique(missions, btaEscortProvider) && btaEscortCapture.test(hud || '')));
        }
        if (site.receipt && (!/const \w+_shopButton = \(id, name, price\) => \{/.test(script) ||
            !script.includes('import { t, itemName } from "./i18n.js";') ||
            !dictionary?.includes('export function getLang(p)') || script.includes('__lfmcReceipt'))) return false;
        const anchor = site.escort ? btaEscortProvider : site.chat ?? site.title;
        return script.includes(anchor) && script.indexOf(anchor) === script.lastIndexOf(anchor) &&
            (!site.langImport || !script.includes(site.langImport)) && (!site.escort || btaEscortCapture.test(hud || ''));
    }

    const btaEscortCapture = /if \((\w+_barCapture) && r\[(\w+_dutyLine)\]\) \1\.push\(\[lines\.length, r\[\2\]\]\);(?=\n    lines\.push\(r\.text\);)/;

    const btaReadLocale = `        let locale = "";
        try { locale = String(p.clientSystemInfo?.locale || "").toLowerCase().replace(/-/g, "_"); } catch { }`;

    function btaBetImport(ast, name, path) {
        return ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
    }

    // #469. A pre-translated dictionary is not a source of author labels.
    NS.btaNoBetSources = (dict, ui) => {
        const keys = [['en',null,'-- no bet --'], ['es',null,'-- sin apuesta --']];
        const field = {dictionary:'lang.js',field:'none',keys};
        if (!dict || !ui || !btaBetImport(ui, 't', './core.js') || btaSingleSlotNodes(dict,field).length !== 2) return [];
        const items = ui.body.filter(n => n.type === 'ExportNamedDeclaration').map(n => n.declaration);
        const zero = items.some(n => n?.kind === 'const' && n.declarations.some(d =>
            d.id.name === 'AMOUNTS' && d.init?.elements?.[0]?.value === 0));
        const fn = items.find(n => n?.type === 'FunctionDeclaration' && n.id.name === 'amountLabels');
        const expr = fn?.body.body.length === 1 && fn.body.body[0].argument;
        const map = expr?.callee, cb = expr?.arguments?.[0], choose = cb?.body, call = choose?.alternate;
        if (!zero || fn?.params[0]?.name !== 'p' || fn.params.length !== 1 || propName(map) !== 'map' || map.object.name !== 'AMOUNTS' ||
            cb?.type !== 'ArrowFunctionExpression' || !cb.params[0]?.name || choose?.test?.name !== cb.params[0].name ||
            choose.consequent?.callee?.name !== 'fmt' || choose.consequent.arguments?.[0]?.name !== cb.params[0].name ||
            call?.type !== 'CallExpression' || call.callee.name !== 't' || call.arguments[0]?.name !== 'p' ||
            call.arguments.length !== 2 || call.arguments[1].value !== 'none') return [];
        return keys.map(row => row[2]);
    };

    // #475. Back and Exit have distinct effects. Their neighbouring Yes
    // caption can absorb the wrong row in a translation-only import.
    const navigationFields = [
        ['en','yes',312,'Yes'], ['en','back',313,'Back'], ['en','exit',314,'Exit'],
        ['es','back',1238,'Atrás'], ['es','exit',1239,'Salir']
    ].map(([lang,field,n,source]) => ({lang,field,key:'script.i18n.str_'+n,source}));
    function navigationOwner(ast) {
        const fields = ast?.body.flatMap(n => n.declaration?.declarations || [])
            .find(d => d.id.name === 'STRINGS')?.init?.properties;
        const find = id => ast?.body.map(n => n.declaration).find(n =>
            n?.type === 'FunctionDeclaration' && n.id?.name === id);
        const lookup = find('t');
        if (!lookup || !find('getLang') || lookup.params[0]?.name !== 'p') return false;
        let selects = false, reads = false;
        walk(lookup, n => {
            if (n.type === 'CallExpression' && n.callee.name === 'getLang' && n.arguments[0]?.name === 'p') selects = true;
            if (n.type === 'MemberExpression' && n.object.name === 'STRINGS' && n.computed) reads = true;
        });
        return selects && reads && fields?.length === 2 && ['en','es'].every(lang => fields.some(p =>
            !p.computed && propKey(p) === lang && p.value?.name === lang.toUpperCase()));
    }

    NS.btaNavigationHistory = (ast, history) => {
        const get = n => history.get('script.i18n.str_'+n);
        const anchors = [310,311,315,316,317,1237,1240,1241,1242];
        if (!/^§3/.test(get(310)) || !/^§4/.test(get(311)) || get(1237) !== 'BTA HUD' ||
            ![315,316,317].every(n => get(n) && get(n) === get(n+925)) || !navigationOwner(ast)) return;
        const fields = [], displaced = new Map();
        for (const lang of ['en','es']) {
            const rows = navigationFields.filter(r => r.lang === lang);
            if (!rows.every(({field,key,source}) => btaSingleSlotNodes(ast,{field,keys:[[lang,key,source]]}).length === 1)) return;
            for (const {key,source} of rows) {
                if (rows.some(r => r.key !== key && r.source === history.get(key))) displaced.set(key,source);
            }
            if (rows.some(({key}) => !history.has(key) || displaced.has(key)))
                for (const {key,source} of rows) fields.push([key,source]);
        }
        if (fields.length) return { fields, displaced, evidence:anchors.map(i => 'script.i18n.str_'+i) };
    };

    function btaActionRegistrations(script) {
        if (!script) return;
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        if (!rt) return;
        let ast;
        try { ast = parse(script); } catch { return; }
        const calls = ast.body.map(n => n.expression).filter(n =>
            n?.type === 'CallExpression' && propName(n.callee) === 'reg' && n.callee.object.name === rt);
        if (calls.length !== 1) return;
        const pairs = calls[0].arguments[0]?.elements?.filter(pair =>
            pair?.elements?.length === 2 && pair.elements.every(isStr)).map(pair => pair.elements.map(n => n.value));
        if (pairs) return {ast,pairs};
    }

    NS.btaNavigationActions = script => {
        const {ast,pairs} = btaActionRegistrations(script) || {};
        if (!navigationOwner(ast)) return [];
        const vars = ast.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []);
        return navigationFields.filter(row => row.field !== 'yes').flatMap(row => {
            const props = vars.find(d => d.id.name === row.lang.toUpperCase())?.init?.properties;
            const fields = props?.filter(p => !p.computed && propKey(p) === row.field);
            if (fields?.length !== 1 || !isStr(fields[0].value)) return [];
            const hits = pairs.filter(([s,k]) => s === row.source || k === row.key);
            if (hits.length !== 1 || hits[0][0] !== row.source || hits[0][1] !== row.key) return [];
            return [{...row,literal:fields[0].value.value}];
        });
    };

    // The casino buttons reuse getLang from core.js. Never introduce
    // a named import unless the module really exports the function.
    NS.btaCasinoHasLanguage = (ast, script) => {
        if (!ast && script) try { ast = parse(script); } catch { return false; }
        return ast?.body.some(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id?.name === 'getLang' &&
            n.declaration.params.length === 1 && n.declaration.params[0].name === 'p');
    };

    NS.patchBtaNavigation = (script, kind, routes) => {
        if (!script || !routes.length || script.includes('__lfmcNavigation')) return script;
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        if (!rt) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        const casino = ['npcs','stats','ui'].includes(kind);
        const origin = casino ? './core.js' : './i18n.js';
        if (!btaBetImport(ast,'t',origin) || !btaBetImport(ast,'ActionFormData','@minecraft/server-ui') ||
            casino && !btaBetImport(ast,'ICON',origin) || kind === 'shops' && !btaBetImport(ast,'HOOKS','./core.js')) return script;
        const targets = {
            bank:['walletMenu','deliveriesMenu'], jobs:['jobsMenu'], shops:['waiterMenu'],
            npcs:['gamesInfo'], stats:['showStats','showTop'], ui:['menu']
        };
        const markers = {
            walletMenu:'if (o === "back") return;', deliveriesMenu:'r.selection !== 0',
            jobsMenu:'if (a === "back") return;', waiterMenu:'r.selection >= menu.length',
            gamesInfo:'r.selection >= GAMES.length', showStats:"t(p, 'st.title')", showTop:"t(p, 'top.title')",
            menu:'for (const [txt, ic] of buttons) f.button('
        };
        const edits = [];
        for (const id of targets[kind]) {
            const fn = kind === 'shops' ? ast.body.map(n => n.expression).find(n =>
                n?.type === 'AssignmentExpression' && n.left?.object?.name === 'HOOKS' && propName(n.left) === id)?.right :
                ast.body.map(n => n.declaration).find(n => n?.type === 'FunctionDeclaration' && n.id?.name === id);
            if (fn?.params?.[0]?.name !== 'p' || (id === 'menu' ? fn.params[3]?.name !== 'buttons' :
                fn.params.length !== 1)) return script;
            const code = script.slice(fn.start,fn.end);
            if (!code.includes(markers[id]) || !code.includes('new ActionFormData()')) return script;
            const text = id === 'menu' ? 'txt' : casino ? "t(p, 'back')" :
                kind === 'shops' ? 't(p, "exit")' : 't(p, "back")';
            const icon = id === 'menu' ? 'ic' : casino ? 'ICON.exit' : '"textures/sando_ui/exit"';
            let safe = true;
            const calls = [];
            walk(fn,n => {
                if (n.type === 'Identifier' && ['t','ActionFormData',rt,'ICON'].includes(n.name) &&
                    n.parent.callee !== n && n.parent.object !== n) safe = false;
                if (n.type !== 'CallExpression' || propName(n.callee) !== 'button') return;
                const [arg,image] = n.arguments;
                if (!arg || script.slice(arg.start,arg.end) !== rt+'.M('+text+')') return;
                if (id === 'deliveriesMenu' ? n.arguments.length !== 1 :
                    n.arguments.length !== 2 || script.slice(image.start,image.end) !== icon) safe = false;
                const value = '__lfmcNavigation(p, '+text+')';
                calls.push([arg, id === 'menu' ? 'ic === ICON.exit ? '+value+' : '+rt+'.M(txt)' : value]);
            });
            if (!safe || calls.length !== 1) return script;
            edits.push(calls[0]);
        }
        for (const [n,value] of edits.sort((a,b) => b[0].start - a[0].start))
            script = script.slice(0,n.start)+value+script.slice(n.end);
        return script + `
import { getLang as __lfmcNavigationLang } from "${origin}";
function __lfmcNavigation(p, value) {
    const table = ${JSON.stringify(routes)};
    const lang = table.some(r => r[1] === value) && __lfmcNavigationLang(p);
    const row = table.find(r => r[0] === lang && r[1] === value);
    if (row) {
${btaReadLocale}
        if (!locale || !row[3] || row[3].includes(locale)) return {text:row[2]};
    }
    return ${rt}.M(value);
}
`;
    };

    // #486. A missing current translation can swap actions before the menu
    // is generated. Match the complete order of both author blocks, the
    // conversion rate, receipt formats and the press denominations.
    NS.btaCashHistory = (dict,ui,history) => {
        const starts = [...history].filter(([k,v]) =>
            /^script\.lang\.str_\d+$/.test(k) && /^1 [^=|]+ = 1 [^=|]+$/.test(v))
            .map(([k]) => +k.split('_').pop()).sort((a,b) => a-b);
        if (starts.length !== 2 || NS.btaNoBetSources(dict,ui).length !== 2) return;
        const labels = ['ex.','bank.','vault.','press.'].flatMap(p => btaCashTerms.filter(t => t[0].startsWith(p)));
        const table = dict.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        const blocks = dict.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []);
        if (table?.properties?.length !== 2 || !['en','es'].every((lang,i) => {
            if (!table.properties.some(p => !p.computed && propKey(p) === lang && p.value?.name === lang)) return false;
            const rows = blocks.find(d => d.id.name === lang)?.init?.properties || [];
            const first = rows.findIndex(p => propKey(p) === 'ex.body');
            return first >= 0 && labels.every(([name,en,es],j) => {
                const p = rows[first+j];
                return p && !p.computed && propKey(p) === name && p.value?.value === (i ? es : en) &&
                    rows.filter(q => !q.computed && propKey(q) === name).length === 1;
            });
        })) return;
        const key = (n,i) => 'script.lang.str_'+(starts[i]+n);
        const get = (n,i=0) => history.get(key(n,i));
        if (starts[1]-starts[0] < labels.length || ![[4,'§a{0}'],[5,'§2{0}'],[6,'({0})'],
            [8,'§2{0}'],[14,'§a{0}']].every(([n,s]) => get(n)?.includes(s)) ||
            !['$50','$100','$500','$1000'].every(s => get(19)?.includes(s))) return;
        const groups = [[1,2,3],[9,10],[11,12],[15,16,17]];
        const fields = [], evidence = [];
        for (const [n,row] of labels.entries()) {
            const missing = [0,1].filter(i => !get(n,i) || get(n,i) === row[i+1]);
            if (missing.length) {
                const group = groups.find(g => g.includes(n));
                if (!group || fields.length) return;
                for (const i of missing)
                    for (const j of group) fields.push([key(j,i),labels[j][i+1]]);
            } else if (n !== 2 && get(n) !== get(n,1)) return;
            evidence.push(key(n,0),key(n,1));
        }
        if (fields.length) return {fields,evidence,displaced:new Map()};
    };

    // #484. In a Chinese-only import, omitting just the block label lets
    // its opposite claim the empty slot. Verify both languages of the
    // admin group before reserving the original pair for that language.
    NS.btaPickupHistory = (dict,ui,history) => {
        const id = n => 'script.lang.str_'+n, get = n => history.get(id(n));
        const labels = [
            ['mgr.admin_body','Casino settings for admins.','Ajustes del casino para admins.'],
            ['mgr.reset_jp','Reset jackpot to {0}','Reiniciar jackpot a {0}'],
            ['mgr.pickup_off','Block survival pickup','Bloquear recoger en supervivencia'],
            ['mgr.pickup_on','Allow survival pickup','Permitir recoger en supervivencia'],
            ['mgr.done','Saved.','Guardado.']
        ];
        // Keep the script as the recorded source on the next import,
        // even if the missing translation was filled with author text.
        const enGap = !get(431) || get(431) === labels[2][1];
        const esGap = !get(873) || get(873) === labels[2][2];
        const proof = [[429,871],[430,872],[432,874],[433,875],[434,876],[435,877]];
        if (enGap === esGap || !proof.every(([a,b]) => get(a) && get(a) === get(b)) ||
            !get(430).includes('{0}') || get(434).split('|').length !== 3 ||
            get(435).split('|').length !== 3 || get(433).includes('|') ||
            NS.btaNoBetSources(dict,ui).length !== 2) return;
        const table = dict.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        if (table?.properties?.length !== 2 || !['en','es'].every(l => table.properties.some(p =>
            !p.computed && propKey(p) === l && p.value?.name === l))) return;
        if (!labels.every(([field,en,es]) => btaSingleSlotNodes(dict,{
            dictionary:'lang.js',field,keys:[['en',null,en],['es',null,es]]
        }).length === 2)) return;
        const [off,on,lang] = enGap ? [431,432,1] : [873,874,2];
        const mate = get(enGap ? 873 : 431), permit = get(on);
        if (!mate.trim() || mate === permit || permit === get(433)) return;
        return {fields:[[id(off),labels[2][lang]],[id(on),labels[3][lang]]],
            evidence:[431,873,...proof.flat()].map(id), displaced:new Map()};
    };

    // #473. In a partial Chinese history the normal text alignment can
    // swap a zero option with the action that replaces the casino.
    NS.btaCasinoControlHistory = (dict, ui, history) => {
        const id = n => 'script.lang.str_'+n, get = n => history.get(id(n));
        // A Chinese-only return can omit the first two labels. Require
        // the same number of surviving matches. Never treat an edited
        // caption as a missing one or infer a layout from a gap alone.
        const anchors = !get(95) || !get(561) && !get(562) ? [97,100,101,102,103] :
            !get(94) || !get(560) && !get(562) ? [95,97,100,101,102] : [94,95,100,101,102];
        if (anchors.some(n => !get(n)) || !/^§7.*=/.test(get(102))) return;
        const current = anchors.every(n => get(n) === get(n+466));
        // In the older FULL layout three of the Spanish ordinals actually
        // contain a complete wheel rule and its two lines. Never pin them.
        const older = !current && get(564) && (get(563)?.match(/x\d+/gi) || []).length >= 2 &&
            get(563).split('=').length >= 3 && get(562) === get(563)+'\\n'+get(564);
        if (!current && !older) return;
        const zero = NS.btaNoBetSources(dict,ui);
        if (zero.length !== 2) return;
        const exportMap = dict.body.flatMap(n => n.declaration?.declarations || [])
            .find(d => d.id.name === 'L')?.init?.properties;
        if (exportMap?.length !== 2 || !['en','es'].every(lang => exportMap.some(p =>
            !p.computed && propKey(p) === lang && p.value?.name === lang))) return;
        const groups = [], displaced = new Map();
        for (const lang of current ? ['en','es'] : ['en']) {
            const es = lang === 'es', start = es ? 560 : 94;
            const table = dict.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : [])
                .find(d => d.id.name === lang)?.init;
            const literal = name => {
                const ps = table?.properties?.filter(p => !p.computed && propKey(p) === name);
                if (ps?.length === 1 && isStr(ps[0].value)) return ps[0].value.value;
            };
            const warn = literal('casino.rebuild_warn');
            if (!warn || !(es ? /^Reconstruye el casino en el mismo lugar.* Todo lo de adentro se reemplaza\.$/ :
                /^Rebuilds the casino in the same place.* Everything inside is replaced\.$/).test(warn)) return;
            const cells = es ? ['Mis estadísticas','Reglas','Tabla de premios',zero[1],'RECONSTRUIR / ACTUALIZAR CASINO'] :
                ['My stats','Rules','Paytable',zero[0],'REBUILD / UPDATE CASINO'];
            if (!['stats','rules','paytable','none','casino.rebuild'].every((k,i) => literal(k) === cells[i]) ||
                literal('fw.legend') !== (es ? '§7Color = premio:' : '§7Colour = prize:') ||
                es && literal('back') !== 'Volver') return;
            const rows = cells.slice(2).concat(warn).map((value,i) => [id(start+2+i),value]);
            if (!get(start) || !get(start+1)) groups.push([id(start),cells[0]],[id(start+1),cells[1]]);
            if (es) rows.unshift([id(559),'Volver']);
            // A missing English member can swap the two translations.
            // In the Spanish pair only protect the surviving first entry:
            // a missing second slot can already be in use elsewhere.
            const pair = (a,b,f,g,left,right) => {
                if (literal('quick.'+f) !== left || literal('quick.'+g) !== right) return;
                const one = get(a)?.trim(), two = get(b)?.trim();
                if (es) {
                    if (one && !two) groups.push([id(a),left]);
                } else if (!!one !== !!two) groups.push([id(a),left],[id(b),right]);
            };
            if (!es) pair(114,115,'spin','race','SPIN!','START RACE!');
            if (es) pair(580,581,'in_progress','watching','§eHay una ronda en curso...','§e¡Suerte! Mira el juego...');
            else pair(117,118,'in_progress','watching','§eA round is running...','§eGood luck! Watch the game...');
            // A previous export can leave a fallback under a different
            // action. Keep the file contents, but protect the active labels.
            for (const [key,source] of rows) {
                const value = history.get(key);
                if ((source === cells[4] || source === 'Volver') && value === cells[3] ||
                    source === cells[3] && value === cells[4]) displaced.set(key,source);
            }
            if (rows.some(([key]) => !history.has(key) || displaced.has(key)))
                groups.push(...rows);
        }
        // In the older layout the Spanish key can still have a
        // player's own yellow message while its neighbour is a rule.
        if (older && /^§e/.test(get(581)) && !/^§e/.test(get(580)) &&
            btaSingleSlotNodes(dict,{dictionary:'lang.js',field:'quick.watching',
                keys:[['es',581,'§e¡Suerte! Mira el juego...']]}).length === 1)
            groups.push([id(581),'§e¡Suerte! Mira el juego...']);
        const aliases = older && !history.has(id(92)) && !history.has(id(93)) && !!get(94) && !!get(95);
        // Only a verified older history with the same pair of colour
        // captions can leave the purple label on the Spanish rules button.
        const color = (name,en,es) => btaSingleSlotNodes(dict,{dictionary:'lang.js',
            field:'col.'+name, keys:[['en',null,en],['es',null,es]]}).length === 2;
        const colors = older && get(104) && get(105) && get(104) === get(570) &&
            get(105) === get(571) && get(104) !== get(105) &&
            color('green','Green','Verde') && color('purple','Purple','Morado');
        if (colors) displaced.set(id(571),'Reglas');
        if (groups.length || colors || aliases) return {
            fields:groups, displaced, aliases,
            evidence:anchors.concat(current ? anchors.map(n=>n+466) : [562,563,564],
                colors ? [104,105,570,571] : [], aliases ? [92,93,94,95] : []).map(id)
        };
    };

    NS.patchBtaBetOptions = (script, game, blocked) => {
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        if (!rt || script.includes('__lfmcBetOptions')) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        if (!btaBetImport(ast, 'ModalFormData', '@minecraft/server-ui') || !btaBetImport(ast, 'amountLabels', '../ui.js') ||
            !btaBetImport(ast, 't', '../core.js')) return script;
        const names = {shared:['playRoulette','playFortune','playHorses'],dice:['amountsForm'],cards:['playBaccarat']};
        const edits = [], player = game === 'shared' ? 'pp' : 'p';
        const isForm = n => {
            while (n?.type === 'CallExpression' && ['title','dropdown'].includes(propName(n.callee))) n = n.callee.object;
            return n?.type === 'NewExpression' && n.callee.name === 'ModalFormData';
        };
        const onForm = n => {
            const obj = n.callee.object;
            if (isForm(obj)) return true;
            if (obj?.name !== 'f') return false;
            for (let scope = n.parent; scope; scope = scope.parent) {
                if (scope.params?.some(p => p.name === 'f')) return false;
                if (scope.type !== 'BlockStatement') continue;
                const local = scope.body.find(s => s.declarations?.some(d => d.id.name === 'f'));
                if (local) return local.kind === 'const' && local.start < n.start &&
                    local.declarations.some(d => d.id.name === 'f' && isForm(d.init));
            }
            return false;
        };
        let safe = true;
        walk(ast, n => {
            if (n.type === 'Identifier' && ['amountLabels','ModalFormData'].includes(n.name) &&
                n.parent.type !== 'ImportSpecifier' && n.parent.callee !== n) safe = false;
            if (n.type === 'Identifier' && n.name === 't' && n.parent.callee !== n) {
                for (let parent = n.parent; parent; parent = parent.parent) {
                    if (parent.type === 'FunctionDeclaration' && names[game]?.includes(parent.id?.name)) safe = false;
                }
            }
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'dropdown') return;
            const list = n.arguments[1];
            let fn = n.parent;
            while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
            if (!list || !names[game]?.includes(fn?.id?.name) || !onForm(n)) return;
            const single = list.type === 'ArrayExpression' && fn.id.name === 'playRoulette';
            const node = single ? list.elements[0] : list;
            if (node?.type !== 'CallExpression') return;
            const raw = single ? "t(pp, 'none')" : 'amountLabels('+player+')';
            const expected = rt+(single ? '.M(' : '.MA(')+raw+')';
            if (script.slice(node.start,node.end) !== expected) return;
            const value = single ? '__lfmcBetOptions(pp, ['+raw+'])[0]' :
                '__lfmcBetOptions('+player+', '+raw+')';
            edits.push([node.start,node.end,value]);
        });
        if (!safe || !edits.length) return script;
        for (const [start,end,value] of edits.sort((a,b)=>b[0]-a[0])) {
            script = script.slice(0,start)+value+script.slice(end);
        }
        // Let the same mapper handle all amounts and the unaffected languages.
        return script + `
function __lfmcBetOptions(p, values) {
    const mapped = ${rt}.MA(values);
    const blocked = ${JSON.stringify(blocked)}.find(pair => pair[0] === values[0]);
    if (!blocked) return mapped;
${btaReadLocale}
    if (!locale || blocked[1].includes(locale)) mapped[0] = values[0];
    return mapped;
}
`;
    };

    // #471. A guide label can be a literal from an already translated
    // dictionary. Require its field and the original runtime registration.
    NS.btaGuideActions = (dict, script) => {
        const {ast,pairs} = btaActionRegistrations(script) || {};
        if (!ast) return [];
        const bindings = (dict || ast).body.flatMap(n => n.declaration?.declarations || []);
        const languages = bindings.find(d => d.id.name === 'L')?.init?.properties;
        if (languages?.length !== 2 || !['en','es'].every(lang => languages.some(p =>
            !p.computed && propKey(p) === lang && p.value?.name === lang))) return [];
        const tables = (dict || ast).body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []);
        const result = [];
        for (const [field,en,es] of [
            ['back',/^Back$/,/^Volver$/],
            ['exit',/^Exit$/,/^Salir$/],
            ['stats',/^My stats$/,/^Mis estadísticas$/], ['rules',/^Rules$/,/^Reglas$/],
            ['paytable',/^Paytable$/,/^Tabla de premios$/],
            ['casino.rebuild',/^REBUILD \/ UPDATE CASINO$/,/^RECONSTRUIR \/ ACTUALIZAR CASINO$/],
            ['casino.rebuild_warn',/^Rebuilds the casino in the same place.* Everything inside is replaced\.$/,
                /^Reconstruye el casino en el mismo lugar.* Todo lo de adentro se reemplaza\.$/]
        ]) {
            for (const [lang, pattern] of [['en',en],['es',es]]) {
                const table = tables.find(d => d.id.name === lang)?.init;
                const fields = table?.properties?.filter(p => !p.computed && propKey(p) === field);
                const rows = pairs.filter(([source]) => pattern.test(source));
                if (fields?.length !== 1 || !isStr(fields[0].value)) {
                    if (['exit','stats','rules','paytable'].includes(field)) continue;
                    return [];
                }
                if (rows.length !== 1) continue;
                const [source,key] = rows[0];
                if (['stats','rules','paytable'].includes(field) && pairs.some(([v,k]) => k === key && v !== source)) continue;
                if (/^script\.(?:i18n|lang)\.str(?:_\d+)?$/.test(key)) {
                    const action = {field, lang, key, source, literal:fields[0].value.value};
                    if (field === 'stats' && lang === 'en') {
                        const word = pairs.filter(([s,k]) => s === 'Stats' || k === 'script.lang.word');
                        if (word.length === 1 && word[0][0] === 'Stats' && word[0][1] === 'script.lang.word')
                            action.word = word[0][1];
                    }
                    result.push(action);
                }
            }
        }
        return result;
    };

    // Recognize the conflicting rules by their complete lines, not by
    // translated words, the length of a label, or a nearby key number.
    NS.btaGuideConflicts = table => {
        const values = new Set([...table].filter(([k]) => /^script\.lang\.str(?:_\d+)?$/.test(k)).map(([,v]) => v));
        const titles = new Set(), warnings = new Set(), rules = [];
        const stats = new Set(), headings = new Set(), payouts = new Set();
        const wheel = line => (line.match(/x\d+/gi) || []).join(' ').toLowerCase() === 'x1 x2 x5 x10 x20';
        const bonus = line => (line.match(/x\d+/gi) || []).length >= 2 && line.split('=').length >= 3;
        for (const text of values) {
            const [first,last,extra] = text.split('\\n');
            if (!last || extra != null) continue;
            const odds = (first.match(/x\d+/gi) || []).length;
            if (odds >= 2 && first.split('=').length >= 3) titles.add(last);
            if (/x\d+\s*=\s*\d/i.test(first) && values.has(first) && values.has(last)) warnings.add(text);
            if (odds >= 3 && last.includes('=') && values.has(last)) rules.push(last);
            if (wheel(first) && last.includes('=')) {
                stats.add(first);
                headings.add(last);
            }
            if (bonus(first) && (values.has(first) || values.has(last))) payouts.add(text);
        }
        // Another revision can keep the clauses in separate entries.
        // Require the actual complete opening and ending to agree.
        const pieces = [...values].filter(s => s.length >= 5 && !s.includes('\\n'));
        const complete = (value, check) => pieces.some(first => check(first) && value.startsWith(first) &&
            value.length > first.length && pieces.some(last => value.endsWith(last) &&
                (first.length + last.length === value.length || wheel(first) && first.length + last.length < value.length)));
        return (field, value) => field === 'stats' ? stats.has(value) ||
            wheel(value) && complete(value,wheel) :
            field === 'rules' ? headings.has(value) ||
                value.includes('=') && complete(value,s => s.includes('=') &&
                    [...headings].some(line => line.startsWith(s))) :
            field === 'paytable' ? payouts.has(value) :
            field === 'casino.rebuild' ? titles.has(value) :
            field === 'casino.rebuild_warn' ? warnings.has(value) :
            rules.some(line => line.endsWith(value) && /[.。!?！？]\s*$/.test(line.slice(0,-value.length)));
    };

    // An older export can already contain the fallback for Rebuild
    // on Paytable. On a bilingual return all three keys may be rotated.
    // Only reject the exact conflict, after checking each live owner.
    NS.btaReturnedHelp = (actions, amounts, read, word) => {
        const found = new Map();
        const key = n => 'script.lang.str_'+n;
        const get = n => read(key(n));
        const action = (field,lang,n) => actions.some(a => a.field === field &&
            a.lang === lang && a.key === key(n) && a.source === a.literal);
        const empty = n => amounts.some(a => a.key === key(n) && a.source === '-- sin apuesta --');
        const rebuild = 'RECONSTRUIR / ACTUALIZAR CASINO';
        if (get(562) === rebuild && get(97) && get(97) === get(563) &&
            get(98) && get(98) === get(564) && get(98) !== get(97) &&
            amounts.some(a => a.source === '-- no bet --' && a.key === key(97)) &&
            action('casino.rebuild','en',98)) {
            if (action('paytable','es',562) && empty(563) && action('casino.rebuild','es',564))
                found.set(key(562),'Tabla de premios');
            if (action('paytable','es',563) && empty(564) && action('casino.rebuild','es',562)) {
                found.set(key(563),'Tabla de premios');
                found.set(key(564),'-- sin apuesta --');
            }
        }
        // A retained item translation is not a menu label.
        const item = read('item.sando:glock');
        if (item && get(93) === item && get(102)?.startsWith('§7') && get(102).includes('=')) {
            if (action('stats','en',93) && (action('rules','en',95) && action('paytable','en',96) ||
                action('rules','en',96) && get(96) === 'Rules' && action('paytable','en',94)))
                found.set(key(93),'My stats');
            if (action('paytable','en',93) && action('stats','en',95) && action('rules','en',96) &&
                get(95) === 'My stats' && get(96) === 'Rules') found.set(key(93),'Paytable');
            // The previous export may also have put My stats on Paytable.
            // Require the separately registered Stats word and the entire
            // retained rule. Never move an unverified caption to another key.
            if (found.get(key(93)) === 'My stats' && action('paytable','en',94) &&
                action('rules','en',96) && get(96) === 'Rules' && word && word !== 'Stats' &&
                word.length >= 2 && get(94)?.endsWith(word) && get(94) !== word &&
                get(564) && (get(563)?.match(/x\d+/gi) || []).length >= 2 &&
                get(563).split('=').length >= 3 && get(562) === get(563)+'\\n'+get(564))
                found.set(key(94),'Paytable');
        }
        return found;
    };

    // #481. Names used in the casino dictionary and the resource pack.
    const btaNpcRoles = [
        ['exchange','Exchange Dealer','Dealer de Cambio'],
        ['cashier','Cashier','Cajera','Casino Cashier'],
        ['receptionist','Receptionist','Recepcionista'],
        ['manager','Manager','Gerente','Casino Manager'],
        ['guard','Guard','Guardia','Security Guard'],
        ['gambler','Gambler','Apostador'],
        ['customer','Guest','Cliente','Casino Guest']
    ];

    NS.btaPeopleAliases = (ast,script) => {
        if (!ast) return [];
        const result = [];
        for (const [name,en,es] of btaNpcRoles) {
            if (!['exchange','gambler','receptionist'].includes(name)) continue;
            const fields = {dictionary:'lang.js',field:'npc.'+name,keys:[['en',null,en],['es',null,es]]};
            if (btaSingleSlotNodes(ast,fields).length !== 2) continue;
            const entity = 'entity.sando:npc_'+name+'.name';
            result.push({source:en,entity,lang:'en_US'});
            if (name === 'exchange') result.push({source:es,entity,lang:'es_ES'});
        }
        if (!script) return result;
        const {pairs} = btaActionRegistrations(script) || {};
        return result.filter(({source,entity}) => pairs?.some(([s,k]) => s === source && k === entity));
    };

    function btaCasinoDictionary(script,read) {
        const {ast,pairs} = btaActionRegistrations(script) || {};
        if (!ast) return;
        const property = (o,name) => {
            const rows = o?.properties?.filter(p => !p.computed && propKey(p) === name);
            if (rows?.length === 1) return rows[0].value;
        };
        const exported = ast.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        const langs = ['en','es'];
        if (!langs.every(l => property(exported,l)?.name === l)) return;
        const bindings = ast.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []);
        const dict = lang => bindings.find(d => d.id.name === lang)?.init;
        const node = (lang,k) => property(dict(lang),k);
        const plain = () => [exported,...langs.map(dict)].every(o =>
            o?.type === 'ObjectExpression' && o.properties.every(p => p.kind === 'init' && !p.computed));
        const literal = (lang,k) => {
            const v = node(lang,k);
            if (isStr(v)) return v.value;
        };
        const entry = (source,lang,k,empty) => {
            const rows = pairs.filter(r => r[0] === source);
            if (rows.length !== 1) return;
            const key = rows[0][1], text = literal(lang,k);
            if (!text || !/^(?:script\.(?:lang|npcpoints|i18n)\.str(?:_\d+)?|entity\.sando:npc_\w+\.name)$/.test(key) ||
                pairs.filter(r => r[1] === key).length !== 1) return;
            const saved = read(key,source,true);
            if (saved || empty && saved === '') return {key, text, source, saved, value:text !== source ? text : saved, baked:text !== source};
        };
        return {pairs,langs,entry,literal,node,plain};
    }

    // #488. The older baked casino dictionary repeats the win
    // message for a loss, and the first two Lucky Dice choices for
    // the last two. Only replace the confirmed string literals.
    NS.patchBtaBakedResults = (script,dice,read) => {
        if (!dice?.includes(btaCoinOutcome)) return script;
        let ast;
        try { ast = parse(dice); } catch { return script; }
        if (!['t','fmt'].every(k => btaBetImport(ast,k,'../core.js')) ||
            !ast.body.some(n => n.type === 'VariableDeclaration' &&
                dice.slice(n.start,n.end) === btaCoinOutcome)) return script;
        const game = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.id?.name === 'playLuckyDice');
        const fn = game && dice.slice(game.start,game.end);
        if (!fn?.startsWith('export async function playLuckyDice(p, ent) {')) return script;
        const table = btaCasinoDictionary(script,read);
        if (!table?.plain()) return script;
        const wagers = fn.includes("[t(p, 'ld.over', D.over), t(p, 'ld.under', D.under), " +
            "t(p, 'ld.seven', D.seven), t(p, 'ld.doubles', D.doubles)]") &&
            fn.includes('const wins = [sum > 7, sum < 7, sum === 7, x === y];') &&
            fn.includes("const names = ['ld.over', 'ld.under', 'ld.seven', 'ld.doubles'];");
        const edits = [];
        for (const lang of table.langs) {
            const baked = (k,en,es) => {
                const row = table.entry(lang === 'en' ? en : es,lang,k);
                if (row?.baked && /^script\.lang\.str_\d+$/.test(row.key)) return row;
            };
            const fix = (k,row,blocked) => {
                const saved = row.saved, rest = saved.replace('{0}','');
                const valid = saved !== rest && rest.trim() && !/[{}%\r\n|]|\\n|~LINEBREAK~/.test(rest);
                const label = valid && !blocked(saved) ? saved : row.source;
                if (label !== row.text) edits.push([table.node(lang,k),JSON.stringify(label)]);
            };
            const win = baked('you_win','§a§lYOU WIN {0}!','§a§l¡GANAS {0}!')?.text;
            const loss = baked('you_lose','§cYou lost {0}.','§cPerdiste {0}.');
            if (win?.startsWith('§a§l') && win.includes('{0}') && win === loss?.text) {
                fix('you_lose',loss,s => s.startsWith('§a') || s.startsWith('§e'));
                const back = baked('returned','§eBet returned: {0}.','§eApuesta devuelta: {0}.');
                if (back?.text.startsWith('§c') && back.text.includes('{0}') &&
                    back.text !== back.saved && table.langs.every(l => table.literal(l,'returned') === back.text))
                    fix('returned',back,s => s.startsWith('§a') || s.startsWith('§c'));
            }
            if (!wagers) continue;
            const over = baked('ld.over','Over 7 (x{0})','Más de 7 (x{0})')?.text;
            const under = baked('ld.under','Under 7 (x{0})','Menos de 7 (x{0})')?.text;
            if (!over?.endsWith(' (x{0})') || !under?.endsWith(' (x{0})') || over === under) continue;
            const seven = baked('ld.seven','Exactly 7 (x{0})','Exacto 7 (x{0})');
            const pair = baked('ld.doubles','Doubles (x{0})','Dobles (x{0})');
            const reused = s => s === over || s === under;
            if (seven?.text === over) fix('ld.seven',seven,reused);
            if (pair?.text === under) fix('ld.doubles',pair,reused);
        }
        for (const [n,v] of edits.sort((a,b) => b[0].start - a[0].start))
            script = script.slice(0,n.start)+v+script.slice(n.end);
        return script;
    };

    // Match the role in the casino dictionary to the author's
    // resource name and spawn egg. Do not move npcpoints or item keys.
    NS.btaCasinoPeople = (script, read, word, aliases = new Map()) => {
        const table = btaCasinoDictionary(script,read);
        if (!table) return;
        const {pairs,langs,entry,literal} = table;
        const npcs = {}, captions = [], dialogue = [], points = [];
        for (const [name,en,es,title] of btaNpcRoles) {
            const key = 'entity.sando:npc_'+name+'.name';
            const source = title || en, item = 'item.spawn_egg.'+key;
            const first = read(key,source,true), other = read(item,source,true);
            const role = {name,key,en:entry(en,'en','npc.'+name),es:entry(es,'es','npc.'+name)};
            if (first && first === other && first !== source) role.value = role.owner = first;
            else if (first && other && (first === source || other === source))
                role.owner = first === source ? other : first;
            npcs[name] = role;
        }
        const {exchange,cashier,receptionist,manager,guard,gambler,customer} = npcs;
        const prefix = (role,other) => {
            if (other && role.value?.endsWith(other)) return role.value.slice(0,-other.length);
        };
        const left = prefix(manager,manager.es?.value);
        const term = word('Casino');
        const casino = term && term !== 'Casino' ? term :
            left && left === prefix(cashier,cashier.en?.value) ? left : undefined;
        const matches = (text,role) => !!text && (text === role.owner ||
            casino && casino+text === role.owner);
        const simple = s => s && !/[{}%\r\n|]|\\n|~LINEBREAK~/.test(s);
        // An entity can be registered for both of its author names.
        // Apply an independent saved name only to its matching language.
        for (const [name,en,es] of btaNpcRoles) for (const [i,lang] of langs.entries()) {
            const source = i ? es : en, key = aliases.get(source);
            if (!key || literal(lang,'npc.'+name) !== source || !simple(read(key,source))) continue;
            const entity = npcs[name].key, hits = pairs.filter(([s]) => s === source);
            if (hits.length !== 1 || hits[0][1] !== entity) continue;
            captions.push([lang,name,source,{translate:key}]);
            if (name !== 'exchange') points.push(['sando:npc_'+name,source,key,entity]);
        }
        const put = (actor,lang) => {
            const row = actor[lang], peer = actor[lang === 'en' ? 'es' : 'en'];
            if (!row || matches(row.value,actor)) return;
            if (lang === 'en' && ['manager','receptionist','gambler'].includes(actor.name) &&
                row.saved === row.value && simple(actor.value))
                points.push(['sando:npc_'+actor.name,row.source,actor.key,row.key]);
            // Only prefer an edit over a demonstrably misplaced baked name.
            // A missing line falls back to the registered author label.
            if (row.baked) {
                const normal = matches(peer?.saved,actor) && actor.value ? peer.saved : actor.value;
                const label = row.saved !== row.text ? row.saved : normal || row.source;
                if (simple(label)) captions.push([lang,actor.name,row.text,{text:label}]);
            } else if (simple(actor.value)) captions.push([lang,actor.name,row.text,{translate:actor.key}]);
        };
        const buy = word('Buy'), chips = word('Casino chips');
        const purchase = casino && buy && chips?.startsWith(casino) && chips !== casino && buy+chips.slice(casino.length);
        for (const lang of langs) {
            if (matches(manager[lang]?.value,guard)) put(manager,lang);
            if (matches(receptionist[lang]?.value,exchange)) put(receptionist,lang);
            const pay = cashier[lang]?.value;
            if (matches(pay,customer) || matches(pay,guard)) put(cashier,lang);
            if (matches(guard[lang]?.value,customer)) put(guard,lang);
            const value = exchange[lang]?.value;
            if (matches(value,cashier) || matches(value,customer) || purchase && value === purchase ||
                value && /^§b[^§\r\n]+ 1 [^§\r\n]+[!！]$/.test(value) &&
                exchange.en?.value === exchange.es?.value &&
                pairs.some(([s]) => s === '§bYou won a FREE spin!') &&
                pairs.some(([s]) => s === '§b¡Ganaste un giro GRATIS!')) put(exchange,lang);
        }
        if (/^1 [^=\r\n]+ = 1 [^=\r\n]+$/.test(gambler.en?.value) && matches(gambler.es?.value,gambler))
            put(gambler,'en');
        if (purchase && customer.en?.value === purchase) put(customer,'en');

        // A separate casino guest should not inherit a taxi passenger
        // label. Confirm both author languages and the taxi task itself.
        const client = word('Customer');
        if (client?.length >= 2 && client === word('Cliente') && simple(customer.value) &&
            word('Pick up the passenger and drive them.')?.includes(client) &&
            word('Recoge al pasajero y llévalo.')?.includes(client)) {
            for (const source of ['Customer','Cliente']) {
                const key = word(source,true);
                if (key) points.push(['sando:npc_customer',source,customer.key,key]);
            }
        }

        // In the affected pretranslated file, Saved contains the first
        // speech list and the last list contains the guide's item name.
        // Require both complete sets, speaker order and choice counts.
        const speakers = ['exchange','reception','waiter','guard','gambler','customer'];
        const first = [
            ['Cash for chips?','Welcome!','Something to drink?','Everything is under','I feel lucky','What a nice place!'],
            ['¿Efectivo por fichas?','¡Bienvenido!','¿Algo de tomar?','Todo está bajo','¡Hoy me siento','¡Qué lugar tan bonito!']
        ];
        const guide = read('item.sando.casino_guide.name','Casino Guide',true);
        const blocks = langs.map((lang,i) => {
            const saved = i ? 'Guardado.' : 'Saved.';
            const start = pairs.findIndex(([s]) => s === saved);
            const seq = pairs.slice(start,start+8).map(p => p[0]);
            if (start < 0 || seq.length !== 8 || seq[7] !== (i ? 'Guía del Casino' : 'Casino Guide')) return;
            const sizes = [3,3,3,4,4,4];
            const rows = ['mgr.done', ...speakers.map(s => 'say.'+s)].map((k,j) => entry(seq[j],lang,k));
            if (!rows.every(r => r?.baked) || !guide || (guide === 'Casino Guide' ?
                rows[6].text.includes('|') : rows[6].text !== guide) ||
                !sizes.every((n,j) => seq[j+1].startsWith(first[i][j]) && seq[j+1].split('|').length === n &&
                    rows[j].text.split('|').length === n && rows[j].text.split('|').every(v => v.trim()))) return;
            return rows;
        });
        if (blocks[0] && blocks[1] && blocks[0].every(({text,saved},i) =>
            blocks[1][i].text === text && (text === saved || text === blocks[1][i].saved))) {
            for (const [i,s] of speakers.entries()) {
                for (const [j,list] of blocks.entries()) {
                    const {text,saved} = list[i+1];
                    const label = text === saved ? list[i].text : saved;
                    if (label.split('|').every(simple)) dialogue.push([langs[j],'say.'+s,text,label]);
                }
            }
        }
        if (captions.length || dialogue.length || points.length) return {captions,dialogue,points};
    };

    // #484. Follow the two pickup choices and their messages. The
    // author's setting, English/Spanish fields and the translated text
    // must agree before borrowing an old label for a different purpose.
    NS.btaPickupLabels = (script, read, word) => {
        const table = btaCasinoDictionary(script,read);
        if (!table) return;
        const {entry,langs} = table;
        const pair = (k,en,es) => langs.map((l,i) => entry(i ? es : en,l,k));
        const block = pair('mgr.pickup_off','Block survival pickup','Bloquear recoger en supervivencia');
        const allow = pair('mgr.pickup_on','Allow survival pickup','Permitir recoger en supervivencia');
        const done = pair('mgr.done','Saved.','Guardado.');
        const locked = pair('pickup_locked','Picking up machines is disabled by the casino admin.',
            'El admin del casino desactivó recoger máquinas.');
        const busy = pair('pickup_busy','Someone is using this machine.','Alguien está usando esta máquina.');
        const amount = pair('custom_amount','Or type an amount','O escribe una cantidad');
        const seat = pair('seat_taken','This seat is taken.','Este asiento está ocupado.');
        const bundle = pair('need_50','Hold at least 50 sandollars to make a $50 bundle.',
            'Sostén al menos 50 sandollars para hacer un fajo de $50.');
        const same = (a,b) => a && a === b ? a : undefined;
        const equal = rows => same(rows[0]?.value,rows[1]?.value);
        const common = (a,b) => {
            let n = 0;
            if (a && b) while (n < a.length && a[n] === b[n]) n++;
            return n >= 2 && n < a.length && n < b.length && a.slice(0,n);
        };
        const save = same(word('§aSaved.'),word('§aGuardado.'))?.replace(/^§a/,'');
        const friendly = read('sando.settings.friendly','Players can hurt their own squad');
        const auto = same(word('Let LuckyCraft auto-build a casino in new worlds'),
            word('Permitir que LuckyCraft construya un casino en mundos nuevos'));
        const prefix = common(friendly,auto);
        const denied = [...busy,...locked].map(r => r?.value).filter(s => s && !s.includes('|'));
        const permits = s => prefix && s?.startsWith(prefix) && s.length > prefix.length &&
            s.length >= 6 && denied.some(d => d.slice(0,-1).endsWith(s.slice(-4)));
        const consent = block.find(r => permits(r?.value))?.value;
        const options = [], messages = [];
        const add = (list,lang,k,row,display) => {
            if (!row) return;
            const corrected = row.baked && row.saved !== row.text ? row.saved : display || row.source;
            if (corrected && !/[{}%\r\n|]|\\n|~LINEBREAK~/.test(corrected) && corrected !== row.value)
                list.push([lang,k,row.text,corrected,row.baked]);
        };
        for (const [i,lang] of langs.entries()) {
            const off = block[i], on = allow[i], saved = done[i];
            // With a Chinese-only gap, a previous export may have
            // registered the pair in reverse. Compare the other author
            // language and two independent settings before using it.
            const other = 1-i, permit = allow[other]?.value, forbid = block[other]?.value;
            const reversed = off && on && !off.baked && !on.baked && save && equal(done) === save &&
                permit?.length >= 6 && common(auto,permit) && forbid?.endsWith(permit.slice(-4)) &&
                permit !== forbid && equal(locked)?.includes(forbid.slice(0,2)) &&
                (off.value === on.source && on.value === permit ||
                    off.value === permit && on.value === on.source);
            if (reversed) {
                add(options,lang,'mgr.pickup_off',off,forbid);
                add(options,lang,'mgr.pickup_on',on,permit);
            } else {
                if (permits(off?.value)) add(options,lang,'mgr.pickup_off',off);
                if (save && on && (on.value === save || consent && on.value === on.source && saved?.value === save))
                    add(options,lang,'mgr.pickup_on',on,consent);
            }
            const lines = saved?.value.split('|');
            if (save && lines?.length === 3 && lines.every(s => s.trim()) &&
                (saved.value === equal(done) || on?.value === save))
                add(messages,lang,'mgr.done',saved,save);
        }
        // The older pretranslated script displays a seat message when
        // pickup is disabled, and the disabled message when in use.
        if (locked.every(r => r?.baked) && busy.every(r => r?.baked) &&
            common(equal(seat),equal(locked)) && equal(busy) && equal(amount) &&
            /^\D+150$/.test(equal(bundle)) && equal(amount).slice(-3) === equal(busy).slice(-3)) {
            for (const [i,lang] of langs.entries()) {
                add(messages,lang,'pickup_locked',locked[i],busy[i].text);
                add(messages,lang,'pickup_busy',busy[i],amount[i].text);
            }
        }
        if (options.length || messages.length) return {options,messages};
    };

    // Only wrap the setting button and zero-argument status messages.
    // The reads, writes and permission checks stay in the author's code.
    NS.patchBtaPickup = (script,core,labels) => {
        if (!script || !core || !labels || script.includes('__lfmcPickup') || core.includes('__lfmcPickup')) return;
        let ast, util;
        try { ast = parse(script); util = parse(core); } catch { return; }
        const named = (tree,id) => tree.body.map(n => n.declaration || n)
            .find(n => n.type === 'FunctionDeclaration' && n.id?.name === id);
        const admin = named(ast,'adminMenu'), msg = named(util,'msg');
        if (!['t','getLang','msg'].every(k => btaBetImport(ast,k,'./core.js')) ||
            !btaBetImport(ast,'menu','./ui.js') || admin?.params.map(n => n.name).join() !== 'p' ||
            !named(util,'t') || !named(util,'getLang') || !msg) return;
        const raw = n => n && script.slice(n.start,n.end);
        const [setting,choose,reset,toggle] = admin.body.body;
        if (raw(setting) !== "const pick_ = world.getDynamicProperty('sando:pickup') ?? CFG.allowSurvivalPickup;" ||
            raw(reset) !== "if (c === 0) { resetJackpot(CFG.slots.jackpot.seed); msg(p, 'mgr.done'); }" ||
            raw(toggle) !== "if (c === 1) { world.setDynamicProperty('sando:pickup', !pick_); msg(p, 'mgr.done'); }" ||
            admin.body.body.length !== 4) return;
        const menu = choose?.declarations?.[0]?.init?.argument;
        const choices = menu?.arguments?.[3]?.elements;
        const option = choices?.[1]?.elements?.[0];
        if (!admin.async || choose?.declarations?.length !== 1 ||
            choose.declarations[0].init?.type !== 'AwaitExpression' || menu?.callee?.name !== 'menu' ||
            menu.arguments.length !== 4 || menu.arguments[0]?.name !== 'p' || choices?.length !== 3 ||
            choose.declarations[0].id?.name !== 'c' || raw(menu.arguments[1]) !== "t(p, 'mgr.admin')" ||
            raw(menu.arguments[2]) !== "t(p, 'mgr.admin_body')" ||
            raw(choices[0]) !== "[t(p, 'mgr.reset_jp', fmt(CFG.slots.jackpot.seed)), ICON.star]" ||
            choices[1]?.elements?.length !== 2 || raw(choices[1].elements[1]) !== 'ICON.vault' ||
            raw(choices[2]) !== "[t(p, 'exit'), ICON.exit]" ||
            raw(option) !== "t(p, pick_ ? 'mgr.pickup_off' : 'mgr.pickup_on')") return;
        const {options,messages} = labels;
        if (options.length) {
            script = script.slice(0,option.start)+'__lfmcPickup(p, pick_, '+raw(option)+')'+script.slice(option.end);
            script += `
function __lfmcPickup(p, active, value) {
    const rows = ${JSON.stringify(options)};
    const key = active ? 'mgr.pickup_off' : 'mgr.pickup_on';
    const row = rows.find(r => r[1] === key && r[2] === value && r[0] === getLang(p));
    if (!row) return value;
${btaReadLocale}
    return row[4] || !locale || locale === 'zh_cn' ? {text:row[3]} : value;
}
`;
        }
        if (messages.length) {
            const body = n => n && core.slice(n.start,n.end);
            const flag = msg.body.body[0]?.block?.body?.[0];
            const call = flag?.consequent?.expression;
            const arg = call?.arguments?.[0];
            const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(core)?.[1];
            const prefix = '§6[§eLuckyCraft§6]§r ';
            const native = rt+'_playerChat(p, (PREFIX + t(p, key, ...args)), '+JSON.stringify(prefix)+')';
            const baked = '{ rawtext: [{ text: PREFIX }, '+rt+'.T(t(p, key, ...args))] }';
            const chat = body(arg) === native;
            if (chat && !util.body.some(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server' &&
                n.specifiers.some(s => s.imported?.name === 'Player' && s.local.name === rt+'_ChatPlayer'))) return;
            if (!rt || !core.includes("export const PREFIX = '"+prefix+"';") ||
                msg.params.map(body).join() !== 'p,key,...args' ||
                body(flag?.test) !== 'valid(p)' || body(call?.callee) !== 'p.sendMessage' ||
                call.arguments.length !== 1 || (!chat && body(arg) !== baked)) return;
            core = core.slice(0,arg.start)+'__lfmcPickupNotice(p, key, args, '+body(arg)+')'+core.slice(arg.end);
            core += `
function __lfmcPickupNotice(p, key, args, value) {
    if (args.length || key !== 'mgr.done' && key !== 'pickup_locked' && key !== 'pickup_busy') return value;
    const rows = ${JSON.stringify(messages)};
    const row = rows.find(r => r[1] === key && r[0] === getLang(p));
    if (!row${chat?' || !(p instanceof '+rt+'_ChatPlayer)':''}) return value;
${btaReadLocale}
    return row[4] || !locale || locale === 'zh_cn' ?
        {rawtext:[{text:PREFIX},{text:row[3]}]} : value;
}
`;
        }
        return {script,core};
    };

    const btaCashTerms = [
        ['ex.body','1 sandollar = 1 chip value.','1 sandollar = 1 de valor en fichas.'],
        ['ex.buy','Buy chips','Comprar fichas'],
        ['ex.sell','Cash out chips','Cambiar fichas a sandollars'],
        ['ex.pack','Pack my cash into bundles','Armar fajos con mi efectivo'],
        ['ex.bought','You bought §a{0}§r in chips.','Compraste §a{0}§r en fichas.'],
        ['ex.sold','You got §2{0}§r in sandollars.','Recibiste §2{0}§r en sandollars.'],
        ['ex.packed','Your cash ({0}) is now packed in bundles.','Tu efectivo ({0}) ahora está en fajos.'],
        ['bank.title','Casino Bank','Banco del Casino'],
        ['bank.body','Bank: §2{0}','Banco: §2{0}'],
        ['bank.deposit','Deposit sandollars','Depositar sandollars'],
        ['bank.withdraw','Withdraw sandollars','Retirar sandollars'],
        ['bank.deposited','Deposited §2{0}§r.','Depositaste §2{0}§r.'],
        ['bank.withdrew','Withdrew §2{0}§r.','Retiraste §2{0}§r.'],
        ['press.title','Money Press','Prensa de Fajos'],
        ['press.body','Packs all your sandollars into the biggest bundles ($50, $100, $500, $1000).','Convierte todos tus sandollars en los fajos más grandes ($50, $100, $500, $1000).'],
        ['pickup_busy','Someone is using this machine.','Alguien está usando esta máquina.'],
        ['pickup_locked','Picking up machines is disabled by the casino admin.','El admin del casino desactivó recoger máquinas.'],
        ['custom_amount','Or type an amount','O escribe una cantidad'],
        ['custom_hint','example: 150','ejemplo: 150'],
        ['need_50','Hold at least 50 sandollars to make a $50 bundle.','Sostén al menos 50 sandollars para hacer un fajo de $50.'],
        ['packed_50','You made a §e$50 bundle§r.','Hiciste un §efajo de $50§r.'],
        ['vault.title','Chip Vault','Bóveda de Fichas'],
        ['vault.body','Vault: §a{0}','Bóveda: §a{0}'],
        ['vault.deposit','Save chips','Guardar fichas'],
        ['vault.withdraw','Take chips','Sacar fichas'],
        ['vault.done','Done.','Listo.'],
        ['cashier.body','How can I help you?','¿En qué te ayudo?'],
        ['cashier.exchange','Exchange chips','Cambiar fichas'],
        ['npc.customer','Guest','Cliente'],
        ['npc.guard','Guard','Guardia'],
        ['music_off','Casino music: OFF','Música del casino: APAGADA'],
        ['rec.body','Welcome to LuckyCraft: Jackpot Empire!','¡Bienvenido a LuckyCraft: Jackpot Empire!'],
        ['rec.guide','Get a Casino Guide','Recibir Guía del Casino']
    ];
    function btaReceiptGap(number,history) {
        const id = n => 'script.lang.str_'+n;
        const [pay,take,saved,vault,balance] = ['bank.deposit','bank.withdraw',
            'bank.deposited','vault.title','vault.body'].map(number);
        if (pay+1 === take && take+1 === saved && saved+2 === vault && vault+1 === balance &&
            history.get(id(saved))?.includes('§2{0}') && history.get(id(balance))?.includes('§a{0}'))
            return id(saved+1);
    }

    // A retained note can match an unrelated wager during the dry
    // run. Check the separate, registered receipt before excluding it.
    NS.btaReturnedCash = (source,history,unique) => {
        const held = [];
        for (const i of [1,2]) {
            const number = field => {
                const text = btaCashTerms.find(row => row[0] === field)[i];
                const hits = [...source].filter(([k,v]) => /^script\.lang\.str_\d+$/.test(k) && v === text);
                if (hits.length === 1 && unique(hits[0][0])) return +hits[0][0].split('_').pop();
            };
            const key = btaReceiptGap(number,history);
            if (key && !source.has(key) && history.has(key) && number('bank.withdrew') > 0) held.push(key);
        }
        return held;
    };


    // A marked Chinese-only export can strand an annotated line
    // in the bank, amount or cashier controls. Retain
    // it in that file only. A gap never assigns the line to a button.
    NS.btaCashDrafts = (script,history) => {
        const table = btaCasinoDictionary(script), held = [];
        if (!table) return held;
        const id = n => 'script.lang.str_'+n;
        for (const [i,lang] of table.langs.entries()) {
            const number = field => {
                const label = btaCashTerms.find(t => t[0] === field)[i+1];
                if (table.literal(lang,field) !== label) return;
                const rows = table.pairs.filter(r => r[0] === label);
                const key = rows[0]?.[1];
                if (rows.length === 1 && table.pairs.filter(r => r[1] === key).length === 1 &&
                    /^script\.lang\.str_\d+$/.test(key)) return +key.split('_').pop();
            };
            const receipt = btaReceiptGap(number,history);
            if (receipt) held.push(receipt);
            const [busy,input,hint,need,packed] =
                ['pickup_busy','custom_amount','custom_hint','need_50','packed_50'].map(number);
            if (!(input > busy && input < hint && hint+1 === need && need+1 === packed &&
                /^\D+150$/.test(history.get(id(hint))) && /50.+\$50/.test(history.get(id(need))) &&
                history.get(id(packed))?.includes('§e$50'))) continue;
            if (hint-busy === 3) held.push(id(input === busy+1 ? busy+2 : busy+1));
            const [change,welcome,guide] = ['cashier.exchange','rec.body','rec.guide'].map(number);
            if (change+1 === welcome && guide-welcome === 3)
                held.push(id(welcome+1),id(welcome+2));
        }
        return held;
    };

    // #486. Verify both author dictionaries and the roles of the
    // controls before interpreting a pretranslated money menu.
    NS.btaCashLabels = (script,read,word,notes = new Map(),sameTitle) => {
        const source = btaCasinoDictionary(script,read);
        if (!source) return;
        const {langs,entry} = source, fields = new Map();
        for (const [field,en,es] of btaCashTerms)
            fields.set(field,langs.map((lang,i) => {
                const row = entry(i ? es : en,lang,field);
                if (row && (row.baked || !notes.get(row.key)?.tail)) return row;
            }));
        const same = (a,b) => a && a === b ? a : undefined;
        const paired = (a,b) => same(word(a),word(b));
        const equal = k => same(...fields.get(k).map(r => r?.value));
        const find = (k,test) => fields.get(k).find(r => r && test(r.value))?.value;
        const press = read('tile.sando:money_press.name','Money Press');
        const done = paired('§aDone.','§aHecho.')?.replace(/^§a/,'');
        const casino = word('Casino'), bank = paired('Bank','Banco');
        const chips = paired('Casino chips','Fichas del casino');
        const token = casino && chips?.startsWith(casino) ? chips.slice(casino.length) : undefined;
        const bill = paired('Cash','Efectivo'), buy = paired('Buy','Comprar');
        const unit = same(read('item.sando:sandollars.name','Sandollars'),
            read('item.sando.sandollars.name','Sandollars'));
        const named = (key,name) => name && find(key,s => s === name);
        const receipt = s => !!bill && s.includes(bill) && s.includes('({0})') && !s.includes('§');
        const bundle = find('ex.bought',receipt) || find('ex.pack',receipt);
        const locked = named('vault.withdraw',press);
        const complete = named('vault.deposit',done);
        const button = find('vault.title',s => token && s.endsWith(token) && s !== chips);
        const action = button?.slice(0,-token.length);
        const saving = action && unit && equal('bank.deposited')?.includes(action+' §2{0}');
        const deposit = saving ? action+unit : equal('bank.deposit');
        const mislabeled = named('bank.title',deposit);
        const example = find('need_50',s => /^\D+150$/.test(s));
        if ([bundle,locked,complete,mislabeled,example].filter(Boolean).length < 3) return;

        const reliable = token && [5,10].every(n =>
            read('item.sando.chip_'+n+'.name','Casino Chip $'+n) === chips+' $'+n);
        const phrase = reliable && buy ? buy+token : undefined;
        const purchase = named('npc.customer',phrase) || named('npc.guard',phrase);
        const withdraw = find('bank.withdraw',s => unit && s.endsWith(unit) && s !== deposit);
        const take = withdraw?.slice(0,-unit.length);
        const wrong = s => !!(reliable && unit && s.includes(token) && s.endsWith(unit));
        const cashout = find('ex.sell',wrong) || find('ex.buy',wrong);
        const pack = read('item.sando.bundle_50.name','$50 Sandollar Bundle');
        const suffix = unit && pack?.startsWith('$50 '+unit) && pack.slice(unit.length+4);
        const packed = s => !!bill && s.includes(bill) && !!suffix && s.endsWith(suffix) && !/[{}§]/.test(s);
        const packing = find('ex.pack',packed) || find('ex.sell',packed);
        const keep = reliable && action && (saving || unit && deposit === action+unit) ? button : undefined;
        const vault = equal('vault.body')?.match(/^(.+?)[^a-z0-9\s]\s*§a(?:\{0\}|%1\$s)$/i)?.[1];
        const size = s => s.includes('$50') && s.includes('$100') && s.includes('$500') && s.includes('$1000');
        const sizes = find('vault.done',size);
        const dialogue = equal('rec.body');
        const guide = equal('rec.guide');
        const sale = equal('ex.sold');
        const menu = s => !!token && s.endsWith(token) && s.length >= token.length+2 &&
            [cashout,sale].some(x => x?.includes(s.slice(0,-token.length)));
        const exchange = find('press.body',menu) || find('press.title',menu) ||
            find('cashier.body',menu) || find('ex.pack',menu);
        const fifty = find('packed_50',s => /50.+\$50/.test(s));
        const success = find('music_off',s => s.includes('§e$50') && s.includes('§r'));
        const hint = find('custom_hint',s => !/[\d§{}]/.test(s));
        const allowed = find('custom_hint',s => /^\D+150$/.test(s));
        const unavailable = [...fields.get('pickup_busy'),...fields.get('pickup_locked')]
            .map(r => r?.value).filter(s => s && s.length >= 5);
        const busy = s => unavailable.some(v => v !== s && s.endsWith(v.slice(-3)) && v.length > s.length);
        const options = [], messages = [];
        for (const [i,lang] of langs.entries()) {
            const get = k => fields.get(k)[i];
            const add = (k,match,replacement,status = false) => {
                const r = get(k);
                if (!r || !match || !match(r.value)) return;
                const label = r.baked && r.text !== r.saved ? r.saved : replacement || r.source;
                const param = r.source.includes('{0}');
                if (param && !r.baked || !label || label === r.value ||
                    param && label.split('{0}').length !== 2 ||
                    /[{}%\r\n|]|\\n|~LINEBREAK~/.test(label.replace('{0}',''))) return;
                (status ? messages : options).push([lang,k,r.text,label,r.baked,r.key]);
            };
            const is = name => name && (s => s === name);
            add('ex.buy',s => packed(s) || wrong(s),purchase);
            add('ex.sell',packed,cashout);
            add('ex.pack',s => receipt(s) || menu(s),packing);
            add('ex.body',s => packed(s) || token && s.startsWith(token) && !s.includes('='),null);
            add('ex.bought',receipt,null,true);
            add('ex.packed',s => !!bank && s.startsWith(bank) && s.includes('§2{0}'),bundle,true);
            add('bank.title',is(deposit),casino && bank && casino+bank);
            if (saving) add('bank.deposit',is(withdraw),deposit);
            add('bank.withdrew',s => s.endsWith('§a{0}'),null,true);
            add('vault.title',is(keep),vault && token+vault);
            add('vault.deposit',s => s === done || s === press,keep);
            add('vault.withdraw',s => s === press || s === done || size(s),keep && take && take+token);
            add('vault.done',s => size(s) || s === press || /[?？]$/.test(s),done,true);
            add('press.title',s => menu(s) || /[?？]$/.test(s),press);
            add('press.body',menu,sizes);
            add('cashier.body',s => s === dialogue || menu(s),find('press.title',s => /[?？]$/.test(s)) ||
                find('vault.done',s => /[?？]$/.test(s)));
            add('cashier.exchange',s => guide?.length >= 4 && s.endsWith(guide.slice(-4)),exchange);
            add('custom_amount',busy,hint);
            add('custom_hint',is(hint),example || allowed);
            add('need_50',is(example),fifty,true);
            add('packed_50',is(fifty),success,true);
        }

        // Switching a Chinese-only export to bilingual can put the pack
        // action on the press title's key. Do not take the other key back
        // from Doubles or change the title used by the block.
        if (!fields.get('ex.pack')[0] && packing && press) {
            const label = source.literal('en','ex.pack'), title = source.literal('en','press.title');
            const registered = s => {
                const hits = source.pairs.filter(r => r[0] === s), key = hits[0]?.[1];
                if (hits.length === 1 && source.pairs.filter(r => r[1] === key).length === 1) return key;
            };
            const key = registered(label), other = registered('Doubles (x{0})');
            const displaced = k => {
                const text = read(k,title);
                // With edited receipts the press title may contain the
                // cashier question and both cashiers the welcome line.
                return menu(text || '') || !!dialogue && equal('cashier.body') === dialogue &&
                    menu(equal('press.body') || '') && /^[^{}§%\r\n|]+[?？]$/.test(text);
            };
            if (label === 'Pack my cash into bundles' && title === 'Money Press' &&
                source.literal('es','press.title') === 'Prensa de Fajos' && !notes.get(key)?.tail &&
                source.pairs.filter(r => r[1] === 'tile.sando:money_press.name')
                    .map(r => r[0]).sort().join('|') === 'Money Press|Prensa de Fajos' &&
                [key,other].every(k => /^script\.lang\.str_\d+$/.test(k)) &&
                receipt(read(other,label) || '') && displaced(key))
                options.push(['en','ex.pack',label,packing,false,key,!!sameTitle?.(key,title)]);
        }
        if (options.length || messages.length) return {options,messages};
    };
    // #491. These older pairs displaced the guide and the two music
    // notifications together. Look up each owner independently.
    const btaGuideTerms = [
        ['st.by_game','§6Games:','§6Juegos:'],
        ['guide.title','Casino Guide','Guía del Casino'],
        ['guide.body','Your casino menu.','Tu menú del casino.'],
        ['guide.games','Games and rules','Juegos y reglas'],
        ['top.title','Top winners','Mejores ganadores'],
        ['guide.economy','How money works','Cómo funciona el dinero'],
        ['guide.music_off','Turn music OFF','Apagar música'],
        ['guide.music_on','Turn music ON','Encender música'],
        ['guide.lang','Language / Idioma','Idioma / Language'],
        ['guide.games_body','Pick a game to read its rules.','Elige un juego para leer sus reglas.'],
        ['music_off','Casino music: OFF','Música del casino: APAGADA'],
        ['music_on','Casino music: ON','Música del casino: ENCENDIDA'],
        ['game.slot_classic','Classic Slots','Tragamonedas Clásica'],
        ['top.body','§6Biggest wins in this world:','§6Los premios más grandes de este mundo:'],
        ['top.empty','§7No big wins yet.','§7Aún no hay grandes premios.']
    ];
    // The radio and the guide have an identical language caption. On
    // Chinese-only reimport the earlier radio must not consume a new
    // fallback written by the casino in a later extraction section.
    NS.btaGuideFallback = (ast,history,raw,mark) => {
        if (!ast) return;
        const list = [...history].filter(([k]) => /^script\.lang\.str_\d+$/.test(k));
        const controls = list.filter(([,v]) => v === 'Language / Idioma');
        if (controls.length !== 1) return;
        const at = list.indexOf(controls[0]);
        const en = ast.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : [])
            .find(d => d.id.name === 'en')?.init;
        const ids = ['press.body','mgr.pickup_on','guide.lang'];
        const block = raw.split(mark).slice(2).filter(s => s.startsWith(' 自动提取（源语言 en_US，待翻译）'))
            .map(s => new Set(s.split(/\r?\n/))).find(lines => lines.has(controls[0].join('=')));
        if (!block) return;
        if (!ids.every((id,i) => {
            const props = en?.properties?.filter(p => !p.computed && propKey(p) === id);
            const [key,value] = list[at+i-2] || [];
            return props?.length === 1 && isStr(props[0].value) && value && block.has(key+'='+value) &&
                NS.toLangValue(props[0].value.value) === value;
        })) return;
        return controls[0];
    };

    // A Chinese-only file may contain a manual edit on a displaced
    // guide entry. Recover the two author sequences only with matching
    // context on both sides. Never use neighboring key numbers.
    NS.btaGuideNotes = (ast,history,names,notes,source) => {
        if (!ast) return [];
        const vars = ast.body.flatMap(n => n.type === 'VariableDeclaration' ? n.declarations : []);
        const table = ast.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        const dicts = ['en','es'].map(l => vars.find(d => d.id.name === l)?.init?.properties);
        if (table?.properties?.length !== 2 || !['en','es'].every((lang,i) => {
            const props = dicts[i];
            return props?.every(p => p.kind === 'init' && !p.computed) &&
                table.properties.some(p => p.kind === 'init' && !p.computed && propKey(p) === lang && p.value?.name === lang) &&
                btaGuideTerms.every(([id,a,b]) => {
                    const matches = props.filter(p => !p.computed && propKey(p) === id);
                    return matches.length === 1 && matches[0].value.value === (i ? b : a);
                });
        })) return [];
        const list = [...history].filter(([k]) => /^script\.lang\.str_\d+$/.test(k));
        const value = i => list[i]?.[1] ?? '';
        const edited = new Set();
        const claim = i => (edited.has(i) || notes.get(list[i]?.[0])?.tail) && value(i).trim();
        const both = test => list.map((_,i) => i).filter(test);
        const money = s => s.startsWith('§6') && s.includes('$50') && s.includes('$100') && /\\n|\n/.test(s);
        const slot = names.get('entity.sando:slot_classic.name');
        const item = names.get('item.sando.casino_guide.name');
        const turn = both(i => /[：:]150$/.test(value(i)) && /50.+\$50/.test(value(i+1)));
        const best = both(i => /§a(?:\{0\}|%1\$s)$/.test(value(i)) && /^§6[^§]+[：:]$/.test(value(i+1)) &&
            /\((?:\{0\}|%1\$s)\)/.test(value(i+(/[!！]$/.test(value(i+5)) ? 6 : 5))));
        const menu = both(i => value(i-1).includes('|') && value(i-2).includes('|') && !value(i).includes('|') &&
            [6,7,8,9].some(j => money(value(i+j))));
        if (!item || !slot || names.get('item.spawn_egg.entity.sando:slot_classic.name') !== slot ||
            [turn,best,menu].some(a => a.length !== 2) ||
            !(turn[0] < best[0] && best[0] < menu[0] && menu[0] < turn[1] && turn[1] < best[1] && best[1] < menu[1])) return [];
        const classic = i => value(i) === slot || !!claim(i);
        const fresh = menu.every((i,j) => value(i+(j ? 7 : 8)).startsWith('§6Sandollars§r'));
        // A replacement need not include a comment. Require both legacy
        // blocks, then compare the price, control and status formats.
        if (!fresh && !source && best.some(i => value(i+1) === value(i+2))) {
            const detect = (indexes,test) => {
                const matches = indexes.filter(i => test(value(i)));
                if (matches.length === 1) for (const i of indexes)
                    if (!matches.includes(i) && value(i) && !value(i).includes('|')) edited.add(i);
            };
            const heads = menu.map(i => i+(value(i) === item ? 1 : 0));
            const close = names.get('sando.ui.btn.close');
            const label = s => s && !/[§{}%|]/.test(s);
            const cost = turn.map(i => i+2);
            const controls = heads.map(i => value(i+3)).filter(s => close && s.startsWith(close));
            const status = s => /[：:].$/.test(s);
            const stopped = s => status(s) && close?.startsWith(s.slice(-1));
            if (turn.every(i => classic(i+5) || classic(i+4) && !status(value(i+2)) &&
                (!status(value(i+3)) || stopped(value(i+3))))) {
                detect(cost,s => s.includes('§e$50') && s.includes('§r'));
                detect(turn.map(i => i+3),stopped);
            }
            detect(best.map(i => i+2),s => s === value(best[0]+1) && s === value(best[1]+1));
            if (best.every(i => !/[!！]$/.test(value(i+4))))
                detect(best.map(i => i+4),s => /^§6[^§]+[：:]$/.test(s));
            if (controls.length && menu.every((i,j) => money(value(heads[j]+(j ? 7 : 8))) ||
                money(value(heads[j]+(j ? 6 : 7))))) {
                detect(heads,s => label(s) && /[。.]$/.test(s));
                detect(heads.map(i => i+4),s => label(s) && s.length === controls[0].length &&
                    s.endsWith(controls[0].slice(close.length)) && s !== controls[0]);
                detect(heads.map(i => i+5),s => s.endsWith(' / Idioma'));
                detect(heads.map((i,j) => i+(j ? 6 : 7)),money);
            }
        }
        const legacy = !fresh && classic(turn[0]+5) && (classic(turn[1]+5) || classic(turn[1]+4)) &&
            menu.every((i,j) => value(i) === item && money(value(i+(j ? 8 : 9)))) &&
            best.every(i => value(i+1) === value(i+2) || claim(i+2));
        const replay = !fresh && !legacy && !source && turn.every(i => classic(i+4) || classic(i+5)) &&
            menu.every((i,j) => value(i) !== item && [0,1].some(d => money(value(i+(j ? 7 : 8)-d)))) &&
            best.every(i => value(i+1) === value(i+2) || claim(i+2)) &&
            menu.some((i,j) => claim(i) || claim(i+(j ? 6 : 7)));
        const current = fresh && turn.every(i => classic(i+5)) &&
            best.every(i => /^§7/.test(value(i+4)) || claim(i+4));
        if (!legacy && !replay && !current) return [];
        const fields = [];
        const group = (starts,ids) => {
            const pairs = [];
            for (const lang of [0,1]) {
                const props = dicts[lang], start = props.findIndex(p => propKey(p) === ids[0]);
                if (start < 0 || !ids.every((id,i) => props[start+i] && propKey(props[start+i]) === id)) return;
                let index = starts[lang];
                for (const id of ids) {
                    if (lang && id === 'guide.lang') continue;
                    const k = list[index]?.[0];
                    const label = btaGuideTerms.find(r => r[0] === id)[lang+1];
                    const peer = lang && pairs.find(row => row.id === id);
                    if (!k || !value(index) || source?.has(k) && source.get(k) !== label ||
                        peer && !claim(index) && !claim(peer.at) && value(index) !== value(peer.at) &&
                            (source || edited.size < 4 || ids[0] === 'music_off')) return;
                    pairs.push({id,k,label,at:index++});
                }
            }
            if (source && pairs.filter(p => source.has(p.k)).length < pairs.length-2) return;
            const claimed = pairs.filter(p => claim(p.at));
            // Keep the verified block together when a second pass would otherwise
            // drop the intermediate labels and shift the remaining edits.
            const paired = (claimed.length >= 2 || claimed.length && edited.size >= 4) && ids[0] === 'top.title' ||
                claimed.length >= 3 && ids[0] === 'guide.title';
            for (const {k,label,at,id} of pairs)
                if (source ? !source.has(k) : claim(at) || paired && id !== 'guide.games_body')
                    fields.push([k,label]);
        };
        if (legacy || replay) {
            group(menu.map(i => legacy ? i+1 : i),['guide.title','guide.body','guide.games','guide.economy',
                'guide.music_off','guide.music_on','guide.lang','guide.games_body']);
            group(turn.map(i => i+2),['music_off','music_on']);
        }
        group(best.map(i => i+2),['top.title','top.body','top.empty']);
        return fields;
    };

    NS.btaGuideLabels = (script,read,word,notes) => {
        const table = btaCasinoDictionary(script,read);
        if (!table?.plain()) return;
        const rows = new Map();
        for (const [key,en,es] of btaGuideTerms) {
            rows.set(key,table.langs.map((lang,i) => {
                return table.entry(i ? es : en,lang,key,true);
            }));
        }
        for (const [key,pair] of rows) {
            if (pair[0]?.value !== pair[1]?.value) rows.set(key,pair.map((r,i) => {
                if (!r || r.baked || !notes.get(r.key)?.tail) return r;
                const other = pair[1-i];
                if (!other || other.value === other.source) return r;
                if (key === 'guide.lang' && /[.。]$/.test(r.value)) return r;
                if (key === 'guide.music_off' && r.value === rows.get('guide.music_on')?.[1-i]?.value) return r;
                if (key === 'music_off' && r.value.includes('§e$50') && r.value.includes('§r')) return r;
                if (key === 'music_on' && (/[:：].$/.test(r.value) || r.value === rows.get('music_off')[1-i]?.value)) return r;
                if (key === 'top.title' && r.value === rows.get('st.by_game')[i]?.value) return r;
            }));
        }
        const same = (a,b) => a && a === b ? a : undefined;
        const usable = s => s && !/[{}%|\r\n]|\\n|~LINEBREAK~/.test(s);
        const close = read('sando.ui.btn.close','Close');
        const value = (k,i) => rows.get(k)[i]?.value;
        const single = k => {
            const candidates = rows.get(k).filter(r => r?.value && r.value !== r.source).map(r => r.value);
            if (new Set(candidates).size === 1) return candidates[0];
        };
        const lang = same(word('Language'),word('Idioma'));
        const locate = (k,pred) => rows.get(k).find(r => r && r.value !== r.source && pred(r.value))?.value;
        const casino = word('Casino');
        const item = read('item.sando.casino_guide.name','Casino Guide');
        const title = single('guide.title') || locate('guide.title',s =>
            casino && s.includes(casino) && /[.。]$/.test(s));
        const body = single('guide.body');
        const games = single('guide.games'), money = single('guide.economy') ||
            locate('guide.economy',s => close && s.startsWith(close) && s.length > close.length);
        const period = s => usable(s) && !s.includes('§') && /[.。]$/.test(s);
        const off = single('guide.music_off') || locate('guide.music_off',s =>
            usable(money) && money.startsWith(close) && s.length === money.length && s.slice(-2) === money.slice(-2));
        const on = single('guide.music_on') || locate('guide.music_on',s => lang && s === lang+' / Idioma');
        const selection = locate('guide.lang',period);
        const help = single('guide.games_body') || locate('guide.games_body',s => s.includes('§e$50') && s.includes('$100'));
        const price = s => !!s && s.includes('§e$50') && s.includes('§r');
        const packed = locate('music_off',price);
        const swap = lang && on === lang+' / Idioma';
        const long = price(help) && help.includes('$100') && /\\n|\n/.test(help);
        const receipt = price(packed) && usable(packed);
        const notice = s => casino && s.startsWith(casino) && /[：:].$/.test(s);
        const stopped = locate('music_on',s => notice(s) && close?.startsWith(s.slice(-1)));
        const prefix = stopped?.slice(0,-1);
        const heading = single('top.title') || locate('top.title',s => s === single('st.by_game'));
        const name = single('top.body');
        const line = single('top.empty') || locate('top.empty',s => /^§6[^§]+[：:]$/.test(s));
        const section = single('st.by_game');
        const displaced = section && heading === section && /^§6[^§]+[：:]$/.test(heading);
        const paired = close && usable(off) && usable(money) && money.startsWith(close) &&
            off.length >= 4 && money.length === off.length &&
            money !== off && money.slice(-2) === off.slice(-2);
        const intro = casino && title?.includes(casino) && period(title) && title !== item;
        const shifted = [swap,long,receipt,prefix && paired,displaced].filter(Boolean).length >= 3 ||
            swap && paired && intro;
        const slot = read('entity.sando:slot_classic.name','Classic Slot Machine');
        const classic = same(slot,read('item.spawn_egg.entity.sando:slot_classic.name','Classic Slot Machine'));
        const options = [], messages = [];
        const offer = (k,from,to,chat = false) => {
            if (from == null) return;
            for (const [i,r] of rows.get(k).entries()) {
                if (!r || r.value !== from || r.value === r.source) continue;
                const target = usable(to) ? to : r.source;
                const saved = r.baked && r.saved !== r.text && r.saved !== r.source && usable(r.saved);
                const label = saved ? r.saved : target;
                const out = chat ? messages : options;
                if (label !== r.value && !out.some(row => row[0] === table.langs[i] && row[1] === k))
                    out.push([table.langs[i],k,r.text,label,r.baked,r.key]);
            }
        };
        for (const [key] of btaGuideTerms) {
            if (key !== 'game.slot_classic' && key !== 'st.by_game')
                offer(key,'',null,['music_on','music_off'].includes(key));
        }
        if (shifted) {
            if (long) offer('guide.games_body',help,selection);
            if (long || swap) offer('guide.lang',selection,swap && on);
            if (swap) offer('guide.music_on',on,paired && off);
            if (paired) {
                offer('guide.music_off',off,money);
                offer('guide.economy',money,usable(games) && games);
            }
            if (item && intro) {
                offer('guide.title',title,item);
                if (usable(body) && usable(games) && new Set([item,title,body,games]).size === 4) {
                    offer('guide.body',body,title);
                    offer('guide.games',games,body);
                }
            }
        }
        // A single-language history can transpose just the Spanish
        // prompt. Either matching peer corroborates the remaining half.
        const select = value('guide.lang',0), explain = value('guide.games_body',0);
        const other = value('guide.games_body',1);
        const caption = lang && lang+' / Idioma';
        const prompt = value('guide.lang',1);
        if (caption && (other === caption || select === caption && explain === prompt ||
            explain === prompt && (select == null || select === rows.get('guide.lang')[0]?.source))) {
            if (period(prompt)) offer('guide.lang',prompt,caption);
            const known = period(explain) && explain !== rows.get('guide.games_body')[0]?.source;
            offer('guide.games_body',caption,known ? explain : period(prompt) && prompt);
        }
        const playing = prefix && locate('game.slot_classic',s =>
            s.startsWith(prefix) && s.length === stopped.length && s !== stopped);
        const confirmed = locate('music_off',s => notice(s) && close?.startsWith(s.slice(-1)));
        const otherOn = locate('music_on',s => prefix && s.startsWith(prefix) && s.length === stopped.length && s !== stopped);
        if (receipt && confirmed) offer('music_off',packed,confirmed,true);
        if (prefix && otherOn && receipt) offer('music_on',stopped,otherOn,true);
        if (receipt && (shifted || prefix || displaced)) offer('music_off',packed,stopped,true);
        if (prefix && (shifted || playing || receipt || section && name === section))
            offer('music_on',stopped,playing,true);
        if (classic && classic !== 'Classic Slot Machine' && notice(value('music_off',0) || ''))
            offer('music_on',classic,null,true);
        const record = /^§6[^§]+[：:]$/.test(line);
        if ((displaced || record && (shifted || section)) && usable(name) && !name.startsWith('§')) {
            if (displaced) offer('top.title',heading,name);
            offer('top.body',name,record && line);
            if (record) offer('top.empty',line);
        }
        if (shifted && record) offer('top.empty',line);
        if (section && /^§6[^§]+[：:]$/.test(section)) {
            offer('top.body',section);
            offer('top.title',section);
        }
        // After a partial import a single label may have crossed over.
        // Require the opposite action, its owner and the missing entry.
        if (!shifted && item && lang && casino && close) {
            const absent = (k,i) => {
                const row = rows.get(k)[i];
                return !row || row.value === row.source;
            };
            const active = (a,b) => a?.startsWith(close) && a.length > close.length &&
                b?.endsWith(a.slice(close.length)) && a !== b;
            for (const i of [0,1]) {
                const mine = k => value(k,i), peer = k => value(k,1-i);
                const disable = mine('guide.music_off'), enable = mine('guide.music_on');
                const opposite = peer('guide.music_off'), start = peer('guide.music_on');
                if (title === item && active(opposite,start) && disable === peer('guide.economy')) {
                    offer('guide.music_off',disable,opposite);
                    if (enable === opposite) offer('guide.music_on',enable,start);
                }
                if (title === item && mine('guide.games') === peer('guide.economy') &&
                    period(peer('guide.body')) && usable(peer('guide.games')) && absent('guide.economy',i)) {
                    offer('guide.games',peer('guide.economy'),peer('guide.games'));
                    if (mine('guide.body') === peer('guide.games'))
                        offer('guide.body',peer('guide.games'),peer('guide.body'));
                }
                if (active(opposite,start) && disable === start && absent('guide.music_on',i))
                    offer('guide.music_off',disable,opposite);
                if (active(enable,opposite) && absent('guide.music_off',i) && absent('guide.music_on',1-i)) {
                    offer('guide.music_on',enable,opposite);
                    offer('guide.music_off',opposite,enable);
                }
                if (disable === item && absent('guide.title',i)) offer('guide.music_off',disable);
                if (mine('guide.body') === item && absent('guide.title',i) &&
                    active(start,mine('guide.lang')) && absent('guide.music_off',1-i)) {
                    offer('guide.body',item);
                    if (period(peer('guide.games'))) offer('guide.games',peer('guide.games'));
                    offer('guide.music_off',disable);
                    offer('guide.lang',mine('guide.lang'),caption);
                    offer('guide.music_on',start);
                }
                if (mine('guide.games_body') === caption) offer('guide.games_body',caption);
                const a = mine('music_off'), b = mine('music_on');
                const offNote = peer('music_off'), onNote = peer('music_on');
                if (a && a === rows.get('music_on')[i]?.source && notice(b || ''))
                    offer('music_off',a,null,true);
                if (notice(offNote || '') && close.startsWith(offNote.slice(-1))) {
                    if (title === item && notice(onNote || '') && onNote.startsWith(offNote.slice(0,-1)) &&
                        a === onNote && onNote !== offNote) offer('music_off',onNote,offNote,true);
                    if (notice(onNote || '') && b === offNote && onNote.startsWith(offNote.slice(0,-1)) && b !== onNote)
                        offer('music_on',b,onNote,true);
                    if (notice(a || '') && a !== offNote && a.startsWith(offNote.slice(0,-1)) && absent('music_on',i))
                        offer('music_off',a,offNote,true);
                }
                if (classic && section && peer('top.body') === section && mine('guide.games_body') === caption &&
                    absent('guide.economy',i) && absent('guide.economy',1-i) && classic === peer('music_on'))
                    offer('guide.games',mine('guide.games'));
            }
        }
        // An annotated legacy entry can still contain the other phrase.
        // Carry it only when the other author's corresponding field
        // independently supplies exactly the same translation.
        const keep = [];
        const preserve = (id,owner,match) => {
            const pair = table.langs.map(lang => {
                const source = table.literal(lang,id);
                if (source && match(source)) return table.entry(source,lang,id);
            });
            for (const [i,row] of pair.entries()) {
                const peer = pair[1-i], anchor = rows.get(owner)[i];
                if (!row || !peer || !anchor || row.baked || peer.baked || anchor.baked ||
                    !notes.get(anchor.key)?.tail || !anchor.saved || anchor.saved !== peer.saved ||
                    row.saved !== NS.toLangValue(row.source) || /[\r\n]/.test(anchor.saved)) continue;
                if (id === 'packed_50' ? price(anchor.saved) && usable(anchor.saved) :
                    price(anchor.saved) && anchor.saved.startsWith('§6') && anchor.saved.includes('$100'))
                    keep.push([anchor.key,row.key,row.saved,anchor.saved]);
            }
        };
        preserve('packed_50','music_off',s => s.includes('$50') && s.includes('§e') && s.includes('§r'));
        preserve('guide.economy_body','guide.games_body',s => s.includes('§6Sandollars§r') &&
            s.includes('$50') && s.includes('$100') && s.includes('\n'));
        if (options.length || messages.length || keep.length) return {options,messages,keep};
    };

    // Change only the heading rows. Never scan through player names.
    NS.patchBtaGuideTop = (script,guide) => {
        const rows = guide?.options.filter(r => r[1].startsWith('top.'));
        if (!rows?.length || typeof script !== 'string' || !script.includes('function __lfmcRankNames(') || script.includes('__lfmcGuide')) return script;
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        let ast;
        try { ast = parse(script); } catch { return script; }
        const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'showTop')?.declaration;
        if (!fn?.async || fn.params[0]?.name !== 'p' || !rt || !btaBetImport(ast,'t','./core.js') ||
            !btaBetImport(ast,'ActionFormData','@minecraft/server-ui')) return script;
        const title = rt+".M(t(p, 'top.title'))", body = "__lfmcRankNames("+rt+".M(lines.join('\\n')), g.top)";
        const view = "new ActionFormData().title("+title+").body("+body+").button(";
        const head = script.slice(fn.start,fn.end);
        if (!head.includes("const lines = [t(p, 'top.body')];") ||
            !head.includes("if (!(g.top ?? []).length) lines.push(t(p, 'top.empty'));") ||
            head.split(view).length !== 2) return script;
        const at = fn.start+head.indexOf(view);
        return script.slice(0,at)+"new ActionFormData().title(__lfmcGuideTop(p,"+title+
            ")).body(__lfmcGuideTop(p,"+body+",g.top)).button("+script.slice(at+view.length)+`
import {getLang as __lfmcGuideLang} from "./core.js";
function __lfmcGuideTop(p, value, top) {
    const rows = ${JSON.stringify(rows)};
    const lang = __lfmcGuideLang(p);
${btaReadLocale}
    const adjust = (key, part) => {
        const r = rows.find(o => o[0] === lang && o[1] === key);
        if (!r || !r[4] && locale && locale !== 'zh_cn') return part;
        if (typeof part === 'string') return r[2] === part ? r[3] : part;
        if (part?.translate === r[5] || part?.text === r[2]) return {text:r[3]};
        return part;
    };
    const title = arguments.length === 2;
    const key = title ? 'top.title' : 'top.body';
    if (typeof value === 'string') {
        const lines = value.split('\\n');
        lines[0] = adjust(key,lines[0]);
        if (!title && !top?.length && lines.length === 2) lines[1] = adjust('top.empty',lines[1]);
        return lines.join('\\n');
    }
    if (!Array.isArray(value?.rawtext)) return adjust(key,value);
    const rawtext = value.rawtext.slice();
    if (rawtext.length) rawtext[0] = adjust(key,rawtext[0]);
    if (!title && !top?.length && rawtext.length === 3 && rawtext[1].text === '\\n')
        rawtext[2] = adjust('top.empty',rawtext[2]);
    return {...value, rawtext};
}
`;
    };

    NS.patchBtaCash = (script,core,labels,guide) => {
        if (!labels && !guide || !script || !core || script.includes('__lfmcCash') || core.includes('__lfmcCash')) return;
        let ast, util;
        try { ast = parse(script); util = parse(core); } catch { return; }
        const named = (tree,id) => tree.body.map(n => n.declaration || n)
            .find(n => n.type === 'FunctionDeclaration' && n.id?.name === id);
        if (!['getLang','msg','t'].every(k => btaBetImport(ast,k,'./core.js')) ||
            !['balanceLine','menu'].every(k => btaBetImport(ast,k,'./ui.js'))) return;
        const raw = n => n && script.slice(n.start,n.end);
        const required = [
            ['exchangeMenu','if (v && takeCash(p, v)) { giveValue(p, CHIPS, v);',
                'if (v && takeChips(p, v)) { giveValue(p, CASH, v);'],
            ['bankMenu',"setNum(p, 'sando:bank', now - v); giveValue(p, CHIPS, v);",
                "setNum(p, 'sando:bank', getNum(p, 'sando:bank') + v);"],
            ['vaultMenu',"setNum(p, 'sando:vault', now - v); giveValue(p, CHIPS, v);",
                "setNum(p, 'sando:vault', getNum(p, 'sando:vault') + v);"],
            ['pressMenu','packCash(p)'],['packHeld',"if (it.amount < 50) { msg(p, 'need_50'); return; }"],
            ['askAmount','Math.floor(Math.min(v, max) / step) * step','.textField('],
            ['npcInteract',"if (c === 0) return exchangeMenu(p, 'cashier');"]
        ];
        if (!required.every(([name,...marks]) => {
            const fn = named(ast,name);
            return fn?.params[0]?.name === 'p' && marks.every(mark => raw(fn).includes(mark));
        })) return;
        const sites = {
            exchangeMenu: ['ex.buy','ex.sell','ex.pack'],
            bankMenu: ['bank.title','bank.deposit','ex.buy'],
            vaultMenu: ['vault.title','vault.deposit','vault.withdraw'],
            pressMenu: ['press.title','ex.pack'],
            askAmount: ['custom_amount','custom_hint'],
            npcInteract: ['cashier.exchange','bank.title','vault.title']
        };
        const guideMenu = named(ast,'guideMenu');
        const language = named(ast,'chooseLanguage');
        const games = named(ast,'gamesInfo');
        const match = (fn,marks) => fn?.params[0]?.name === 'p' && marks.every(w => raw(fn).includes(w));
        if (guide && (!match(guideMenu,[
            "const music = p.getDynamicProperty('sando:music') !== false;",
            "t(p, music ? 'guide.music_off' : 'guide.music_on'), ICON.music",
            "if (c === 0) await gamesInfo(p);","if (c === 2) await showTop(p);",
            "if (c === 3) await info(p, t(p, 'guide.economy'), t(p, 'guide.economy_body'));",
            "if (c === 4) { p.setDynamicProperty('sando:music', !music); if (music) stopMusic(p); " +
                "else startMusic(p); msg(p, music ? 'music_off' : 'music_on'); }",
            "if (c === 5) await chooseLanguage(p);"
        ]) || !match(games,["r.selection >= GAMES.length","'guide.games_body'"]) ||
            !match(language,["p.setDynamicProperty('sando:lang', r.selection === 0 ? 'es' : 'en');"]) ||
            !['stopMusic','startMusic'].every(k => btaBetImport(ast,k,'./life.js')) ||
            !btaBetImport(ast,'showTop','./stats.js') || !btaBetImport(ast,'info','./core.js'))) guide = null;
        if (!guide && !labels) return;
        const options = [...labels?.options || [],...guide?.options || []];
        const messages = [...labels?.messages || [],...guide?.messages || []];
        if (guide) {
            sites.guideMenu = ['guide.title','guide.games','guide.economy','top.title','guide.lang'];
            sites.gamesInfo = ['guide.games','guide.games_body'];
            sites.npcInteract.push('guide.lang','guide.games','top.title');
        }
        const needed = k => options.some(r => r[1] === k);
        const edits = [];
        for (const [name,keys] of Object.entries(sites)) {
            const fn = named(ast,name);
            walk(fn,n => {
                if (n.type !== 'CallExpression' || n.arguments[0]?.name !== 'p') return;
                const [,id,body] = n.arguments;
                if (guide && name === 'guideMenu' && n.callee.name === 't' &&
                    raw(id) === "music ? 'guide.music_off' : 'guide.music_on'" && n.arguments.length === 2 &&
                    n.parent.elements?.[0] === n && (needed('guide.music_off') || needed('guide.music_on')))
                    edits.push([n.start,n.end,'__lfmcCashChoice(p,'+raw(id)+','+raw(n)+')']);
                if (n.callee.name === 't' && n.arguments.length === 2 && keys.includes(id?.value) && needed(id.value)) {
                    const p = n.parent;
                    const field = p.callee?.property?.name === 'M' && p.arguments[0] === n &&
                        p.parent?.callee?.property?.name === 'textField';
                    const title = ['menu','askAmount'].includes(p.callee?.name) && p.arguments[1] === n;
                    const button = p.elements?.[0] === n && p.elements.length === 2 &&
                        p.parent?.parent?.callee?.name === 'menu';
                    const gamesField = name === 'gamesInfo' && propName(p.callee) === 'M' && p.arguments[0] === n &&
                        ['title','body'].includes(propName(p.parent?.callee));
                    const guideField = guide && name === 'guideMenu' && p.callee?.name === 'info' && p.arguments[1] === n;
                    const manager = name === 'npcInteract' && ['top.title','guide.games'].includes(id.value) &&
                        p.elements?.[0] === n && p.parent?.parent?.id?.name === 'btn';
                    if (name === 'askAmount' ? field : title || button || gamesField || guideField || manager)
                        edits.push([n.start,n.end,'__lfmcCashChoice(p,'+raw(id)+','+raw(n)+')']);
                }
                if (n.callee.name !== 'menu' || !body) return;
                const k = {exchangeMenu:'ex.body',pressMenu:'press.body',npcInteract:'cashier.body',guideMenu:'guide.body'}[name];
                if (!k || !needed(k) || !raw(body).startsWith("t(p, '"+k+"') + '\\n\\n' + balanceLine(p")) return;
                const previous = n.arguments[4];
                if (n.arguments.length === 4)
                    edits.push([n.end-1,n.end-1,", __lfmcCashMap(p,'"+k+"')"]);
                else if (n.arguments.length === 5 && previous.name === '__lfmcMapBalance')
                    edits.push([previous.start,previous.end,"__lfmcCashMap(p,'"+k+"',"+previous.name+")"]);
            });
        }
        const choice = guide?.options.find(r => r[0] === 'es' && r[1] === 'guide.lang' &&
            /^script\.i18n\.str_\d+$/.test(r[5]));
        if (choice) walk(language,n => {
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'title' || n.arguments.length !== 1) return;
            const arg = n.arguments[0];
            if (raw(arg) !== JSON.stringify({rawtext:[{translate:choice[5]}]})) return;
            edits.push([arg.start,arg.end,`(() => {
${btaReadLocale}
    return !locale || locale === 'zh_cn' ? {text:${JSON.stringify(choice[3])}} : ${raw(arg)};
})()`]);
        });
        for (const [a,b,v] of edits.sort((a,b) => b[0]-a[0])) script = script.slice(0,a)+v+script.slice(b);
        if (edits.length) script += `
function __lfmcCashRow(p, key) {
    const rows = ${JSON.stringify(options)};
    const row = rows.find(r => r[1] === key && r[0] === getLang(p));
    if (!row) return;
${btaReadLocale}
    if (row[4] || !locale || locale === 'zh_cn') return row;
    if (row[6]) return [...row.slice(0,3),row[2]];
}
function __lfmcCashChoice(p, key, value) {
    const row = __lfmcCashRow(p,key);
    return row && row[2] === value ? {text:row[3]} : value;
}
function __lfmcCashMap(p, key, balance) {
    return value => {
        const body = typeof balance === 'function' ? balance(value) : value;
        const row = __lfmcCashRow(p,key);
        if (!row) return body;
        if (typeof body === 'string' && body.startsWith(row[2]+'\\n\\n'))
            return row[3]+body.slice(row[2].length);
        const first = body?.rawtext?.[0];
        if (!first || first.translate !== row[5] && first.text !== row[2]) return body;
        return {...body,rawtext:[{text:row[3]},...body.rawtext.slice(1)]};
    };
}
`;
        if (messages.length) {
            const msg = named(util,'msg');
            if (!msg) return;
            const body = n => n && core.slice(n.start,n.end);
            const flag = msg.body.body[0]?.block?.body?.[0];
            const call = flag?.consequent?.expression;
            const arg = call?.arguments?.[0];
            const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(core)?.[1];
            const prefix = '§6[§eLuckyCraft§6]§r ';
            const native = rt+'_playerChat(p, (PREFIX + t(p, key, ...args)), '+JSON.stringify(prefix)+')';
            const baked = '{ rawtext: [{ text: PREFIX }, '+rt+'.T(t(p, key, ...args))] }';
            const matches = s => body(arg) === s || body(arg) === '__lfmcPickupNotice(p, key, args, '+s+')';
            const chat = matches(native);
            if (chat && !util.body.some(n => n.type === 'ImportDeclaration' && n.source.value === '@minecraft/server' &&
                n.specifiers.some(s => s.imported?.name === 'Player' && s.local.name === rt+'_ChatPlayer'))) return;
            if (!rt || !core.includes("export const PREFIX = '"+prefix+"';") ||
                msg.params.map(body).join() !== 'p,key,...args' ||
                body(flag?.test) !== 'valid(p)' || body(call?.callee) !== 'p.sendMessage' ||
                call.arguments.length !== 1 || (!chat && !matches(baked))) return;
            core = core.slice(0,arg.start)+'__lfmcCashNotice(p, key, args, '+body(arg)+')'+core.slice(arg.end);
            core += `
function __lfmcCashNotice(p, key, args, value) {
    const rows = ${JSON.stringify(messages)};
    const row = rows.find(r => r[1] === key && r[0] === getLang(p));
    if (!row${chat?' || !(p instanceof '+rt+'_ChatPlayer)':''}) return value;
    if (args.length !== +row[2].includes('{0}')) return value;
${btaReadLocale}
    if (!row[4] && locale && locale !== 'zh_cn') return value;
    const text = args.length ? row[3].replace('{0}',() => String(args[0])) : row[3];
    return {rawtext:[{text:PREFIX},{text}]};
}
`;
        }
        return {script,core,guide};
    };

    // #481. The point editor has its own CASINO table and uses the
    // world language. Match both the entity ID and the registered choice.
    NS.patchBtaPeoplePoints = (script,points) => {
        if (!points?.length || !script || script.includes('__lfmcChoice')) return script;
        const {ast,pairs} = btaActionRegistrations(script) || {};
        if (!ast) return script;
        const button = btaEquipmentButton(ast,script,true);
        if (!button) return script;
        const choices = ast.body.flatMap(n => n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === 'CASINO')?.init?.elements;
        if (!choices) return script;
        const verified = points.filter(([id,source,,key]) => {
            const rows = choices.filter(n => n?.elements?.[0]?.value === id);
            const hits = pairs.filter(([s,k]) => s === source || k === key && k !== 'entity.'+id+'.name');
            return rows.length === 1 && rows[0].elements.length === 3 &&
                rows[0].elements.slice(1).some(n => isStr(n) && n.value === source) &&
                hits.length === 1 && hits[0][0] === source && hits[0][1] === key;
        });
        if (!verified.length) return script;
        const original = script.slice(button.start,button.end);
        const rows = verified.map(([id,s,k]) => [id,s,k]);
        return script.slice(0,button.start)+`(value => {
        if (type !== "casino") return value;
        const __lfmcChoice = ${JSON.stringify(rows)}.find(r => r[0] === o[0] && r[1] === o[1]);
        if (!__lfmcChoice) return value;
${btaReadLocale}
        return !locale || locale === "zh_cn" ? {translate:__lfmcChoice[2]} : value;
    })(${original})`+script.slice(button.end);
    };

    NS.patchBtaCasinoPeople = (script,roles) => {
        if (!script || !roles || script.includes('__lfmcNPC')) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        if (!['t','getLang'].every(k => btaBetImport(ast,k,'./core.js')) ||
            !btaBetImport(ast,'menu','./ui.js') || !btaBetImport(ast,'pick','./mathlib.js')) return script;
        const find = name => ast.body.map(s => s.declaration || s).find(n =>
            n.type === 'FunctionDeclaration' && n.id?.name === name);
        const npc = find('npcInteract'), dealer = find('exchangeMenu'), say = find('say');
        const read = n => script.slice(n.start,n.end);
        if (npc?.params.map(read).join() !== 'p,ent' || !npc.body.body.some(n => read(n) === 'const id = ent.typeId;') ||
            dealer?.params.map(read).join() !== "p,who = 'exchange'" || say?.params.map(read).join() !== 'p,ent,key') return script;
        const edits = [], titles = new Map(), speakers = new Set();
        let safe = true;
        const branch = n => {
            for (let p = n.parent; p && p !== npc; n=p,p=p.parent) {
                if (p.type !== 'IfStatement') continue;
                if (p.consequent !== n) return;
                return /^id === 'sando:npc_(\w+)'(?: && .*)?$/.exec(read(p.test))?.[1];
            }
        };
        for (const fn of [npc,dealer,say]) walk(fn,n => {
            if (n.type === 'Identifier' && ['t','menu','getLang','pick','say'].includes(n.name) &&
                n.parent.callee !== n && !(n.parent === say && say.id === n) &&
                !(n.parent.type === 'MemberExpression' && n.parent.property === n)) safe = false;
            if (n.type !== 'CallExpression' || n.arguments[0]?.name !== 'p') return;
            if (fn === npc && n.callee.name === 'say') {
                const actor = branch(n);
                if (!actor || n.arguments[1]?.name !== 'ent' ||
                    n.arguments[2]?.value !== 'say.'+(actor === 'receptionist' ? 'reception' : actor)) safe = false;
                speakers.add(actor);
            }
            if (n.callee.name !== 'menu' || n.arguments.length < 4) return;
            const title = n.arguments[1];
            if (fn === dealer && read(title) === "t(p, 'npc.' + who)") {
                if (titles.has('*')) safe = false;
                titles.set('*',title);
            }
            if (fn !== npc) return;
            const actor = branch(n);
            if (actor && read(title) === "t(p, 'npc."+actor+"')") {
                if (titles.has(actor)) safe = false;
                titles.set(actor,title);
            }
        });
        if (!safe) return script;
        const {captions,dialogue} = roles;
        for (const [actor,node] of titles) {
            if (!captions.some(r => actor === '*' ? ['cashier','exchange'].includes(r[1]) : r[1] === actor)) continue;
            const id = actor === '*' ? 'who' : JSON.stringify(actor);
            edits.push([node,'__lfmcNPC(p, '+id+', '+read(node)+')']);
        }
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        let chat = false, speaker = false;
        if (rt && speakers.size === 6 && say.body.body.length === 3) {
            const [a,b,c] = say.body.body;
            const good = read(a) === "const name = t(p, 'npc.' + ent.typeId.split(':')[1].replace('npc_', ''));" &&
                read(b) === "const lines = t(p, key).split('|');" &&
                read(c) === "p.sendMessage({ rawtext: [{ text: `§e` }, "+rt+".T(name), { text: `§r: ` }, "+rt+".T(pick(lines))] });";
            if (good) {
                if (captions.some(r => r[3].text && speakers.has(r[1]))) {
                    speaker = true;
                    const node = c.expression.arguments[0].properties[0].value.elements[1];
                    edits.push([node,"__lfmcNPC(p, key === 'say.reception' ? 'receptionist' : key.slice(4), name, "+read(node)+")"]);
                }
                if (dialogue.length) {
                    const node = b.declarations[0].init.callee.object;
                    edits.push([node,"__lfmcNPCSpeech(p, key, "+read(node)+")"]);
                    chat = true;
                }
            }
        }
        if (!edits.length) return script;
        for (const [node,value] of edits.sort((a,b)=>b[0].start-a[0].start))
            script = script.slice(0,node.start)+value+script.slice(node.end);
        const used = captions.filter(r => titles.has(r[1]) || titles.has('*') && ['cashier','exchange'].includes(r[1]) ||
            speaker && speakers.has(r[1]));
        if (used.length) script += `
function __lfmcNPC(p, actor, value, fallback = value) {
    const rows = ${JSON.stringify(used)};
    const row = rows.find(r => r[1] === actor && r[2] === value && r[0] === getLang(p));
    if (!row) return fallback;
${btaReadLocale}
    return row[3].text || !locale || locale === "zh_cn" ? row[3] : fallback;
}
`;
        if (chat) script += `
function __lfmcNPCSpeech(p, key, value) {
    const rows = ${JSON.stringify(dialogue)};
    const row = rows.find(r => r[1] === key && r[2] === value && r[0] === getLang(p));
    return row ? row[3] : value;
}
`;
        return script;
    };

    // #480. Only the actual rules and payout dialogs and the matching
    // buttons accept these captions. Do not change the dictionary or the
    // help text shared by the author with other forms.
    NS.patchBtaHelp = (script,kind,routes) => {
        if (!script || !routes.length || script.includes('__lfmcHelp')) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        const root = kind === 'npcs' ? './' : '../';
        const core = root+'core.js';
        if (!['t','ICON'].every(k => btaBetImport(ast,k,core)) ||
            !btaBetImport(ast,'menu',root+'ui.js')) return script;
        const list = {
            cards:['playBlackjack','playBaccarat','playWar'],
            dice:['playCraps','playLuckyDice','playLucky'], poker:['playPoker'],
            shared:['sharedLoop'], slots:['playSlot','paytable'], npcs:['guideMenu','npcInteract']
        }[kind];
        if (!list) return script;
        const read = n => script.slice(n.start,n.end);
        const wanted = new Set(routes.map(r => r[0]));
        const calls = [], edits = [], keys = new Set();
        for (const name of list) {
            const fn = ast.body.map(n => n.declaration || n).find(n =>
                n.type === 'FunctionDeclaration' && n.id?.name === name);
            if (fn?.params[0]?.name !== 'p') continue;
            let safe = true, stats = false, menu = false;
            const found = [];
            walk(fn,n => {
                if (n.type === 'Identifier' && ['info','t','showStats','menu','ICON'].includes(n.name) &&
                    n.parent.callee !== n && n.parent.object !== n &&
                    !(n.parent.type === 'MemberExpression' && !n.parent.computed && n.parent.property === n)) safe = false;
                if (n.type !== 'CallExpression' || n.arguments[0]?.name !== 'p') return;
                if (n.callee.name === 'showStats') stats = true;
                if (n.callee.name === 'menu') menu = true;
                if (n.callee.name !== 't' || n.arguments.length !== 2 || !isStr(n.arguments[1])) return;
                const field = n.arguments[1].value;
                if (!wanted.has(field) || field === 'paytable' && kind !== 'slots' ||
                    field === 'rules' && (kind === 'slots' || kind === 'npcs') ||
                    field === 'stats' && !['guideMenu','npcInteract','playBlackjack','playSlot'].includes(name)) return;
                const parent = n.parent;
                const button = parent.type === 'ArrayExpression' && parent.elements[0] === n &&
                    parent.elements.length === 2 && parent.elements[1] && read(parent.elements[1]) === (field === 'stats' ? 'ICON.stats' : 'ICON.info');
                const title = parent.type === 'CallExpression' && parent.callee.name === 'info' &&
                    parent.arguments[0]?.name === 'p' && parent.arguments[1] === n && parent.arguments.length >= 3;
                if (field === 'paytable' && (button ? name !== 'playSlot' : name !== 'paytable')) return;
                if (button || title) found.push({n,field,button});
            });
            if (!safe) continue;
            for (const f of found) {
                if (f.button && !menu) continue;
                if (f.field === 'stats') {
                    if (!stats || !f.button || !btaBetImport(ast,'showStats',root+'stats.js')) continue;
                } else if (!btaBetImport(ast,'info',core)) continue;
                calls.push({name,...f});
            }
        }
        for (const {n,field,name} of calls) {
            const entries = calls.filter(t => t.field === field && (field === 'paytable' || t.name === name));
            if (entries.filter(t => t.button).length !== 1 ||
                entries.filter(t => !t.button).length !== (field === 'stats' ? 0 : 1)) continue;
            edits.push([n,'__lfmcHelp(p, '+JSON.stringify(field)+', '+read(n)+')']);
            keys.add(field);
        }
        if (!edits.length) return script;
        for (const [n,value] of edits.sort((a,b) => b[0].start-a[0].start))
            script = script.slice(0,n.start)+value+script.slice(n.end);
        return script + `
import { getLang as __lfmcHelpLang } from "${core}";
function __lfmcHelp(p, field, value) {
    const rows = ${JSON.stringify(routes.filter(r => keys.has(r[0])))};
    const row = rows.find(r => r[0] === field && r[2] === value && r[1] === __lfmcHelpLang(p));
    if (!row) return value;
${btaReadLocale}
    return !locale || !row[4] || row[4].includes(locale) ? {text:row[3]} : value;
}
`;
    };

    NS.patchBtaGuideActions = (script, fields, routes) => {
        if (!script || !routes.length || script.includes('__lfmcCasinoAction')) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        if (!btaBetImport(ast,'t','./core.js') || !btaBetImport(ast,'menu','./ui.js') ||
            !btaBetImport(ast,'rebuildCasino','./builder.js')) return script;
        const fn = ast.body.map(n => n.declaration || n).find(n =>
            n.type === 'FunctionDeclaration' && n.id?.name === 'casinoMenu');
        if (!fn || fn.params[0]?.name !== 'p') return script;
        const code = script.slice(fn.start,fn.end);
        if (!code.includes('else if (c === 3 && canBuild)') || !code.includes('if (ok === 0) rebuildCasino(p);') ||
            !code.includes("if (canBuild) btn.push([t(p, 'casino.rebuild'), ICON.vault]);")) return script;
        const edits = [], counts = {back:0, 'casino.rebuild':0, 'casino.rebuild_warn':0};
        let safe = true;
        walk(fn,n => {
            if (n.type === 'Identifier' && ['t','menu','rebuildCasino'].includes(n.name) && n.parent.callee !== n) safe = false;
            if (n.type !== 'CallExpression' || n.callee.name !== 't' || n.arguments[0]?.name !== 'p' ||
                n.arguments.length !== 2 || !isStr(n.arguments[1])) return;
            const field = n.arguments[1].value;
            if (Object.prototype.hasOwnProperty.call(counts,field)) counts[field]++;
            if (fields.has(field)) edits.push(n.start);
        });
        if (!safe || !edits.length || counts.back !== 3 || counts['casino.rebuild'] !== 3 ||
            counts['casino.rebuild_warn'] !== 1) return script;
        for (const start of edits.reverse()) script = script.slice(0,start)+'__lfmcCasinoAction'+script.slice(start+1);
        return script + `
function __lfmcCasinoAction(p, key) {
    const value = t(p, key);
    const row = ${JSON.stringify(routes)}.find(x => x[0] === key && x[1] === value);
    if (!row) return value;
${btaReadLocale}
    return !locale || !row[3] || row[3].includes(locale) ? { text: row[2] } : value;
}
`;
    };

    // A prior layout can register quick actions against bingo rules.
    // Check the generated registration, the original field and the saved
    // line. Never change a shared registration or guess by its number.
    NS.btaQuickPrompts = (dictionary, saved, owns, history = () => {}, canMap) => {
        const {ast,pairs} = btaActionRegistrations(dictionary) || {};
        if (!ast) return;
        const tables = ast.body.flatMap(n => (n.declaration || n).declarations || []);
        const langs = tables.find(d => d.id.name === 'L')?.init?.properties;
        if (langs?.length !== 2 || !['en','es'].every(lang =>
            langs.some(p => propKey(p) === lang && p.value?.name === lang))) return;
        const field = (lang,name) => {
            const table = tables.find(d => d.id.name === lang)?.init;
            const props = table?.properties?.filter(p => !p.computed && propKey(p) === name);
            if (props?.length === 1 && isStr(props[0].value)) return props[0].value.value;
        };
        const registered = source => {
            const list = pairs.filter(([s]) => s === source);
            const key = list.length === 1 && list[0][1];
            if (!/^script\.lang\.str_\d+$/.test(key) || !owns({key,source}) ||
                pairs.some(([s,k]) => s !== source && k === key)) return;
            const value = saved(key);
            if (value) return {source,key,value};
        };
        const en = 'Buy up to 3 cards ({0} each). Balls are drawn automatically.';
        const rule = pairs.find(([s]) => s.startsWith(en+'\nFirst line (row, column or diagonal) wins.'));
        const rules = rule && registered(rule[0])?.value.split('\n');
        const older = history(562) && history(563)?.split('=').length >= 3 &&
            history(562) === history(563)+'\n'+history(564);
        const offer = 'Compra hasta 3 cartones ({0} cada uno). Las bolas salen solas.';
        const cards = pairs.find(([s]) => s.startsWith(offer+'\nLa primera línea (fila, columna o diagonal) gana.'));
        const savedRules = cards && registered(cards[0])?.value.split('\n');
        const first = registered(offer)?.value;
        const knownOffer = savedRules?.length === 3 && savedRules[0] === first &&
            first?.includes('{0}') && savedRules[2].includes('{1}');
        // An old export can lose the combined English rule. Verify the
        // Spanish rule, the separate offer and both pieces of the win line.
        const part = n => saved('script.lang.str_'+n);
        const head = savedRules?.[1]?.split(/[(（]/)[0];
        const line = part(573), tail = part(574), win = part(578);
        const knownWin = knownOffer && head?.length >= 4 && line?.startsWith(head) &&
            /[.。]$/.test(line) && tail?.length >= 5 &&
            [',','，'].some(c => win === line.slice(0,-1)+c+tail);
        const short = registered('Compra cartones, las bolas salen solas, la primera línea gana.')?.value;
        const bonus = registered('Fewer balls = bigger prize.')?.value;
        const hint = registered('Choose all your bets on one screen and play.');
        const actions = {};
        for (const [name,source] of [
            ['repeat','REPETIR APUESTAS ({0})'],['race','¡INICIAR CARRERA!'],
            ['hint','Elige todas tus apuestas en una sola pantalla y juega.'],
            ['in_progress','§eHay una ronda en curso...'],['watching','§e¡Suerte! Mira el juego...']
        ]) {
            const row = registered(source), literal = field('es','quick.'+name);
            if (!row || !literal || literal !== source && literal !== row.value) continue;
            const v = row.value;
            let conflict = false;
            if (name === 'repeat' || name === 'race') {
                conflict = rules?.length === 3 && v === rules[name === 'repeat' ? 0 : 1] &&
                    rules[0].includes('{0}') && rules[2].includes('{1}');
                // Both captions were absent. A re-import can put the
                // generated loss fallback on the repeat button.
                if (name === 'repeat' && older && v === '§cYou lost {0}.' &&
                    v === field('en','you_lose') && row.key === 'script.lang.str_577' &&
                    history(112) === 'REPEAT BETS ({0})' && field('en','quick.repeat') === history(112))
                    conflict = true;
                if (knownOffer && name === 'repeat' && v === first ||
                    knownWin && name === 'race' && v === win) conflict = true;
                if ((older || knownOffer) && name === 'race' && v === part(579) &&
                    (v === history(116) || v === hint?.value) &&
                    row.key === 'script.lang.str_579' && field('en','quick.hint') ===
                    'Choose all your bets on one screen and play.') conflict = true;
            } else if (short?.length >= 16 && !/[§%\n{}]/.test(v)) {
                // Both the short and long rule start with the same two
                // clauses. The longer one ends with the ball-count bonus.
                const clauses = short.split(/[,，]/);
                const prefix = clauses.length >= 3 && short.slice(0,short.lastIndexOf(clauses[2]));
                const first = v.split(/[,，]/);
                if (prefix && v.startsWith(prefix) && v.slice(prefix.length).startsWith(clauses[2].slice(0,4)))
                    conflict = first.length === 3 && v.endsWith(short.slice(-3)) ||
                        first.length === 4 && bonus?.length >= 5 && v.endsWith(bonus);
            }
            if (conflict) {
                const action = [literal,source,row.key];
                // The hint can still exist in the saved table even if
                // the generated hint uses the short bingo rule instead.
                if (name === 'hint' && row.key === 'script.lang.str_581') {
                    const id = 'script.lang.str_579', prior = history(579);
                    if (older && prior?.trim() && prior === saved(id) && !/[{}%\n]/.test(prior) &&
                        (prior === history(116) || knownWin && first === history(577) && prior !== v))
                        action.push(id);
                    else if (knownOffer && hint?.value && hint.value === part(579))
                        action.push(hint.key);
                }
                actions[name] = action;
            }
        }
        // Extracted worlds may still use the plain amount expression
        // although both repeat captions are already translated.
        if (canMap && !actions.repeat) {
            const routes = {};
            for (const [lang,k,source] of btaMenuAmounts.find(s => s.field === 'quick.repeat').keys) {
                const row = registered(source);
                if (!row || row.key !== k || !canMap(k) || field(lang,'quick.repeat') !== source || row.value === source ||
                    row.value.split('{0}').length !== 2 || /[{}%\r\n]/.test(row.value.replace('{0}',''))) continue;
                routes[lang] = {key:k,locales:['zh_cn'],legacy:true};
            }
            if (Object.keys(routes).length) actions.amount = routes;
        }
        if (Object.keys(actions).length) return actions;
    };

    // Older exported worlds have the original string queue and no
    // capture path. Carry the final line separately for the draw only.
    NS.patchBtaQuickHud = hud => {
        if (!hud || hud.includes('__lfmcQuick') || hud.includes('_barCapture')) return hud;
        const store = ballExternal, line = ballLine + ' lines.push(ex.text);';
        const first = 'function barText(p) {';
        const join = 'return lines.join("\\n");';
        const direct = 'p.onScreenDisplay.setActionBar(__i18n.M(text));';
        const emit = 'p.onScreenDisplay.setActionBar(__i18n.M(barText(p)));';
        const points = [store,line,first,direct,emit,ballStore];
        if (points.some(s => hud.split(s).length !== 2)) return hud;
        let ast;
        try { ast = parse(hud); } catch { return hud; }
        const fn = name => ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === name);
        const owns = (node,s) => node && hud.slice(node.start,node.end).includes(s);
        const bar = ast.body.find(n => n.type === 'ExpressionStatement' && hud.startsWith(store,n.start));
        const body = fn('barText');
        if (!owns(bar,ballStore) || !owns(bar,direct) || !owns(bar,'renderBar(p);') ||
            !owns(fn('renderBar'),emit) || !owns(body,first) || !owns(body,line) ||
            !owns(body,'const ex = external.get(p.id);') || !owns(body,'const lines = [];') ||
            !owns(body.body.body[body.body.body.length-1],join)) return hud;
        const start = `globalThis.__btaBar = (p, text) => __lfmcQuickBar(p, text);
globalThis.__btaBar[Symbol.for("lfmc.bta.quick.watching")] = __lfmcQuickBar;
function __lfmcQuickBar(p, text, __lfmcQuickMessage) {`;
        const append = `${ballLine} {
    if (__lfmcQuickDraw && ex.watch) {
      if (!lines.length) return ex.watch;
      const head = __i18n.M(lines.join("\\n"));
      const parts = typeof head === 'string' ? [{text:head}] : head.rawtext || [head];
      return {rawtext:[...parts,{text:"\\n"},...ex.watch.rawtext]};
    }
    lines.push(ex.text);
  }`;
        const updated = hud.slice(body.start,body.end)
            .replace(first,'function barText(p, __lfmcQuickDraw) {').replace(line,() => append)
            .replace(join,'return __lfmcQuickDraw ? __i18n.M(lines.join("\\n")) : lines.join("\\n");');
        return (hud.slice(0,body.start) + updated + hud.slice(body.end))
            .replace(store,() => start).replace(direct,'p.onScreenDisplay.setActionBar(__lfmcQuickMessage ?? __i18n.M(text));')
            .replace(ballStore,'external.set(p.id, { text, until: now() + 40, ...(__lfmcQuickMessage && {watch:__lfmcQuickMessage}) });')
            .replace(emit,'p.onScreenDisplay.setActionBar(barText(p,true));');
    };

    NS.patchBtaQuickPrompts = (script, file, actions) => {
        if (!script || !actions || script.includes('__lfmcQuick')) return script;
        const site = btaMenuAmounts.find(r => r.file === file && r.field === 'quick.repeat');
        if (!site) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        if (!btaBetImport(ast,'t','../core.js') || !btaBetImport(ast,'menu','../ui.js') ||
            !btaBetImport(ast,'fmt','../core.js')) return script;
        const find = name => ast.body.map(n => n.declaration || n).find(n =>
            n.type === 'FunctionDeclaration' && n.id?.name === name);
        const loop = find(site.fn);
        const shadowed = fn => {
            let bad = false;
            const local = v => ['t','fmt','bar','waitText','menu','ICON','valid','ModalFormData','__lfmcMenuAmount'].includes(v?.name);
            walk(fn,n => {
                if (n.params?.some(local) || local(n.id)) bad = true;
            });
            return bad;
        };
        if (loop?.params[0]?.name !== 'p' || shadowed(loop) ||
            !btaBetImport(ast,'ICON','../core.js')) return script;
        const read = n => script.slice(n.start,n.end);
        const unique = (n,word) => read(n).includes(word) && script.split(word).length === 2;
        const edits = [], active = {};
        let helpers = '';
        if (actions.amount && !script.includes('__lfmcMenuAmount') && unique(loop,site.menuAmount)) {
            let matched = false;
            walk(loop,n => {
                if (n.type === 'ArrayExpression' && read(n) === site.menuAmount) matched = true;
            });
            if (matched) {
                const mapped = NS.patchBtaMenuAmounts(script,[[site,actions.amount]]);
                return NS.patchBtaQuickPrompts(mapped,file,{...actions,amount:null});
            }
        }
        if (actions.repeat) {
            const plain = site.menuAmount, mapped = plain.replace('[t(', '[__lfmcMenuAmount(');
            const target = [plain,mapped].find(s => unique(loop,s));
            let count = 0;
            walk(loop,n => {
                if (n.type === 'ArrayExpression' && read(n) === target) count++;
            });
            if (count === 1 && (target === plain || script.includes('function __lfmcMenuAmount(p, field, ...args)'))) {
                const prior = target === plain ? 't' : '__lfmcMenuAmount';
                const start = script.indexOf(target)+1;
                edits.push([start,start+prior.length,'__lfmcQuickRepeat']);
                active.repeat = actions.repeat;
                helpers += `
function __lfmcQuickRepeat(p, field, amount) {
    const value = ${prior}(p,field,amount);
    const row = __lfmcQuick(p,'repeat');
    return row ? {text:row[1].replace('{0}',() => amount)} : value;
}`;
            }
        }
        if (file === 'games/shared.js') {
            const race = find('playHorses');
            if (actions.race && race?.params[0]?.name === 'p' && !shadowed(race) &&
                read(race).includes("const f = new ModalFormData().title(") && btaBetImport(ast,'ModalFormData','@minecraft/server-ui')) {
                walk(race,n => {
                    if (n.type !== 'CallExpression' || propName(n.callee) !== 'submitButton' ||
                        n.callee.object.name !== 'f' || n.arguments.length !== 1) return;
                    const arg = n.arguments[0], src = read(arg);
                    if (!/^\w+\.M\(t\(pp, 'quick\.race'\)\)$/.test(src) || !unique(race,src)) return;
                    edits.push([arg.start,arg.end,'__lfmcQuickRace(pp,'+src+')']);
                    active.race = actions.race;
                    helpers += `
function __lfmcQuickRace(p, value) {
    const row = __lfmcQuick(p,'race');
    return row ? {text:row[1]} : value;
}`;
                });
            }
            const watch = 'bar(p, waitText(p))';
            let sender;
            if (actions.watching && unique(loop,watch) && btaBetImport(ast,'bar','../core.js') &&
                btaBetImport(ast,'valid','../core.js') && ast.body.some(n => n.type === 'VariableDeclaration' &&
                    read(n) === "const waitText = (p) => t(p, 'quick.watching');"))
                walk(loop,n => {
                    if (n.type === 'CallExpression' && read(n) === watch) sender = n;
                });
            if (sender) {
                const start = sender.start;
                edits.push([start,start+3,'__lfmcQuickWatch']);
                active.watching = actions.watching;
                helpers += `
function __lfmcQuickWatch(p, value) {
    const row = __lfmcQuick(p,'watching');
    if (!row || value !== row[0]) return bar(p,value);
    // The author's HUD queues strings. Use its existing selection path
    // to carry that same text through the final translation step.
    try {
        const hud = globalThis.__btaBar;
        const send = hud?.[Symbol.for("lfmc.bta.quick.watching")] ?? hud?.[Symbol.for("lfmc.bta.f_ball_sel")];
        if (typeof send === 'function') {
            if (valid(p)) send(p,row[1],{rawtext:[{text:row[1]}]});
        } else bar(p,hud == null ? {text:row[1]} : row[1]);
    } catch { }
}`;
            }
            if ((actions.hint || actions.in_progress) && unique(loop,btaSharedCall) &&
                read(loop).includes("let last = t(p, 'quick.hint');") &&
                read(loop).includes("s.phase !== 'open' ? t(p, 'quick.in_progress') : '', historyText(p, s), '', last].join('\\n')")) {
                walk(loop,n => {
                    if (n.type !== 'CallExpression' || n.callee.name !== 'menu' || !read(n).startsWith(btaSharedCall)) return;
                    const arg = n.arguments[4];
                    if (n.arguments.length !== 5 || arg.type !== 'ArrowFunctionExpression' ||
                        arg.params.length !== 1 || arg.params[0].name !== 'value' || arg.body.type !== 'CallExpression' ||
                        !/^__(?:lfmcMapBalance|lfmcRouletteLines|lfmcRoundBody)\(/.test(read(arg.body))) return;
                    edits.push([arg.body.start,arg.body.end,'__lfmcQuickBody(p,body,last,'+read(arg.body)+')']);
                    active.hint = actions.hint;
                    active.in_progress = actions.in_progress;
                    helpers += `
function __lfmcQuickBody(p, body, last, value) {
    if (typeof body !== 'string') return value;
    const lines = body.split('\\n');
    const hint = __lfmcQuick(p,'hint'), state = __lfmcQuick(p,'in_progress');
    const edits = new Map();
    if (hint && hint[0] === last && lines[lines.length-1] === last) edits.set(lines.length-1,hint);
    if (state && lines[1] === state[0]) edits.set(1,state);
    if (!edits.size) return value;
    let i = 0;
    const correct = text => text.split('\\n').map((s,j) => {
        if (j) i++;
        const row = edits.get(i);
        return row && row[0] === s ? row[1] : s;
    }).join('\\n');
    if (typeof value === 'string') return correct(value);
    if (!Array.isArray(value?.rawtext)) return value;
    // The history mapper may merge an empty separator into the
    // previous line. Only the final component can be the opening hint.
    return {...value,rawtext:value.rawtext.map((v,j,list) => {
        const row = j === list.length-1 && hint && edits.get(lines.length-1) === hint
            ? hint : i === 1 ? edits.get(1) : undefined;
        if (row && v?.translate === row[2] && !v.with) return row[3] ? {translate:row[3]} : {text:row[1]};
        if (typeof v?.text === 'string') return {...v,text:correct(v.text)};
        return v;
    })};
}`;
                });
            }
        }
        if (!edits.length) return script;
        for (const [i,j,str] of edits.sort((a,b) => b[0]-a[0]))
            script = script.slice(0,i)+str+script.slice(j);
        return script + `
import { getLang as __lfmcQuickLang } from "../core.js";
const __lfmcQuickActions = ${JSON.stringify(active)};
// Keep each action on its own source when the saved translation is
// demonstrably a bingo rule. The table also covers pretranslated files.
function __lfmcQuick(p, field) {
    const row = __lfmcQuickActions[field];
    if (!row || __lfmcQuickLang(p) !== 'es') return;
    if (row[0] === row[1]) {
    ${btaReadLocale}
        if (locale && locale !== 'zh_cn') return;
    }
    return row;
}` + helpers;
    };

    // The number field follows a poker hand in the same series. On a
    // current Chinese-only return a missing or formatted number can give its
    // key to another description while taking the translation of the hand.
    NS.btaNumberHistory = (dict, options, history) => {
        if (!options?.tickets || !dict) return;
        const id = n => 'script.lang.str_'+n;
        const evidence = [], fields = [];
        const ranges = ['(1-12)','(13-24)','(25-36)'];
        for (const n of [315,761]) {
            const seen = ranges.map((s,i) => [id(n+i),s]).filter(([k,s]) => history.get(k)?.includes(s));
            if (seen.length < 2) return;
            for (const [k,range] of seen) {
                const row = options.fields.find(f => f.key === k);
                if (!row?.source.includes(range)) return;
                fields.push([k,row.source]);
            }
        }
        const specs = [
            ['pk.h.straight_flush',310,756,'Straight flush','Escalera de color'],
            ['rl.t.straight',311,757,'Number','Número']
        ];
        const stale = new Map();
        if (history.get(id(310)) && history.get(id(310)) === history.get(id(756))) {
            for (const [hand,number,label,option] of [[310,311,'Straight flush','Number'],[756,757,'Escalera de color','Número']]) {
                if (history.get(id(number)) !== label) continue;
                stale.set(id(hand),option);
                stale.set(id(number),label);
            }
        }
        if (!stale.size && [[311,'Number'],[757,'Número']].every(([n,word]) => {
            const saved = history.get(id(n));
            return saved != null && saved !== word && !/§[0-9a-u]/i.test(saved);
        })) return;
        for (const [field,a,b,en,es] of specs) {
            const pair = [['en',a,en],['es',b,es]];
            if (btaSingleSlotNodes(dict,{dictionary:'lang.js',field,keys:pair}).length !== 2) return;
            for (const [,n,word] of pair) fields.push([id(n),word]);
        }
        return {fields,evidence,displaced:new Map(),stale};
    };
    // #477. Require the grouped selector, its own result formatter and
    // the shared loop that renders those tickets for the current player.
    function btaTicketSite(game, dict, script) {
        if (script.includes('__lfmcRoulette') || !script.includes('const rBetText = (p, b) => b.type === \'straight\' ? t(p, \'rl.t.straight\') + \' \' + numText(b.num) : t(p, \'rl.t.\' + b.type);')) return;
        if (!btaBetImport(game,'menu','../ui.js') || !btaBetImport(game,'t','../core.js') ||
            !btaBetImport(game,'rouletteReturn','../mathlib.js') || !btaBetImport(game,'numText','../mathlib.js') ||
            !btaBetImport(game,'numColor','../mathlib.js')) return;
        const fn = name => game.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
        const spin = fn('spinRoulette'), loop = fn('sharedLoop');
        if (!spin || loop?.params[0]?.name !== 'p' || loop?.params[2]?.name !== 'game') return;
        const scope = script.slice(loop.start,loop.end);
        if (!scope.includes(btaSharedCall) || !scope.includes("let last = t(p, 'quick.hint');") ||
            !scope.includes("historyText(p, s), '', last].join('\\n')")) return;
        const body = script.slice(spin.start,spin.end);
        if (!body.includes("tt.lines.map(b => (rouletteReturn(b, n) ? '§a» ' : '§c× ') + '§r' + rBetText(p, b) + ' §e' + fmt(b.amount))") ||
            !body.includes("texts.set(pid, t(p, 'rl.result', numText(n), t(p, 'color.' + numColor(n)))")) return;
        const langs = dict.body.flatMap(n => n.declaration?.declarations || [])
            .find(d => d.id.name === 'L')?.init?.properties;
        return langs?.length === 2 && ['en','es'].every(lang =>
            langs.some(p => propKey(p) === lang && p.value?.name === lang));
    }

    NS.btaRouletteTickets = (options, script, dictionary, owns) => {
        if (!script || !dictionary) return;
        const {ast,pairs} = btaActionRegistrations(dictionary) || {};
        if (!ast) return;
        let game;
        try { game = parse(script); } catch { return; }
        const group = options || NS.btaRouletteOptions(game,ast,script,true);
        if (!group || !btaTicketSite(game,ast,script)) return;
        const tables = ast.body.flatMap(n => (n.declaration || n).declarations || []);
        const registered = source => {
            const matches = pairs.filter(([word]) => word === source);
            const key = matches.length === 1 && matches[0][1];
            if (source === 'Red' && key === 'entity.bta:net.name') return {source,key,alias:true};
            if (/^script\.lang\.str_\d+$/.test(key) && owns({key,source}) &&
                !pairs.some(([s,k]) => s !== source && k === key)) return {source,key};
        };
        const rows = [];
        const hands = ['Straight','Flush','Full house','Four of a kind'].map(registered);
        for (const [id,en,es] of [
            ['red','Red','Rojo'], ['black','Black','Negro'], ['even','Even','Par'], ['odd','Odd','Impar'],
            ['dozen1','1st dozen (1-12)','1ª docena (1-12)'], ['dozen2','2nd dozen (13-24)','2ª docena (13-24)'],
            ['dozen3','3rd dozen (25-36)','3ª docena (25-36)'], ['col1','Column 1','Columna 1'],
            ['col2','Column 2','Columna 2'], ['col3','Column 3','Columna 3'], ['straight','Number','Número']
        ]) {
            const both = [];
            for (const [lang,source] of [['en',en],['es',es]]) {
                const table = tables.find(d => d.id.name === lang)?.init;
                const field = table?.properties?.filter(p => !p.computed && propKey(p) === 'rl.t.'+id);
                if (field?.length !== 1 || !isStr(field[0].value)) return;
                const literal = field[0].value.value;
                const item = registered(source);
                if (item) both.push({lang,literal,...item});
            }
            rows.push({id,both});
        }
        return {rows,hands,anchor:group.anchor};
    };

    const wagerLayout = [
        ['dozen1',317,763,'(1-12)'],['dozen2',318,764,'(13-24)'],['dozen3',319,765,'(25-36)'],
        ['straight',313,759],['red',314,760],['even',315,761],['odd',316,762],['col1',320,766],
        ['black',108]
    ];
    const wagerKey = n => 'script.lang.str_'+n;
    function savedLayout(history, owns) {
        const hand = history.get(wagerKey(312));
        if (!hand?.trim() || hand !== history.get(wagerKey(758)) ||
            !owns(wagerKey(312)) || !owns(wagerKey(758))) return false;
        return wagerLayout.every(([,a,b,range]) => [a,b].every(n => {
            if (!n) return true;
            const k = wagerKey(n), v = history.get(k);
            return v?.trim() && (!range || v.includes(range)) && owns(k);
        }));
    }

    NS.btaWagerMenu = ui => {
        const site = /export async function menu\(p, titleText, body, buttons\) \{\r?\n  const f = new ActionFormData\(\)\.title\(titleText\)\.body\(body\);/g;
        return ui?.match(site)?.length === 1;
    };

    // A Chinese-only export can later return with the generated source
    // tables. The old black field is now a ball limit and the original
    // colour is registered separately. Unused names were copied verbatim
    // into each source table. Reserve only those copies before alignment.
    NS.btaReturnedWagers = (options, history, english, owns) => {
        const black = wagerKey(574);
        if (!options?.tickets || english?.get(black) !== 'Max {1} balls.' ||
            !owns(black)) return;
        const colors = [...english].filter(([k,v]) => v === 'Negro' && /^script\.lang\.str_\d+$/.test(k));
        if (colors.length !== 1 || !owns(colors[0][0])) return;
        const words = new Set(options.fields.map(r => r.source));
        for (const s of ['Number','Número','Straight flush','Escalera de color']) words.add(s);
        const held = new Set();
        const match = k => {
            if (!owns(k)) return false;
            const value = english.get(k);
            if (words.has(value)) return true;
            if (!value || value !== history.get(k) || /[{}%\r\n]|\\n/.test(value)) return false;
            held.add(k);
            return true;
        };
        if (savedLayout(history,match)) return held;
    };

    // A legacy Chinese-only file can leave an edited ticket name
    // unused, or give it to another bet. Resolve just the display, never
    // renumber the dictionary. This layout has a different set of three
    // dozens on both sides and the same saved hand in both languages.
    NS.btaSavedWagers = (rows, history, owns, returned = false) => {
        if (!savedLayout(history,owns)) return [];
        const fields = new Map();
        for (const [name,a,b,range] of wagerLayout) {
            const pair = rows.find(r => r.id === name)?.both;
            for (const [lang,n] of [['en',a],['es',b]]) {
                if (!n) continue;
                const row = pair?.find(r => r.lang === lang);
                if (!row || row.alias && (!returned || row.source !== 'Red') || row.literal !== row.source ||
                    range && !row.source.includes(range)) return [];
                fields.set(wagerKey(n),row);
            }
        }
        const owners = new Set(fields.values());
        const assignments = [...fields].filter(([k,row]) => row.key !== k).map(([k,row]) => [row,k]);
        for (const {both} of rows) for (const row of both) {
            if (fields.has(row.key) && !owners.has(row)) assignments.push([row,null]);
        }
        return assignments;
    };

    NS.btaWagerRoutes = (rows, entry, output, unique, hands = []) => {
        if (!entry || !output) return [];
        // Compare the visible word, but keep the saved formatting via
        // its language key. A stray sign or a placeholder is not a word.
        const visible = v => v?.replace(/§[0-9a-u]/gi,'');
        const stored = r => {
            const k = r?.saved || (r && !r.alias && r.key);
            const v = k && entry.map.get(k);
            if (typeof v === 'string' && unique(entry,k) && v === output.get(k) &&
                (!r.literal || r.source === r.literal || r.literal === v) && !/[§{}%\r\n]|\\n/.test(visible(v))) return v;
        };
        // Partial histories do not always shift both tables together.
        // Identify the labels by their own ranges, odds and colour tags,
        // never by adding an offset to the registered language key.
        const labels = [...entry.map].filter(([k]) => /^script\.lang\.str_\d+$/.test(k)).map(([,v]) => v);
        const ranges = ['(1-12)','(13-24)','(25-36)'];
        const range = v => ranges.findIndex(s => v?.includes(s));
        const bands = rows.flatMap(({id,both}) => /^(dozen|col)/.test(id) ? both : [])
            .filter(r => range(stored(r)) >= 0);
        if (bands.length < 3 || new Set(bands.map(r => r.lang)).size !== 2 ||
            new Set(bands.map(r => range(stored(r)))).size < 2) return [];
        const types = new Map();
        for (const s of labels) {
            let m = /^(.+?)\s*[(（]35:1[)）]/.exec(s);
            if (m) types.set(m[1],'straight');
            m = /^(.+?)\s*\/\s*(.+?)\s*[(（]1:1[)）]$/.exec(s);
            if (m && !s.includes('§')) { types.set(m[1],'even'); types.set(m[2],'odd'); }
        }
        const misplaced = (id,v) => {
            if (!v) return false;
            const n = range(v);
            if (n >= 0) return id !== 'dozen'+(n+1);
            return types.has(v) && types.get(v) !== id;
        };
        // When the old bilingual file puts all three dozens under
        // dozen3, col1 and col2, the adjacent hands can appear as
        // number and red. A single edited member must not hide its peer.
        const evidence = rows.flatMap(({id,both}) => both.filter(r => misplaced(id,visible(stored(r)))));
        const [straight,flush,house,four] = hands.map(stored).map(visible);
        const joined = (word,a,b) => a?.length >= 2 && b?.length >= 2 && word.length > a.length &&
            word.startsWith(a) && b.startsWith(word.slice(a.length));
        const moved = evidence.length >= 2 || evidence.length === 1 && rows.some(({id,both}) =>
            id === 'straight' && both.some(r => joined(visible(stored(r)) || '',four,house)));
        const conflicts = (id,v) => {
            if (id === 'straight' && joined(v,flush,straight)) return true;
            if (!moved) return false;
            if (misplaced(id,v)) return true;
            if (id === 'black') return /[.。!?！？]$/.test(v) && labels.some(s => s !== v &&
                s.endsWith(v) && labels.some(t => t.includes('\\n') && t.includes(s)));
            if (id === 'red' || id === 'straight') {
                if (joined(v,four,house)) return true;
                return id === 'straight' && flush?.length === 2 && v.length === 2 &&
                    !types.has(v) && v !== flush && v[1] === flush[1];
            }
            if (id === 'even' || id === 'odd') return labels.some(s => {
                const m = /^§c([^§]+)§r \/ §f[^§]+§r\s*[(（]1:1[)）]$/.exec(s);
                return m && v.startsWith(m[1]) && v.length <= m[1].length+1;
            });
            // Only the ordinal identifies a misplaced first column.
            // The trailing 1 in the displayed (2:1) odds is not an ordinal.
            return id === 'col3' && /^\D*1\D*$/.test(v.replace(/[(（]2[:：]1[)）]\s*$/,''));
        };
        const routes = [];
        for (const {id,both} of rows) {
            for (const row of both) {
                const {lang,source,literal,key,alias} = row, value = stored(row);
                const baked = source !== literal;
                if (!alias && (value == null || value === source)) continue;
                const word = visible(value);
                const wrong = !word?.trim() || conflicts(id,word);
                if (baked && !wrong) continue;
                routes.push([literal,baked ? lang : '',source,wrong ? null : row.saved || key,id === 'straight',!!row.saved]);
            }
        }
        return routes;
    };
    NS.patchBtaRouletteTickets = (script, anchor, routes, rows = []) => {
        if (!script || !routes.length || script.includes('__lfmcRoulette') ||
            script.split(btaSharedCall).length !== 2 || script.split(anchor).length !== 2) return script;
        const body = '__lfmcRoundBody(p, game, body, last, value)';
        const prior = ['value',body,'__lfmcMapBalance(value)','__lfmcMapBalance('+body+')']
            .find(v => script.includes(btaSharedCall+(v === 'value' ? '' : ', value => '+v)+')'));
        if (!prior) return script;
        const original = btaSharedCall+(prior === 'value' ? '' : ', value => '+prior)+')';
        const out = btaSharedCall+', value => __lfmcRouletteLines(p, game, last, '+prior+'))';
        const plain = script.includes('...'+anchor);
        const mapped = /\.\.\.(\w+)\.MA\(types\.map\(k => t\(pp, 'rl\.t\.' \+ k\)\)\)/.exec(script);
        if (!plain && !mapped) return script;
        script = script.replace(original,() => out);
        if (plain) script = script.replace(anchor,() => anchor+'.map(s => __lfmcRouletteWord(pp,s) || s)');
        const restored = rows.some(({both}) => both.some(row => row.saved && !row.alias));
        if (mapped && (restored || routes.some(r => !r[4] && !r[3]))) {
            script = script.replace(mapped[0],() => '...'+anchor+'.map(s => __lfmcRouletteWord(pp,s) || '+mapped[1]+'.M(s))');
        }
        // The result heading can also use a displaced colour. Reuse
        // the verified label or keep the author's colour when unclear.
        const header = "if (field === 'rl.result') args[1] = labelFor(args[1].text);";
        const blocked = routes.filter(r => !r[1] && !r[3] && ['Red','Rojo','Black','Negro'].includes(r[0])).map(r => r[0]);
        if (restored && script.includes('function __lfmcRoundBody(p, game, body, last, mapped) {') && script.split(header).length === 2)
            script = script.replace(header,() => "if (field === 'rl.result') args[1] = __lfmcRouletteWord(p,args[1].text) || labelFor(args[1].text);");
        else if (blocked.length && script.includes('function __lfmcRoundBody(') && script.split(header).length === 2)
            script = script.replace(header,() => "if (field === 'rl.result' && !"+JSON.stringify(blocked)+
                ".includes(args[1].text)) args[1] = labelFor(args[1].text);");
        const color = "t(p, 'color.' + numColor(n))";
        if (routes.some(r => r[1]) && script.split(color).length === 2) {
            script = script.replace(color,() => '__lfmcRouletteColor(p, '+color+')') +
                '\nfunction __lfmcRouletteColor(p, s) { return __lfmcRouletteWord(p,s)?.text || s; }\n';
        }
        return script + `
import { getLang as __lfmcRouletteLang } from "../core.js";
const __lfmcRouletteLabels = ${JSON.stringify(routes)};

// Resolve only the label inside a verified wager. Keep the author's
// win/loss marker, bet amount and surrounding menu payload unchanged.
function __lfmcRouletteWord(p, word, straight = false) {
    const row = __lfmcRouletteLabels.find(r => r[0] === word && r[4] === straight && (!r[1] || r[1] === __lfmcRouletteLang(p)));
    if (!row) return;
    if (row[3] === null) return {text:row[2]};
${btaReadLocale}
    if (locale && locale !== 'zh_cn') return row[5] ? {text:row[2]} : undefined;
    return {translate:row[3]};
}
function __lfmcRouletteLines(p, game, last, mapped) {
    if (game !== 'roulette' || typeof last !== 'string') return mapped;
    const lines = last.split('\\n');
    if (lines.length < 4 || lines[lines.length-2] !== '') return mapped;
    const rows = lines.slice(1,-2);
    const parts = typeof mapped === 'string' ? [{text:mapped}] : mapped?.rawtext;
    if (!Array.isArray(parts) || parts.some(x => !x || typeof x !== 'object' ||
        (x.text != null && typeof x.text !== 'string'))) return mapped;
    const plain = parts.map(x => x.text ?? '\\0').join('');
    const hits = [...plain.matchAll(/(§[ac][»×] §r)[^§\\n]+( §e\\$[\\d,]+)/g)];
    if (!hits.length || hits.length !== rows.length) return mapped;
    const tail = hits[hits.length-1];
    if (tail.index + tail[0].length === plain.length) return mapped;
    const edits = [];
    for (let i=0; i<hits.length; i++) {
        const hit = hits[i], row = rows[i];
        if (!row.startsWith(hit[1]) || !row.endsWith(hit[2])) return mapped;
        const word = row.slice(hit[1].length,-hit[2].length);
        const number = / (00|[0-9]|[12][0-9]|3[0-6])$/.exec(word);
        let value = __lfmcRouletteWord(p,word), suffix = '';
        if (!value && number) {
            suffix = number[0];
            value = __lfmcRouletteWord(p,word.slice(0,-suffix.length),true);
        }
        if (!value) continue;
        const lo = hit.index + hit[1].length, hi = hit.index + hit[0].length - hit[2].length;
        edits.push([lo,hi,value,suffix]);
    }
    if (!edits.length) return mapped;
    const rawtext = [];
    let pos = 0, index = 0, cursor = 0;
    function keep(until) {
        while (index < parts.length && pos < until) {
            const part = parts[index], end = pos + (part.text?.length ?? 1);
            if (pos < until && end > cursor) rawtext.push(part.text == null ? part :
                {text:part.text.slice(Math.max(0,cursor-pos),until-pos)});
            if (end > until) break;
            index++;
            pos = end;
        }
    }
    for (const [start,end,value,number] of edits) {
        keep(start);
        rawtext.push(value);
        if (number) rawtext.push({text:number});
        cursor = end;
    }
    keep(plain.length);
    return {rawtext};
}
`;
    };

    // Colours can also be item or entity names. Require the actual two
    // dictionary fields. Horse labels come from the game's own list.
    NS.btaRoundLabels = (dict, game) => {
        const pairs = [];
        for (const [id,en,es] of [
            ['blue','Blue','Azul'], ['green','Green','Verde'], ['purple','Purple','Morado'],
            ['orange','Orange','Naranja'], ['gold','Gold','Dorado'], ['black','Black','Negro'], ['red','Red','Rojo']
        ]) {
            const field = (id === 'red' ? 'color.' : 'col.')+id;
            const pairedField = id === 'green' || id === 'black' ? 'color.'+id : null;
            const keys = [['en',null,en],['es',null,es]];
            if (btaSingleSlotNodes(dict,{dictionary:'lang.js',keys,field,pairedField}).length === (pairedField ? 4 : 2))
                pairs.push([en,es]);
        }
        const names = game.body.flatMap(n => n.declaration?.declarations || [])
            .find(d => d.id.name === 'HORSE_NAMES')?.init;
        if (names?.type === 'ArrayExpression' && names.elements.every(isStr)) {
            for (const n of names.elements) pairs.push([n.value]);
        }
        return pairs;
    };

    NS.patchBtaSharedMenu = (script, sites, labels) => {
        const mapped = btaSharedCall+', __lfmcMapBalance)';
        const hasBalance = script.includes(mapped);
        const original = hasBalance ? mapped : btaSharedCall+')';
        const runtime = /^(\w+)\.reg\(/m.exec(script)?.[1];
        if (!runtime || script.split(original).length !== 2) return script;
        const rules = {};
        for (const [site,routes] of sites) {
            rules[site.field] = site.keys.filter(([lang]) => routes[lang]).map(([lang,,source]) => {
                const parts = source.split(/\{\d\}/).map(v => v.replace(/[.*+?^${()|[\]\\]/g,'\\$&'));
                return ['^'+parts.join('(.+)')+'$',routes[lang]];
            });
        }
        const render = '__lfmcRoundBody(p, game, body, last, value)';
        const call = btaSharedCall+', value => '+(hasBalance ? '__lfmcMapBalance('+render+')' : render)+')';
        // The displayed rows, including a winner's name, are already
        // formatted by the author. Never rematch a player or a payout as
        // dictionary text. A previous mapper may have split a single row.
        return script.replace(original,() => call) + `
function __lfmcRoundBody(p, game, body, last, mapped) {
    const layout = ${JSON.stringify(Object.fromEntries(btaSharedGames.map(([id,,,history,head]) => [id,[history,head]])))}[game];
    const parts = typeof mapped === 'string' ? [{text:mapped}] : mapped?.rawtext;
    if (!layout || !Array.isArray(parts) || typeof last !== 'string') return mapped;
    const lines = body.split('\\n'), start = lines.length - last.split('\\n').length;
    if (start < 4 || lines[start-1] !== '') return mapped;
    const rules = ${JSON.stringify(rules)}, labels = ${JSON.stringify(labels)};
${btaReadLocale}
    const use = r => r && (locale ? r.locales.includes(locale) : r.legacy);
    const labelFor = s => use(labels[s]) ? {translate:labels[s].key} : {text:s};
    const edits = new Map();
    const row = (i,field) => {
        for (const [pattern,route] of rules[field] || []) {
            if (!use(route)) continue;
            const match = new RegExp(pattern).exec(lines[i]);
            if (!match) continue;
            const args = match.slice(1).map(text => ({text}));
            if (field === 'bg.end_none') args.unshift({text:''});
            if (field === 'fw.result') {
                const label = /^(x\\d+|★) \\(([^()]+)\\)$/.exec(args[0].text);
                if (label && use(labels[label[2]])) args[0] = {rawtext:[
                    {text:label[1]+' ('},labelFor(label[2]),{text:')'}
                ]};
            }
            if (field === 'rl.result') args[1] = labelFor(args[1].text);
            if (field === 'hr.result' && typeof HORSE_NAMES !== 'undefined' &&
                HORSE_NAMES[+args[0].text-1] === args[1].text) args[1] = labelFor(args[1].text);
            if (field === 'hr.history' && typeof HORSE_NAMES !== 'undefined') {
                const names = args[0].text.split(', ');
                if (names.every(n => HORSE_NAMES.includes(n))) args[0] = {
                    rawtext:names.flatMap((n,i) => i ? [{text:', '},labelFor(n)] : [labelFor(n)])
                };
            }
            edits.set(i,{translate:route.key,with:{rawtext:args}});
            return;
        }
    };
    row(start-2,layout[0]);
    row(start,layout[1]);
    if (game === 'bingo') {
        row(start,'bg.end_none');
        for (let i=start+2; i<lines.length; i++) if (lines[i-1] === '') row(i,'bg.card_n');
    } else if (lines.length > start+1) {
        row(lines.length-1,'you_win');
        row(lines.length-1,'you_lose');
    }
    if (!edits.size) return mapped;
    // Keep author line boundaries. Whole-body matching can collapse
    // newlines into spaces. Preserve literal details from that pass;
    // other static rows use the same runtime as the menu.
    const plain = parts.map(part => part.text ?? '\\0').join('');
    // Several roulette bets can share one mapped text segment. Preserve
    // the previous translator nodes between each marker and its amount.
    const bets = [];
    if (game === 'roulette' && /^§[ac][»×] §r/.test(lines[start+1])) {
        for (const hit of plain.matchAll(/(§[ac][»×] §r)[^§\\n]+( §e\\$[\\d,]+)/g)) {
            const line = lines[start+1+bets.length];
            if (!line?.startsWith(hit[1]) || !line.endsWith(hit[2])) return mapped;
            const lo = hit.index, hi = lo + hit[0].length, bet = [];
            let pos = 0;
            for (const part of parts) {
                const end = pos + (part.text?.length ?? 1);
                if (end > lo) bet.push(part.text == null ? part :
                    {text:part.text.slice(Math.max(0,lo-pos),hi-pos)});
                if (end >= hi) break;
                pos = end;
            }
            bets.push(bet);
        }
        if (bets.length !== lines.length-start-3) return mapped;
    }
    const rawtext = [];
    for (const [i,line] of lines.entries()) {
        if (i) rawtext.push({text:'\\n'});
        if (!line) continue;
        if (edits.has(i)) rawtext.push(edits.get(i));
        else if (bets[i-start-1]) rawtext.push(...bets[i-start-1]);
        else if (plain.includes(line)) rawtext.push({text:line});
        else {
            const value = ${runtime}.M(line);
            if (typeof value === 'string') rawtext.push({text:value});
            else if (Array.isArray(value?.rawtext)) rawtext.push(...value.rawtext);
            else return mapped;
        }
    }
    return {rawtext};
}
`;
    };

    NS.btaMenuBalanceCalls = (script, path) => {
        const names = btaBalanceConsumers[path];
        const capture = '__lfmcMapBalance';
        if (!script?.includes('balanceLine(p)') || script.includes(capture)) return;
        let ast;
        try { ast = parse(script); } catch { return; }
        const ui = path.includes('/') ? '../ui.js' : './ui.js';
        const imports = ast.body.filter(n => n.type === 'ImportDeclaration' && n.source.value === ui)
            .flatMap(n => n.specifiers.filter(s => s.imported?.name === s.local.name).map(s => s.local.name));
        if (!imports.includes('balanceLine') || !imports.includes('menu')) return;
        const edits = [], blocks = new Set();
        const text = n => script.slice(n.start,n.end);
        walk(ast, n => {
            if (n.type !== 'CallExpression' || n.callee.name !== 'menu' || n.arguments.length !== 4 ||
                n.arguments[0].name !== 'p' || n.parent.type !== 'AwaitExpression') return;
            const stmt = n.parent.parent.parent, block = stmt?.parent;
            if (stmt?.type !== 'VariableDeclaration' || stmt.declarations.length !== 1 ||
                block?.type !== 'BlockStatement' || blocks.has(block)) return;
            let fn = block;
            while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
            if (!names.includes(fn?.id?.name)) return;
            let body = n.arguments[2], start = stmt;
            if (body.name === 'body') {
                start = block.body.find(s => s.type === 'VariableDeclaration' && s.kind === 'const' &&
                    s.declarations.length === 1 && s.declarations[0].id.name === 'body');
                if (!start || start.start >= stmt.start) return;
                body = start.declarations[0].init;
                if (body?.type !== 'CallExpression' || propName(body.callee) !== 'join' || body.arguments[0]?.value !== '\n' ||
                    body.callee.object.type !== 'ArrayExpression') return;
                body = body.callee.object.elements[fn.id.name === 'humanAct' ? 4 : 0];
                if (!body || text(body) !== 'balanceLine(p)') return;
            } else {
                const s = text(body);
                if (path === 'npcs.js' ? !/ \+ '\\n(?:\\n)?' \+ balanceLine\(p\)(?: \+ '\\n' \+ |$)/.test(s)
                    : s !== "balanceLine(p) + '\\n\\n' + last") return;
            }
            const call = 'balanceLine(p)', at = text(body).indexOf(call);
            if (at < 0 || at !== text(body).lastIndexOf(call)) return;
            blocks.add(block);
            edits.push([start.start, `let ${capture}; `], [body.start + at + call.length - 1, `, f => ${capture} = f`],
                [n.arguments[3].end, `, ${capture}`]);
        });
        if (!edits.length) return;
        for (const [at, value] of edits.sort((a,b) => b[0] - a[0])) script = script.slice(0,at) + value + script.slice(at);
        return script;
    };
    NS.patchBtaMenuBalances = (ui, routes) => {
        const pairs = btaCasinoBalanceKeys.filter(([lang]) => routes[lang]).map(([lang,,s]) => [s,routes[lang]]);
        const helper = `export function balanceLine(p, collect = null) {
  const funds = [fmt(chips(p)), fmt(cash(p))];
  const line = t(p, 'balance', ...funds);
  if (typeof collect === 'function') collect(mapped => {
    const match = ${JSON.stringify(pairs)}.find(([s]) => s.replace('{0}',funds[0]).replace('{1}',funds[1]) === line);
    if (!match) return mapped;
    const route = match[1];
${btaReadLocale}
    if (!(locale ? route.locales.includes(locale) : route.legacy)) return mapped;
    const parts = typeof mapped === 'string' ? [{text:mapped}] : mapped?.rawtext;
    if (!Array.isArray(parts)) return mapped;
    const translation = {translate:route.key, with:funds};
    for (let i = 0; i < parts.length; i++) {
      const text = parts[i].text;
      if (typeof text !== 'string') continue;
      const rawtext = parts.slice();
      // M() may move the final formatting reset onto a following newline.
      if (text === line.slice(0,-2) && parts[i+1]?.text?.startsWith('§r\\n')) {
        rawtext.splice(i,2,translation,{text:parts[i+1].text.slice(2)});
        return {rawtext};
      }
      const at = text.indexOf(line), end = at + line.length;
      if (at < 0 || (at && text[at-1] !== '\\n') || (end < text.length && text[end] !== '\\n')) continue;
      rawtext.splice(i,1,...(at ? [{text:text.slice(0,at)}] : []),translation,
        ...(end < text.length ? [{text:text.slice(end)}] : []));
      return {rawtext};
    }
    return mapped;
  });
  return line;
}`;
        return NS.patchBtaCasinoMenuBody(ui).replace(btaBalanceLine, () => helper);
    };

    NS.btaSlotBetFields = (script, ast) => ast && btaSlotBetCall(script) &&
        btaSingleSlotNodes(ast, btaSlotCurrentBet).length === btaSlotCurrentBet.keys.length
        ? btaSlotCurrentBet.keys.map(([, key, source]) => [key, source]) : [];

    NS.btaSlotBetUi = ui => [...(ui || '').matchAll(btaSlotBetBody)].length === 1;
    NS.patchBtaCasinoMenuBody = ui => ui.replace(btaSlotBetBody, (_, head, body, mapped) =>
        `${head}, mapBody) {${body}typeof mapBody === 'function' ? mapBody(${mapped}) : ${mapped}`);
    NS.btaBalanceLine = ui => !!ui?.includes(btaBalanceLine);
    NS.btaSlotBalanceFields = (script, ui, ast) => ast && btaSlotBetCall(script) && NS.btaBalanceLine(ui) &&
        btaSingleSlotNodes(ast, btaSlotBalance).length === btaCasinoBalanceKeys.length
        ? btaCasinoBalanceKeys.map(([, key, source]) => [key, source]) : [];
    NS.btaSlotWinFields = (script, ast) => ast && btaSlotWinCall(script) &&
        btaSingleSlotNodes(ast, btaSlotWin).length === btaSlotWin.keys.length
        ? btaSlotWin.keys.map(([, key, source]) => [key, source]) : [];

    NS.patchBtaSlotMenu = (script, ui, { bet = {}, balance, win }) => {
        if (win) {
            const [initial, attempt, spin, result] = btaSlotWinAnchors;
            script = script.replace(initial, () => `${initial}
    let __lfmcSlotWin;
    const __lfmcCaptureSlotWin = (text, amount) => { __lfmcSlotWin = { text, amount }; };`)
                .replace(attempt, () => `if (c === 0) {
        __lfmcSlotWin = undefined;
        last = await spin(p, ent, kind, cfg, bet, __lfmcCaptureSlotWin);
      }`)
                .replace(spin, () => 'async function spin(p, ent, kind, cfg, bet, captureWin) {')
                .replace(result, () => `const amount = fmt(win);
    const message = t(p, 'you_win', amount);
    captureWin(message, amount);
    return line + '\\n\\n' + message;`);
        }
        return [
        "import { getLang as __lfmcBtaSlotBetLang } from '../core.js';\n" +
        (balance ? "import { chips as __lfmcSlotChips, cash as __lfmcSlotCash } from '../economy.js';\n" : '') +
        script.replace(btaSlotBetLine, () => `${balance ? `const __lfmcBalances = [fmt(__lfmcSlotChips(p)), fmt(__lfmcSlotCash(p))];
      const __lfmcBalance = t(p, 'balance', ...__lfmcBalances);` : 'const __lfmcBalance = balanceLine(p);'}
      const __lfmcBetAmount = fmt(bet);
      const __lfmcBetLine = t(p, 'bet.current', __lfmcBetAmount);
      let body = __lfmcBalance + '\\n' + __lfmcBetLine + '\\n';`)
            .replace(btaSlotBetMenu, original => `${original.slice(0, -2)}, mapped => {
        const lang = __lfmcBtaSlotBetLang(p);
${btaReadLocale}
        const usable = route => route && (locale ? route.locales.includes(locale) : route.legacy);
        const parts = typeof mapped === 'string' ? [{ text: mapped }] : mapped.rawtext;
        if (!Array.isArray(parts)) return mapped;
        const rawtext = parts.slice();
        let changed = false;
        const replaceLine = (position, original, route, values) => {
          if (!usable(route)) return;
          let line = 0;
          for (const [i, part] of rawtext.entries()) {
            if (typeof part.text !== 'string') continue;
            const rows = part.text.split('\\n');
            const index = position - line;
            if (rows[index] === original) {
              const before = rows.slice(0, index).join('\\n') + (index > 0 ? '\\n' : '');
              const after = index < rows.length - 1 ? '\\n' + rows.slice(index + 1).join('\\n') : '';
              rawtext.splice(i, 1, ...before ? [{ text: before }] : [],
                { translate: route.key, with: values }, ...after ? [{ text: after }] : []);
              changed = true;
              return;
            }
            line += rows.length - 1;
            if (line > position) return;
          }
        };
        replaceLine(1, __lfmcBetLine, (${JSON.stringify(bet)})[lang], [__lfmcBetAmount]);${balance ? `
        const balance = (${JSON.stringify(balance)})[lang];
        // The mapper can attach the original balance reset to the following newline.
        if (usable(balance) && rawtext[0]?.text === __lfmcBalance.slice(0, -2) &&
            rawtext[1]?.text === '§r\\n' && __lfmcBalance.endsWith('§r')) {
          rawtext[0] = { translate: balance.key, with: __lfmcBalances };
          rawtext[1] = { text: '\\n' };
          changed = true;
        } else {
          replaceLine(0, __lfmcBalance, balance, __lfmcBalances);
        }` : ''}${win ? `
        const win = (${JSON.stringify(win)})[lang];
        const lastPart = rawtext.at(-1);
        if (__lfmcSlotWin && usable(win) && typeof lastPart?.text === 'string') {
          const { text, amount } = __lfmcSlotWin;
          if (lastPart.text === text || lastPart.text.endsWith('\\n' + text)) {
            const prefix = lastPart.text.slice(0, -text.length);
            rawtext.splice(-1, 1, ...prefix ? [{ text: prefix }] : [],
              { translate: win.key, with: [amount] });
            changed = true;
          }
        }` : ''}
        return changed ? { rawtext } : mapped;
      });`),
        NS.patchBtaCasinoMenuBody(ui),
        ];
    };

    // The amount expressions stay in place. Let t() select its author language
    // once, then check that the result is exactly the expected formatted label.
    NS.patchBtaMenuAmounts = (script, buttons) => {
        const labels = {};
        for (const [site,routes] of buttons) {
            const anchor = site.menuAmount;
            if (!script.includes(anchor) || script.indexOf(anchor) !== script.lastIndexOf(anchor)) continue;
            labels[site.field] = site.keys.filter(([lang]) => routes[lang]).map(([lang,,s]) => [s,routes[lang]]);
            script = script.replace(anchor, () => anchor.replace('[t(', '[__lfmcMenuAmount('));
        }
        if (!Object.keys(labels).length) return script;
        return script + `
function __lfmcMenuAmount(p, field, ...args) {
  const label = t(p, field, ...args);
  const candidates = (${JSON.stringify(labels)})[field];
  const entry = candidates.find(([s]) => s.replace(/\\{([01])\\}/g, (_,i) => args[i]) === label);
  if (!entry) return label;
  const route = entry[1];
${btaReadLocale}
  return (locale ? route.locales.includes(locale) : route.legacy)
    ? {translate:route.key, with:args} : label;
}
`;
    };

    NS.patchBtaCasinoButton = (script, site, routes) => `import { getLang as ${site.langImport} } from '${site.buttonCore ?? '../core.js'}';\n` +
        script.replace(site.casinoButton, () => `(() => {
        const amount = ${site.buttonAmount ?? 'fmt(bet)'};
        const route = (${JSON.stringify(routes)})[${site.langImport}(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy))
          return { translate: route.key, with: [amount] };
        return t(p, '${site.field}', amount);
      })()`);

    NS.patchBtaLuckyBalance = (script, site, routes) =>
        "import { getLang as __lfmcBtaBalanceLang } from '../core.js';\n" +
        "import { chips as __lfmcBtaChips, cash as __lfmcBtaCash } from '../economy.js';\n" +
        script.replace(site.balanceBody, (original, prefix) => `${prefix}(() => {
        const route = (${JSON.stringify(routes)})[__lfmcBtaBalanceLang(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
          return { rawtext: [
            { translate: route.key, with: [fmt(__lfmcBtaChips(p)), fmt(__lfmcBtaCash(p))] },
            { text: '\\n\\n' }, { text: last },
          ] };
        }
        return ${original.slice(prefix.length)};
      })()`);

    NS.btaLuckyPinnedFields = (script, ast) => [btaLuckyMult, btaLuckyDaily].flatMap(site =>
        ast && btaLuckyResultCall(script, site) && btaSingleSlotNodes(ast, site).length === site.keys.length
            ? [site.keys.map(([, key, source]) => [key, source])] : []);

    NS.btaCoinPinnedFields = (script, ast) => btaCoinResultSites.flatMap(site =>
        site.field !== 'you_win' && !site.coinBalance && ast && btaCoinResultCall(script, site) &&
        btaSingleSlotNodes(ast, site).length === site.keys.length
            ? [{ fields: site.keys.map(([, key, source]) => [key, source]), slots: site.coinFace ? 0 : 1 }] : []);

    NS.patchBtaCoinResult = (script, routes) => {
        const settlement = routes.you_win || routes.you_lose;
        const odds = routes.pays_x;
        const balance = routes.balance;
        return "import { getLang as __lfmcBtaCoinLang } from '../core.js';\n" +
        (balance ? "import { chips as __lfmcCoinChips, cash as __lfmcCoinCash } from '../economy.js';\n" : '') +
        script.replace(btaCoinInitial, () => `${btaCoinInitial}
    let __lfmcCoinResult;`)
            .replace(btaCoinResultLine, () => `const field = res === 0 ? 'cf.heads' : 'cf.tails';
        const face = t(p, field);
        const result = t(p, 'cf.result', face);
        const outcomeText = outcome(p, ret, bet);
        __lfmcCoinResult = { field, face, result${settlement ? ', ret, bet, outcomeText' : ''} };
        last = result + '\\n' + outcomeText;`)
            .replace(btaCoinMenu, (_, call) => `${balance ? `const __lfmcCoinFunds = [fmt(__lfmcCoinChips(p)), fmt(__lfmcCoinCash(p))];
      const __lfmcCoinBalance = t(p, 'balance', ...__lfmcCoinFunds);
      ` : ''}${odds ? `const __lfmcCoinRate = CFG.coin.pay;
      const __lfmcCoinOdds = t(p, 'pays_x', __lfmcCoinRate);
      ` : ''}${call.replace(btaCoinOdds, odds ? '__lfmcCoinOdds' : btaCoinOdds)
                .replace('balanceLine(p)', balance ? '__lfmcCoinBalance' : 'balanceLine(p)')}, mapped => {
        ${odds || balance ? '' : 'if (!__lfmcCoinResult) return mapped;'}
        const routes = ${JSON.stringify(routes)};
        const lang = __lfmcBtaCoinLang(p);
${btaReadLocale}
        const usable = route => route && (locale ? route.locales.includes(locale) : route.legacy);
        const parts = typeof mapped === 'string' ? [{ text: mapped }] : mapped.rawtext;
        if (!Array.isArray(parts)) return mapped;
        const rawtext = parts.slice();
        let changed = false;
        const replaceLine = (original, translation, indices) => {
          for (const i of indices) {
            const text = rawtext[i]?.text;
            if (typeof text !== 'string') continue;
            const lines = text.split('\\n');
            const row = lines.lastIndexOf(original);
            if (row < 0) continue;
            const before = row > 0 ? lines.slice(0, row).join('\\n') + '\\n' : '';
            const after = row < lines.length - 1 ? '\\n' + lines.slice(row + 1).join('\\n') : '';
            rawtext.splice(i, 1, ...before ? [{ text: before }] : [], translation, ...after ? [{ text: after }] : []);
            changed = true;
            return;
          }
        };
        if (__lfmcCoinResult) {
          const { field, face, result${settlement ? ', ret, bet, outcomeText' : ''} } = __lfmcCoinResult;${settlement ? `
          if (ret !== bet) {
            const won = ret > bet;
            const route = routes[won ? 'you_win' : 'you_lose']?.[lang];
            if (usable(route)) replaceLine(outcomeText, { translate: route.key, with: [fmt(won ? ret : bet - ret)] }, [rawtext.length - 1]);
          }` : ''}
          const outer = routes['cf.result']?.[lang];
          if (usable(outer)) {
            const inner = routes[field]?.[lang];
            const label = usable(inner) ? { translate: inner.key } : { text: face };
            replaceLine(result, { translate: outer.key, with: { rawtext: [label] } }, [rawtext.length - 1, rawtext.length - 2]);
          }
        }${odds ? `
        const odds = routes.pays_x[lang];
        if (usable(odds)) replaceLine(__lfmcCoinOdds, { translate: odds.key, with: [String(__lfmcCoinRate)] }, rawtext.keys());` : ''}${balance ? `
        const balance = routes.balance[lang];
        if (usable(balance)) {
          const translation = { translate: balance.key, with: __lfmcCoinFunds };
          // The mapper can attach the balance reset to the following newline.
          if (rawtext[0]?.text === __lfmcCoinBalance.slice(0, -2) && __lfmcCoinBalance.endsWith('§r') &&
              rawtext[1]?.text?.startsWith('§r\\n')) {
            rawtext.splice(0, 2, translation, { text: rawtext[1].text.slice(2) });
            changed = true;
          } else {
            replaceLine(__lfmcCoinBalance, translation, [0]);
          }
        }` : ''}
        return changed ? { rawtext } : mapped;
      });`);
    };

    NS.patchBtaLuckyResult = (script, { win, mult, daily }) => {
        const [initial, executed, result] = btaLuckyWinAnchors;
        if (daily) {
            script = script.replace(btaLuckyDailyLine, () => `const amount = fmt(ret);
          last = t(p, 'lw.daily_won', amount);
          __lfmcLuckyDaily = { text: last, amount };`);
        }
        if (mult) {
            script = script.replace(btaLuckyMultLine, () => `${btaLuckyMultLine}
          if (m) __lfmcLuckyMult = { text: last, amount: String(m) };`);
        }
        if (win) {
            script = script.replace(result, () => `last += '\\n';
          if (ret) {
            const amount = fmt(ret);
            const text = t(p, 'you_win', amount);
            __lfmcLuckyWin = { text, amount };
            last += text;
          }`);
        }
        const results = [win && '__lfmcLuckyWin', mult && '__lfmcLuckyMult', daily && '__lfmcLuckyDaily'].filter(Boolean);
        return "import { getLang as __lfmcBtaLuckyWinLang } from '../core.js';\n" +
            script.replace(initial, () => initial + results.map(state => `\n    let ${state};`).join(''))
                .replace(executed, () => executed + results.map(state => `\n        ${state} = undefined;`).join(''))
                .replace(btaLuckyMenu, (_, call) => `${call}, mapped => {
        if (!(${results.join(' || ')})) return mapped;
        const lang = __lfmcBtaLuckyWinLang(p);
${btaReadLocale}
        const parts = typeof mapped === 'string' ? [{ text: mapped }] : mapped.rawtext;
        if (!Array.isArray(parts)) return mapped;
        const rawtext = parts.slice();
        let changed = false;
        const replaceResultLine = (result, route, indices) => {
          if (!result || !route || !(locale ? route.locales.includes(locale) : route.legacy)) return;
          for (const i of indices) {
            const text = rawtext[i]?.text;
            if (typeof text !== 'string') continue;
            const lines = text.split('\\n');
            const row = lines.lastIndexOf(result.text);
            if (row < 0) continue;
            const before = row > 0 ? lines.slice(0, row).join('\\n') + '\\n' : '';
            const after = row < lines.length - 1 ? '\\n' + lines.slice(row + 1).join('\\n') : '';
            rawtext.splice(i, 1, ...before ? [{ text: before }] : [],
              { translate: route.key, with: [result.amount] }, ...after ? [{ text: after }] : []);
            changed = true;
            return;
          }
        };${win ? `
        replaceResultLine(__lfmcLuckyWin, (${JSON.stringify(win)})[lang], [rawtext.length - 1]);` : ''}${mult ? `
        replaceResultLine(__lfmcLuckyMult, (${JSON.stringify(mult)})[lang], [rawtext.length - 1, rawtext.length - 2]);` : ''}${daily ? `
        replaceResultLine(__lfmcLuckyDaily, (${JSON.stringify(daily)})[lang], [rawtext.length - 1]);` : ''}
        return changed ? { rawtext } : mapped;
      });`);
    };

    // #493. The BTA6 leaderboard passes a whole multiline string
    // through the lookup table. Keep translated game names and the
    // heading, but restore the literal rank and player before the amount.
    NS.patchBtaLeaderNames = script => {
        if (!script || script.includes('__lfmcRankNames')) return script;
        const rt = /^\/\/ ---- i18n runtime \(auto-generated\) ----\r?\nconst (\w+) = /m.exec(script)?.[1];
        if (!rt) return script;
        let ast;
        try { ast = parse(script); } catch { return script; }
        const fn = name => ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id?.name === name)?.declaration;
        const stats = fn('record'), board = fn('showTop');
        if (!stats || !board || !['t','fmt','show'].every(k => btaBetImport(ast,k,'./core.js')) ||
            !btaBetImport(ast,'ActionFormData','@minecraft/server-ui')) return script;
        const raw = n => n && script.slice(n.start,n.end);
        if (!raw(stats).includes('g.top.push({ n: p.name, v: ret - bet, g: game });')) return script;
        const [load,lines,players,empty,render] = board.body.body;
        if (!board.async || board.body.body.length !== 5 || board.params.length !== 1 || board.params[0].name !== 'p' ||
            raw(load) !== 'const g = gload();' || raw(lines) !== "const lines = [t(p, 'top.body')];" ||
            raw(players) !== "(g.top ?? []).forEach((e, i) => lines.push(`§e${i + 1}. §f${e.n} §a+${fmt(e.v)} §7(${t(p, 'game.' + e.g)})`));" ||
            raw(empty) !== "if (!(g.top ?? []).length) lines.push(t(p, 'top.empty'));") return script;
        const show = render?.expression?.argument;
        if (show?.callee?.name !== 'show' || show.arguments[0]?.name !== 'p' || show.arguments.length !== 2) return script;
        const result = show.arguments[1];
        const body = result?.callee?.object;
        const mapped = body?.arguments?.[0];
        if (propName(result?.callee) !== 'button' || propName(body?.callee) !== 'body' || body.arguments.length !== 1 ||
            raw(mapped) !== rt+".M(lines.join('\\n'))" ||
            raw(body.callee.object) !== "new ActionFormData().title("+rt+".M(t(p, 'top.title')))") return script;
        return script.slice(0,mapped.start)+'__lfmcRankNames('+raw(mapped)+', g.top)'+script.slice(mapped.end)+`
function __lfmcRankNames(value, top) {
    if (!Array.isArray(value?.rawtext) || !Array.isArray(top) || !top.length) return value;
    const out = [], parts = value.rawtext;
    let start = 0, rank = 0;
    for (let i = 0; i <= parts.length; i++) {
        if (i < parts.length && parts[i].text !== '\\n') continue;
        const row = parts.slice(start,i);
        const entry = top[rank-1];
        if (entry && typeof entry.n === 'string') {
            const prefix = '§e'+rank+'. §f';
            const view = row.map(o => o.text ?? '\\u0000').join('');
            const end = view.indexOf(' §a+',prefix.length);
            if (view.startsWith(prefix) && end >= prefix.length && view.slice(prefix.length,end).includes('\\u0000')) {
                let j = 0, offset = end;
                while (j < row.length && offset >= (row[j].text?.length ?? 1)) {
                    offset -= row[j++].text?.length ?? 1;
                }
                if (row[j]?.text) row.splice(0,j+1,{text:prefix+entry.n+row[j].text.slice(offset)});
            }
        }
        out.push(...row);
        if (i < parts.length) out.push(parts[i]);
        start = i+1;
        rank++;
    }
    return {...value, rawtext:out};
}
`;
    };

    NS.patchBtaCasinoStats = (script, fields) => {
        const routes = {};
        for (const [site, entries] of fields) {
            routes[site.field] = entries;
            script = script.replace(site.statsRow, () => `__lfmcBtaStatsLine('${site.field}', ${site.statsValue})`);
        }
        return "import { getLang as __lfmcBtaStatsLang } from './core.js';\n" +
            script.replace(btaCasinoStatsSetup, () => `${btaCasinoStatsSetup}
  const __lfmcBtaStatsLines = [];
  const __lfmcBtaStatsLine = (field, value) => {
    const line = t(p, field, value);
    __lfmcBtaStatsLines.push([field, line, String(value)]);
    return line;
  };`)
            .replace(btaCasinoStatsBody, (_, prefix, mapped) => `${prefix}(() => {
        const body = ${mapped};
        if (!Array.isArray(body.rawtext)) return body;
        const routes = ${JSON.stringify(routes)};
        const lang = __lfmcBtaStatsLang(p);
${btaReadLocale}
        const rawtext = body.rawtext.slice();
        for (const [field, line, value] of __lfmcBtaStatsLines) {
          const route = routes[field][lang];
          if (!route || !(locale ? route.locales.includes(locale) : route.legacy)) continue;
          // The line mapper can move the row's final reset code onto its following newline.
          const index = rawtext.findIndex((part, i) => part.text === line ||
            (line.endsWith('§r') && part.text === line.slice(0, -2) && rawtext[i + 1]?.text === '§r\\n'));
          if (index < 0) continue;
          if (rawtext[index].text !== line) rawtext[index + 1] = { text: '\\n' };
          rawtext[index] = { translate: route.key, with: [value] };
        }
        return { ...body, rawtext };
      })()`);
    };

    // #422: the bag resolves {b} before the HUD sees it. Keep the original
    // string for game state and only pass its identity to the display adapter.
    const ballFlash = 'export function flashT(player, key, params, ticks = 30) { flash(player, t(player, key, params), ticks); }';
    const ballBar = 'export function actionbar(p, t) { try { (globalThis.__btaBar ?? ((q, s) => q.onScreenDisplay.setActionBar(__i18n.M(s))))(p, t); } catch {} }';
    const ballExternal = 'globalThis.__btaBar = (p, text) => {';
    const ballStore = 'external.set(p.id, { text, until: now() + 40 });';
    const ballLine = 'if (ex && ex.until > now() && ex.text.trim())';
    const ballSymbol = 'Symbol.for("lfmc.bta.f_ball_sel")';

    NS.btaBallSelectionSource = (core, items, player, dictionary, site) => {
        if (!dictionary || btaSingleSlotNodes(dictionary, site).length !== 2) return false;
        let game, bag, view;
        try { game = parse(core); bag = parse(items); view = parse(player); } catch { return false; }
        const imports = (ast, name) => ast.body.some(n => n.type === 'ImportDeclaration' && n.source.value === './core.js' &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        if (!['flashT', 'BALL_TYPES', 'BALL_TRAITS', 'IDS'].every(name => imports(bag, name)) || !imports(view, 'actionbar')) return false;
        const exported = (ast, name) => ast.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.type === 'FunctionDeclaration' && n.declaration.id?.name === name);
        const state = exported(game, 'PS'), flash = exported(game, 'flash');
        const use = exported(bag, 'onItemUse')?.declaration;
        const update = view.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'updateHud');
        const caller = 'flashT(player, "f_ball_sel", { b: ballName(BALL_TYPES[ps.bagIdx], lang) }, 40)';
        const branch = n => n.type === 'SwitchCase' && n.test?.object?.name === 'IDS' && propName(n.test) === 'BAG';
        const cases = use?.body?.body?.filter(n => n.type === 'SwitchStatement').flatMap(n => n.cases.filter(branch));
        const contains = (node, source, type, expected) => {
            let count = 0;
            if (node) walk(node, n => { if (n.type === type && source.slice(n.start, n.end) === expected) count++; });
            return count === 1;
        };
        if (!contains(state, core, 'CallExpression', 'S.players.get(player.id)') ||
            !contains(flash, core, 'AssignmentExpression', 's.msg = text') ||
            !contains(flash, core, 'AssignmentExpression', 's.msgUntil = S.tick + ticks') ||
            !contains(exported(game, 'flashT'), core, 'ExportNamedDeclaration', ballFlash) ||
            !contains(exported(game, 'actionbar'), core, 'ExportNamedDeclaration', ballBar.replace('__i18n.M(s)', 's')) ||
            cases?.length !== 1 || !contains(cases[0], items, 'CallExpression', caller) ||
            !contains(update, player, 'CallExpression', 'actionbar(player, text)') ||
            !contains(update, player, 'BinaryExpression', 'ps.msgUntil > S.tick') ||
            !contains(update, player, 'AssignmentExpression', 'l2 = ps.msg') ||
            !contains(bag, items, 'VariableDeclarator',
                'ballName = (type, lang) => (lang === "en" ? BALL_TRAITS[type].nameEn : BALL_TRAITS[type].name)')) return false;
        return true;
    };

    NS.btaBallSelection = (core, hud) => {
        if (!core || !hud || core.includes('__lfmcBall') || hud.includes('__lfmcBall')) return;
        const single = (s, part) => s.indexOf(part) >= 0 && s.indexOf(part) === s.lastIndexOf(part);
        const capture = /function barText\(p, (\w+_barCapture)\) \{/.exec(hud)?.[1];
        const direct = 'p.onScreenDisplay.setActionBar(' + capture?.slice(0, -'_barCapture'.length) + '.M(text));';
        if (!capture || ![ballFlash, ballBar, 's.msg = text;', 's.msgUntil = S.tick + ticks;'].every(s => single(core, s)) ||
            ![ballExternal, ballStore, ballLine, direct].every(s => single(hud, s)) ||
            (!hud.includes(ballLine + ' lines.push(ex.text);') && !hud.includes(ballLine + ' {\n    if (' + capture + ') {'))) return;
        let game;
        try { game = parse(core); } catch { return; }
        const traits = game.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'BALL_TRAITS')?.init;
        if (traits?.type !== 'ObjectExpression') return;
        const regs = game.body.map(n => n.expression).filter(n => n?.type === 'CallExpression' &&
            n.callee.object?.name === '__i18n' && propName(n.callee) === 'reg');
        if (regs.length !== 1 || regs[0].arguments[0]?.type !== 'ArrayExpression') return;
        const labels = [], ids = new Set();
        for (const entry of traits.properties) {
            const id = propKey(entry);
            if (!id || ids.has(id) || entry.value.type !== 'ObjectExpression') return;
            ids.add(id);
            for (const field of ['nameEn', 'name']) {
                const values = entry.value.properties.filter(p => propKey(p) === field);
                const name = values.length === 1 && values[0].value.value;
                if (typeof name !== 'string' || !name) return;
                const rows = regs[0].arguments[0].elements.filter(r => r?.elements?.[0]?.value === name);
                const key = rows.length === 1 && rows[0].elements[1]?.value;
                if (!labels.some(r => r[0] === id && r[1] === name)) labels.push([id, name, key]);
            }
        }
        if (labels.length) return { labels, capture, direct };
    };

    NS.patchBtaBallSelection = (core, hud, site, route, { labels, capture, direct }) => {
        const prefixes = site.keys[0].slice(2).map(s => s.slice(0, -3));
        const flash = `export function flashT(player, key, params, ticks = 30) {
  flash(player, t(player, key, params), ticks);
  if (key === "f_ball_sel") {
    const state = S.players.get(player.id);
    const row = __lfmcBallRows.find(([id, name]) => id === BALL_TYPES[state?.bagIdx] && name === params?.b);
    if (state && row) __lfmcBallSelection.set(state, row);
  }
}`;
        const bar = `const __lfmcBallRows = ${JSON.stringify(labels)};
const __lfmcBallSelection = new WeakMap();
function __lfmcBallDisplay(p, text) {
  const state = S.players.get(p.id);
  const row = __lfmcBallSelection.get(state);
  if (!row || state.msgUntil <= S.tick || state.msg !== text) return;
  const [, name, nameKey] = row;
  const i = ${JSON.stringify(prefixes)}.findIndex(prefix => text === prefix + name);
  if (i < 0) return;
  const route = ${JSON.stringify(route)};
${btaReadLocale}
  const key = locale ? (route.locales.includes(locale) ? route.key : null) : route.fallbackKeys[i === 0 ? "en" : "es"];
  if (key) return { rawtext: [{ translate: key, with: { rawtext: [nameKey ? { translate: nameKey } : { text: name }] } }] };
}
export function actionbar(p, t) {
  try {
    const display = __lfmcBallDisplay(p, t);
    const bar = globalThis.__btaBar;
    if (display && bar == null) { p.onScreenDisplay.setActionBar(display); return; }
    const show = display && bar[${ballSymbol}];
    if (show) { show(p, t, display); return; }
    (bar ?? ((q, s) => q.onScreenDisplay.setActionBar(__i18n.M(s))))(p, t);
  } catch {}
}`;
        const patched = core.replace(ballFlash, () => flash).replace(ballBar, () => bar)
            .replace('s.msg = text;', 's.msg = text;\n  __lfmcBallSelection.delete(s);');
        const start = `globalThis.__btaBar = (p, text) => __lfmcBallBar(p, text);
globalThis.__btaBar[${ballSymbol}] = __lfmcBallBar;
function __lfmcBallBar(p, text, selection) {`;
        const add = `if (${capture} && ex.selection) ${capture}.push([lines.length, ex.selection.rawtext]);`;
        const display = hud.replace(ballExternal, () => start)
            .replace(direct, () => direct.replace('setActionBar(', 'setActionBar(selection ?? '))
            .replace(ballStore, 'external.set(p.id, { text, until: now() + 40, ...(selection && { selection }) });')
            .replace(ballLine + ' lines.push(ex.text);', () => ballLine + ' {\n    ' + add + '\n    lines.push(ex.text);\n  }')
            .replace(ballLine + ' {\n    if (' + capture + ') {', () => ballLine + ' {\n    ' + add + '\n    else if (' + capture + ') {');
        return [patched, display];
    };

    // t() resolves the argument before the exact-message lookup. Read the
    // rendered team once, including the author's colour, only for c_joined.
    NS.patchBtaJoined = (script, site, route) => {
        const prefixes = site.keys[0].slice(2).map(source => source.slice(0, -3));
        return script.replace(btaJoinedCall, () => `export function msgT(p, key, params) {
  try {
    const message = t(p, key, params);
    if (key === "c_joined" && p instanceof __i18n_ChatPlayer && typeof message === "string") {
      const prefixes = ${JSON.stringify(prefixes)};
      const i = prefixes.findIndex(prefix => message.startsWith(prefix));
      if (i >= 0) {
        const team = message.slice(prefixes[i].length);
        const route = ${JSON.stringify(route)};
${btaReadLocale}
        const translated = locale ? (route.locales.includes(locale) ? route.key : null)
          : route.fallbackKeys[i === 0 ? "en" : "es"];
        if (translated && /^§[bc]/.test(team)) {
          p.sendMessage({ rawtext: [{ translate: translated, with: { rawtext: [{ text: team }] } }] });
          return;
        }
      }
    }
    p.sendMessage(__i18n_playerChat(p, message));
  } catch {}
}`);
    };
    NS.patchBtaNarrator = (script, routes) => script.replace(btaNarratorLine, (fallback) => `    const route = (${JSON.stringify(routes)})[type + ":" + (idx % arr.length)];
${btaReadLocale}
    const translated = route && (locale ? (route.locales.includes(locale) ? route.key : null)
      : route.fallbackKeys[n === NARR.en ? "en" : "es"]);
    if (translated) {
      try { p.sendMessage({ rawtext: [
        { text: n.prefix },
        { translate: translated, with: { rawtext: [{ text: String(name ?? "?") }] } },
      ] }); } catch {}
    } else {
${fallback}
    }`);

    function patchBtaEscort(script, hud, site, routes, places = false) {
        if (routes && script.includes(btaEscortRouteMarker)) {
            return [script.replace(btaEscortRouteMarker, () => JSON.stringify(routes)), hud];
        }
        const destinationLabel = places ? '__lfmcPlaceLabel(p, m.data.dest)' : '{ text: m.data.dest.name }';
        const placeFallback = places ? `
        if (__lfmcPlaceSource in m.data.dest) {
          const template = "§6► §f" + t(p, "mis.escort") + s.slice(objectiveEnd);
          return __lfmcPlaceRow(p, s, 3, m.data.dest, template);
        }` : '';
        const placeCapture = places ? ' ?? r[__lfmcPlaceLine]' : '';
        const lines = btaEscortProvider.split('\n');
        const provider = `${lines[0]}
  const objectiveEnd = s.length;
${lines.slice(1, -1).join('\n')}
  const row = { text: s, prio: 3 };
  if (m.def === MISSIONS.escort && typeof m.data.dest?.name === "string") {
        const route = (${routes ? JSON.stringify(routes) : btaEscortRouteMarker})[${site.langImport}(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
          row[${btaEscortTag}] = [
            { text: "§6► §f" },
            { translate: route.key, with: { rawtext: [${destinationLabel}] } },
            { text: s.slice(objectiveEnd) },
          ];
          return row;
        }${placeFallback}
  }
  return row;`;
        const patchedHud = hud.replace(btaEscortCapture, (_, capture, duty) => `if (${capture}) {
      const display = r[${duty}] ?? r[${btaEscortTag}]${placeCapture};
      if (display) ${capture}.push([lines.length, display]);
    }`);
        return [`import { getLang as ${site.langImport} } from "./i18n.js";\n` +
            script.replace(btaEscortProvider, () => provider), patchedHud];
    }

    function patchBtaCountdownObjective(script, site) {
        const objective = `obj: (p, m, capture) => {
      const seconds = ${site.seconds};
      capture?.(seconds);
      return t(p, ${JSON.stringify(site.field)}, seconds);
    }`;
        return script.replace(site.entry, () => objective);
    }

    function patchBtaCountdowns(script, hud, countdowns) {
        if (script.includes(btaEscortProvider)) {
            const escort = btaSingleSlotSites.find(item => item.escort);
            [script, hud] = patchBtaEscort(script, hud, escort, {});
        }
        const routes = countdowns.map(([site, route]) =>
            `m.def === MISSIONS.${site.countdown} ? ${JSON.stringify(route)}`).join(' : ');
        const collect = `  const countdown = ${routes} : null;
  let seconds;
  let s = "§6► §f" + (countdown
    ? m.def.obj(p, m, value => { seconds = value; }) : m.def.obj(p, m));`;
        // The existing mission display slot is shared by mutually exclusive objectives.
        const display = `${btaMissionRow}
  if (seconds !== undefined) {
        const route = countdown[${btaCountdownLang}(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
          row[${btaEscortTag}] = [
            { text: "§6► §f" },
            { translate: route.key, with: [String(seconds)] },
            { text: s.slice(objectiveEnd) },
          ];
        }
        return row;
  }`;
        return [
            `import { getLang as ${btaCountdownLang} } from "./i18n.js";\n` +
                script.replace(btaMissionObjective, () => collect)
                    .replace(btaMissionRow, () => display),
            hud,
        ];
    }

    function patchBtaAmountSubtitle(script, site, routes) {
        const field = JSON.stringify(site.field);
        const getLang = site.langImport || 'getLang';
        const subtitle = `(() => {
        const amount = ${site.amount};
        const route = (${JSON.stringify(routes)})[${getLang}(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy))
          return { translate: route.key, with: [amount] };
        return t(p, ${field}, amount);
      })()`;
        const langImport = site.langImport ? `import { getLang as ${getLang} } from "./i18n.js";\n` : '';
        return langImport + script.replace(site.title, () => site.title.replace(`t(p, ${field}, ${site.amount})`, () => subtitle));
    }

    // Reuse the real shop button's per-ID item route. Re-translating the
    // resulting text by itself can select an unrelated shop or entity.
    function patchBtaReceipt(script, site, routes) {
        const runtime = /const (\w+)_shopButton = \(id, name, price\) => \{/.exec(script)?.[1];
        if (!runtime || !script.includes(site.chat)) return script;
        const imports = 'import { getLang as __lfmcReceiptLang } from "./i18n.js";\n' +
            'import { PREFIX as __lfmcReceiptPrefix } from "./core.js";\n';
        const body = `{
        const name = itemName(p, id), amount = ${site.amount};
        const route = typeof p?.sendMessage === "function" && (${JSON.stringify(routes)})[__lfmcReceiptLang(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
          const item = ${runtime}_shopButton(id, name, "").rawtext?.[0] || { text: name };
          try { if (valid(p)) p.sendMessage({ rawtext: [
            { text: __lfmcReceiptPrefix },
            { translate: route.key, with: { rawtext: [{ text: String(${site.count}) }, item, { text: amount }] } },
          ] }); } catch { }
        } else send(p, t(p, ${JSON.stringify(site.field)}, ${site.count}, name, amount));
      }`;
        return (script.startsWith(imports) ? '' : imports) + script.replace(site.chat, () => body);
    }

    function patchBtaChatNotice(script, site, routes) {
        if (site.receipt) return patchBtaReceipt(script, site, routes);
        const field = JSON.stringify(site.field);
        const player = site.chatPlayer || 'p';
        const name = site.chatName ? ', ' + site.chatName : '';
        const sendSite = `send(${player}, t(${player}, ${field}, ${site.chatValue || 'fmt(v)'}${name}));`;
        const value = site.chatValue || 'amount';
        const prefix = site.langImport.replace(/Lang$/, 'Prefix');
        const parameters = site.salaryPaid ? '{ rawtext: [{ text: String(pay) }] }' :
            site.chatValue ? `{ rawtext: [{ text: ${value} }] }` :
            site.chatName ? `{ rawtext: [{ text: amount }, { text: ${site.chatName} }] }` : '[amount]';
        const notice = `${site.chatValue ? '' : 'const amount = fmt(v);'}
        const route = (${JSON.stringify(routes)})[${site.langImport}(${player})];
${btaReadLocale.replace('p.clientSystemInfo', player + '.clientSystemInfo')}
        if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
          try { if (valid(${player})) ${player}.sendMessage({ rawtext: [
            { text: ${prefix} },
            { translate: route.key, with: ${parameters} },
          ] }); } catch { }
        } else send(${player}, t(${player}, ${field}, ${value}${name}));`;
        const imports = `import { getLang as ${site.langImport} } from "./i18n.js";\n` +
            `import { PREFIX as ${prefix} } from "./core.js";\n`;
        return (script.startsWith(imports) ? '' : imports) + script.replace(site.chat, () =>
            site.chat.replace(sendSite, () => site.chatName || site.salaryPaid ? `{ ${notice} }` : notice));
    }

    function patchBtaBankAmount(script, site, routes) {
        return `import { getLang as ${site.langImport} } from "./i18n.js";\n` +
            script.replace(site.dropdown, (original, bracket) => {
                const fallback = original.slice(bracket.length).replace('fmt(max)', 'amount');
                return `${bracket}(() => {
        const amount = fmt(max);
        const route = (${JSON.stringify(routes)})[${site.langImport}(p)];
${btaReadLocale}
        if (route && (locale ? route.locales.includes(locale) : route.legacy))
          return { translate: route.key, with: [amount] };
        return ${fallback};
      })()`;
            });
    }

    const btaPaytableLabels = [
        ['cherry', 232, 684, 'Cherry', 'Cereza'],
        ['lemon', 233, 685, 'Lemon', 'Limón'],
        ['bell', 234, 686, 'Bell', 'Campana'],
        ['diamond', 235, 687, 'Diamond', 'Diamante'],
        ['star', 236, 688, 'Star', 'Estrella'],
        ['crown', 237, 689, 'Crown', 'Corona'],
        ['plum', 238, 690, 'Plum', 'Ciruela'],
        ['grape', 239, 691, 'Grape', 'Uva'],
        ['melon', 240, 692, 'Melon', 'Sandía'],
        ['strawberry', 241, 693, 'Strawberry', 'Fresa'],
        ['zombie', 242, 694, 'Zombie', 'Zombi'],
        ['creeper', 243, 243, 'Creeper', 'Creeper'],
        ['pig', 244, 695, 'Pig', 'Cerdo'],
        ['enderman', 245, 245, 'Enderman', 'Enderman'],
        ['skeleton', 246, 696, 'Skeleton', 'Esqueleto'],
        ['cow', 247, 697, 'Cow', 'Vaca'],
        ['chicken', 248, 698, 'Chicken', 'Gallina'],
        ['villager', 249, 699, 'Villager', 'Aldeano'],
    ];
    const btaPaytableStart = 'async function paytable(p, kind, cfg) {';
    const btaPaytableRows = [
        "    SYMBOLS[cfg.set].forEach((s, i) => {",
        "      if (cfg.jackpotSym === i) L.push(`§e${symName(p, cfg.set, i)} x3§r  = §6${t(p, 'slot.mega')} (${fmt(jackpot(cfg.seed))})`);",
        "      else L.push(`§e${symName(p, cfg.set, i)} x3§r  = x${cfg.pay3[i]}`);",
        "    });",
    ];
    const btaPaytableRowsPattern = new RegExp(btaPaytableRows.map(line => line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\r?\\n'), 'g');
    const btaPaytableInfo = "  await info(p, t(p, 'paytable'), L.join('\\n'));";
    const btaInfoBody = /(export async function info\(p, titleText, body)\)(\s*\{\s*const f = new ActionFormData\(\)\.title\(\w+\.M\(titleText\)\)\.body\()(\w+\.M\(body\))(?=\)\.button\()/g;

    // #463. Verify the dropdown and its two dictionary entries.
    // Green is intentionally shared with roulette in both dictionaries.
    NS.btaWheelFields = (game, dict) => {
        if (!game || !dict) return [];
        const imported = (name,path) => game.body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
            n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
        if (!imported('t','../core.js') || !imported('CFG','../config.js') ||
            !imported('ModalFormData','@minecraft/server-ui')) return [];
        const fn = game.body.find(n => n.type === 'ExportNamedDeclaration' &&
            n.declaration?.id?.name === 'playFortune')?.declaration;
        const binding = (block,id) => block?.body?.flatMap?.(n => n.kind === 'const' ? n.declarations : [])
            .find(d => d.id.name === id)?.init;
        const wheel = binding(fn?.body,'W');
        if (propName(wheel) !== 'wheel' || wheel.object.name !== 'CFG') return [];
        let found = 0, shadowed = false;
        walk(fn,n => {
            if (n.type === 'Identifier') {
                const parent = n.parent;
                if (n.name === 't' && !(parent.type === 'CallExpression' && parent.callee === n) ||
                    n.name === 'CFG' && parent !== wheel ||
                    n.name === 'ModalFormData' && !(parent.type === 'NewExpression' && parent.callee === n) ||
                    n.name === 'W' && parent.object !== n && parent.init !== wheel) shadowed = true;
            }
            if (n.type !== 'CallExpression' || propName(n.callee) !== 'dropdown' || n.callee.object.name !== 'f') return;
            const cb = n.parent, loop = cb.parent, block = loop?.parent?.parent, draw = block?.parent;
            if (cb.type !== 'ArrowFunctionExpression' || cb.params[0]?.name !== 'c' ||
                propName(loop?.callee) !== 'forEach' || propName(loop.callee.object) !== 'choices' ||
                loop.callee.object.object.name !== 'W' || draw?.params?.[0]?.name !== 'pp' ||
                draw.parent?.callee?.name !== 'sharedLoop' || draw.parent.arguments[2]?.value !== 'fortune_wheel') return;
            const title = binding(block,'f');
            if (propName(title?.callee) !== 'title' || title.callee.object.type !== 'NewExpression' ||
                title.callee.object.callee.name !== 'ModalFormData') return;
            const label = n.arguments[0]?.expressions?.[1], field = label?.arguments?.[1];
            if (label?.callee?.name === 't' && label.arguments[0]?.name === 'pp' &&
                field?.type === 'BinaryExpression' && field.operator === '+' &&
                field.left.value === 'col.' && field.right.computed && field.right.property?.name === 'c' &&
                propName(field.right.object) === 'colors' && field.right.object.object.name === 'W') found++;
        });
        if (shadowed || found !== 1) return [];
        const table = dict.body.flatMap(n => n.declaration?.declarations || []).find(d => d.id.name === 'L')?.init;
        if (table?.properties?.length !== 2 || !['en','es'].every(lang =>
            table.properties.some(p => propKey(p) === lang && p.value.name === lang) &&
            binding(dict,lang)?.properties?.every(p => p.type === 'Property' && !p.computed))) return [];
        if (![['blue','Azul'],['orange','Naranja'],['gold','Dorado']].every(([id,label]) =>
            btaSingleSlotNodes(dict,{dictionary:'lang.js',field:'col.'+id,keys:[['es',null,label]]}).length === 1)) return [];
        const counts = new Map();
        walk(dict,n => { if (isStr(n)) counts.set(n.value,(counts.get(n.value) || 0)+1); });
        return [
            { id:'green', en:'Green', es:'Verde', original:104, prior:570, offset:1, valid:/^\p{Script=Han}{0,2}绿(?:色)?$/u },
            { id:'purple', en:'Purple', es:'Morado', original:105, prior:571, offset:2, valid:/^\p{Script=Han}{0,2}紫(?:色)?$/u }
        ].filter(({id,en,es}) => {
            const pairedField = id === 'green' ? 'color.green' : null;
            const site = { dictionary:'lang.js', field:'col.'+id, pairedField, keys:[['en',null,en],['es',null,es]] };
            const count = pairedField ? 2 : 1;
            return counts.get(en) === count && counts.get(es) === count && btaSingleSlotNodes(dict,site).length === 2*count;
        });
    };

    // #384. The four games share one timer. The casino substitutes an
    // integer before the same line reaches the direct and combined HUD.
    NS.btaRoundFields = (script, ast) => {
        const tick = "for (const pl of playersNear(ent, 16)) bar(pl, t(pl, 'round_in', left));";
        if (!ast || !script?.includes('function startRound(ent, s, betTime, run) {') ||
            !/import\s*\{[^}]*\bt\b[^}]*\bbar\b[^}]*\}\s*from\s*['"]\.\.\/core\.js['"]/.test(script) ||
            !script.includes('const left = Math.ceil((s.endAt - system.currentTick) / 20);') ||
            script.split(tick).length !== 2) return [];
        const site = { dictionary:'lang.js', field:'round_in', keys:[
            ['en','script.lang.str_177','Round starts in §e{0}s'],
            ['es','script.lang.str_637','La ronda empieza en §e{0}s']
        ] };
        if (btaSingleSlotNodes(ast,site).length !== 2) return [];
        const counts = new Map(site.keys.map(([,,s]) => [s,0]));
        walk(ast,n => { if (isStr(n) && counts.has(n.value)) counts.set(n.value,counts.get(n.value)+1); });
        return site.keys.filter(([,,s]) => counts.get(s) === 1);
    };

    function btaPaytableFields(ast) {
        if (!ast) return [];
        return btaPaytableLabels.flatMap(([id, enKey, esKey, en, es]) =>
            [['en', enKey, en], ['es', esKey, es]].flatMap(([lang, number, source]) => {
                const key = 'script.lang.str_' + number;
                const site = { dictionary: 'lang.js', field: 'sym.' + id, keys: [[lang, key, source]] };
                return btaSingleSlotNodes(ast, site).length === 1 ? [{ lang, id, key, source }] : [];
            }));
    }

    const btaPaytableBonusLine = "    L.push(t(p, 'slot.bonus', symName(p, cfg.set, cfg.bonusSym), cfg.bonus2, cfg.bonus1));";
    const btaPaytableWildLine = "    L.push(t(p, 'slot.video_rules', symName(p, cfg.set, cfg.wild)));";
    const btaPaytableJackpotLine = "    if (kind === 'jackpot') L.push(t(p, 'slot.jackpot_rules', Math.round(cfg.contrib * 100)));";
    NS.btaPaytableNoteGroups = (script, ast) => {
        if (!ast || !script?.includes(btaPaytableStart) ||
            [...script.matchAll(btaPaytableRowsPattern)].length !== 1) return [];
        return [
            [btaPaytableBonusSite, btaPaytableBonusLine],
            [btaPaytableWildSite, btaPaytableWildLine],
            [btaPaytableJackpotSite, btaPaytableJackpotLine],
        ]
            .filter(([, line]) => script.includes(line) && script.indexOf(line) === script.lastIndexOf(line))
            .map(([site]) => site.keys.flatMap(([lang, key, source]) =>
                btaSingleSlotNodes(ast, { ...site, keys: [[lang, key, source]] }).length === 1
                    ? [{ lang, key, source, kind: site.paytableNote, style: site.slotStyle, slots: site.slots }] : []));
    };

    NS.btaPaytableMegaField = (script, ast) => {
        if (!ast || !script?.includes(btaPaytableStart) ||
            [...script.matchAll(btaPaytableRowsPattern)].length !== 1) return null;
        const field = { key: 'script.lang.str_226', source: 'MEGA JACKPOT' };
        const keys = ['en', 'es'].map(lang => [lang, field.key, field.source]);
        return btaSingleSlotNodes(ast, { dictionary: 'lang.js', field: 'slot.mega', keys }).length === keys.length
            ? field : null;
    };

    NS.btaPaytablePinnedFields = (script, ast) => {
        if (!script?.includes(btaPaytableStart) || !script.includes(btaPaytableInfo) ||
            [...script.matchAll(btaPaytableRowsPattern)].length !== 1) return [];
        const fields = btaPaytableFields(ast);
        if (fields.length !== btaPaytableLabels.length * 2) return [];
        return [...new Map(fields.map(({ key, source }) => [key, source]))];
    };

    NS.btaPaytableRoutes = (script, core, dictionary, ast) => {
        if (!script?.includes(btaPaytableStart) || !script.includes(btaPaytableInfo) ||
            [...script.matchAll(btaPaytableRowsPattern)].length !== 1 ||
            script.indexOf(btaPaytableInfo) !== script.lastIndexOf(btaPaytableInfo) ||
            !core || [...core.matchAll(btaInfoBody)].length !== 1) return [];
        return dictionary ? btaPaytableFields(ast).filter(({ key, source }) =>
            dictionary.includes(JSON.stringify([source, key]))) : [];
    };

    NS.patchBtaPaytable = (script, core, routes, { bonus, wild, jackpot }, mega) => {
        let patched = script.replace(btaPaytableStart, () => btaPaytableStart + `
  const lang = __lfmcBtaPaytableLang(p);
  const routes = (${JSON.stringify(routes)})[lang];
  const labels = new Map();
${btaReadLocale}
  const canDisplay = route => route && (locale ? route.locales.includes(locale) : route.legacy);`)
            .replace(btaPaytableRowsPattern, () => mega ? `    SYMBOLS[cfg.set].forEach((s, i) => {
      const source = symName(p, cfg.set, i);
      const isJackpotRow = cfg.jackpotSym === i;
      const name = isJackpotRow ? t(p, 'slot.mega') : '';
      const amount = isJackpotRow ? ' (' + fmt(jackpot(cfg.seed)) + ')' : '';
      const marker = ' x3§r  = §6';
      const suffix = isJackpotRow ? marker + name + amount : \` x3§r  = x\${cfg.pay3[i]}\`;
      const row = '§e' + source + suffix;
      L.push(row);
      const route = routes?.[s];
      const showSymbol = canDisplay(route);
      const showMega = isJackpotRow && kind === 'jackpot' && canDisplay(${JSON.stringify(mega)});
      if (showSymbol || showMega) {
        const parts = showSymbol ? [{ text: '§e' }, { translate: route.key }] : [{ text: '§e' + source }];
        labels.set(row, showMega
          ? [...parts, { text: marker }, { translate: ${JSON.stringify(mega.key)} }, { text: amount }]
          : [...parts, { text: suffix }]);
      }
    });` : `    SYMBOLS[cfg.set].forEach((s, i) => {
      const source = symName(p, cfg.set, i);
      const suffix = cfg.jackpotSym === i
        ? \` x3§r  = §6\${t(p, 'slot.mega')} (\${fmt(jackpot(cfg.seed))})\`
        : \` x3§r  = x\${cfg.pay3[i]}\`;
      const row = '§e' + source + suffix;
      L.push(row);
      const route = routes?.[s];
      if (canDisplay(route)) {
        labels.set(row, [{ text: '§e' }, { translate: route.key }, { text: suffix }]);
      }
    });`)
            .replace(btaPaytableInfo, () => `  await info(p, t(p, 'paytable'), L.join('\\n'), labels.size ? body => {
    // Adapt the mapped body once. Author labels outside the confirmed rows remain literal.
    const parts = typeof body === 'string'
      ? body.split(/(\\n)/).map(text => ({ text }))
      : body.rawtext;
    return Array.isArray(parts)
      ? { rawtext: parts.flatMap(part => labels.get(part.text) || [part]) }
      : body;
  } : undefined);`);
        if (Object.keys(bonus).length) patched = patched.replace(btaPaytableBonusLine, () => `    {
      const source = symName(p, cfg.set, cfg.bonusSym);
      const row = t(p, 'slot.bonus', source, cfg.bonus2, cfg.bonus1);
      L.push(row);
      const route = (${JSON.stringify(bonus)})[lang];
      if (canDisplay(route)) {
        const symbol = routes?.[SYMBOLS[cfg.set][cfg.bonusSym]];
        const label = canDisplay(symbol) ? { translate: symbol.key } : { text: source };
        labels.set(row, [{ translate: route.key, with: { rawtext: [
          label, { text: String(cfg.bonus2) }, { text: String(cfg.bonus1) },
        ] } }]);
      }
    }`);
        if (Object.keys(wild).length) patched = patched.replace(btaPaytableWildLine, () => `    {
      const source = symName(p, cfg.set, cfg.wild);
      const row = t(p, 'slot.video_rules', source);
      L.push(row);
      const route = (${JSON.stringify(wild)})[lang];
      if (canDisplay(route)) {
        const symbol = routes?.[SYMBOLS[cfg.set][cfg.wild]];
        const label = canDisplay(symbol) ? { translate: symbol.key } : { text: source };
        labels.set(row, [{ translate: route.key, with: { rawtext: [label] } }]);
      }
    }`);
        if (Object.keys(jackpot).length) patched = patched.replace(btaPaytableJackpotLine, () => `    if (kind === 'jackpot') {
      const rate = Math.round(cfg.contrib * 100);
      const row = t(p, 'slot.jackpot_rules', rate);
      L.push(row);
      const route = (${JSON.stringify(jackpot)})[lang];
      if (canDisplay(route)) {
        labels.set(row, [{ translate: route.key, with: { rawtext: [{ text: String(rate) }] } }]);
      }
    }`);
        return ["import { getLang as __lfmcBtaPaytableLang } from '../core.js';\n" + patched,
            core.replace(btaInfoBody, (_, head, body, mapped) =>
                `${head}, mapBody)${body}typeof mapBody === "function" ? mapBody(${mapped}) : ${mapped}`)];
    };

    const btaHistoryLine = '  const lines = h.slice(0, 20).map(([day, kind, amt, note]) => `§7D${day} §f${t(p, "hist." + kind)} §e${fmt(amt)} §8${note}`);';
    const btaHistoryBody = /\.body\(([\w$]+)\.M\(lines\.join\("\\n"\) \|\| t\(p, "hist\.empty"\)\)\)/g;

    function btaBankHistoryLabels(script, dictionary, ast) {
        if (!script?.includes('async function historyMenu(p) {\n  const h = pget(p, "hist", []);\n' + btaHistoryLine) ||
            script.indexOf(btaHistoryLine) !== script.lastIndexOf(btaHistoryLine) ||
            [...script.matchAll(btaHistoryBody)].length !== 1 || !dictionary || !ast) return [];
        const labels = [
            ['en', 'dep', 494, 'Deposit', 'bank.deposit'],
            ['en', 'wd', 495, 'Withdraw', 'bank.withdraw'],
            ['en', 'out', 512, 'Out'],
            ['en', 'buy', 513, 'Purchase'],
            ['en', 'fee', 514, 'Fee'],
            ['en', 'earn', 515, 'Earned'],
            ['es', 'dep', 1434, 'Depósito'],
            ['es', 'wd', 1435, 'Retiro'],
            ['es', 'in', 1436, 'Entrada'],
            ['es', 'out', 1437, 'Salida'],
            ['es', 'buy', 1438, 'Compra'],
            ['es', 'fee', 1439, 'Cargo'],
            ['es', 'earn', 1440, 'Ganado'],
        ];
        return labels.flatMap(([lang, kind, id, source, sharedField]) => {
            const key = 'script.i18n.str_' + id;
            const ownsField = field => btaSingleSlotNodes(ast, { field, keys: [[lang, key, source]] }).length === 1;
            return ownsField('hist.' + kind) && (!sharedField || ownsField(sharedField)) &&
                dictionary.includes(JSON.stringify([source, key])) ? [{ lang, kind, key, source }] : [];
        });
    }

    function patchBtaBankHistory(script, routes) {
        const lines = `  const routes = new Map((${JSON.stringify(routes)})[__lfmcBtaHistoryLang(p)]);
${btaReadLocale}
  const lines = h.slice(0, 20).map(([day, kind, amt, note]) => {
    const prefix = \`§7D\${day} §f\`;
    const label = t(p, "hist." + kind);
    const suffix = \` §e\${fmt(amt)} §8\${note}\`;
    const route = routes.get(kind);
    if (route && (locale ? route.locales.includes(locale) : route.legacy)) {
      return [{ text: prefix }, { translate: route.key }, { text: suffix }];
    }
    return [{ text: prefix + label + suffix }];
  });`;
        return 'import { getLang as __lfmcBtaHistoryLang } from "./i18n.js";\n' +
            script.replace(btaHistoryLine, () => lines).replace(btaHistoryBody, (_, runtime) =>
                `.body(lines.some(line => line.length > 1)
    ? { rawtext: lines.flatMap((line, index) => index ? [{ text: "\\n" }, ...line] : line) }
    : ${runtime}.M(lines.map(([part]) => part.text).join("\\n") || t(p, "hist.empty")))`);
    }

    const btaDeliveryLine = '  const body = box.map(([id, n]) => `§f${itemName(p, id)} §7x${n}`).join("\\n");';
    NS.patchBtaSnackDeliveries = (bank, snacks) => {
        if (!snacks.length || !bank?.includes('export async function deliveriesMenu(p) {\n  const box = pending(p);') ||
            !bank.includes(btaDeliveryLine) || bank.indexOf(btaDeliveryLine) !== bank.lastIndexOf(btaDeliveryLine) ||
            bank.includes('__lfmcSnack')) return bank;
        const start = bank.indexOf('export async function deliveriesMenu(p) {');
        const menu = bank.slice(start, bank.indexOf('\n}', start));
        if (!menu.includes(btaDeliveryLine) || !bank.includes('import { t, itemName } from "./i18n.js";')) return bank;
        const runtime = bank.match(/\/\/ ---- i18n runtime \(auto-generated\) ----\nconst (\w+) = /)?.[1];
        const body = `.body(${runtime}.M(body)).button(${runtime}.M(t(p, "inv.claim"))`;
        if (!runtime || !menu.includes(body) || bank.indexOf(body) !== bank.lastIndexOf(body)) return bank;
        const lines = `  const __lfmcSnackById = __lfmcSnackLang(p) === "es" ? __lfmcSnackNames : null;
  const __lfmcSnackRows = box.map(([id, n]) => {
    const name = itemName(p, id);
    const snack = __lfmcSnackById?.get(id);
    if (snack && snack[0] === name) {
      const title = { translate: snack[1], with: [name] };
      const label = snack[2] ? { translate: snack[2], with: { rawtext: [title] } } : title;
      return [{ text: "§f" }, label, { text: " §7x" + n }];
    }
    return "§f" + name + " §7x" + n;
  });
  const body = __lfmcSnackRows.some(Array.isArray)
    ? { rawtext: __lfmcSnackRows.flatMap((row, i) => {
        const part = Array.isArray(row) ? row : ${runtime}.T(row);
        return (i ? [{ text: "\\n" }] : []).concat(part.rawtext ?? part);
      }) }
    : ${runtime}.M(__lfmcSnackRows.join("\\n"));`;
        return 'import { getLang as __lfmcSnackLang } from "./i18n.js";\n' +
            `const __lfmcSnackNames = new Map(${JSON.stringify(snacks)});\n` +
            bank.replace(btaDeliveryLine, () => lines).replace(body, `.body(body).button(${runtime}.M(t(p, "inv.claim"))`);
    };

    const btaZoneNotice = 'if ((pget(p, "set", {}).tips ?? true) !== false) { const tg = ZONE_TAG[z.place ?? z.type]; notify(p, "§e" + z.name + (tg ? " §7· §f" + tg[getLang(p) === "es" ? 0 : 1] : ""), 3, 3); }';

    function hasBtaZoneNotice(script) {
        return script?.includes(btaZoneNotice) && script.indexOf(btaZoneNotice) === script.lastIndexOf(btaZoneNotice);
    }

    // The two keys in each pair are the historical ES and EN identities for this
    // property of ZONE_TAG. In particular, "safe" is also read from zone.safe.
    function btaZoneFields(ast, dictionary) {
        const zone = ast?.body.filter(node => node.type === 'VariableDeclaration').flatMap(node => node.declarations)
            .find(node => node.id.name === 'ZONE_TAG')?.init;
        if (zone?.type !== 'ObjectExpression' || zone.properties.some(prop => !propKey(prop))) return [];
        const fields = [
            ['casino', 5, 6, 'Apuesta fuerte y gana en grande', 'Bet big, win big'],
            ['club', 7, 8, 'Baila y diviértete', 'Dance and have fun'],
            ['stadium', 9, 10, 'Fútbol en vivo', 'Live football'],
            ['hospital', 11, 12, 'Aquí te curan', 'They heal you here'],
            ['police', 13, 14, 'Ley y orden', 'Law and order'],
            ['shop', 15, 16, 'Entra y compra', 'Come in and shop'],
            ['restaurant', 17, 18, 'Come algo rico', 'Grab something tasty'],
            ['bank', 19, 20, 'Guarda tu dinero', 'Keep your money safe'],
            ['home', 21, 22, 'Tu casa, tu refugio', 'Your home, your hideout'],
            ['garage', 23, 24, 'Arregla tu carro', 'Fix your car'],
            ['park', 25, 26, 'Relájate un rato', 'Take it easy'],
            ['taxi', 27, 28, 'Viaja rápido', 'Travel fast'],
            ['gang', 29, 30, 'Territorio de pandilla: cuidado', 'Gang turf: careful'],
            ['military', 31, 32, 'Zona militar: no entres', 'Military zone: keep out'],
            ['safe', 1666, 751, 'Zona segura', 'Safe zone'],
            ['airport', 33, 34, 'Vuela lejos', 'Fly away'],
            ['destination', 35, 36, 'Un lugar de la ciudad', 'A place in the city'],
            ['city', 37, 38, 'El centro de todo', 'The heart of the city'],
        ];
        return fields.flatMap(([kind, esId, enId, es, en]) => {
            const matches = zone.properties.filter(prop => propKey(prop) === kind);
            const pair = matches.length === 1 && matches[0].value;
            if (pair?.type !== 'ArrayExpression' || pair.elements.length !== 2) return [];
            const prefix = kind === 'safe' ? 'script.i18n.str_' : 'script.index.str_';
            return [['es', prefix + esId, es], ['en', prefix + enId, en]].flatMap(([lang, key, source], i) => {
                if (pair.elements[i]?.value !== source) return [];
                if (kind === 'safe' && (!dictionary ||
                    !btaSingleSlotNodes(dictionary, { field: 'zone.safe', keys: [[lang, key, source]] }).length)) return [];
                return [{ kind, lang, key, source }];
            });
        });
    }

    function btaZoneEntryLabels(script, hud, ast, dictionary) {
        if (!hasBtaZoneNotice(script)) return [];
        // The existing HUD notification slot applies priority and expiration to both text and payload.
        const captured = hud?.match(/const (\w+_wantedLine) = Symbol\.for\("lfmc\.bta\.wanted\.up"\);/)?.[1];
        const payload = hud?.match(/export function notify\(p, text, seconds = 3, prio = 5, (\w+_wantedPayload)\)/)?.[1];
        if (!captured || !payload || !hud.includes(`[${captured}]: ${payload}`) ||
            !hud.includes(`.push([lines.length, n[${captured}]]);`)) return [];
        return btaZoneFields(ast, dictionary).filter(({ key, source }) => script.includes(JSON.stringify([source, key])));
    }

    function patchBtaZoneEntry(script, routes) {
        const runtime = script.match(/\/\/ ---- i18n runtime \(auto-generated\) ----\nconst (\w+) = /)?.[1];
        if (!runtime) return script;
        const notice = `if ((pget(p, "set", {}).tips ?? true) !== false) {
          const kind = z.place ?? z.type;
          const tg = ZONE_TAG[kind];
          const lang = tg ? getLang(p) : "";
          const text = "§e" + z.name + (tg ? " §7· §f" + tg[lang === "es" ? 0 : 1] : "");
          const table = ${JSON.stringify(routes)};
          const route = (lang === "es" || lang === "en") && Object.prototype.hasOwnProperty.call(table, kind) && table[kind][lang];
          let payload;
          if (route && typeof z.name === "string") {
${btaReadLocale.replace(/^/gm, '    ')}
            if ((locale ? route.locales.includes(locale) : route.legacy) &&
                typeof ${runtime}.M(z.name) === "string" && typeof ${runtime}.M(text) === "string") {
              payload = [{ text: "§e" + z.name + " §7· §f" }, { translate: route.key }];
            }
          }
          notify(p, text, 3, 3, payload);
        }`;
        return script.replace(btaZoneNotice, () => notice);
    }

    NS.btaSingleSlotSites = btaSingleSlotSites;
    // The two language tables have separate historical rows even when the
    // translations are identical. Never infer the owner from their order.
    NS.btaSurroundedFields = ast => {
        if (!ast.body.some(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 't')) return [];
        const fields = [
            ['EN', 1193, "§c§lSURROUNDED! §r§fEscape or you'll be arrested in §e{0} s"],
            ['ES', 2069, '§c§l¡RODEADO! §r§fHuye o te arrestan en §e{0} s'],
        ];
        const declarations = ast.body.flatMap(n => n.kind === 'const' ? n.declarations : []);
        for (const [name,, source] of fields) {
            const obj = declarations.find(n => n.id.name === name)?.init;
            if (obj?.type !== 'ObjectExpression' || obj.properties.some(p => p.computed || p.type !== 'Property')) return [];
            const hits = obj.properties.filter(p => propKey(p) === 'life.surrounded');
            if (hits.length !== 1 || hits[0].value.value !== source) return [];
        }
        const seen = new Set(), duplicate = new Set();
        walk(ast, node => {
            const text = node.type === 'Literal' ? node.value :
                node.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : null;
            if (!fields.some(([, , s]) => text === s)) return;
            if (seen.has(text)) duplicate.add(text);
            seen.add(text);
        });
        return fields.filter(([, , s]) => !duplicate.has(s)).map(([, id, s]) => [id, s]);
    };
    // #205: a literal newline and an escaped lang newline compare differently.
    // Only recover verified rows of this dictionary, including the exact page
    // fragments registered by registerExact. No translation-only inference.
    NS.btaMultilineHistory = (ast, english, chinese, includeMissing = false) => {
        const expected = [
            ['prop.confirm', [461], [1383]], ['prop.manage_body', [466], [1388]], ['bank.body_bta', [490], [1412]], ['wallet.body', [503], [1425]],
            ['tut.1', [827], [1720]], ['tut.2', [831,832], [1724,1725]], ['tut.3', [838,839], [1731,1732]], ['tut.4', [844,845], [1737,1738]],
            ['tut.5', [850,851], [1743,1744]], ['admin.body', [857], [1750]], ['admin.props_body', [912], [1804]],
            ['shop.body_simple', [959], [1853]], ['tut.short', [965,967,972], [1859,1861,1866]], ['intro.credits', [1063], [1951]],
        ];
        const declarations = ast.body.flatMap(n => n.kind === 'const' ? n.declarations : []);
        const table = name => declarations.find(n => n.id.name === name)?.init;
        const en = table('EN'), es = table('ES');
        if (en?.type !== 'ObjectExpression' || es?.type !== 'ObjectExpression' ||
            !ast.body.some(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 't')) return [];
        const field = (obj, id) => {
            const hits = obj.properties.filter(p => propKey(p) === id);
            return hits.length === 1 && hits[0].value.type === 'Literal' ? hits[0].value.value : null;
        };
        if (field(en,'prop.confirm') !== 'Buy {0} for {1}?\nType: {2}\nDaily income: {3}' ||
            field(es,'prop.confirm') !== '¿Comprar {0} por {1}?\nTipo: {2}\nIngreso diario: {3}' ||
            [...en.properties,...es.properties].some(p => p.computed || p.type !== 'Property')) return [];
        const values = new Map(), counts = new Map(), matched = [];
        for (const [k, v] of english) if (/^script\.i18n\.str(?:_\d+)?$/.test(k))
            values.set(v, values.has(v) ? null : k);
        const parts = value => {
            const split = value.length > 48 && /\. [A-Z]/.test(value) ? value.split(/(?<=\.)\s+(?=[A-Z])/) : [];
            return [value, ...split.filter(s => s !== value && s.includes('\n')).map(s => s.trim())];
        };
        walk(ast, node => {
            const value = node.type === 'Literal' ? node.value :
                node.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : null;
            if (typeof value === 'string' && value.includes('\n'))
                for (const s of parts(value)) counts.set(s, (counts.get(s) || 0) + 1);
        });
        const slots = v => (v.match(/\{\d+\}|[{}]|%(?:\d+\$)?[sdf]/g) || []).sort().join('|');
        for (const [id, a, b] of expected) for (const [obj, ids, peer] of [[en,a,es],[es,b,en]]) {
            const source = field(obj,id);
            if (typeof source !== 'string' || !source.includes('\n') || typeof field(peer,id) !== 'string') continue;
            const texts = parts(source);
            if (texts.length !== ids.length) continue;
            texts.forEach((text,i) => {
                const key = 'script.i18n.str_' + ids[i], value = NS.toLangValue(text), zh = chinese.get(key);
                if (counts.get(text) !== 1 || values.get(value) !== key) return;
                // An untranslated peer still owns its source slot in the non-injected export.
                const untranslated = includeMissing && (!zh || zh === value);
                const translated = zh && NS.hasCJK(zh) &&
                    value.split('\\n').length === zh.split('\\n').length && slots(value) === slots(zh);
                if (translated || untranslated) matched.push([key,text]);
            });
        }
        return matched;
    };
    NS.btaTransferFields = (bank, dictionary) => {
        const sites = btaSingleSlotSites.filter(site => site.chatName);
        if (!dictionary || !sites.every(site => bank.includes(site.entry) &&
            bank.includes(site.chat) && bank.indexOf(site.chat) === bank.lastIndexOf(site.chat) &&
            btaSingleSlotNodes(dictionary, site).length === site.keys.length)) return [];
        return sites.flatMap(site => site.keys.map(([, key, source]) => [key, source]));
    };
    NS.btaCasinoAmountFields = (stats, dictionary) => {
        const sites = btaCasinoStatsFields.filter(site => site.statsAmount);
        if (!stats.includes(btaCasinoStatsSetup) || !sites.every(site => stats.includes(site.entry) &&
            stats.includes(site.statsRow) && stats.indexOf(site.statsRow) === stats.lastIndexOf(site.statsRow) &&
            btaSingleSlotNodes(dictionary, site).length === site.keys.length)) return [];
        return sites.flatMap(site => site.keys.map(([, key, source]) => [key, source]));
    };
    NS.btaSingleSlotSite = btaSingleSlotSite;
    NS.btaSingleSlotDictionary = btaSingleSlotDictionary;
    NS.btaSharedSlotDictionaries = (dictionary, shared, site) =>
        !!dictionary && !!shared && btaSingleSlotNodes(dictionary, site).length === 2 && btaSingleSlotNodes(shared, site, true).length === 2;
    NS.patchBtaEscort = patchBtaEscort;
    NS.patchBtaCountdownObjective = patchBtaCountdownObjective;
    NS.patchBtaCountdowns = patchBtaCountdowns;
    NS.patchBtaAmountSubtitle = patchBtaAmountSubtitle;
    NS.patchBtaChatNotice = patchBtaChatNotice;
    NS.patchBtaBankAmount = patchBtaBankAmount;
    NS.btaBankHistoryLabels = btaBankHistoryLabels;
    NS.patchBtaBankHistory = patchBtaBankHistory;
    NS.btaZoneNotice = hasBtaZoneNotice;
    NS.btaZoneFields = btaZoneFields;
    NS.btaZoneEntryLabels = btaZoneEntryLabels;
    NS.patchBtaZoneEntry = patchBtaZoneEntry;
    NS.btaTaxiEntryLabels = (...args) => btaZoneEntryLabels(...args)
        .filter(row => row.kind === 'taxi').map(({ lang, key, source }) => [lang, key, source]);
    NS.patchBtaTaxiEntry = (script, routes) => patchBtaZoneEntry(script, { taxi: routes });
    NS.btaMapWelcomeSources = btaMapWelcomeSources;
    NS.patchBtaMapWelcome = patchBtaMapWelcome;
    NS.patchBtaLockedLabel = patchBtaLockedLabel;
    NS.sandoNoCommanderSource = sandoNoCommanderSource;
    NS.patchBtaCombatHud = patchBtaCombatHud;
    NS.btaCombatLabels = btaCombatLabels;
    NS.btaCombatMarker = btaCombatMarker;
    NS.btaWantedHud = btaWantedHud;
    NS.btaReputationSite = btaReputationSite;
    NS.collectAchvTitles = collectAchvTitles;
    NS.guessLang = guessLang;
    NS.regexPhrases = regexPhrases;
    NS.langHintFromFile = langHintFromFile;
    NS.collectTranslationGroups = collectTranslationGroups;
    /**
     * 实体改名后，脚本里按名字判断实体的地方同步改成新名：
     *   e.nameTag === "旧名" / switch (e.nameTag) { case "旧名": } / e.nameTag.includes("旧名")
     *   getEntities({ name: "旧名", excludeNames: ["旧名"] })
     *   以及字符串里命令的 @e[name=旧名]
     * 别处同样内容的字符串（提示文字等）不动。
     * @returns {{ text: string, n: number }}
     */
    function renameNameRefsInScript(src, renames) {
        if (!renames || !renames.size || typeof src !== 'string') return { text: src, n: 0 };
        let has = false;
        for (const k of renames.keys()) if (src.includes(JSON.stringify(k).slice(1, -1)) || src.includes(k)) { has = true; break; }
        if (!has) return { text: src, n: 0 };
        let ast;
        try { ast = parse(src); } catch (e) { return { text: src, n: 0 }; }
        const nameish = (x) => {
            if (!x) return false;
            if (x.type === 'ChainExpression') x = x.expression;
            if (x.type === 'MemberExpression') { const p = propName(x); return p === 'nameTag' || p === 'name' && /nameTag|entity|player|target|mob|npc/i.test(src.slice(x.start, x.end)); }
            if (x.type === 'Identifier') return /^(name|nameTag|entityName|tagName|mobName|npcName|bossName)$/i.test(x.name);
            if (x.type === 'CallExpression' && x.callee.type === 'MemberExpression' && /^(trim|toString|replace)$/.test(propName(x.callee) || '')) return nameish(x.callee.object);
            return false;
        };
        const QUERY = /^(getEntities|getPlayers|getEntitiesAtBlockLocation|getEntitiesFromViewDirection|getAllPlayers)$/;
        const hits = new Set();
        const mark = (lit) => { if (lit && isStr(lit) && renames.has(lit.value)) hits.add(lit); };
        const edits = [];
        let n = 0;
        walk(ast, (node) => {
            if (node.type === 'BinaryExpression' && /^[!=]==?$/.test(node.operator)) {
                if (nameish(node.left)) mark(node.right);
                if (nameish(node.right)) mark(node.left);
            } else if (node.type === 'SwitchStatement' && nameish(node.discriminant)) {
                for (const c of node.cases) mark(c.test);
            } else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
                const p = propName(node.callee) || '';
                if (/^(includes|startsWith|endsWith|indexOf)$/.test(p) && nameish(node.callee.object)) mark(node.arguments[0]);
                // ["旧名", "别名"].includes(e.nameTag)
                if (p === 'includes' && node.callee.object.type === 'ArrayExpression' && nameish(node.arguments[0])) node.callee.object.elements.forEach(mark);
                if (QUERY.test(p)) for (const a of node.arguments) if (a && a.type === 'ObjectExpression') for (const pr of a.properties) {
                    const k = pr.key && (pr.key.name || pr.key.value);
                    if (k === 'name') mark(pr.value);
                    if (k === 'excludeNames' && pr.value.type === 'ArrayExpression') pr.value.elements.forEach(mark);
                }
            }
        });
        walk(ast, (node) => {
            if (hits.has(node)) { edits.push([node.start, node.end, JSON.stringify(renames.get(node.value))]); n++; return; }
            // 字符串里的命令：@e[name=旧名]
            if (isStr(node) && NS.renameSelectorNames) {
                const r = NS.renameSelectorNames(node.value, renames);
                if (r.n) { edits.push([node.start, node.end, JSON.stringify(r.text)]); n += r.n; }
            } else if (node.type === 'TemplateElement' && NS.renameSelectorNames && typeof node.value.cooked === 'string') {
                const r = NS.renameSelectorNames(node.value.cooked, renames);
                if (r.n) { edits.push([node.start, node.end, r.text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')]); n += r.n; }
            }
        });
        if (!edits.length) return { text: src, n: 0 };
        edits.sort((a, b) => b[0] - a[0]);
        let out = src;
        for (const [a, b, t] of edits) out = out.slice(0, a) + t + out.slice(b);
        return { text: out, n };
    }
    NS.renameNameRefsInScript = renameNameRefsInScript;
    // #436：整段和拆行会占用不同的编号，切换注入也会让部分提示移入其他系列。
    // 在隔离上下文中重放布局，按同键同原文的数量选择。词典已译完时仍可用表外提示核实。
    function kingdomHistory(source, file, ctx, opts) {
        const series = /^script\.kingdom\.(?:fmt|str|rawtext|lore|body)(?:_\d+)?$/;
        if (![...ctx.prevKeys].some(k => series.test(k))) return;
        const layout = (splitNewlines,injectRuntime) => {
            const probe = new NS.ExtractContext({splitNewlines});
            probe.dedupe = new Map(ctx.dedupe);
            processScript(source,file,probe,{...opts,injectRuntime});
            const slots = new Map();
            let hits = 0;
            for (const [key,{value}] of probe.entries) if (series.test(key)) {
                const text = NS.toLangValue(value);
                if (ctx.prevKeys.has(key) && ctx.existingValues.get(key)?.has(text)) hits++;
                slots.set(key,text);
            }
            return {slots,hits};
        };
        let best = -1, current, other;
        for (const split of [ctx.splitNewlines,!ctx.splitNewlines]) {
            const a = layout(split,opts.injectRuntime), b = layout(split,!opts.injectRuntime);
            if (Math.max(a.hits,b.hits) <= best) continue;
            best = Math.max(a.hits,b.hits);
            ctx.splitNewlines = split;
            current = a.slots;
            other = b.hits > a.hits ? b.slots : null;
        }
        if (!other) return;
        const active = new Set(current.values());
        const plan = new Map();
        for (const base of ['script.kingdom.fmt','script.kingdom.rawtext','script.kingdom.lore']) {
            const byValue = new Map(), previous = new Map();
            for (const [key,value] of other) if (key === base || key.startsWith(base + '_')) {
                previous.set(key,value);
                byValue.set(value,byValue.has(value) ? null : key);
            }
            let i = previous.size;
            for (const [key,value] of current) if (key === base || key.startsWith(base + '_')) {
                if (!byValue.has(value)) {
                    byValue.set(value,i ? base + '_' + i : base);
                    i++;
                }
            }
            // 暂时不用的格式以后切回还会用到。已有人工译文留在原文件。
            for (const [key,value] of previous) if (!active.has(value) && ctx.prevKeys.has(key) &&
                [...(ctx.existingValues.get(key) || [])].some(v => v !== value)) {
                ctx.claimed.add(key);
                (ctx.kingdomInactive ||= new Set()).add(key);
            }
            plan.set(base,byValue);
        }
        return plan;
    }

    NS.processScript = function (source, file, ctx, opts) {
        if (!ctx.kingdomGroups?.has(file)) return processScript(source,file,ctx,opts);
        const before = ctx.splitNewlines;
        try {
            ctx.kingdomSlots = kingdomHistory(source,file,ctx,opts);
            return processScript(source,file,ctx,opts);
        } finally {
            ctx.kingdomSlots = undefined;
            ctx.splitNewlines = before;
        }
    };
    // #436：_KG 的字符串已经由通用多语表处理。这里只补处理 kgT 实际选择的模板。
    // 只接受各分支使用相同参数、表达式和换行位置的条目。缺失的分支仍按原方式提取。
    function kingdomTemplates(ast, source) {
        const body = ast?.body || [];
        const fn = body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'kgT');
        const dict = body.flatMap(n => n.declarations || []).find(d => d.id.name === '_KG')?.init;
        if (!fn || dict?.type !== 'ObjectExpression') return;
        const vars = fn.body.body.flatMap(n => n.declarations || []);
        const get = name => vars.find(d => d.id.name === name)?.init;
        const select = get('dict'), value = get('val');
        const lookup = (n,id) => n?.type === 'MemberExpression' && n.computed && n.property.name === id;
        const fallback = n => propName(n) === 'en_US' && n.object.name === '_KG';
        const result = fn.body.body.find(n => n.type === 'ReturnStatement')?.argument?.consequent;
        if (select?.operator !== '??' || !lookup(select.left,'locale') || select.left.object.name !== '_KG' ||
            !fallback(select.right) || value?.operator !== '??' || !lookup(value.left,'key') ||
            value.left.object.name !== 'dict' || !lookup(value.right,'key') || !fallback(value.right.object) ||
            result?.callee?.name !== 'val' || result.arguments[0]?.type !== 'SpreadElement' ||
            result.arguments[0].argument.name !== 'args') return;
        const fields = new Map();
        for (const prop of dict.properties) {
            const locale = propKey(prop);
            if (!/^[a-z]{2}_[A-Z]{2}$/.test(locale) || prop.value.type !== 'ObjectExpression' || fields.has(locale)) return;
            const values = new Map();
            for (const p of prop.value.properties) {
                const k = propKey(p);
                if (k == null || values.has(k)) return;
                values.set(k,p.value);
            }
            fields.set(locale,values);
        }
        if (!fields.has('en_US') || fields.size < 2) return;
        const groups = [];
        for (const key of fields.get('en_US').keys()) {
            const group = new Map();
            let signature;
            for (const [locale,values] of fields) {
                const value = values.get(key), arrow = value?.type === 'ArrowFunctionExpression';
                const node = arrow ? value.body : value;
                if (node?.type !== 'TemplateLiteral' || (!arrow && node.expressions.length)) break;
                const shape = JSON.stringify([arrow && value.params.map(n => source.slice(n.start,n.end)),
                    node.expressions.map(n => source.slice(n.start,n.end)),
                    node.quasis.map(q => q.value.cooked.split('\n').length)]);
                if (signature && signature !== shape) break;
                signature = shape;
                group.set(locale,node);
            }
            if (group.size === fields.size) groups.push(group);
        }
        return groups.length ? groups : undefined;
    }
    NS.kingdomTemplates = kingdomTemplates;

    // 先照常分配整句、分行、条件颜色对应的旧键，再把同一位置的匹配规则指向英文源键。
    // 不按字符集过滤。相同的成品对应多个原文或已有独立译稿时，保留独立规则。
    function groupKingdomTemplates(ctx, file, groups, exact, patterns, expand) {
        const registered = new Set([...exact.map(x => x[1]), ...patterns.map(x => x[0])]);
        const variants = node => {
            const parts = flattenConcat(node), result = [];
            for (const row of expand(parts) || [parts]) {
                result.push(partsToValue(row));
                for (const line of splitLines(row)) {
                    const text = partsToValue(line);
                    result.push(line.some(p => p.expr) ? text : text.trim());
                }
            }
            return result;
        };
        const find = value => {
            if (!value) return;
            const key = ctx.dedupe.get('script\0' + NS.dedentCode(value));
            if (registered.has(key) && /^script\.kingdom\.(?:str|fmt)(?:_\d+)?$/.test(key) &&
                ctx.keyFiles.get(key)?.has(file) && !ctx.indexedTables.authorKeys.has(key)) return key;
        };
        const aliases = new Map(), sources = new Set(), translations = new Map();
        for (const group of groups) {
            const english = variants(group.get('en_US'));
            for (const [lang,node] of group) {
                const rows = variants(node);
                if (rows.length !== english.length) continue;
                for (let i = 0; i < rows.length; i++) {
                    const dest = find(english[i]), text = rows[i];
                    if (!dest || !text.trim()) continue;
                    sources.add(dest);
                    if (!translations.has(dest)) translations.set(dest,new Map());
                    const labels = translations.get(dest);
                    labels.set(lang,labels.has(lang) && labels.get(lang) !== text ? null : text);
                    const key = find(text);
                    if (!key || key === dest) continue;
                    aliases.set(key,aliases.has(key) && aliases.get(key) !== dest ? null : dest);
                }
            }
        }
        for (const [key,labels] of translations) {
            for (const [lang,value] of labels) if (value != null) ctx.addTranslation(key,lang,value);
            if (ctx.prevKeys.has(key) && labels.has('en_US') && !ctx.sourceOverride.has(key)) {
                ctx.sourceOverride.set(key,{value:labels.get('en_US'), kingdom:labels});
            }
        }
        for (const [key,dest] of aliases) {
            const row = ctx.entries.get(key);
            const old = ctx.existingValues.get(key);
            if (!dest || !row || sources.has(key) || ctx.referenced.has(key) ||
                old && [...old].some(v => v !== NS.toLangValue(row.value))) {
                aliases.delete(key);
                continue;
            }
            (ctx.kingdomDuplicates ||= new Map()).set(key,file);
        }
        for (const row of exact) if (aliases.has(row[1])) row[1] = aliases.get(row[1]);
        for (const row of patterns) if (aliases.has(row[0])) row[0] = aliases.get(row[0]);
    }

    // #435：这两张数据表只给同目录中带书页协议的表单使用。
    // 识别选择器和导入，普通的 GUIDE 对象或同名脚本不参与。
    NS.ackBooks = function (infos) {
        const books = [];
        for (const [file, info] of infos) {
            if (!/(?:^|\/)scripts\/guide\/ack_book\.js$/.test(file) || !info.ast) continue;
            const body = info.ast.body, folder = file.slice(0,-'ack_book.js'.length);
            const imported = (path, name) => body.some(n => n.type === 'ImportDeclaration' && n.source.value === path &&
                n.specifiers.some(s => s.imported?.name === name && s.local.name === name));
            const table = (id,name,base) => {
                const path = folder + base + '.js';
                if (!imported('./' + base + '.js',name)) return;
                const data = infos.get(path)?.ast?.body.find(n => n.type === 'ExportNamedDeclaration' &&
                    n.declaration?.declarations?.some(d => d.id.name === name))?.declaration;
                const obj = data?.declarations.find(d => d.id.name === name)?.init;
                const fn = body.flatMap(n => n.declarations || []).find(d => d.id.name === id)?.init;
                const value = fn?.body, lang = value?.property;
                if (obj?.type !== 'ObjectExpression' || !obj.properties.some(p => propKey(p) === 'en') ||
                    fn?.type !== 'ArrowFunctionExpression' || fn.params[0]?.name !== 'player' || !value.computed ||
                    value.object.name !== name || lang.type !== 'CallExpression' || lang.callee.name !== 'getLang' ||
                    lang.arguments.length !== 1 || lang.arguments[0].name !== 'player') return;
                return {path,name,obj,base:'script.' + base + '.'};
            };
            if (!imported('@minecraft/server-ui','ActionFormData') || !imported('../lore/lang.js','getLang')) continue;
            const ack = table('A','ACK','ack_data'), guide = table('G','GUIDE','guide_data');
            if (!ack || !guide) continue;
            const title = (id, marker) => {
                const fn = body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === id);
                let found = false;
                if (fn?.params[0]?.name === 'player') walk(fn, n => {
                    if (propName(n.callee) !== 'title' || n.callee.object.callee?.name !== 'ActionFormData') return;
                    let first = n.arguments[0];
                    if (first?.operator !== '+' || first.right.name !== 'left') return;
                    first = first.left;
                    if (marker === 'enigpQ') {
                        if (first.operator !== '+' || first.right.name !== 'flags') return;
                        first = first.left;
                    }
                    if (first.value === marker) found = true;
                });
                return found;
            };
            if (title('readPages','enigpQ') && title('listScreen','enigpK')) books.push({file,ack,guide});
        }
        return books;
    };


    // 保留作者已选择的语言和页数。只复制含译文的分支，不回写共享的原表。
    function bookReader(tables, fixed) {
        const cache = new WeakMap(), words = new Map(tables);
        const select = player => {
            if (fixed) return words.get("zh_cn");
            let lang;
            try { lang = String(player?.clientSystemInfo?.locale || "").replace(/-/g,"_").toLowerCase(); }
            catch { return; }
            return words.get(/^(zh|zh_hans|zh_hans_cn)$/.test(lang) ? "zh_cn" : lang);
        };
        const clone = o => Array.isArray(o) ? o.slice() : {...o};
        function view(player, data, index) {
            const rows = select(player)?.[index];
            if (!rows?.length || !data || typeof data !== "object") return data;
            if (!cache.has(data)) cache.set(data, new Map());
            const saved = cache.get(data);
            if (saved.has(rows)) return saved.get(rows);
            const copy = clone(data);
            for (const [keys, text] of rows) {
                let old = data, out = copy;
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i];
                    if (!Object.prototype.hasOwnProperty.call(old,key)) break;
                    const next = old[key];
                    if (i === keys.length - 1) {
                        if (typeof next === "string" && next.trim()) out[key] = text;
                        break;
                    }
                    if (!next || typeof next !== "object") break;
                    if (out[key] === next) out[key] = clone(next);
                    old = next;
                    out = out[key];
                }
            }
            saved.set(rows,copy);
            return copy;
        }
        const plain = { M: s => s };
        return { view, active: select, output: (p,rt) => select(p) ? plain : rt };
    }

    // 多语表用字段路径区分相同的原文。单语尾页和各语完全相同的名字仍用原文字面量。
    function bookFields({obj,path,name}, ctx) {
        const prefix = 'dict:' + path + '\0' + obj.start + ':', grouped = new Map(), rows = new Map();
        for (const [signature, key] of ctx.dedupe) {
            if (!signature.startsWith(prefix)) continue;
            const end = signature.indexOf('\0',prefix.length);
            grouped.set(signature.slice(prefix.length,end), [key,signature.slice(end+1)]);
        }
        function collect(node, id, keys) {
            if (node?.type === 'ArrayExpression') {
                node.elements.forEach((v,i) => collect(v,id+'['+i+']',[...keys,i]));
            } else if (node?.type === 'ObjectExpression') {
                for (const p of node.properties) {
                    const k = propKey(p);
                    if (k && k !== '__proto__') collect(p.value,id ? id+'.'+k : k,[...keys,k]);
                }
            } else if (isStr(node) && node.value.trim() && !rows.has(id)) {
                if (name === 'ACK'
                    ? !/^(?:ui\.(?:menu_title|menu_body|crafts)|cats\[\d+\]\.(?:title|intro|entries\[\d+\]\.(?:title|pages\[\d+\](?:\.t)?)))$/.test(id)
                    : !/^(?:ui\.(?:crafts|crafts_body|list_body)|rcats\[\d+\]\.title|names\.[\w:-]+)$/.test(id)) return;
                const text = NS.dedentCode(node.value);
                const [key,source] = grouped.get(id) || [ctx.dedupe.get('script\0' + text),text];
                if (key && ctx.keyFiles.get(key)?.has(path)) rows.set(id,[keys,[[key,source]]]);
                else if (text.includes('\n')) {
                    const parts = text.split(/\r?\n/).map(line => {
                        const k = ctx.dedupe.get('script\0' + line.trim());
                        return [ctx.keyFiles.get(k)?.has(path) ? k : null,line];
                    });
                    if (parts.some(([k]) => k)) rows.set(id,[keys,parts]);
                }
            }
        }
        for (const p of obj.properties) collect(p.value,'',[]);
        return rows.values();
    }

    NS.bindAckBook = function ({file,ack,guide}, ctx, pending, langs, bakeOf) {
        const code = pending.get(file), marker = '// ---- end i18n runtime ----';
        if (!code?.includes(marker) || code.includes('__lfmcBook')) return;
        const tables = new Map();
        // en/pt/es 是原包自带的选项，不能仅因资源包中的默认译名而覆盖玩家的选择。
        const targets = bakeOf ? ['zh_CN'] : [...langs.keys()].filter(l => !/^(?:en|pt|es)(?:_|$)/i.test(l));
        for (const [i,table] of [ack,guide].entries()) for (const [keys,parts] of bookFields(table,ctx)) {
            for (const locale of targets) {
                let translated = false;
                const text = parts.map(([key,source]) => {
                    if (!key) return source;
                    const v = bakeOf ? bakeOf(key) : langs.get(locale).map.get(key)?.replace(/\\n/g,'\n');
                    if (typeof v !== 'string' || !v.trim() || v.trim() === source.trim() || /enigp[QK]|¦[BLR][01]/.test(v)) return source;
                    translated = true;
                    return v;
                }).join('\n');
                if (!translated) continue;
                const id = locale.toLowerCase().replace(/-/g,'_');
                if (!tables.has(id)) tables.set(id,[[],[]]);
                tables.get(id)[i].push([keys,text]);
            }
        }
        if (!tables.size) return;
        const end = code.indexOf(marker), body = code.slice(end + marker.length);
        let ast;
        try { ast = parse(body); } catch { return; }
        const changes = [], slice = n => body.slice(n.start,n.end);
        for (const [i,id] of ['A','G'].entries()) {
            const value = ast.body.flatMap(n => n.declarations || []).find(d => d.id.name === id)?.init?.body;
            if (value?.object?.name !== (i ? 'GUIDE' : 'ACK')) return;
            changes.push([value.start,value.end,'__lfmcBook.view(player,' + slice(value) + ',' + i + ')']);
        }
        // flags 和标题前缀由 JSON UI 读取。改色后的正文与按钮也不能再按成品查一次词典。
        for (const [id,title] of [['listScreen','"enigpK" + left'],['readPages','"enigpQ" + flags + left']]) {
            const fn = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === id);
            if (fn?.params[0]?.name !== 'player') return;
            walk(fn, node => {
                if (node.type !== 'CallExpression') return;
                const target = node.callee.object, arg = node.arguments[0], method = propName(node.callee);
                if (method === 'title' && target.callee?.name === 'ActionFormData' && arg && arg.type === 'ObjectExpression') {
                    changes.push([arg.start,arg.end,'__lfmcBook.active(player) ? ' + title + ' : ' + slice(arg)]);
                } else if (method === 'M' && /^__i18n_*$/.test(target.name)) {
                    changes.push([target.start,target.end,'__lfmcBook.output(player,' + target.name + ')']);
                }
            });
        }
        let updated = body;
        for (const [from,to,value] of changes.sort((a,b) => b[0]-a[0])) {
            updated = updated.slice(0,from) + value + updated.slice(to);
        }
        const init = 'const __lfmcBook = (' + bookReader + ')(' + JSON.stringify([...tables]) + ',' + !!bakeOf + ');\n';
        pending.set(file,code.slice(0,end) + marker + '\n' + init + updated);
    };
    // #434：先核对同一包中两张原始语言表、按玩家选表的函数和附魔菜单的导入。
    // 三者必须成套，不能仅凭 t 或 DISPLAY_NAMES 这个名字替换用户的脚本。
    function enchantLocaleSites(infos) {
        const groups = [];
        const imports = (ast, path, name, alias = name) => ast?.body.some(n =>
            n.type === 'ImportDeclaration' && n.source.value === path && n.specifiers.some(s =>
                s.imported?.name === name && s.local.name === alias));
        const strings = (file, name) => {
            const rows = new Map();
            for (const statement of infos.get(file)?.ast?.body || []) {
                const decl = statement.declaration || statement;
                if (decl.kind !== 'const') continue;
                const node = decl.declarations.find(n => n.id.name === name)?.init;
                if (node?.type !== 'ObjectExpression') continue;
                for (const p of node.properties) {
                    const key = propKey(p);
                    if (!key || p.computed || !isStr(p.value) || rows.has(key)) return new Map();
                    rows.set(key,p.value.value);
                }
            }
            return rows;
        };
        for (const [index, {ast}] of infos) {
            if (!/(?:^|\/)scripts\/langs\/index\.js$/.test(index) ||
                !imports(ast, './locales/en_US.js', 'STR', 'EN') || !imports(ast, './locales/vi_VN.js', 'STR', 'VI')) continue;
            const root = index.slice(0,-'langs/index.js'.length);
            const menu = root + 'ui/enchant_menu.js', catalog = root + 'data/enchant_catalog.js';
            const ui = infos.get(menu)?.ast;
            if (!imports(ui,'../data/enchant_catalog.js','DISPLAY_NAMES') || !imports(ui,'../langs/index.js','t')) continue;
            const choose = ast.body.find(n => n.id?.name === 'dictionary' && n.type === 'FunctionDeclaration');
            const select = choose?.body.body.find(n => n.type === 'ReturnStatement')?.argument;
            const t = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 't')?.declaration;
            if (select?.type !== 'ConditionalExpression' || select.consequent.name !== 'VI' || select.alternate.name !== 'EN' ||
                select.test.type !== 'CallExpression' || propName(select.test.callee) !== 'startsWith' || select.test.arguments[0]?.value !== 'vi' ||
                !choose.body.body.some(n => n.declarations?.some(d => d.id.name === 'locale')) ||
                t?.params?.[0]?.name !== 'player' || t.params[1]?.name !== 'key') continue;
            const en = root + 'langs/locales/en_US.js', labels = strings(en,'STR');
            const names = strings(catalog,'DISPLAY_NAMES');
            if (!names.size || !['ui.stats','menu.slider','confirm.xp','result.cost'].every(k => labels.has(k)) ||
                !labels.get('ui.stats').includes('{lapis}') || !labels.get('menu.slider').includes('{name}')) continue;
            const main = root + 'main.js';
            groups.push({index, menu, en, catalog, labels, names, select,
                main: imports(infos.get(main)?.ast,'./langs/index.js','t') ? main : null});
        }
        return groups;
    }
    NS.enchantLocaleSites = enchantLocaleSites;

    // 等两个源文件都分配到实际键后再选译文，压缩包内的文件顺序不影响结果。
    function routeEnchantLocale(group, ctx, pending, original, lookup) {
        const {index,menu,main,en,catalog,select} = group;
        if (!pending.has(menu) || pending.has(index) ||
            [original,pending.get(menu),pending.get(main)].some(s => s?.includes('__lfmcTC'))) return;
        const parameters = s => (s.match(/\{\w+\}/g) || []).sort().join();
        const collect = (rows, file, scope) => {
            const out = [];
            for (const [id,source] of rows) {
                const k = ctx.dedupe.get(scope(id) + '\u0000' + source);
                if (!k || !ctx.keyFiles.get(k)?.has(file)) continue;
                const text = lookup(k);
                if (typeof text !== 'string' || !text.trim() || text === source ||
                    parameters(source) !== parameters(text)) continue;
                // 预览与结算把失败的名称放进同一数组，还用这两个固定值判断整本书是否不可用。
                if (file === catalog && (text === 'enchantable' || text === 'book')) continue;
                out.push([id,text]);
            }
            return out;
        };
        const labels = collect(group.labels, en, id => 'xdict:script.locales:' + id);
        const names = collect(group.names, catalog, () => 'script');
        if (!labels.length && !names.length) return;
        const chinese = 'const __lfmcTCChinese = l => /^zh(?:[-_]cn|[-_]hans(?:[-_]cn)?)?$/i.test(l || "");\n';
        const dictionary = '// ---- i18n runtime (auto-generated) ----\n' + chinese +
            'const __lfmcTCWords = Object.fromEntries(' + JSON.stringify(labels) + ');\n// ---- end i18n runtime ----\n' +
            original.slice(0,select.start) + '__lfmcTCChinese(locale) ? __lfmcTCWords : ' + original.slice(select.start);

        // 替换已核实的读操作，按本次表单的玩家选择展示名。费用、等级和冲突判断继续使用原始 id。
        for (const file of [menu, main]) {
            const code = pending.get(file);
            if (!code) continue;
            const marker = '// ---- end i18n runtime ----', start = code.indexOf(marker);
            if (start < 0) continue;
            const body = code.slice(start + marker.length), changes = [];
            let ast;
            try { ast = parse(body); } catch { continue; }
            const edit = (n,v) => changes.push([n.start,n.end,v]);
            const append = (n,v) => changes.push([n.end,n.end,v]);
            const desired = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'buildDesired');
            const enclosing = node => {
                let fn = node.parent;
                while (fn && fn.type !== 'FunctionDeclaration') fn = fn.parent;
                return fn;
            };
            const localizedLines = node => {
                const fn = enclosing(node);
                return fn?.params[0]?.name === 'player' && ['reportResult','showConfirm'].includes(fn.id?.name);
            };
            const uses = [], calls = [];
            const isCall = (n,name) => n?.type === 'CallExpression' && n.callee.name === name;
            const local = v => isCall(v,'t') && v.arguments[0]?.name === 'player' && group.labels.has(v.arguments[1]?.value);
            let rt;
            walk(ast, node => {
                // 已经选过语言的成品不能再拿物品名或插值结果去做第二次字典匹配。
                if (node.type === 'CallExpression' && /^__i18n_*$/.test(node.callee.object?.name)) {
                    const method = propName(node.callee), [first, second] = node.arguments;
                    const translated = method === 'BL' && first?.name === 'player' && local(second);
                    const message = method === 'M' && first?.type === 'CallExpression' &&
                        (propName(first.callee) === 'BL' && local(first.arguments[1]) ||
                         propName(first.callee) === 'join' && first.callee.object?.name === 'lines' &&
                         first.arguments[0]?.value === '\n' && localizedLines(node));
                    if (translated || message) {
                        rt = node.callee.object.name;
                        edit(node.callee.object, '__lfmcTCOutput(player)');
                    }
                }
                if (file !== menu || !names.length) return;
                const read = node.type === 'MemberExpression' && node.object.name === 'DISPLAY_NAMES' &&
                    node.computed && node.property.name === 'id' && node.parent.operator === '??' &&
                    node.parent.left === node && node.parent.right.name === 'id';
                if (!read && !isCall(node,'buildDesired')) return;
                const fn = enclosing(node);
                if (!fn) return;
                if (read && fn === desired) uses.push(node);
                else if (fn.params[0]?.name === 'player' &&
                    ['showConfirm','openEnchantMenu','executeEnchants'].includes(fn.id?.name)) {
                    if (read) edit(node, '__lfmcTCName(player,id)');
                    else calls.push(node);
                }
            });
            let prefix = chinese + 'const __lfmcTCActive = p => __lfmcTCChinese(p?.clientSystemInfo?.locale);\n';
            if (rt) prefix += 'const __lfmcTCPlain = { BL: (p,s) => s, M: s => s };\n' +
                'const __lfmcTCOutput = p => __lfmcTCActive(p) ? __lfmcTCPlain : ' + rt + ';\n';
            if (file === menu && names.length) {
                if (uses.length && desired.params.length === 3 && calls.length === 1 && calls[0].arguments.length === 3) {
                    append(desired.params[2], ', __lfmcTCPlayer');
                    append(calls[0].arguments[2], ', player');
                    for (const n of uses) edit(n, '__lfmcTCName(__lfmcTCPlayer,id)');
                }
                prefix += 'const __lfmcTCNames = new Map(' + JSON.stringify(names) + ');\n' +
                    'const __lfmcTCName = (p,id) => (__lfmcTCActive(p) ? __lfmcTCNames.get(id) : null) ?? DISPLAY_NAMES[id];\n';
            }
            if (!changes.length) continue;
            let updated = body;
            for (const [from,to,value] of changes.sort((a,b) => b[0]-a[0])) {
                updated = updated.slice(0,from) + value + updated.slice(to);
            }
            pending.set(file,code.slice(0,start + marker.length) + '\n' + prefix + updated);
        }
        pending.set(index,dictionary);
    }
    NS.routeEnchantLocale = routeEnchantLocale;

    /**
     * 包作者自己的“按玩家语言返回纯文字”函数：localizeText(player, text) 这类。
     * 函数体里读 player.clientSystemInfo（或调用了这样的函数）、至少两个参数、有返回值。
     * 它只认作者加过的几种语言；调用处外面再套 BL(player, …)，其他语言按转换时写入的译文换掉。
     * @returns {Set<string>} 函数名
     */
    function collectLocalizers(infos) {
        const fns = [];   // { name, node, aware, calls:Set }
        for (const info of infos.values()) {
            if (!info || !info.ast) continue;
            walk(info.ast, (n) => {
                let name = null, f = null;
                if (n.type === 'FunctionDeclaration' && n.id) { name = n.id.name; f = n; }
                else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && /Function/.test(n.init.type)) { name = n.id.name; f = n.init; }
                if (!f) return;
                let aware = false, ret = false;
                const calls = new Set();
                walk(f.body, (x) => {
                    if (x.type === 'MemberExpression' && !x.computed && x.property && x.property.name === 'clientSystemInfo') aware = true;
                    if (x.type === 'CallExpression' && x.callee.type === 'Identifier') calls.add(x.callee.name);
                    if (x.type === 'ReturnStatement' && x.argument) ret = true;
                });
                if (f.type === 'ArrowFunctionExpression' && f.body.type !== 'BlockStatement') ret = true;
                fns.push({ name, f, aware, ret, calls });
            });
        }
        // 只认两种：函数体里直接读 clientSystemInfo，或直接调用了“读 clientSystemInfo 并返回”的取语言函数
        const getters = new Set(fns.filter(x => x.aware && x.ret).map(x => x.name));
        const out = new Set();
        for (const x of fns) {
            if (!x.ret || x.f.params.length < 2 || x.f.params[0].type !== 'Identifier') continue;
            if (!(x.aware || [...x.calls].some(c => getters.has(c)))) continue;
            if (!/locali[sz]|translat|^(t|tr|_t|i18n)$|lang|text/i.test(x.name)) continue;
            if (/^(send|show|open|play|set|apply|register|give|spawn|run|is|has)/i.test(x.name)) continue;
            out.add(x.name);
        }
        return out;
    }
    NS.collectLocalizers = collectLocalizers;
    NS.collectParamTexts = collectParamTexts;
    NS.collectAsciiPacketTexts = collectAsciiPacketTexts;
    NS.collectCrossFileDicts = collectCrossFileDicts;
    NS.SCRIPT_SINKS = SINKS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
