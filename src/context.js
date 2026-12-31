/* ================================================================
 *  context.js —— 提取上下文：分配键、去重、记录报告
 * ================================================================ */
(function (root) {
    'use strict';
    const NS = root.AddonI18n;
    const { looksLikeText, isLikelyKey, sanitizeKey, isEmptyText } = NS;

    // JS 模板字符串里的动态部分在命令处理时用这些私有区字符占位
    //   n  ：原样还原为 ${expr}
    //   n  ：还原为 ${JSON转义(expr)}（从纯文本搬进了 JSON 字符串）
    const SENTINEL_RE = /(\d+)|(\d+)/g;

    /**
     * 多行模板字符串常带有代码缩进（第二行起整体缩进 ≥4 个空格），
     * 写进 lang 前去掉这部分缩进和行尾空白，译者看到的是干净的文本。
     */
    function dedentCode(text) {
        if (typeof text !== 'string' || text.indexOf('\n') < 0) return text;
        const lines = text.split('\n');
        const rest = lines.slice(1).filter(l => l.trim());
        if (!rest.length) return text;
        const ind = Math.min(...rest.map(l => /^[ \t]*/.exec(l)[0].length));
        if (ind < 4) return text;
        return lines.map((l, i) => (i ? l.slice(Math.min(ind, /^[ \t]*/.exec(l)[0].length)) : l).replace(/[ \t]+$/, '')).join('\n');
    }
    NS.dedentCode = dedentCode;

    // Compare the author and exported slot forms only for explicitly tagged allocations.
    const numberedValue = (s, style) => {
        if (typeof style === 'string' && style.startsWith('gh:')) {
            const names = style.slice(3).split(',');
            return s.replace(/\{([a-zA-Z_]\w*)\}|%%|%[1-9]\d*\$s|%s|%/g, (part,name) => {
                if (!name) return part === '%' ? '%%' : part;
                const index = names.indexOf(name);
                return index < 0 ? part : '%' + (index + 1) + '$s';
            });
        }
        if (style === 'bta-narrator') return s.replaceAll('{p}', '%1$s');
        if (style === 'bta-joined') return s.replaceAll('{t}', '%1$s');
        if (style === 'bta-selection') return s.replaceAll('{b}', '%1$s');
        if (style === 'sando') return s.replace(/%%|%([1-9][0-9]*)(?![0-9$])/g, (match, index) => index ? `%${index}$s` : match);
        if (style === 'bta-slot-jackpot') return s.replaceAll('{0}', '%1$s')
            .replace(/%1\$s%(?![%\w$])/g, '%1$s%%');
        if (style === 'bta-slot-bonus' || style === 'bta-receipt') return s.replace(/\{([012])\}/g, (_, index) => `%${Number(index) + 1}$s`);
        if (style === 'bta-daily') return s.replace(/\{([01])\}/g, (_, index) => `%${Number(index) + 1}$s`);
        return s.replaceAll('{0}', '%1$s');
    };
    NS.numberedValue = numberedValue;
    const existingList = v => v instanceof Set ? [...v] : v != null ? [v] : [];

    // 认领上次的键时用来核对“这条译文是不是这句原文的”：占位符、格式代码、换行、数字要一致，长度大致相当
    function seriesFeat(s) {
        s = String(s).replace(/\\n/g, '\n');
        const plain = (NS.stripFormatting ? NS.stripFormatting(s) : s.replace(/§./g, '')).replace(/%\d+\$[sd]|%[sd]/g, '').replace(/\s+/g, '');
        return {
            ph: (s.match(/%\d+\$[sd]|%[sd]/g) || []).length,
            nl: (s.match(/\n/g) || []).length,
            codes: (s.replace(/(?:§r|\s)+$/i, '').match(/§[0-9a-v]/gi) || []).map(c => c.toLowerCase()).sort().join(''),
            nums: (s.replace(/%\d+\$[sd]/g, '').match(/\d+/g) || []).sort().join(','),
            len: plain.length,
            cjk: NS.hasCJK(s),
            plain,
        };
    }
    // 译文只是原文加上很短的记号（例如放回时加在前面的「译:」）。这种不算另一种文字的缩写，必须认回原来的键。
    // 多出来的部分不能带数字，避免「HP」认领「6 HP」。
    function wrappedSame(a, b) {
        if (!a || !b || a === b) return false;
        const [s, l] = a.length <= b.length ? [a, b] : [b, a];
        const extraLen = l.length - s.length;
        if (extraLen <= 0 || extraLen > 4) return false;
        let extra = '';
        if (l.startsWith(s)) extra = l.slice(s.length);
        else if (l.endsWith(s)) extra = l.slice(0, extraLen);
        else return false;
        // 只接受记号（译:、标点），不接受 II、6 这种会变成另一个句子的尾巴。
        return !/[A-Za-z0-9]/.test(extra);
    }
    function seriesCompat(a, b, loose) {
        if (wrappedSame(a.plain, b.plain)) return true;
        if (a.ph !== b.ph || a.nl !== b.nl || a.codes !== b.codes || (!loose && a.nums !== b.nums)) return false;
        if (!a.len || !b.len) return a.len === b.len;
        const r = b.len / a.len;
        if (a.cjk === b.cjk) return r >= 0.4 && r <= 2.5;
        return a.cjk ? r >= 0.8 && r <= 10 : r >= 0.1 && r <= 1.2;
    }

    // #332. A mixed CustomForm uses the same strings in labels, buttons,
    // callbacks and literal titles. Check the entire previous export before
    // removing exact hits: long unchanged runs are not gaps in the history.
    function planOreControls(ctx, file, prefix, plan) {
        const groups = new Map(), anchors = new Set();
        const slots = s => (s.match(/%[1-9]\d*\$s/g) || []).sort().join(',');
        let omittedColors = false;
        // #334. A dropdown and its live descriptions share the literal and
        // formatted series. Check an actual option from this native control.
        const panel = ctx.oreDropdowns?.get(file);
        if (panel && !ctx.seriesLog.get(prefix + 'str')?.some(r => panel.choices.has(r.text))) return;
        const checked = (hint, rows, labels) => {
            const base = prefix + hint, old = ctx._seriesIdx.get(base);
            if (!rows?.length || !old?.length || rows.some(row => row.file !== file)) return;
            if (labels && (labels.size !== rows.length || rows.some(row => !labels.has(row.text)))) return;
            // Check the signatures of the surviving messages even if one
            // of these controls is also missing from the translated file.
            if (hint === 'fmt' && !old.some(([i]) => rows[i] && slots(rows[i].text))) return;
            const source = rows.map(r => NS.toLangValue(r.text));
            const owner = new Map(source.map((v,i) => [v,i]));
            if (owner.size !== source.length) return;
            for (const [i,key] of old) {
                const row = rows[i];
                if (!row || row.exact && row.exact !== key || !ctx.prevKeys.has(key) ||
                    ctx.authorKeys?.has(key) || ctx.referenced.has(key)) return;
                // An untranslated target must not mask a different English source.
                if (panel && ctx.oreSources?.some(m => m.has(key) && m.get(key) !== source[i])) return;
                const values = existingList(ctx.existingValues.get(key));
                if (values.some(v => owner.has(v) && owner.get(v) !== i)) return;
                if (values.includes(source[i])) { anchors.add(hint); continue; }
                if (ctx.keyLangs.get(key)?.has('en_US')) return;
                const shape = seriesFeat(source[i]);
                const compatible = values.filter(v => slots(v) === slots(source[i])).map(seriesFeat)
                    .filter(f => f.ph === shape.ph && f.nl === shape.nl);
                if (!compatible.some(f => f.codes === shape.codes)) {
                    if (!compatible.some(f => !f.codes)) return;
                    omittedColors = true;
                }
            }
            return new Map(rows.map(({text},i) => [text, i ? base + '_' + i : base]));
        };
        const match = (layout, hints) => {
            groups.clear();
            anchors.clear();
            omittedColors = false;
            for (const hint of hints) {
                const base = prefix + hint, rows = layout.get(base);
                const mapping = checked(hint, rows);
                if (!mapping) return false;
                groups.set(base,mapping);
            }
            // If formatting was removed, require original text in two series.
            return !omittedColors || anchors.size >= 2;
        };
        let current = ctx.seriesLog;
        if (!match(current,panel ? ['fmt','str'] : ['fmt','label','button','str'])) {
            if (!panel || !['fmt','str'].every(h => current.has(prefix+h))) return;
            // #340. Compare the two actual extraction orders. Moving the
            // whole messages after the line keys leaves each old slot intact,
            // including any missing translations and hidden request headers.
            const other = panel.alternate();
            const [split,whole] = ctx.splitNewlines ? [current,other] : [other,current];
            const extended = new Map();
            let multiline = false;
            for (const hint of ['fmt','str']) {
                const base = prefix + hint, rows = whole.get(base), lines = split.get(base);
                if (!rows || !lines || rows.concat(lines).some(r => r.file !== file)) return;
                const single = rows.filter(r => !r.text.includes('\n'));
                if (single.length !== lines.length || single.some((r,i) => r.text !== lines[i].text)) return;
                const extra = rows.filter(r => r.text.includes('\n'));
                if (extra.length) multiline = true;
                const order = lines.concat(extra);
                // Older imports could fill a hidden header slot with an
                // untranslated multiline value. Require that exact source.
                const headers = hint === 'str' && panel.headers;
                if (headers) for (const [i,key] of ctx._seriesIdx.get(base) || []) {
                    if (!headers.has(order[i]?.text)) continue;
                    const values = existingList(ctx.existingValues.get(key));
                    const at = order.findIndex(r => r.text.includes('\n') && values.includes(NS.toLangValue(r.text)));
                    if (at >= lines.length) [order[i],order[at]] = [order[at],order[i]];
                }
                extended.set(base,order);
            }
            if (!multiline) return;
            const compact = !match(whole,['fmt','str']);
            if (compact && !match(extended,['fmt','str'])) return;
            // A new whole must not hide translated lines, nor may a split
            // discard a translated whole. Use the original parameter order
            // within each line to check the fragment keys independently.
            const keys = new Map([...groups.values()].flatMap(m => [...m]));
            const translated = s => existingList(ctx.existingValues.get(keys.get(s)))
                .some(v => v && v !== NS.toLangValue(s));
            const messages = [...keys.keys()].filter(s => s.includes('\n'));
            const keep = new Set(ctx.splitNewlines ? messages.filter(translated) : []);
            const lines = new Set();
            if (compact) for (const s of messages) {
                if (translated(s)) continue;
                if (s.split(/\r?\n/).some(line => {
                    let n = 0;
                    const part = line.replace(/%[1-9]\d*\$s/g, () => '%' + (++n) + '$s');
                    return translated(n ? part : part.trim());
                })) lines.add(keys.get(s));
            }
            if (keep.size || lines.size) {
                if (!plan.has('#nativeLayout')) plan.set('#nativeLayout', new Map());
                plan.get('#nativeLayout').set(file,{keep,lines});
                if (keep.size) {
                    current = new Map();
                    for (const base of groups.keys()) {
                        const rows = whole.get(base).filter(r => !r.text.includes('\n') || keep.has(r.text));
                        current.set(base,rows.map(({text},j) => ({text,j})));
                    }
                }
            }
        }
        if (panel) (ctx.checkedPanels ||= new Set()).add(file);
        for (const [base,mapping] of groups) {
            const rows = current.get(base);
            plan.set(base,new Map(rows.map(({j,text}) => [j,mapping.get(text)])));
        }
        // A sibling series additionally needs a one-to-one match to actual
        // control fields. Rejecting that series leaves the dropdown intact.
        for (const [hint, labels] of panel?.controls || []) {
            omittedColors = false;
            const base = prefix + hint, rows = ctx.seriesLog.get(base);
            const mapping = checked(hint, rows, labels);
            if (mapping && !omittedColors) plan.set(base,new Map(rows.map(({j,text}) => [j,mapping.get(text)])));
        }
    }

    // #433：仅中文的表单稿可能去掉换行和颜色。先核对整个模块的控件组及
    // 参数位置，避免把删除的一格移到前面，或把短标题换成相邻的长提示。
    function planMoonForm(ctx, file, prefix, plan) {
        const slots = s => (s.match(/%[1-9]\d*\$[sd]/g) || []).sort().join(',');
        const groups = new Map();
        let complete = 0, parameterized = false;
        for (const [base, rows] of ctx.seriesLog) {
            if (!base.startsWith(prefix) || base.startsWith(prefix + 'form.')) continue;
            const previous = ctx._seriesIdx.get(base);
            if (!previous?.length || previous.length < rows.length - 1 ||
                rows.some(row => row.file !== file)) return;
            const source = rows.map(row => NS.toLangValue(row.text));
            const indexes = new Map(source.map((v,i) => [v,i]));
            if (indexes.size !== rows.length) return;
            const byIndex = new Map();
            for (const [i,key] of previous) {
                const row = rows[i];
                if (!row || !ctx.prevKeys.has(key) || ctx.authorKeys?.has(key) || ctx.referenced.has(key) ||
                    row.exact && row.exact !== key || ctx.oreSources?.some(m => m.has(key) && m.get(key) !== source[i])) return;
                const values = existingList(ctx.existingValues.get(key));
                if (values.some(v => indexes.has(v) && indexes.get(v) !== i)) return;
                const signature = slots(source[i]);
                if (!values.some(v => slots(v) === signature)) return;
                if (signature) parameterized = true;
                byIndex.set(i,key);
            }
            if (previous.length === rows.length) complete++;
            groups.set(base, new Map(rows.map(({j},i) => [j, byIndex.get(i) || (i ? base + '_' + i : base)])));
        }
        if (!parameterized || complete < 2 || !groups.has(prefix + 'str')) return;
        for (const [base, mapping] of groups) plan.set(base, mapping);
    }

    // #435：书页按路径分配，重复的原文不表示同一页。验证整张已标记的表，
    // 再保留各页的位置。缺行补回自己的空号，不把下一页挪上来。
    function planBookTable(ctx, file, prefix, plan) {
        const base = prefix + 'str', rows = ctx.seriesLog.get(base), old = ctx._seriesIdx.get(base);
        const guide = ctx.gearGuide?.file === file && ctx.gearGuide.slots;
        if (!rows?.length || !old?.length || (!guide && old.length < rows.length * 0.8) ||
            rows.some(r => r.file !== file)) return;
        const source = rows.map(r => NS.toLangValue(r.text));
        // #498 只有整张表与独立提取的指南一致时，才能使用其分段证据。
        if (guide && (source.length !== guide.size || source.some((s,i) => guide.get(i ? base + '_' + i : base) !== s))) return;
        const changed = new Set();
        for (const [i,key] of old) {
            if (i >= rows.length || !ctx.prevKeys.has(key) || ctx.authorKeys.has(key) || ctx.referenced.has(key)) return;
            if (ctx.oreSources.some(m => m.has(key) && m.get(key) !== source[i])) changed.add(key);
        }
        // #503：英文也被翻译时只认整张仍在原位的导出表，不越过原文冲突。
        if (changed.size) {
            const langs = ctx.bookDrafts?.get(file), draft = langs?.get('en_US')?.map;
            if (guide || !draft || old.length !== rows.length || old.length - changed.size < rows.length * 0.8 ||
                ctx.oreSources.some(m => m !== draft && old.some(([,key]) => m.has(key)))) return;
            const keys = [...draft.keys()].filter(k => k === base || k.startsWith(base + '_'));
            if (keys.length !== rows.length || keys.some((k,i) => k !== (i ? base + '_' + i : base))) return;
            const texts = new Set(source);
            for (const key of changed) {
                const value = draft.get(key);
                const variants = new Set([...langs.values()].map(e => e.map.get(key)?.trim()).filter(Boolean));
                if (!value?.trim() || texts.has(value) || variants.size < 2) return;
            }
        }
        // #501：两张书表按字段路径区分同名材料。仅剩的未译原文不能占用别的材料的位置。
        const seen = new Set(), repeated = new Set();
        if (!guide) for (const s of source) {
            if (seen.has(s)) repeated.add(s);
            seen.add(s);
        }
        plan.set(base,new Map(rows.map(({j},i) => {
            const key = i ? base + '_' + i : base;
            // 多份译稿没有英文时，一个保留原文的条目也会命中。用脚本原文补空位，
            // 避免先读到的另一份译文被当成英文，导致下轮整张编号表失配。
            const mixed = !guide && !ctx.keyLangs.get(key)?.has('en_US') &&
                existingList(ctx.existingValues.get(key)).length > 1;
            return [j,repeated.has(source[i]) || changed.has(key) || mixed ? {book:key, mixed} : key];
        })));
    }

    // #434：命名模板的键由作者的完整路径决定，无需按译文的换行或颜色猜测。
    // 附魔目录只有序号。核对整张原表后再按位置补空缺，不把后续译名向前移。
    function planEnchantLocale(ctx, {en, catalog, labels, names}, plan) {
        const previous = k => ctx.prevKeys.has(k) && !ctx.authorKeys?.has(k) && !ctx.referenced.has(k);
        for (const [name,text] of labels) {
            const base = 'script.locales.' + name, rows = ctx.seriesLog.get(base);
            if (rows?.length !== 1 || rows[0].file !== en || rows[0].text !== text || !previous(base) ||
                ctx.oreSources?.some(m => m.has(base) && m.get(base) !== NS.toLangValue(text))) continue;
            plan.set(base,new Map([[rows[0].j,base]]));
        }
        const base = 'script.enchant_catalog.str', rows = ctx.seriesLog.get(base);
        const values = [...names.values()], old = ctx._seriesIdx.get(base);
        if (!old?.length || rows?.length !== values.length || new Set(values).size !== values.length ||
            rows.some((row,i) => row.file !== catalog || row.text !== values[i])) return;
        for (const [i,k] of old) {
            if (!previous(k) || i >= values.length || ctx.oreSources?.some(m => m.has(k) && m.get(k) !== values[i]) ||
                existingList(ctx.existingValues.get(k)).some(s => values.includes(s) && s !== values[i])) return;
        }
        plan.set(base,new Map(rows.map(({j},i) => [j, i ? base + '_' + i : base])));
    }

    // #347 / #348. Translated enchantment messages and lore have few distinguishing
    // features. Check the neighboring dynamic messages before trusting the
    // original positions, including any empty positions in this export.
    function enchantmentPlan(ctx, base, seq) {
        const library = base === 'script.con-database.str' && ctx.enchantmentLibrary;
        const file = library || ctx.enchantmentSeries?.get(base);
        if (!file || seq.some(r => r.file !== file)) return;
        const signature = s => (s.match(/%\d+\$[sd]/g) || []).sort().join(',');
        const source = seq.map(r => NS.toLangValue(r.text));
        const owners = new Map(source.map((s,i) => [s,i]));
        if (owners.size !== seq.length) return;
        const rows = ctx._seriesIdx.get(base) || [];
        let anchored = false;
        for (const [i,key] of rows) {
            const row = seq[i], langs = ctx.keyLangs.get(key);
            if (!row || !ctx.prevKeys.has(key) || ctx.authorKeys?.has(key) ||
                ctx.referenced.has(key) || langs?.size !== 1 || !langs.has('zh_CN') ||
                row.exact && row.exact !== key) return;
            const values = existingList(ctx.existingValues.get(key));
            if (values.length !== 1 || owners.has(values[0]) && owners.get(values[0]) !== i ||
                signature(values[0]) !== signature(source[i]) ||
                seriesFeat(values[0]).nl !== seriesFeat(source[i]).nl) return;
            if (signature(source[i])) anchored = true;
        }
        // Only trust the serializer's slots with a verified companion bundle.
        if (library) {
            const bundle = ctx.seriesLog.get('script.main.str');
            if (!bundle || !enchantmentPlan(ctx, 'script.main.str', bundle)) return;
        } else if (!anchored) {
            const prefix = base.slice(0, base.lastIndexOf('.') + 1);
            let matched = 0;
            for (const hint of ['fmt','command']) {
                const key = prefix + hint, group = ctx.seriesLog.get(key);
                if (!ctx.knownKeys.has(key)) continue;
                if (group?.length !== 1 || group[0].file !== file || !ctx.prevKeys.has(key) ||
                    ctx.authorKeys?.has(key) || ctx.referenced.has(key) ||
                    !signature(group[0].text) || !existingList(ctx.existingValues.get(key))
                        .some(v => signature(v) === signature(group[0].text))) return;
                matched++;
            }
            // A missing count or cooldown needs other verified templates.
            if (matched < 2) {
                const notices = prefix + 'sendmessage', group = ctx.seriesLog.get(notices);
                if (base === notices || !group || ctx.enchantmentSeries.get(notices) !== file ||
                    !enchantmentPlan(ctx, notices, group)) return;
                const dynamic = ctx._seriesIdx.get(notices).filter(([i]) => signature(group[i].text));
                if (dynamic.length + matched < 2) return;
            }
        }
        if (base === 'script.main.str') ctx.verifiedBundle = true;
        return new Map(seq.map(({j}) => [j, j ? base + '_' + j : base]));
    }

    // #408: the same menu may have a full set of script rows or may
    // share some of them with entity names. Keep every other index fixed.
    function btaChoicePlan(ctx, base, seq) {
        const menu = ctx.btaChoiceMenus?.get(base);
        if (!menu || menu.length !== seq.length || seq.some(r => r.file !== menu.file) ||
            [...menu.labels].some(([i, v]) => !v || seq[i]?.text !== v)) return;
        const prior = ctx._seriesIdx.get(base);
        if (!prior?.length) return;
        const owners = new Map(seq.map(r => [r.text, r.j]));
        const slots = new Map(), keyOf = j => j ? base + '_' + j : base;
        for (const [i, key] of prior) {
            const langs = ctx.keyLangs.get(key);
            if (!seq[i] || !ctx.prevKeys.has(key) || ctx.authorKeys?.has(key) || ctx.referenced.has(key) ||
                langs?.size !== 1 || !langs.has('zh_CN') || !menu.history.has(key)) return;
        }
        for (const { j } of seq) {
            const key = keyOf(j), value = menu.history.get(key), other = owners.get(value);
            // A previous import could fill a vacant entity slot with the
            // source of a different, still translated choice.
            const misplaced = other != null && other !== j;
            const entity = menu.shared.get(j);
            if (misplaced && !(entity && menu.history.has(entity) && menu.history.get(keyOf(other)) &&
                menu.history.get(keyOf(other)) !== value)) return;
            slots.set(j, entity && (misplaced || value == null) ? { entity } : key);
        }
        return slots;
    }

    // The two controls must account for the whole series. A translated
    // label carries no information about which hole it belongs in.
    function waypointPlan(ctx, base, seq) {
        const panel = ctx.waypointLabels?.get(base);
        if (!panel || panel.labels.size !== seq.length || seq.some(r =>
            r.file !== panel.file || !panel.labels.has(r.text))) return;
        const owners = new Map(seq.map((r,i) => [NS.toLangValue(r.text),i]));
        const old = ctx._seriesIdx.get(base);
        if (owners.size !== seq.length || !old?.length) return;
        for (const [i,k] of old) {
            const row = seq[i], langs = ctx.keyLangs.get(k);
            if (!row || !ctx.prevKeys.has(k) || ctx.authorKeys?.has(k) || ctx.referenced.has(k) ||
                row.exact && row.exact !== k || langs?.size !== 1 || !langs.has('zh_CN')) return;
            const values = existingList(ctx.existingValues.get(k));
            if (values.length !== 1 || owners.has(values[0]) && owners.get(values[0]) !== i) return;
        }
        return new Map(seq.map(({j}) => [j, j ? base + '_' + j : base]));
    }

    // #330. Inline request fields leave holes in the same series as the
    // visible labels. Reconstruct the original slots from the dry run only
    // for a single verified form module with a matching previous export.
    function requestFormPlan(ctx, base, seq) {
        const panel = ctx.requestForms?.get(base);
        if (!panel || seq.some(row => row.file !== panel.file)) return null;
        const headers = seq.filter(row => panel.values.has(row.text));
        if (!headers.length) return null;
        const keyOf = j => j ? base + '_' + j : base;
        const source = seq.map(row => NS.toLangValue(row.text));
        const owners = new Map(source.map((s,j) => [s,j]));
        if (owners.size !== seq.length) return null;
        const old = ctx._seriesIdx.get(base) || [];
        if (!old.length) return null;
        let before = false, after = false;
        for (const [i,key] of old) {
            if (i >= seq.length || !ctx.prevKeys.has(key) || ctx.indexedTables?.authorKeys.has(key) ||
                ctx.referenced.has(key) || seq[i].exact && seq[i].exact !== key) return null;
            const values = existingList(ctx.existingValues.get(key));
            if (values.some(v => owners.has(v) && owners.get(v) !== i)) return null;
            const matched = values.includes(source[i]);
            if (!matched && ctx.keyLangs.get(key)?.has('en_US')) return null;
            const features = seriesFeat(source[i]);
            if (!matched && !values.some(v => {
                const f = seriesFeat(v);
                return f.ph === features.ph && f.nl === features.nl;
            })) return null;
            if (matched && i < headers[0].j) before = true;
            if (matched && i > headers.at(-1).j) after = true;
        }
        // A fully translated list can still be identified by the independent
        // parameterized messages from the same form. Require the same slot
        // signatures and corroborate them with the other UI controls.
        if (!before || !after) {
            const prefix = base.slice(0,-3);
            const fmt = prefix + 'fmt', formats = ctx.seriesLog.get(fmt);
            const previous = ctx._seriesIdx.get(fmt);
            if (!formats?.length || formats.length !== previous?.length) return null;
            const slots = v => [...v.matchAll(/%([1-9]\d*)\$s/g)].map(m=>m[1]).sort().join(',');
            for (const [j,key] of previous) {
                const row = formats[j];
                if (!row || row.file !== panel.file || !ctx.prevKeys.has(key) || row.exact && row.exact !== key ||
                    !existingList(ctx.existingValues.get(key)).some(v => slots(v) === slots(row.text))) return null;
            }
            const anchored = [...ctx.seriesLog].filter(([k,list]) => k.startsWith(prefix) && k !== base &&
                list.length && list.every(({j,exact,file}) => file === panel.file &&
                    exact === (j ? k + '_' + j : k) && ctx.prevKeys.has(exact)));
            if (anchored.length < 2) {
                // All controls may have been translated as well. In that case
                // require a matching set of complete control groups, including
                // a dynamic display, with no displaced originals or extra rows.
                const groups = [...ctx.seriesLog].filter(([k]) => k.startsWith(prefix) && k !== base && k !== fmt);
                if (groups.length < 2 || !groups.some(([,rows])=>rows.some(r=>slots(r.text)))) return null;
                for (const [group,rows] of groups) {
                    const old = ctx._seriesIdx.get(group);
                    if (old?.length !== rows.length) return null;
                    for (const [i,key] of old) {
                        const row = rows[i];
                        if (!row || row.file !== panel.file || !ctx.prevKeys.has(key) || row.exact && row.exact !== key ||
                            ctx.indexedTables?.authorKeys.has(key) || ctx.referenced.has(key)) return null;
                        const expected = seriesFeat(row.text);
                        if (!existingList(ctx.existingValues.get(key)).some(v => {
                            const f = seriesFeat(v);
                            return slots(v) === slots(row.text) && f.nl === expected.nl && f.codes === expected.codes;
                        })) return null;
                    }
                }
            }
        }
        return new Map(seq.map(({j})=>[j,keyOf(j)]));
    }

    // #426: match verified BTA paragraphs after the normal alignment so
    // their positions still anchor the neighbouring single-line labels.
    function restoreBtaParagraphs(ctx, base, seq, exactKeys, map) {
        if (!ctx.btaParagraphs || base !== 'script.i18n.str') return;
        const slots = new Map(), taken = new Set();
        for (const row of seq) {
            const match = ctx.btaParagraphs.get(row.text);
            if (!match || row.exact || row.file !== match.file || exactKeys.has(match.key) ||
                ctx.referenced.has(match.key)) continue;
            slots.set(row.j, match.key);
            taken.add(match.key);
        }
        if (!slots.size) return;
        // A page must not be assigned to its counterpart in another language.
        for (const [j, key] of map) if (taken.has(key) && !slots.has(j)) map.delete(j);
        for (const [j, key] of slots) map.set(j, map.has(j) ? key : { paragraph: key });
    }

    // #198. A translator may omit the in-game colours on a chest label.
    // Keep its slot only in an otherwise stable zh-only export.
    // Other rows still go through normal alignment.
    function chestLabelSlots(ctx, base, seq) {
        const panel = ctx.chestLabels?.get(base);
        if (!panel) return;
        // Several modules can share the same minified basename. In that
        // case require exact anchors in this module on both sides.
        if (seq.some(row => row.file !== panel.file)) {
            const labels = seq.filter(r => panel.values.has(r.text));
            const anchors = seq.filter(r => r.file === panel.file && r.exact);
            if (!labels.length || !anchors.length || anchors[0].j >= labels[0].j ||
                anchors.at(-1).j <= labels.at(-1).j) return;
        }
        const rows = ctx._seriesIdx.get(base), slots = new Map();
        if (rows?.at(-1)?.[0] !== seq.length - 1) return;
        let stripped = false;
        for (const [i,key] of rows) {
            const row = seq[i], langs = ctx.keyLangs.get(key);
            if (!ctx.prevKeys.has(key) || ctx.authorKeys?.has(key) || ctx.referenced.has(key) ||
                langs?.size !== 1 || !langs.has('zh_CN') || row.exact && row.exact !== key) return;
            if (row.exact || row.file !== panel.file || !panel.values.has(row.text)) continue;
            const values = existingList(ctx.existingValues.get(key));
            if (values.length !== 1) return;
            const src = seriesFeat(row.text), old = seriesFeat(values[0]);
            if (src.ph !== old.ph || src.nl !== old.nl) return;
            if (src.codes !== old.codes) {
                // Dropping only bold is still a deletion. Reject changed
                // colours and extra repetitions of an existing code.
                let available = src.codes;
                for (const code of old.codes.match(/§./g) || []) {
                    if (!available.includes(code)) return;
                    available = available.replace(code, '');
                }
                stripped = true;
            }
            slots.set(i,key);
        }
        if (stripped) return slots;
    }

    /**
     * 只放回译文 lang 时，把这次按顺序分配的原文和上次的键整体对齐（类似 diff）：
     * 占位符 / 换行 / 格式代码对不上的不能配；数字、长度比例越像得分越高；中间可以有新增或删掉的条目。
     * @returns Map(基础键 → Map(序号 → 键))
     */
    function alignSeries(ctx) {
        const plan = new Map();
        if (!ctx.seriesLog || !ctx._seriesIdx) return plan;
        for (const [file, prefix] of ctx.orePanels || []) planOreControls(ctx, file, prefix, plan);
        for (const [file, prefix] of ctx.moonForms || []) planMoonForm(ctx, file, prefix, plan);
        for (const group of ctx.enchantLocales || []) planEnchantLocale(ctx, group, plan);
        for (const [file, prefix] of ctx.bookTables || []) planBookTable(ctx, file, prefix, plan);
        for (const [base, seq] of ctx.seriesLog) {
            const anchored = btaChoicePlan(ctx,base,seq) ||
                waypointPlan(ctx,base,seq) || enchantmentPlan(ctx,base,seq) || requestFormPlan(ctx,base,seq);
            if (anchored) { plan.set(base,anchored); continue; }
            if (plan.has(base)) continue;
            const styles = new Set(seq.map(row => row.numbered).filter(Boolean));
            const exactKeys = new Set(seq.map(x => x.exact).filter(Boolean));
            const pinned = chestLabelSlots(ctx,base,seq);
            if (pinned) {
                plan.set(base,pinned);
                for (const key of pinned.values()) exactKeys.add(key);
            }
            const olds = (ctx._seriesIdx.get(base) || []).filter(([, k]) => !exactKeys.has(k) && !ctx.referenced.has(k)).map(([i, k]) => {
                const langs = [...(ctx.keyLangs.get(k) || [])];
                // 有原文这一侧语言的旧键：只有上次本工具生成的（原文改过了）才能认领
                const v = existingList(ctx.existingValues.get(k));
                const f = v.map(seriesFeat);
                const numbered = styles.size ? new Map([...styles].map(style => [style, v.map(x => seriesFeat(numberedValue(x, style)))])) : null;
                return { i, k, v, f, numbered, en: ctx.prevKeys.has(k) || !langs.some(l => /^en_/.test(l)),
                    cjk: ctx.prevKeys.has(k) || !langs.some(l => /^(zh|ja|ko)_/.test(l)) };
            });
            // 序号远远跳开的旧键（中间空了几百号）多半是早就不用的旧条目，不参与认领
            for (let t = 1; t < olds.length; t++) if (olds[t].i - olds[t - 1].i > 200) { olds.length = t; break; }
            const news = seq.filter(x => !x.exact && !pinned?.has(x.j)).map(x => ({ j: x.j, text: x.text, numbered: x.numbered, f: seriesFeat(x.numbered ? numberedValue(x.text, x.numbered) : x.text) }));
            if (!olds.length || !news.length) continue;
            const score = (a, bs) => {
                let best = -1;
                for (const b of bs) {
                    // 原文还完整留在译文里时，长度比例不能拿来和邻近句子比，否则短记号会把整串序号带偏。
                    if (wrappedSame(a.plain, b.plain)) { if (best < 40) best = 40; continue; }
                    if (a.ph !== b.ph || a.nl !== b.nl || a.codes !== b.codes) continue;
                    let sc = 3 + (a.ph + a.nl + a.codes.length / 2) * 0.5 + (a.nums && a.nums === b.nums ? 1.5 : a.nums !== b.nums ? -0.6 : 0);
                    if (a.len && b.len) {
                        const r0 = a.cjk === b.cjk ? 1 : a.cjk ? 2.6 : 0.38;
                        sc += Math.max(-1, 1 - Math.abs(Math.log((b.len / a.len) / r0)) * 1.2);
                    }
                    if (sc > best) best = sc;
                }
                return best;
            };
            const N = news.length, M = olds.length;
            const band = Math.max(150, Math.abs(N - M) + 150);
            const W = 2 * band + 1;
            const center = (n) => Math.round(n * M / N);
            const at = (n, m) => { const d = m - center(n) + band; return d >= 0 && d < W ? n * W + d : -1; };
            const NEG = -1e9;
            // 带状 DP（类似 diff）：配对得分最高的对齐方式；返回 [新序号, 旧序号] 列表
            const runDP = (pairScore) => {
                const dp = new Float64Array((N + 1) * W).fill(NEG);
                const tb = new Uint8Array((N + 1) * W);   // 1 = 配对, 2 = 跳过新原文, 3 = 跳过旧键
                dp[at(0, 0)] = 0;
                for (let m = 1; m <= Math.min(M, band); m++) { const x = at(0, m); if (x >= 0) { dp[x] = 0; tb[x] = 3; } }
                for (let n = 1; n <= N; n++) {
                    const c = center(n);
                    for (let m = Math.max(0, c - band); m <= Math.min(M, c + band); m++) {
                        const x = at(n, m);
                        let best = NEG, how = 0;
                        const up = at(n - 1, m);
                        if (up >= 0 && dp[up] > best) { best = dp[up]; how = 2; }
                        if (m > 0) {
                            const left = at(n, m - 1);
                            if (left >= 0 && dp[left] > best) { best = dp[left]; how = 3; }
                            const diag = at(n - 1, m - 1);
                            if (diag >= 0 && dp[diag] > NEG / 2) {
                                const sc = pairScore(n - 1, m - 1);
                                if (sc > 0 && dp[diag] + sc > best) { best = dp[diag] + sc; how = 1; }
                            }
                        }
                        dp[x] = best; tb[x] = how;
                    }
                }
                let n = N, m = -1, bestEnd = NEG;
                for (let mm = Math.max(0, center(N) - band); mm <= Math.min(M, center(N) + band); mm++) { const x = at(N, mm); if (x >= 0 && dp[x] > bestEnd) { bestEnd = dp[x]; m = mm; } }
                const out = [];
                while (n > 0 && m >= 0) {
                    const x = at(n, m);
                    if (x < 0) break;
                    const how = tb[x];
                    if (how === 1) { out.push([n - 1, m - 1]); n--; m--; }
                    else if (how === 2) n--;
                    else if (how === 3) m--;
                    else break;
                }
                return out;
            };
            const baseScore = (n, m) => {
                const o = olds[m], { f: a, numbered } = news[n];
                return (a.cjk ? o.cjk : o.en) ? score(a, numbered ? o.numbered.get(numbered) : o.f) : -1;
            };
            let pairs = runDP(baseScore);
            // 第二遍：从第一遍的配对里学“哪个词常对应哪个译词”（Banner ↔ 旗帜、Statue ↔ 雕像），
            // 把它加进得分再对齐一次，纯文字的长串里也能对准。
            // 系列有几百条以上时，每个带状格子都做词关联会把页面卡死数分钟；长系列靠第一遍的占位符和长度。
            if (pairs.length >= 40 && news.length <= 400 && olds.length <= 400) {
                const toks = (s, cjk) => {
                    const t = (NS.stripFormatting ? NS.stripFormatting(String(s)) : String(s)).replace(/\\n|%\d+\$s/g, ' ');
                    if (cjk) { const out = new Set(); const run = t.match(/[぀-ヿ㐀-鿿가-힯]+/g) || []; for (const r of run) { if (r.length === 1) out.add(r); for (let i = 0; i + 1 < r.length; i++) out.add(r.slice(i, i + 2)); } return out; }
                    return new Set((t.toLowerCase().match(/[a-zÀ-ɏ]{3,}/g) || []));
                };
                const nT = news.map(x => toks(x.text, x.f.cjk));
                const oT = olds.map(o => { const s = new Set(); for (const v of o.v) for (const t of toks(v, NS.hasCJK(v))) s.add(t); return s; });
                const cw = new Map(), ct = new Map(), cwt = new Map();
                const inc = (mp, k) => mp.set(k, (mp.get(k) || 0) + 1);
                for (const [n, m] of pairs) {
                    for (const w of nT[n]) inc(cw, w);
                    for (const t of oT[m]) inc(ct, t);
                    for (const w of nT[n]) for (const t of oT[m]) inc(cwt, w + '\u0000' + t);
                }
                const assoc = (w, t) => { const c = cwt.get(w + '\u0000' + t) || 0; return c < 2 ? 0 : c / Math.sqrt(cw.get(w) * ct.get(t)); };
                const lex = (n, m) => {
                    let sum = 0, cnt = 0;
                    for (const w of nT[n]) {
                        if ((cw.get(w) || 0) < 2) continue;
                        cnt++;
                        let best = 0;
                        for (const t of oT[m]) { const v = assoc(w, t); if (v > best) best = v; }
                        sum += best;
                    }
                    return cnt ? sum / cnt : null;
                };
                pairs = runDP((n, m) => {
                    const sc = baseScore(n, m);
                    if (sc <= 0) return sc;
                    const l = lex(n, m);
                    return l == null ? sc : sc + (l - 0.25) * 6;
                });
            }
            const map = pinned || new Map();
            for (const [n, m] of pairs) map.set(news[n].j, olds[m].k);
            restoreBtaParagraphs(ctx, base, seq, exactKeys, map);
            // #178. Older exports appended a progress line after the other
            // formats. Only recover a single missing pair in a complete series.
            const progress = ctx.bookProgress?.get(base);
            if (progress && seq.every(r => r.file === progress.file)) {
                const assigned = new Set(seq.map(r => r.exact || map.get(r.j)).filter(Boolean));
                const unpaired = seq.filter(r => !r.exact && !map.has(r.j));
                const all = ctx._seriesIdx.get(base);
                const unused = all.filter(([,key]) => !assigned.has(key));
                if (seq.length === all.length && assigned.size === seq.length - 1 && unused.length === 1 &&
                    unpaired.length === 1 && unpaired[0].text === progress.text &&
                    all.every(([,key]) => ctx.prevKeys.has(key) && !ctx.authorKeys?.has(key) &&
                        !ctx.referenced.has(key) && ctx.keyLangs.get(key)?.size === 1 && ctx.keyLangs.get(key).has('zh_CN'))) {
                    const key = unused[0][1], values = existingList(ctx.existingValues.get(key));
                    if (values.length === 1 && NS.hasCJK(values[0]) && /^[^%§\\\r\n]*%1\$s[^%§\\\r\n]*$/.test(values[0]))
                        map.set(unpaired[0].j, key);
                }
            }
            if (map.size) plan.set(base, map);
        }
        // #301: older inspection exports can have all four reformatted rows
        // appended under new names. Only bind orphan translations to empty
        // slots when the field signature is unique on both sides.
        if (ctx.inspectionFormats && !ctx.seriesLog.has('script.commands.fmt') &&
            new Set(ctx.inspectionFormats.map(row => row.file)).size === 1) {
            const base = 'script.commands.fmt';
            const identity = value => {
                if (typeof value !== 'string' || /%(?![1-9]\d*\$s)/.test(value)) return null;
                const color = /^\s*(§.)/.exec(value)?.[1];
                const args = [...value.matchAll(/%(\d+)\$s/g)].map(m => m[1]);
                if (!color || !args.length || /[\r\n]|\\n/.test(value)) return null;
                return [color, args.sort().join(','), /%\d+\$s%\d+\$s/.test(value)].join('|');
            };
            const previous = (ctx._seriesIdx.get(base) || []).map(([,key]) => key).filter(key =>
                ctx.prevKeys.has(key) && !ctx.indexedTables.authorKeys.has(key) && !ctx.referenced.has(key) &&
                !ctx.claimed.has(key) && !ctx.entries.has(key) && ctx.keyLangs.get(key)?.size === 1 &&
                ctx.keyLangs.get(key).has('zh_CN') && existingList(ctx.existingValues.get(key)).length === 1);
            const old = previous.map(key => ({ key, id:identity(existingList(ctx.existingValues.get(key))[0]) }));
            const rows = ctx.inspectionFormats.map(row => ({...row, id:identity(row.value)}));
            const links = new Map();
            for (const { key, id } of old) {
                if (!id || old.filter(r => r.id === id).length !== 1) continue;
                const matches = rows.filter(r => r.id === id);
                if (matches.length === 1 && !ctx.knownKeys.has(matches[0].key)) links.set(matches[0].j, key);
            }
            if (links.size) plan.set('#inspection', links);
        }
        return plan;
    }
    NS.alignSeries = alignSeries;

    function reserveFreeSlot(used, base) {
        let key = base, i = 1;
        while (used.has(key)) key = `${base}_${i++}`;
        used.add(key);
        return key;
    }

    class ExtractContext {
        constructor(options = {}) {
            this.knownKeys = options.knownKeys || new Set();         // 附加包中已有的所有 lang 键
            this.existingValues = options.existingValues || new Map(); // 源语言 lang 中已有的 键→值
            this.keyLangs = options.keyLangs || new Map();           // 键 → Set(有这个键的语言)
            this.prevKeys = options.prevKeys || new Set();           // 上次转换写进 lang 的键（标记行之后）
            this.claimed = new Set();      // 本次转换已认领的已有键（上次转换生成的）
            this.nameAliases = new Map();    // 同一个名称的另一种写法的键（item.x / item.x.name / 大小写不同）→ 沿用的键
            this.sourceOverride = new Map();
            this.alignPlan = options.alignPlan || null;   // 基础键 → (序号 → 上次的键)
            this.seriesLog = options.recordSeries ? new Map() : null;
            this.tagStrip = new Map();
            this.keyCopies = new Map();      // 新键 → 旧键：写 lang 时没有新键的语言照抄旧键的值       // 键 → 旧译文开头要去掉的界面标识（"dingUI:quota_blue§z"） // 键 → { value: 新原文, olds: [旧原文] }：沿用默认名称键并更新原文
            this.reusedPrev = 0;
            this.splitNewlines = options.splitNewlines !== false;
            this.entries = new Map();      // 新键 → { value, file, kind }
            this.keyFiles = new Map();     // 键 → Set(用到它的文件)
            this.used = new Set(this.knownKeys);
            this.dedupe = new Map();
            this.referenced = new Map();   // 引用到的已有键 → 文件
            this.untranslatable = [];      // { file, where, text, reason }
            this.warnings = [];
            this.inputTables = [];         // 玩家输入匹配（聊天关键词/正则），只导出
            this.soldierFormKeys = new Set();  // Author dictionary keys used by the native soldier form.
            this.numberedScriptKeys = new Map();  // Already allocated keys → author placeholder style.
            this.translations = new Map(); // 键 → Map(语言 → 已有译文)，来自脚本自带的多语言表
            this.packEntries = new Map();  // 包根目录 → Map(键→值)，用于 pack.name / pack.description
            this.stats = { files: 0 };
        }

        /**
         * 为文本分配键。
         * baseKey : 期望的键名
         * scope   : 去重范围；同一 scope 下相同文本复用同一个键。null = 不去重
         */
        alloc(baseKey, text, opts = {}) {
            const key = this._alloc(baseKey, text, opts);
            if (opts.protocolTag) {
                if (!this.keyFiles.has(key) && (key === baseKey || key.startsWith(baseKey + '_'))) {
                    (this.protocolTags ||= new Set()).add(key);
                }
            } else this.protocolTags?.delete(key);
            if (opts.requestHeader) {
                if (!this.keyFiles.has(key) && (key === baseKey || key.startsWith(baseKey + '_'))) {
                    (this.requestHeaders ||= new Map()).set(key, text);
                }
            } else this.requestHeaders?.delete(key);
            // 记录每个键被哪些文件用到（多个包放在一起时，按文件所在的包分别写 lang）
            if (opts.file) {
                if (!this.keyFiles.has(key)) this.keyFiles.set(key, new Set());
                this.keyFiles.get(key).add(opts.file);
            }
            return key;
        }

        /**
         * 界面路由标记标题（ACHV§l Progress）：标记留在译文外，只把标记后的可见文字写进 lang。
         * 所有分配仍走 alloc/_alloc（系列序号、预演对齐、去重与旧版完全一致）；这里只在 _alloc 之后改 entries / tagStrip。
         *  - 同系列旧键里有以 tag 开头的空闲键：恰好 1 个才可能迁移（旧值形态必须可确认），0 个走正文分配，多个保守回退
         *  - 整段文字已被别处占用（共享）、alloc 没返回唯一候选、旧值不能安全迁移：保持旧版行为（整段）并警告
         * 返回 { key, split }。split=false 时调用方按旧路径处理（整段键已分配，再 alloc 会命中去重）。
         */
        allocMarked(baseKey, tag, body, meta, contested = null) {
            const full = tag + body;
            if (!this._achvKeys) this._achvKeys = new Map();
            if (this._achvKeys.has(full)) return { key: this._achvKeys.get(full), split: true };
            const base = sanitizeKey(baseKey);
            const free = (k) => !this.entries.has(k) && !this.claimed.has(k) && !this.referenced.has(k);
            const valsOf = (k) => { const ev = this.existingValues.get(k); return (ev instanceof Set ? [...ev] : ev != null ? [ev] : []).filter(v => typeof v === 'string'); };
            const cands = [...this.knownKeys].filter(k => (k === base || (k.startsWith(base + '_') && /^[1-9]\d*$/.test(k.slice(base.length + 1)))) &&
                free(k) && valsOf(k).some(v => v.startsWith(tag)));
            const shared = this.dedupe.has(meta.scope + '\u0000' + full);
            const keep = (key, why) => { this.warn(`${meta.file}: ACHV 标题 "${full}" ${why}，保持整段（路由标记仍在译文里，请人工确认译文没有改动 ACHV）`); return { key, split: false }; };
            const splitAs = (key) => {
                this.entries.set(key, { value: body, file: meta.file, kind: meta.kind });
                this.dedupe.delete(meta.scope + '\u0000' + full);
                this._achvKeys.set(full, key);
                return { key, split: true };
            };
            if (!cands.length) {
                if (shared) return keep(this.alloc(baseKey, full, meta), '的整段文字已被别处使用');
                if (contested) {
                    // 可见文字也是同系列普通标题的文字：拆分后两个键的值都是正文，不能凭文字认领旧键。
                    // 只有旧 lang 里同系列空闲旧键的数量正好等于这个文件 title 的静态文字种数（上次转换的输出：每个标题一个键），
                    // 才按出现顺序认领（与首次转换的分配顺序一致）；否则按旧版同参数分配整段，只在得到全新键时拆分，认到已有键就保持整段
                    const idx = (k) => k === base ? 0 : +k.slice(base.length + 1);
                    const oldKeys = [...this.knownKeys].filter(k => (k === base || (k.startsWith(base + '_') && /^[1-9]\d*$/.test(k.slice(base.length + 1)))) && !this.referenced.has(k)).sort((a, b) => idx(a) - idx(b));
                    // 按出现顺序一一对应：第 i 个标题文字（ACHV 标题取标记后的正文）必须和第 i 个旧键的某个旧值“看起来是同一句话的原文/译文”
                    // （占位符、格式码、数字、长度比例，沿用系列认领的同一套判断）；任何一对对不上就不认领
                    const aligned = contested.consumers.length > 0 && oldKeys.length === contested.consumers.length &&
                        oldKeys.every((k, i) => valsOf(k).some(v => seriesCompat(seriesFeat(contested.consumers[i]), seriesFeat(v), true)));
                    if (!aligned) {
                        const key = this.alloc(baseKey, full, meta);   // 与旧版同参数
                        if (this.knownKeys.has(key)) return keep(key, `的可见文字 "${body}" 也用于普通标题，旧键 ${key} 的归属无法确认`);
                        return splitAs(key);
                    }
                }
                const key = this.alloc(baseKey, body, { ...meta, scope: 'script\u0000ui-marker:ACHV' });
                this._achvKeys.set(full, key);
                return { key, split: true };
            }
            const key = this.alloc(baseKey, full, meta);     // 与旧版同参数：序号、seriesLog、alignPlan、去重完全一致
            if (cands.length > 1) return keep(key, `有多个同系列旧键（${cands.join('、')}）含 ACHV，无法确认身份`);
            if (shared) return keep(key, '的整段文字已被别处使用');
            if (key !== cands[0]) return keep(key, `的旧键 ${cands[0]} 没有被认领`);
            const vals = valsOf(key);
            const ok = vals.every(v => v.startsWith(tag) ? !v.slice(tag.length).includes('ACHV') : !v.includes('ACHV'));
            if (!ok) return keep(key, `的旧译文（键 ${key}）含 ACHV 但不是以 "${tag}" 开头，不能安全迁移`);
            this.tagStrip.set(key, tag);
            return splitAs(key);
        }

        _alloc(baseKey, text, { file = '', kind = '', scope = null, numbered = false, itemPrefix = '', playback = null, nameAlias = true, matchLangLines = false, cameraFormats = null } = {}) {
            text = dedentCode(text);
            const base = sanitizeKey(baseKey);
            if (scope) {
                const d = this.dedupe.get(scope + '\u0000' + text);
                if (d) return d;
            }
            let key;
            // #337. Reuse the verified playback key and update only a
            // verbatim old source, leaving translated rows untouched.
            if (playback && playback.value === text && this.prevKeys.has(playback.key) &&
                !this.entries.has(playback.key) && !this.claimed.has(playback.key) && !this.referenced.has(playback.key)) {
                key = playback.key;
                this.claimed.add(key);
                const previous = this.existingValues.get(key);
                // An exact hit still belongs to the normal language fill section.
                if (!previous?.has?.(text) || previous.has(NS.toLangValue(playback.old))) {
                    this.reusedPrev++;
                    this.entries.set(key, {value:text,file,kind});
                    this.sourceOverride.set(key, {value:text,olds:[playback.old]});
                }
                if (scope) this.dedupe.set(scope + '\u0000' + text, key);
                return key;
            }
            // 脚本里的文字正好是某个物品 / 方块 / 实体的现成名称（音乐唱片名、物品名）：直接用那个名称键，不另建一条
            const npcName = kind === 'dialogue' && /\.npc_name$/.test(base);
            // A reused series head counts as occupied too. Otherwise subsequent names
            // in this indexed pack can switch to an entity key and offset the remaining rows.
            const indexed = this.indexedTables;
            const hudSeries = indexed?.hudSeries.get(file)?.has(base);
            const hudText = indexed?.hudFiles.has(file) && (kind === 'script' || kind === 'ui');
            const menuNames = kind === 'script' && base === 'script.lang.str' && this.btaMenuNames?.get(file);
            const menuKey = menuNames && menuNames.get(text);
            if (menuKey) {
                if (scope) this.dedupe.set(scope + '\u0000' + text, menuKey);
                return menuKey;
            }
            // A native panel's first row has occupied a slot even if the dry
            // run couldn't claim its key. A later name must not remove a slot.
            const panel = this.orePanels?.get(file) || this.moonForms?.get(file) || this.bookTables?.get(file);
            const reusedHead = (hudText || indexed?.scripts.has(file)) && this.claimed.has(base) ||
                panel && base === panel + 'str' && this._seriesState?.get(base)?.ord > 0;
            if (nameAlias && !(menuNames && menuNames.has(text)) && !itemPrefix && (/^(script|item|block|entity|ui)$/.test(kind) || npcName) && !this.entries.has(base) && !reusedHead) {
                if (!this._nameIdx) {
                    this._nameIdx = new Map();
                    for (const [k, ev] of this.existingValues) {
                        if (!/^(item|tile|entity)\.[^.]+(\.name)?(\.short)?$/.test(k)) continue;
                        for (const v of (ev instanceof Set ? ev : [ev])) {
                            if (typeof v !== 'string') continue;
                            // 也按去掉首尾颜色码的写法登记（显示位置会把开头的 §b 拆出去）
                            for (const x of new Set([v, v.replace(/^(?:\u00a7.)+|(?:\u00a7.)+$/g, '')])) { if (!x) continue; if (!this._nameIdx.has(x)) this._nameIdx.set(x, []); this._nameIdx.get(x).push(k); }
                        }
                    }
                }
                // #287: replay the HUD's original name lookup. A name generated for
                // an item on a previous run was not an author alias on first import.
                const matches = this._nameIdx.get(text) || [];
                const ks = hudText ? matches.filter(k => !this.prevKeys.has(k) || indexed.authorKeys.has(k)) : matches;
                // 脚本：任何现成名称都可以；NPC 名字：实体名；物品 / 方块 / 实体：只用同一个 ID 的（大小写不同、带不带 .name）
                const idOf = (k) => k.replace(/^(item|tile|entity)\./, '').replace(/\.name$/, '').toLowerCase();
                const nk = kind === 'script' || kind === 'ui' ? ks[0] : npcName ? ks.find(k => k.startsWith('entity.')) : ks.find(k => idOf(k) === idOf(base));
                if (nk) { if (scope) this.dedupe.set(scope + '\u0000' + text, nk); return nk; }
            }
            // 物品 / 方块 / 实体自己的默认名称键（item.x.name、tile.x.name）已在 lang 里、但 display_name 写的是另一段文字：
            // display_name 会盖过 lang 里那条，它已经没用了 → 直接沿用这个键，把原文更新成 display_name 的文字（不另建 _1）
            // lang 里的同一个名称键（大小写不同、没带 .name 的写法也算）
            let own = null;
            if (/^(item|block|entity)$/.test(kind) && /^(item|tile|entity)\.[^.]+\.name$/.test(base) && base.indexOf(':') > 0) {
                if (this.knownKeys.has(base)) own = base;
                else {
                    const want = new Set([base.toLowerCase(), base.replace(/\.name$/, '').toLowerCase()]);
                    if (!this._lowerKeys) { this._lowerKeys = new Map(); for (const k of this.knownKeys) { const l = k.toLowerCase(); if (!this._lowerKeys.has(l)) this._lowerKeys.set(l, []); this._lowerKeys.get(l).push(k); } }
                    for (const w of want) if (this._lowerKeys.has(w)) { own = this._lowerKeys.get(w)[0]; break; }
                }
                if (own) {
                    // 同一个名称的其他写法（item.x 和 item.x.name 同时存在、大小写不同）：写 lang 时并进沿用的键，不再输出两遍
                    if (!this._lowerKeys) { this._lowerKeys = new Map(); for (const k of this.knownKeys) { const l = k.toLowerCase(); if (!this._lowerKeys.has(l)) this._lowerKeys.set(l, []); this._lowerKeys.get(l).push(k); } }
                    for (const w of [base.toLowerCase(), base.replace(/\.name$/, '').toLowerCase()]) for (const k of this._lowerKeys.get(w) || []) if (k !== own && !this.nameAliases.has(k)) this.nameAliases.set(k, own);
                }
            }
            if (own && !this.entries.has(own) && !this.claimed.has(own) && !this.referenced.has(own)) {
                const base0 = base;
                const olds = [];
                for (const k of [own, ...[...this.nameAliases].filter(([, o]) => o === own).map(([a]) => a)]) {
                    const ev = this.existingValues.get(k);
                    for (const v of ev instanceof Set ? ev : ev != null ? [ev] : []) if (!olds.includes(v)) olds.push(v);
                }
                // 只有旧值和新文字是同一种文字（都是英文 / 都是中文）才算过时的原文；不同文字是译文，交给下面的逻辑
                if (olds.includes(text) && own !== base0) { this.claimed.add(own); if (scope) this.dedupe.set(scope + '\u0000' + text, own); return own; }
                if (!olds.includes(text) && olds.some(o => NS.hasCJK(o) === NS.hasCJK(text))) {
                    // 旧原文只算和新文字同一种文字的（另一种文字的是译文，要保留）
                    this.sourceOverride.set(own, { value: text, olds: olds.filter(o => NS.hasCJK(o) === NS.hasCJK(text)) });
                    this.entries.set(own, { value: text, file, kind });
                    this.claimed.add(own);
                    if (scope) this.dedupe.set(scope + '\u0000' + text, own);
                    return own;
                }
            }
            // 上次转换生成的同系列键（base、base_1、base_2……，中间可能有被删掉的空号）：
            // 1) 原文相同（把上次输出的 en_US.lang 一起放回来）→ 直接复用
            // 2) 只有译文、没有原文这一侧的语言（只放回了翻译好的 zh_CN.lang）→ 按顺序认领。
            //    新版本可能多提取或少提取了几条，序号会整体错开：认领前核对占位符、格式代码、换行、数字和长度，
            //    对不上的不认；有特征的条目（占位符、格式代码、数字……）对上后据此校正错开的位数
            if (!this._seriesIdx) {
                this._seriesIdx = new Map();
                this._seriesPos = new Map();
                this._valIdx = new Map();
                this._featCache = new Map();
                const put = (b, i, k) => { if (!this._seriesIdx.has(b)) this._seriesIdx.set(b, []); this._seriesIdx.get(b).push([i, k]); };
                for (const k of this.knownKeys) {
                    put(k, 0, k);
                    const m = /^(.+)_([1-9]\d*)$/.exec(k);
                    if (m) put(m[1], +m[2], k);
                }
                for (const [b, v] of this._seriesIdx) {
                    v.sort((a, c) => a[0] - c[0]);
                    const pos = new Map();
                    for (const [i, k] of v) if (!pos.has(k) || i < pos.get(k)) pos.set(k, i);
                    this._seriesPos.set(b, pos);
                }
                for (const [k, ev] of this.existingValues) {
                    const vs = ev instanceof Set ? ev : ev != null ? [ev] : [];
                    for (const v of vs) {
                        if (typeof v !== 'string') continue;
                        let a = this._valIdx.get(v);
                        if (!a) this._valIdx.set(v, a = []);
                        a.push(k);
                    }
                }
            }
            const seriesI = this._seriesIdx.get(base) || [];
            // #222: a filtered table leaves intentional gaps. Walk the full array for
            // translation-only history. With the source present, follow exact matches
            // even if a row was inserted, never borrow another row's translation.
            // #290: collection labels and their adjacent descriptions share the
            // same series. Keep their positions even when a label has no translation.
            const equipment = indexed?.equipmentTables?.has(file);
            if (hudSeries || indexed?.files.has(file) || equipment || itemPrefix ||
                (base === 'script.config.str' && indexed?.collections?.has(file))) {
                const value = NS.toLangValue(text);
                // #203: prior item names included the technical ID and delimiter.
                const originals = itemPrefix ? [value, itemPrefix + value] : [value];
                const free = k => !this.entries.has(k) && !this.referenced.has(k) && !this.claimed.has(k) &&
                    (!this.used.has(k) || (this.prevKeys.has(k) && !indexed.authorKeys.has(k) &&
                        indexed.sources.every(m => !m.has(k) || originals.includes(m.get(k)))));
                const slot = this.kingdomSlots?.get(base)?.get(value);
                if (slot && free(slot)) key = slot;
                for (const original of originals) {
                    if (key) break;
                    key = this._valIdx.get(original)?.find(k => this._seriesPos.get(base)?.has(k) && free(k) &&
                        indexed.sources.some(m => m.get(k) === original));
                    if (key) break;
                }
                if (!key) {
                    let i = indexed.next.get(base) || 0;
                    do {
                        key = i ? base + '_' + i : base;
                        i++;
                    } while (!free(key));
                    indexed.next.set(base, i);
                    if (equipment && base === 'script.commands.fmt') {
                        if (this.seriesLog) (this.inspectionFormats ||= []).push({ file, j:i-1, key, value });
                        const old = this.alignPlan?.get('#inspection')?.get(i-1);
                        if (!this.used.has(key) && old && free(old)) key = old;
                    }
                }
                this.used.add(key);
                if (this.prevKeys.has(key)) this.claimed.add(key);
                // #230: keep exact matches in the original fill section, in
                // the same order as a normal script history claim.
                if (!equipment || !this.existingValues.get(key)?.has?.(text)) this.entries.set(key, { value: text, file, kind });
                if (scope) this.dedupe.set(scope + '\u0000' + text, key);
                return key;
            }
            if (seriesI.length > 1 || (seriesI.length === 1 && this.keyLangs.size)) {
                const reserved = this.btaPinnedScriptKeys;
                const owner = (base === 'script.i18n.str' || base === 'script.lang.str' ||
                    base === 'script.index.str' || base === 'script.city2.str') && reserved &&
                    [...reserved].find(([key, binding]) =>
                        (key.startsWith(base + '_') || (base === 'script.city2.str' && key === base)) &&
                        binding.file === file && binding.source === text);
                const free = (k) => !reserved?.has(k) && !this.claimed.has(k) && !this.entries.has(k) && !this.referenced.has(k);
                const pos = this._seriesPos.get(base);
                let hit = owner ? owner[0] : null, hitI = owner ? -1 : Infinity;
                // #431：地图菜单里的多行原文在语言文件中以 \n 保存，直接匹配后不再参与译文猜测。
                // #459: an empty match is deliberate. A missing unsaved
                // template must not take a row intended for a later call.
                const camera = cameraFormats && cameraFormats.get(text);
                const exact = camera || this._valIdx.get(text) ||
                    ((matchLangLines || indexed?.scripts.has(file)) && text.includes('\n') && this._valIdx.get(NS.toLangValue(text))) || [];
                const equivalent = numbered ? this._valIdx.get(numberedValue(text, numbered)) || [] : [];
                for (const k of exact.concat(equivalent)) {
                    if (!free(k)) continue;
                    const i = pos.get(k);
                    if (i != null && i < hitI) { hitI = i; hit = k; }
                }
                if (!this._seriesState) this._seriesState = new Map();
                if (!this._seriesState.has(base)) this._seriesState.set(base, { ord: 0, off: 0 });
                const st = this._seriesState.get(base), j = st.ord++;
                // Do not let a missing state pair with a trailing duplicate
                // in the dry run. Keep its position for the remaining rows.
                if (this.seriesLog && (!camera || hit)) {
                    if (!this.seriesLog.has(base)) this.seriesLog.set(base, []);
                    this.seriesLog.get(base).push({ j, text, file, numbered, exact: hit || null });
                }
                const planned = this.alignPlan && this.alignPlan.get(base);
                // A stale fallback in a shared entity slot is not an exact script match.
                if (hit && planned?.get(pos.get(hit))?.entity) hit = null;
                const current = planned?.get(j), book = current?.book;
                if (hit && book && (hit !== book || current.mixed)) hit = null;
                if (!hit && planned && !camera) {
                    // 预演后整体对齐得到的认领方案（见 alignSeries）
                    const slot = current, k = book ?? slot?.paragraph ?? slot;
                    if (k?.entity) {
                        if (scope) this.dedupe.set(scope + '\u0000' + text, k.entity);
                        return k.entity;
                    }
                    if (k && free(k)) {
                        // Restoring an unpaired paragraph must not renumber
                        // later fields that still need a new script key.
                        if (slot?.paragraph) reserveFreeSlot(this.used, base);
                        this.claimed.add(k);
                        this.reusedPrev++;
                        this.entries.set(k, { value: text, file, kind });
                        if (scope) this.dedupe.set(scope + '\u0000' + text, k);
                        return k;
                    }
                } else if (!hit && this.keyLangs.size && !cameraFormats) {
                    const cjk = NS.hasCJK(text);
                    const sideOf = (l) => cjk ? /^(zh|ja|ko)_/.test(l) : /^en_/.test(l);
                    const a = seriesFeat(numbered ? numberedValue(text, numbered) : text);
                    const strong = a.ph + a.nl + a.codes.length / 2 + (a.nums ? 1 : 0) > 0;
                    const e = j + st.off;
                    // 没有占位符、换行、格式代码、数字的句子只能认原来的序号。有这些特征时才在前后 80 条里找最近的。
                    // 以前每条新句子都把整串旧键的译文再算一遍，四千条的系列会在每个文件上停住。
                    const feats = (k) => {
                        let f = this._featCache.get(k);
                        if (f) return f;
                        const ev = this.existingValues.get(k);
                        const vs = ev instanceof Set ? [...ev] : ev != null ? [ev] : [];
                        f = vs.map(seriesFeat);
                        this._featCache.set(k, f);
                        return f;
                    };
                    const eligible = (k) => free(k) && (this.prevKeys.has(k) || ![...(this.keyLangs.get(k) || [])].some(sideOf));
                    const lower = (target) => {
                        let lo = 0, hi = seriesI.length;
                        while (lo < hi) {
                            const mid = (lo + hi) >> 1;
                            if (seriesI[mid][0] < target) lo = mid + 1; else hi = mid;
                        }
                        return lo;
                    };
                    let best = null;
                    const from = lower(strong ? e - 80 : e), to = strong ? e + 80 : e;
                    for (let p = from; p < seriesI.length && seriesI[p][0] <= to; p++) {
                        const [i, k] = seriesI[p];
                        if (!eligible(k)) continue;
                        const profiles = numbered ? existingList(this.existingValues.get(k)).map(v => seriesFeat(numberedValue(v, numbered))) : feats(k);
                        if (!profiles.some(f => seriesCompat(a, f, i === e))) continue;
                        if (!best || Math.abs(i - e) < Math.abs(best[0] - e)) best = [i, k];
                    }
                    if (best && (strong ? Math.abs(best[0] - e) <= 80 : best[0] === e)) {
                        hit = best[1];
                        if (strong) st.off = best[0] - j;
                        this.claimed.add(hit);
                        this.reusedPrev++;
                        this.entries.set(hit, { value: text, file, kind });
                        if (scope) this.dedupe.set(scope + '\u0000' + text, hit);
                        return hit;
                    }
                    hit = null;
                }
                if (hit) {
                    this.claimed.add(hit);
                    if (owner || camera && !existingList(this.existingValues.get(hit)).includes(NS.toLangValue(text)))
                        this.entries.set(hit, { value: text, file, kind });
                    if (scope) this.dedupe.set(scope + '\u0000' + text, hit);
                    return hit;
                }
            }
            // 附加包里已有这个键且值相同 → 直接复用
            const ev = this.existingValues.get(base);
            const evList = ev instanceof Set ? [...ev] : (ev != null ? [ev] : []);
            if (evList.includes(text) || numbered && evList.includes(numberedValue(text, numbered))) {
                key = base;
            } else if (!cameraFormats && evList.length && evList.every(v => NS.hasCJK(v) !== NS.hasCJK(text)) && !this.entries.has(base) && !this.referenced.has(base)
                && evList.some(v => seriesCompat(seriesFeat(numbered ? numberedValue(text, numbered) : text), seriesFeat(numbered ? numberedValue(v, numbered) : v), true))) {
                // 已有键的值是另一种文字（如 en_US 的 "Altar" 对应 "祭坛"）→ 视为同一条的译文，复用键，
                // 原文只会补进缺少该键的语言文件
                key = base;
                this.entries.set(key, { value: text, file, kind });
            } else {
                key = reserveFreeSlot(this.used, base);
                this.entries.set(key, { value: text, file, kind });
            }
            if (scope) this.dedupe.set(scope + '\u0000' + text, key);
            return key;
        }

        addTranslation(key, lang, value) {
            if (!this.translations.has(key)) this.translations.set(key, new Map());
            const m = this.translations.get(key);
            if (!m.has(lang)) m.set(lang, value);
        }

        ref(key, file) {
            if (typeof key === 'string') key = key.replace(/^%(?=[^%\s])/, '');   // "%tile.x.name" 引用的是 tile.x.name
            if (typeof key === 'string' && !this.referenced.has(key)) this.referenced.set(key, file);
        }

        report(file, where, text, reason) {
            if (isEmptyText(text)) return;
            // 只有格式码（§u）、数字、技术 ID、已有翻译键的不是给玩家看的文字，不列入报告
            if (!NS.looksLikeText(text) || this.isKey(text)) return;
            this.untranslatable.push({ file, where, text, reason });
        }

        warn(msg) {
            this.warnings.push(msg);
        }

        setPackEntry(packRoot, key, value) {
            if (!this.packEntries.has(packRoot)) this.packEntries.set(packRoot, new Map());
            this.packEntries.get(packRoot).set(key, value);
        }

        isKey(s) {
            // 基岩版里 "%键名" 表示“按此键翻译”（如 "%tile.mod.block.name"），同样视为已有键
            if (typeof s === 'string' && /^\s*%[A-Za-z]/.test(s) && isLikelyKey(s.trim().slice(1), this.knownKeys)) return true;
            return isLikelyKey(s, this.knownKeys);
        }

        /**
         * 把一段文本变成 rawtext 节点数组。
         *  - 首尾的格式码 / 空白单独保留为 {text}
         *  - 按需把换行拆成多个键（lang 值不能含真换行）
         *  - 文本里有动态占位符时生成 translate + with
         * 返回 null 表示不需要翻译。
         */
        rawParts(text, baseKey, meta = {}) {
            if (typeof text !== 'string') return null;
            const hasSentinel = /\d+|\d+/.test(text);
            const literalOnly = text.replace(SENTINEL_RE, ' ');
            // mode 'display'：已确定是给玩家看的位置（告示牌、NPC 对话），只要有文字就翻译
            // "%stats.total" 这类键引用不算文字：只剩引用、格式码、标点的整段不提取
            const textOk = (t) => {
                if (meta.mode === 'display') return NS.hasLetters(NS.stripKeyRefs(t)) || NS.isPunctText(t);
                // #194: paired arrows on a tellraw heading are decoration.
                // Test the inner text for code, but allocate the original line.
                if (meta.tellraw && t.includes('=>')) {
                    t = NS.stripFormatting(t).replace(/^[ \t]*=>[ \t]([^<>\r\n]*)[ \t]<=[ \t]*$/gm, '$1');
                }
                return looksLikeText(t, meta.mode || 'loose') || (meta.punct && NS.isShownText(t));
            };
            if (!textOk(literalOnly)) return null;
            // 带键引用又有别的文字：写进 lang 后 % 会被转义成 %%，引用就失效了 → 不改，列入需人工翻译
            if (NS.hasKeyRefs(literalOnly)) {
                if (meta.file) this.report(meta.file, meta.where || '文本', text.replace(SENTINEL_RE, '…'), '含 %键 引用（游戏按键翻译），写进 lang 会失效，保持原样');
                return null;
            }
            if (!hasSentinel && this.isKey(text)) { this.ref(text.trim(), meta.file); return null; }

            const nodes = [];
            // 以前整段（连同界面标识）写进 lang 的：沿用那个键，各语言值里开头的标识去掉，译文保留
            const allocT = (value) => {
                if (tagged) {
                    const full = tagged + value;
                    for (const [k, ev] of this.existingValues) {
                        if (!(ev instanceof Set ? ev.has(full) : ev === full)) continue;
                        if (this.entries.has(k) || this.claimed.has(k) || this.referenced.has(k)) continue;
                        this.claimed.add(k);
                        this.entries.set(k, { value, file: meta.file, kind: meta.kind });
                        if (meta.scope) this.dedupe.set(meta.scope + '\u0000' + value, k);
                        this.tagStrip.set(k, tagged);
                        return k;
                    }
                }
                return this.alloc(baseKey, value, meta);
            };
            const m = /^((?:§.|\s)*)([\s\S]*?)((?:§.|\s)*)$/.exec(text);
            let lead = m[1], body = m[2];
            const tail = m[3];
            // 开头是给自定义界面认的内部标识（"dingUI:quota_blue§z剩余天数…"）：原样保留在译文外，只翻后面的文字
            const tag = /^([A-Za-z_][\w-]*(?::[\w.\/-]+|_[\w.\/-]*)(?:§.)+)(?=[\s\S])/.exec(body);
            let tagged = null;
            if (tag && textOk(body.slice(tag[1].length).replace(SENTINEL_RE, ' '))) { lead += tag[1]; body = body.slice(tag[1].length); tagged = tag[1]; }
            if (lead) nodes.push({ text: lead });

            if (hasSentinel) {
                const args = [];
                let n = 0;
                const value = NS.pctArgs(body).replace(SENTINEL_RE, (s) => {
                    args.push({ text: s });
                    return `%${++n}$s`;
                });
                const key = allocT(value);
                nodes.push({ translate: key, with: { rawtext: args } });
            } else {
                const lines = this.splitNewlines && !meta.noSplit ? body.split(/\r?\n/) : [body];
                lines.forEach((line, i) => {
                    if (i > 0) nodes.push({ text: '\n' });
                    if (!line) return;
                    if (textOk(line)) {
                        nodes.push({ translate: lines.length === 1 ? allocT(line) : this.alloc(baseKey, line, meta) });
                    } else {
                        nodes.push({ text: line });
                    }
                });
            }
            if (tail) nodes.push({ text: tail });
            return nodes;
        }

        /**
         * 递归处理一个 RawMessage 对象（{rawtext:[...]}），把 text 节点改成 translate。
         * 原地修改，返回是否有改动。
         */
        processRawMessage(msg, baseKey, meta = {}) {
            if (!msg || typeof msg !== 'object') return false;
            // 先登记这条消息里已经在用的键（旧版转换过的 tellraw 里 {"translate":"world.command.x"}），
            // 免得给同一条里的其他文字分配键时把它当成“上次生成、可以认领”的键
            if (!meta._scanned) {
                const walkRefs = (o) => { if (!o || typeof o !== 'object') return; if (typeof o.translate === 'string') this.ref(o.translate, meta.file); for (const v of Array.isArray(o) ? o : Object.values(o)) walkRefs(v); };
                walkRefs(msg);
                meta = { ...meta, _scanned: true };
            }
            let changed = false;
            if (typeof msg.translate === 'string') this.ref(msg.translate, meta.file);
            if (msg.with && typeof msg.with === 'object' && !Array.isArray(msg.with)) {
                if (this.processRawMessage(msg.with, baseKey, meta)) changed = true;
            }
            if (Array.isArray(msg.rawtext)) {
                const out = [];
                for (const node of msg.rawtext) {
                    if (node && typeof node === 'object' && typeof node.text === 'string'
                        && Object.keys(node).length === 1) {
                        const parts = this.rawParts(node.text, baseKey, meta);
                        if (parts) { out.push(...parts); changed = true; continue; }
                    } else if (node && typeof node === 'object') {
                        if (this.processRawMessage(node, baseKey, meta)) changed = true;
                    }
                    out.push(node);
                }
                if (changed) msg.rawtext = out;
            }
            return changed;
        }
    }

    NS.ExtractContext = ExtractContext;
    NS.SENTINEL_RE = SENTINEL_RE;
})(typeof globalThis !== 'undefined' ? globalThis : this);
