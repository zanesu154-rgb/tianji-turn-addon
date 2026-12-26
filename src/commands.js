/* ================================================================
 *  commands.js —— 命令文本处理
 *   title  <目标> title|subtitle|actionbar <文本>  →  titleraw ... {"rawtext":[{"translate":...}]}
 *   tellraw / titleraw 的 JSON                     →  text 节点改为 translate（保留 with/score/selector）
 *   say / tell / msg / w      →  按选项转为 tellraw / titleraw（默认 tellraw）
 *   me / scoreboard 显示名    →  无法本地化，只记录到报告
 * ================================================================ */
(function (root) {
    'use strict';
    const NS = root.AddonI18n;

    /** 从 i 开始读取一个命令目标（选择器 / 引号名字 / 普通名字），返回结束位置 */
    function readTarget(s, i, blockStates = false, requireEnd = false) {
        if (s[i] === '@' || (blockStates && s[i] === '[')) {
            if (s[i] === '@') i++;
            while (i < s.length && /[A-Za-z_]/.test(s[i])) i++;
            let j = i;
            while (j < s.length && /\s/.test(s[j])) j++;
            if (s[j] === '[') {
                i = j;
                let depth = 0, inStr = false;
                for (; i < s.length; i++) {
                    const c = s[i];
                    if (inStr) {
                        if (c === '\\') { i++; continue; }
                        if (c === '"') inStr = false;
                        continue;
                    }
                    if (c === '"') inStr = true;
                    else if (c === '[' || c === '{') depth++;
                    else if (c === ']' || c === '}') {
                        depth--;
                        if (depth === 0) { i++; break; }
                    }
                }
                if (requireEnd && depth) return -1;
            }
            return i;
        }
        if (s[i] === '"') {
            i++;
            while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; i++; }
            return i + 1;
        }
        while (i < s.length && !/\s/.test(s[i])) i++;
        return i;
    }

    function skipWs(s, i) {
        while (i < s.length && /\s/.test(s[i])) i++;
        return i;
    }

    function readWord(s, i) {
        const st = i;
        while (i < s.length && !/\s/.test(s[i])) i++;
        return [s.substring(st, i), i];
    }

    // #429：旧版 execute 没有 run。先读完整目标和三个坐标，避免把台词里的 run 当成分隔符。
    const POSITION = /^(?:[~^]|[~^]?[+-]?(?:\d+(?:\.\d*)?|\.\d+))$/;
    function legacyStart(cmd, i) {
        const target = skipWs(cmd, i);
        const end = readTarget(cmd, target, false, true);
        if (end <= target || !/\s/.test(cmd[end] || '')) return -1;
        const name = cmd.slice(target, end);
        if (name[0] === '@') {
            if (!/^@(?:[aeprsvnc]|initiator)(?:\s*\[|$)/i.test(name)) return -1;
        } else if (name[0] !== '"') {
            if (!/^\w+$/.test(name) || /^(as|at|in|align|anchored|positioned|rotated|facing|if|unless|run)$/i.test(name)) return -1;
        }
        i = end;
        let local = 0;
        for (let n = 0; n < 3; n++) {
            const [coord, next] = readWord(cmd, skipWs(cmd, i));
            if (!POSITION.test(coord)) return -1;
            if (coord[0] === '^') local++;
            i = next;
        }
        return local === 0 || local === 3 ? skipWs(cmd, i) : -1;
    }

    function commandLocation(cmd) {
        let i = skipWs(cmd, 0), legacy = false;
        if (cmd[i] === '/') i++;
        for (let guard = 0; guard < 20; guard++) {
            const [w, end] = readWord(cmd, i);
            if (w.toLowerCase() !== 'execute') return { start: i, legacy };
            const old = legacyStart(cmd, end);
            if (old >= 0) {
                legacy = true;
                i = old;
                if (cmd[i] === '/') i++;
                continue;
            }
            // 在 execute 里找 run（跳过选择器方括号和引号）
            let depth = 0, inStr = false, found = -1;
            for (let j = i + 7; j < cmd.length; j++) {
                const c = cmd[j];
                if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
                if (c === '"') { inStr = true; continue; }
                if (c === '[' || c === '{') depth++;
                else if (c === ']' || c === '}') depth--;
                else if (depth === 0 && /\s/.test(cmd[j - 1] || ' ') && cmd.startsWith('run', j) && /\s/.test(cmd[j + 3] || '')) {
                    found = j + 3;
                    break;
                }
            }
            if (found < 0) return null;
            i = skipWs(cmd, found);
            if (cmd[i] === '/') i++;
        }
        return null;
    }

    function findCommandStart(cmd) {
        return commandLocation(cmd)?.start ?? -1;
    }

    // #229: "as" changes the sender only as an execute clause. Skip the
    // arguments of other clauses, including names, objectives and selectors.
    function executesAsEntity(prefix) {
        let i = 0;
        const next = () => {
            const start = skipWs(prefix, i);
            i = readTarget(prefix, start, true);
            return prefix.slice(start, i).toLowerCase();
        };
        const skip = count => { for (let n = 0; n < count; n++) next(); };
        while (i < prefix.length) {
            const clause = next();
            if (clause === 'execute' || clause === '/execute' || clause === 'run') continue;
            if (clause === 'as') return !!next();
            if (['at','in','align','anchored'].includes(clause)) next();
            else if (clause === 'positioned') skip(next() === 'as' ? 1 : 2);
            else if (clause === 'rotated') skip(2);
            else if (clause === 'facing') skip(3);
            else if (clause === 'if' || clause === 'unless') {
                const condition = next();
                if (condition === 'entity') next();
                else if (condition === 'block') {
                    skip(4);
                    if (prefix[skipWs(prefix,i)] === '[') next();
                } else if (condition === 'blocks') skip(10);
                else if (condition === 'score') {
                    skip(2);
                    skip(next() === 'matches' ? 1 : 2);
                } else return false;
            } else return false;
        }
        return false;
    }

    function markForJson(text) {
        // 从纯文本搬进 JSON 字符串的占位符需要 JSON 转义
        return text.replace(/(\d+)/g, '$1');
    }


    /**
     * say 文本 → tellraw / titleraw。
     *  - 消息里的选择器（@p、@a[…]）保留为 selector，作为翻译参数 %1$s …
     *  - tellraw 保留 say 的“[发送者] ”前缀；发送者默认为执行者 @s，命令方块传入它的名字
     */
    // 消息里的选择器（say / title 的文字会把它换成实体名）："@s，起来！"、"@p[r=5]"；邮箱一类的 a@pack 不算
    const SEL_RE = /@(?:[aeprsvn](?![\w])(?:\[[^\]]*\])?|initiator\b)/g;
    // #354: 旧版只给选择器编号，正文中的脚本实参仍是内部标记。
    // 修正后才变成同文的命令需要分开，原本共享的正常命令仍然共用译文。
    const commandBase = key => key.replace(/_[1-9]\d*$/, '');
    function commandPlayback(ctx, base, text, value, slots, meta, dynamic) {
        const local = 'command:' + base, id = base + '\0' + value;
        const history = ctx.commandHistory?.size && [...ctx.commandHistory].filter(([k]) => commandBase(k) === base);
        const variants = ctx.alignPlan?.get('#commandVariants');
        let count = 0;
        const prior = dynamic && text.replace(/%/g, '%%').replace(SEL_RE, () => `%${++count}$s`);
        const old = dynamic ? (count ? prior : text) : value;
        const titleId = variants?.get(id)?.has(value) ? id : base + '\0' + old;
        const sharedTitle = meta.title && ctx.alignPlan?.get('#sharedTitles')?.get(titleId);
        if (sharedTitle) {
            meta.scope = sharedTitle.scope;
            if (!sharedTitle.key) return { separate:true };
            return { key:sharedTitle.key, old:value, value };
        }
        // 只在选择器内部插值时旧原文不变，照常认领。同一旧式原文若只在
        // 一个脚本下有历史，另一脚本不能因此占用自己的下一条正常译文。
        if (old !== value) {
            const aliases = ctx.commandAliases ||= new Map();
            const shared = ctx.dedupe.get('command\0' + value);
            if (!history?.length && aliases.has(old)) {
                meta.scope = aliases.get(old);
            } else if (!history?.length && ctx.commandHistory?.size && (ctx.seriesLog ||
                [...variants || []].some(([k, forms]) => k.endsWith('\0' + value) && forms.has(old)))) {
                // 旧键所属的脚本还没处理到，先独立分配。
                meta.scope = local;
                return { separate: true };
            } else if (ctx.dedupe.has(local + '\0' + value) || !shared || commandBase(shared) !== base) {
                meta.scope = local;
            }
            if (!aliases.has(old)) aliases.set(old, meta.scope);
        }
        // #371: 按实际去重范围记录各脚本的标题；不同写法的插值即使原文
        // 相同也可能各有译稿。旧版带内部标记的行仍由 #354 核对。
        if (meta.title && ctx.seriesLog && (old === value || !ctx.commandHistory?.size)) {
            const titles = ctx.commandTitles ||= new Map();
            if (!titles.has(base)) titles.set(base, new Map());
            const current = titles.get(base), token = meta.scope + '\0' + value;
            if (!current.has(token)) current.set(token, new Set());
            current.get(token).add(titleId);
        }
        if (!history?.length) return;
        if (ctx.seriesLog) {
            const seen = ctx.commandVariants ||= new Map();
            const forms = seen.get(id) || new Set();
            // 仅中文时按正常命令原有的出现次序对齐，不能让先出现的插值改变其位置。
            if (old === value && !forms.has(value)) seen.delete(id);
            seen.set(id, forms.add(old));
        }
        const forms = variants?.get(id);
        const clean = NS.toLangValue(value);
        const english = history[0][1].english;
        const exact = english && [...english].filter(([k, v]) => commandBase(k) === base &&
            v === clean && ctx.prevKeys.has(k) && ctx.existingValues.has(k));
        // 同文的正常命令已有唯一原文，或仅中文时当前脚本另有同文正常
        // 命令，让它们共同认领正常行。标记旧稿保留并提示核对。
        if (exact?.length === 1 && !ctx.referenced.has(exact[0][0])) {
            if (forms?.has(value)) meta.scope = 'command';
            return;
        }
        if (!english && forms?.has(value)) {
            // 新增一个同文选择器时，唯一的正常旧行可能属于下一句。
            // 只有同系列的正常行数量和全部参数编号逐行吻合时才可按原序复用。
            const current = [...variants].filter(([k, forms]) =>
                k.startsWith(base + '\0') && forms.has(k.slice(base.length + 1)));
            const signature = v => (v.match(/%[1-9]\d*\$s/g) || []).sort().join(',');
            const index = k => k === base ? 0 : Number(k.slice(base.length + 1));
            const previous = [...ctx.prevKeys].filter(k => commandBase(k) === base &&
                ctx.existingValues.has(k)).sort((a,b) => index(a) - index(b));
            if (current.length === previous.length &&
                current.every(([k], i) => [...ctx.existingValues.get(previous[i])].every(v =>
                    signature(v) === signature(k.slice(base.length + 1))))) {
                const key = previous[current.findIndex(([k]) => k === id)];
                if (!ctx.referenced.has(key)) {
                    meta.scope = 'command';
                    return { key, old:value, value };
                }
            }
        }
        if (old === value && !(forms?.size > 1)) return;

        // 无法证实的旧稿不能进入默认顺序认领，否则可能借走下一条的译文。
        meta.scope = local;
        const separate = { separate: true };
        const hits = history.filter(([, row]) => row.source === NS.toLangValue(old));
        if (hits.length !== 1 || exact?.length || forms?.size > 1) return separate;
        const [key, { rows }] = hits[0];
        if (ctx.referenced.has(key) || ctx.entries.has(key)) return separate;
        for (const [other, row] of history) {
            if (!row.source?.match(NS.SENTINEL_RE)) continue;
            let index = 0;
            const normalized = row.source.replace(/%%|%\d+\$s|\ue000\d+\ue001/g,
                token => token === '%%' ? token : `%${++index}$s`);
            // 旧版在嵌套选择器中可能过早截断。多出的语法不能当译文迁移。
            if (other === key ? count && normalized !== clean : normalized === clean) return separate;
        }
        const repairs = new Map([[NS.toLangValue(old), clean]]), numbered = new Set(slots.values());
        for (const row of rows) {
            if (row === NS.toLangValue(old)) continue;
            // 手工修正过的译文必须拥有完整的新编号，不能按旧编号猜测。
            const marked = row.match(NS.SENTINEL_RE);
            const seen = new Set();
            let valid = true;
            const next = row.replace(/%%|%(?:\d+\$)?[a-zA-Z]|%\d+|\ue000\d+\ue001|[\ue000-\ue005]/g, token => {
                if (token === '%%') return token;
                if (!(marked ? slots : numbered).has(token) || seen.has(token)) valid = false;
                seen.add(token);
                return slots.get(token) || token;
            });
            if (!valid || seen.size !== slots.size) return separate;
            if (marked) repairs.set(row, next);
        }
        ctx.claimed.delete(key);
        return { key, old, value, repairs };
    }

    const ARG_RE = new RegExp(SEL_RE.source + '|' + NS.SENTINEL_RE.source + '|%', 'g');
    // 正文选择器可能包含 hasitem=[…] 或带 ] 的引号名。先读完整个
    // 选择器，内部插值仍属于它，不单独占用翻译参数。
    function commandArguments(text, replace) {
        let pos = 0, out = '', match;
        ARG_RE.lastIndex = 0;
        while ((match = ARG_RE.exec(text))) {
            const token = match[0];
            if (token.startsWith('@') && (token.includes('[') || text[ARG_RE.lastIndex] === '[')) {
                const end = readTarget(text, match.index, false, true);
                if (end < 0) return null;
                ARG_RE.lastIndex = end;
            }
            out += text.slice(pos, match.index) + replace(text.slice(match.index, ARG_RE.lastIndex));
            pos = ARG_RE.lastIndex;
        }
        return out + text.slice(pos);
    }

    function convertSay(text, target, mode, ctx, baseKey, meta, sender, isMe) {
        const sels = [];
        const dynamic = baseKey.startsWith('script.') && text.match(NS.SENTINEL_RE);
        const slots = dynamic && ctx.commandHistory?.size ? new Map() : null;
        let selectors = 0;
        // 选择器优先，内部插值只做 JSON 转义。所有参数按原文顺序求值。
        const value = dynamic ? commandArguments(text, m => {
            if (m === '%') return '%%';
            const selector = m[0] === '@';
            sels.push(selector ? { selector: markForJson(m) } : { text: markForJson(m) });
            const slot = `%${sels.length}$s`;
            slots?.set(selector ? `%${++selectors}$s` : m, slot);
            return slot;
        }) : text.replace(/%/g, '%%').replace(SEL_RE, (m) => { sels.push({ selector: m }); return `%${sels.length}$s`; });
        if (value === null) return null;
        const literal = value.replace(/%\d+\$s/g, ' ');
        if (!NS.looksLikeText(literal) && !NS.isShownText(literal)) return null;
        const finalValue = sels.length ? value : text;
        const playback = sels.length && baseKey.startsWith('script.') &&
            commandPlayback(ctx, baseKey, text, finalValue, slots, meta, dynamic);
        const family = playback?.separate ? baseKey + '_args' : baseKey;
        const key = ctx.alloc(family, finalValue, playback?.key ? { ...meta, playback } : meta);
        if (playback?.repairs) {
            ctx.claimed.add(playback.key);
            const override = ctx.sourceOverride.get(key);
            if (key === playback.key && override) {
                override.commandValues = playback.repairs;
                // 预演要收齐同文的所有旧式写法，不能在遇到第一条时删掉索引。
                if (!ctx.seriesLog) ctx.commandHistory.delete(key);
            }
        }
        const node = sels.length ? { translate: key, with: { rawtext: sels } } : { translate: key };
        const message = cmd => dynamic ? { cmd, literalArgs: true } : { cmd };
        const who = (typeof sender === 'function' ? sender() : sender) || { selector: '@s' };
        if (mode === 'tellraw') {
            // /me 的格式是“* 发送者 消息”
            const head = isMe ? [{ text: '* ' }, who, { text: ' ' }] : [{ text: '[' }, who, { text: '] ' }];
            return message(`tellraw ${target} ${JSON.stringify({ rawtext: [...head, node] })}`);
        }
        const sub = mode === 'actionbar' || mode === 'subtitle' ? mode : 'title';
        return message(`titleraw ${target} ${sub} ${JSON.stringify({ rawtext: [node] })}`);
    }

    /**
     * 处理一条命令。
     * @returns {{cmd: string, changed: boolean, literalArgs?: boolean}}
     */
    function translateCommand(cmd, ctx, baseKey, file, opts = {}) {
        if (typeof cmd !== 'string' || !cmd.trim()) return { cmd, changed: false };
        const location = commandLocation(cmd);
        if (!location) return { cmd, changed: false };
        const { start, legacy } = location;

        const prefix = cmd.substring(0, start);
        const [kwRaw, afterKw] = readWord(cmd, start);
        const kw = kwRaw.toLowerCase();
        if (legacy && kw !== 'say') return { cmd, changed: false };
        const meta = { file, kind: 'command', scope: 'command', punct: true };   // 命令里的文字都是显示给玩家的，"???"、"Spawnpoint_Save" 这类也翻译

        if (kw === 'title') {
            meta.title = true;
            const tStart = skipWs(cmd, afterKw);
            const tEnd = readTarget(cmd, tStart);
            const sStart = skipWs(cmd, tEnd);
            const [sub, sEnd] = readWord(cmd, sStart);
            if (!['title', 'subtitle', 'actionbar'].includes(sub.toLowerCase())) return { cmd, changed: false };
            const textStart = skipWs(cmd, sEnd);
            const text = cmd.substring(textStart).replace(/\s+$/, '');
            if (!text || text.startsWith('{')) return { cmd, changed: false };
            // title 的文字和 say 一样会把选择器换成实体名：@s 等改成 selector 参数，不能写死进 lang
            SEL_RE.lastIndex = 0;
            if (SEL_RE.test(text)) {
                SEL_RE.lastIndex = 0;
                const r = convertSay(text, cmd.substring(tStart, tEnd), sub.toLowerCase(), ctx, baseKey, meta);
                if (!r) return { cmd, changed: false };
                return { ...r, cmd: prefix + r.cmd, changed: true };
            }
            // 仅中文时要按整组正常命令对齐，静态标题也占一个位置。
            if (baseKey.startsWith('script.') &&
                (ctx.commandHistory?.size || ctx.seriesLog || ctx.alignPlan?.has('#sharedTitles'))) {
                let index = 0;
                const value = text.match(NS.SENTINEL_RE)
                    ? NS.pctArgs(text).replace(NS.SENTINEL_RE, () => `%${++index}$s`) : text;
                const playback = commandPlayback(ctx, baseKey, text, value, null, meta, false);
                if (playback?.separate) baseKey += '_args';
                else if (playback) meta.playback = playback;
            }
            const parts = ctx.rawParts(markForJson(text), baseKey, meta);
            if (!parts) return { cmd, changed: false };
            const out = `${prefix}titleraw ${cmd.substring(tStart, tEnd)} ${sub} ${JSON.stringify({ rawtext: parts })}`;
            return { cmd: out, changed: true };
        }

        if (kw === 'tellraw' || kw === 'titleraw') {
            const tStart = skipWs(cmd, afterKw);
            const tEnd = readTarget(cmd, tStart);
            let jsonStart = skipWs(cmd, tEnd);
            let head = cmd.substring(0, jsonStart);
            if (kw === 'titleraw') {
                const [sub, sEnd] = readWord(cmd, jsonStart);
                if (!['title', 'subtitle', 'actionbar'].includes(sub.toLowerCase())) return { cmd, changed: false };
                jsonStart = skipWs(cmd, sEnd);
                head = cmd.substring(0, jsonStart);
            }
            const jsonText = cmd.substring(jsonStart).trim();
            let data;
            try { data = JSON.parse(jsonText); } catch (e) { data = undefined; }
            if (data && typeof data === 'object') {
                // 旧版把 /say 转成的 tellraw：[{"text":"["},{"text":"发送者"},{"text":"] "},…] → 发送者用 world.sender 键（同名共用）
                let senderChanged = false;
                const rt = data.rawtext;
                if (Array.isArray(rt) && rt.length >= 4 && rt[0] && rt[0].text === '[' && rt[2] && rt[2].text === '] ' && rt[1] && Object.keys(rt[1]).length === 1
                    && typeof rt[1].text === 'string' && rt[1].text !== '@' && NS.hasLetters(NS.stripFormatting(rt[1].text)) && /\.command\.[^.]+$/.test(baseKey)) {
                    rt[1] = { translate: ctx.alloc(baseKey.replace(/\.command\.[^.]+$/, '.sender'), rt[1].text, meta) };
                    senderChanged = true;
                }
                if (kw === 'tellraw') meta.tellraw = true;
                if (!ctx.processRawMessage(data, baseKey, meta) && !senderChanged) return { cmd, changed: false };
                return { cmd: head + JSON.stringify(data), changed: true };
            }
            // JSON 不合法（比如模板字符串把结构拆开了）→ 只替换完整的 "text":"..." 字面量
            let changed = false;
            const replaced = jsonText.replace(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g, (all, raw) => {
                let value;
                try { value = JSON.parse(`"${raw}"`); } catch (e) { return all; }
                if (/[-]/.test(value)) return all;
                const parts = ctx.rawParts(value, baseKey, meta);
                if (!parts || parts.length !== 1 || !parts[0].translate) return all;
                changed = true;
                return `"translate":${JSON.stringify(parts[0].translate)}`;
            });
            return changed ? { cmd: head + replaced, changed: true } : { cmd, changed: false };
        }

        // ---- say / tell / msg / w：按选项转换成 tellraw / titleraw，否则只记录 ----
        if (kw === 'say' || kw === 'me' || kw === 'tell' || kw === 'msg' || kw === 'w') {
            const isTell = kw !== 'say' && kw !== 'me';
            const tStart = skipWs(cmd, afterKw);
            const tEnd = isTell ? readTarget(cmd, tStart) : tStart;
            const target = isTell ? cmd.substring(tStart, tEnd) : '@a';
            const text = cmd.substring(skipWs(cmd, tEnd)).replace(/\s+$/, '');
            const mode = ctx.sayMode || 'keep';
            const sender = legacy || (kw === 'say' && mode === 'tellraw' && opts.sender && executesAsEntity(prefix))
                ? undefined : opts.sender;
            const conv = mode !== 'keep' ? convertSay(text, target, mode, ctx, baseKey, meta, sender, kw === 'me') : null;
            if (conv) return { ...conv, cmd: prefix + conv.cmd, changed: true };
            if (NS.looksLikeText(text) || NS.isShownText(text)) ctx.report(file, `/${kw}`, text, `${kw} 命令不支持翻译键（可在选项中设置转换为 tellraw / titleraw）`);
            return { cmd, changed: false };
        }
        if (kw === 'scoreboard') {
            const m = /^scoreboard\s+objectives\s+add\s+\S+\s+\S+\s+(.+)$/i.exec(cmd.substring(start));
            if (m && NS.looksLikeText(m[1])) ctx.report(file, '/scoreboard objectives add', m[1].replace(/^"|"$/g, ''), '计分板显示名不支持翻译键');
        }
        return { cmd, changed: false };
    }

    /** 粗略判断一个字符串是不是命令（用于动画、脚本里的字符串） */
    // 区分大小写：玩家文本一般首字母大写或是中文，不会误判
    const STRONG_COMMANDS = /^\/?(execute|title|titleraw|tellraw|say|scoreboard|effect|tp|teleport|summon|playsound|particle|setblock|structure|gamemode|gamerule|replaceitem|enchant|xp|stopsound|playanimation|scriptevent|tickingarea|inputpermission|spawnpoint|dialogue|camerashake|testfor|clone|weather|difficulty)\s+\S/;
    // 这些词也是常见英文单词，必须带 / 或后面跟选择器才算命令
    const WEAK_COMMANDS = /^(?:\/(say|tell|msg|w|me|tag|give|clear|kill|fill|function|event|camera|damage|ride|loot|music|fog|hud|time|list|op|kick|schedule|place)\s|(tell|msg|w|tag|give|clear|kill|event|camera|damage|ride|loot)\s+[@"])/;

    // 所有命令名（小写）。后面跟着坐标 / 数字 / 选择器 / 命名空间 ID 时一定是命令
    const ALL_COMMANDS = /^\/?(execute|title|titleraw|tellraw|say|tell|msg|w|me|scoreboard|tag|give|clear|effect|tp|teleport|summon|kill|function|playsound|particle|setblock|fill|clone|structure|gamemode|gamerule|event|dialogue|camera|camerashake|replaceitem|enchant|xp|weather|time|difficulty|spawnpoint|setworldspawn|inputpermission|ability|music|stopsound|playanimation|damage|ride|loot|schedule|scriptevent|tickingarea|fog|hud|testfor|testforblock|testforblocks|place|spreadplayers|recipe|alwaysday|mobevent|volumearea|transfer|locate|op|deop|kick|list)\s+(.*)$/s;
    const AMBIGUOUS = /^(say|tell|w|me|tag|give|clear|kill|fill|event|camera|music|damage|ride|loot|time|list|place|op|kick|schedule|function|enchant|weather|difficulty|recipe|transfer|locate|hud|fog|ability|clone|structure|effect)$/;
    // 第一个参数是子命令关键字、后面还跟着命令参数时也是命令
    const SUBCOMMANDS = {
        event: /^entity$/, loot: /^(spawn|give|insert|replace)$/, time: /^(set|add|query)$/, music: /^(play|queue|stop|volume)$/,
        fog: /^(push|pop|remove)$/, schedule: /^(on_area_loaded|delay|clear)$/, place: /^(structure|feature|featurerule|jigsaw)$/,
        structure: /^(save|load|delete)$/, recipe: /^(give|take)$/, locate: /^(structure|biome)$/, ride: /^@/, damage: /^@/,
        camera: /^@/, hud: /^@/, ability: /^@/, transfer: /^@/,
    };
    const ARG_TOKEN = /(^|\s)(~|\^|-?\d|@[aeprsvn]\b|[a-z0-9_]+:[a-z0-9_]|"[^"]*"\s|true\b|false\b)/;

    function looksLikeCommand(s) {
        if (typeof s !== 'string') return false;
        const t = s.trim();
        if (STRONG_COMMANDS.test(t) || WEAK_COMMANDS.test(t)) return true;
        // function 文件路径：function ants_spawner1、/function quests/start
        if (/^\/?function\s+[\w./-]+$/.test(t) && /[_\/\d]|[a-z][A-Z]|^[a-z]+$/.test(t.split(/\s+/)[1])) return true;
        const m = ALL_COMMANDS.exec(t);
        if (!m) return false;
        // 子命令关键字：event entity …、camera @s set …、loot spawn …、time set …
        const first = m[2].split(/\s+/)[0];
        const sub = SUBCOMMANDS[m[1].replace(/^\//, '')];
        if (sub && sub.test(first) && ARG_TOKEN.test(m[2].slice(first.length))) return true;
        // time set night、music play music.stinger.xxx：子命令后面是时间名或带点 / 下划线的 ID
        if (sub && sub.test(first)) {
            const rest = m[2].slice(first.length).trim().split(/\s+/);
            if (rest[0] && rest.every(w => /^[a-z0-9_.:\-]+$/.test(w)) && (/[._:]/.test(rest[0]) || /^(day|night|noon|midnight|sunrise|sunset)$/.test(rest[0]))) return true;
        }
        // 同时是英文单词的命令名：要求第一个参数就像命令参数（避免 "list of items: 3 swords"）
        if (AMBIGUOUS.test(m[1])) return ARG_TOKEN.test(first + ' ');
        return ARG_TOKEN.test(m[2]);
    }

    /**
     * 实体改名后同步命令里的选择器：@e[name=旧名]、@e[name="旧 名"]、@e[name=!旧名]，
     * 也处理 JSON 字符串里转义过的 name=\"旧 名\"
     * @param {string} text
     * @param {Map<string,string>} renames 旧名 → 新名
     * @returns {{ text: string, n: number }}
     */
    function renameSelectorNames(text, renames) {
        if (!renames || !renames.size || typeof text !== 'string') return { text, n: 0 };
        const hasSel = text.indexOf('name') >= 0 && text.indexOf('@') >= 0, hasSummon = /\bsummon\s/i.test(text);
        if (!hasSel && !hasSummon) return { text, n: 0 };
        let n = 0;
        const quote = (nv, q, esc) => (q || /[\s,\]=!"@\[]/.test(nv) || /[^\x21-\x7e]/.test(nv) ? (esc ? `\\"${nv}\\"` : `"${nv}"`) : nv);
        // summon 生成的实体名：summon <类型> <名字> [坐标] 或 summon <类型> [坐标] [朝向] [生成事件] <名字>
        // 只改名字参数，不然 @e[name=新名] 找不到后来生成的实体
        const summonFix = (src) => src.replace(/(?<!"(?:text|translate)"\s*:\s*\\?")(?<=^|[\s/"'`\[,(])(summon\s+[\w:.-]+)((?:[ \t]+(?:\\"(?:[^"\\\n]|\\[^"])*\\"|"[^"\n]*"|@[aeprsvc]\s*\[[^\]\n]*\]|[^\s"\\]+))*)/gi, (all, head, rest) => {
            const toks = [];
            rest.replace(/([ \t]+)(\\"(?:[^"\\\n]|\\[^"])*\\"|"[^"\n]*"|@[aeprsvc]\s*\[[^\]\n]*\]|[^\s"\\]+)/g, (m, sp, tk) => { toks.push([sp, tk]); return m; });
            const coord = (t) => /^(?:[~^]?-?\d*\.?\d*)+$/.test(t) && /[~^\d]/.test(t);
            const cand = toks.map((t, i) => i).filter(i => { const t = toks[i][1]; return !coord(t) && !/^facing$/i.test(t) && !t.startsWith('@'); });
            if (!cand.length) return all;
            let at = -1;
            if (cand[0] === 0) at = 0;                      // summon <类型> <名字> [坐标]
            else if (cand.length >= 2) at = cand[cand.length - 1];   // …… <生成事件> <名字>
            if (at < 0) return all;
            const tk = toks[at][1], esc = tk.startsWith('\\"'), q = esc || tk.startsWith('"');
            const raw = esc ? tk.slice(2, -2) : q ? tk.slice(1, -1) : tk;
            if (!renames.has(raw)) return all;
            n++;
            toks[at][1] = quote(renames.get(raw), q, esc);
            return head + toks.map(([sp, t]) => sp + t).join('');
        });
        text = hasSummon ? summonFix(text) : text;
        if (!hasSel) return { text, n };
        const out = text.replace(/(@[aeprsvc]\s*\[)([^\]]*)\]/g, (all, head, body) => {
            const nb = body.replace(/(\bname\s*=\s*!?\s*)(\\"(?:[^"\\]|\\[^"])*\\"|"(?:[^"\\]|\\.)*"|[^,\]]*)/g, (m, pre, val) => {
                const esc = val.startsWith('\\"');
                const q = esc || val.startsWith('"');
                const raw = esc ? val.slice(2, -2) : q ? val.slice(1, -1) : val.trim();
                if (!renames.has(raw)) return m;
                const nv = renames.get(raw);
                n++;
                return pre + quote(nv, q, esc);
            });
            return head + nb + ']';
        });
        return { text: out, n };
    }

    NS.renameSelectorNames = renameSelectorNames;
    /** JSON 文件：逐个字符串解码后再改（新名字要加引号时按 JSON 转义，不会弄坏文件） */
    NS.renameNamesInJsonText = (text, renames) => {
        let n = 0;
        const out = text.replace(/"(?:[^"\\\n]|\\.)*"/g, (lit) => {
            if (!/name|summon/i.test(lit)) return lit;
            let v; try { v = JSON.parse(lit); } catch (e) { return lit; }
            const r = renameSelectorNames(v, renames);
            if (!r.n) return lit;
            n += r.n;
            return JSON.stringify(r.text);
        });
        return { text: out, n };
    };
    NS.translateCommand = translateCommand;
    NS.looksLikeCommand = looksLikeCommand;
    NS.findCommandStart = findCommandStart;
})(typeof globalThis !== 'undefined' ? globalThis : this);
