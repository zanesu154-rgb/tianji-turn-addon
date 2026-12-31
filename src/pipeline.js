/* ================================================================
 *  pipeline.js —— 主流程（与 DOM / zip 无关，可在 Node 中测试）
 *
 *  fs 接口：
 *    list()                → 所有文件路径（不含目录）
 *    readText(path)        → Promise<string>
 *    writeText(path, text)
 *    move(from, to)        （仅在需要把根目录的包挪进子文件夹时使用）
 * ================================================================ */
(function (root) {
    'use strict';
    const NS = root.AddonI18n;
    const {
        parseJsonLenient, parseLang, toLangValue, fixMixedPlaceholders, hasCJK, humanizeIdentifier,
        ExtractContext, translateCommand, fileBaseOf,
    } = NS;

    const DEFAULT_OPTIONS = {
        sourceLang: 'auto',            // auto | zh_CN | en_US | ...
        targetLangs: ['en_US', 'zh_CN'],
        splitNewlines: false,          // lang 支持 \n 换行（游戏内实测），多行文本默认一个键
        sayMode: 'tellraw',            // say/tell 转换：keep | tellraw | titleraw | actionbar
        listCommandBlockNames: false,  // 命令方块名称多为作者工作用标记，默认不列入需人工翻译
        includeHiddenItems: false,
        removeJunkLang: true,
        bakeZh: false,                 // 名字标签等只认纯文字的位置，按简体中文固定写入（仅简体中文界面提供）
        bakeLang: null,                // 上传的已翻译 lang（Map 键→值），优先使用          // 删除语言文件里模板残留的无效条目（见 lang-blacklist.js）     // 创造物品栏里不显示的物品 / 方块、不显示的刷怪蛋：默认不提取
        processScripts: true,
        injectRuntime: true,
        fillMissing: true,
        placeholderNames: true,
        scriptLangFields: '',          // 空 = 自动识别；off = 关闭；s=en_US, v=vi_VN = 手动
        baseName: 'addon',
    };

    const MARK = '## ==== addon-i18n ====';

    const FILL_MARK = MARK + ' 从其他语言补全（待翻译）';

    // #439：旧地图有时把整张原版英文表当作改名模板。仅在本 RP 中有大量
    // 完全相同的键值对时启用，不能用键名、文件大小或地图名称判断改写项。
    async function vanillaEnglish(langs, fill, pending, log) {
        const ref = NS.vanillaEnglish1905, en = langs.get('en_US');
        if (!ref || !en) return;
        const minimum = Math.ceil(ref.rows.length / 16 * 0.95);
        // 1.9.0.5 词表的版本特征，在对照的 1.9.0.0、1.12.1 词表中均不存在。
        if (en.map.size < minimum || !['feedbackScreen.suggestionLink', 'feedbackScreen.bugLink',
            'feedbackScreen.helpLink'].some(k => en.map.has(k))) return;
        if (!root.crypto?.subtle) {
            log('[lang] 无法核对原版英文词典，请在 HTTPS 或本地文件中转换', 'warn');
            return;
        }
        const pairs = new Set(ref.rows.match(/.{16}/g)), encoder = new TextEncoder();
        const matches = async (k, v, previous) => {
            const bytes = encoder.encode(JSON.stringify([k, v]));
            const digest = await root.crypto.subtle.digest('SHA-256', bytes);
            const id = btoa(String.fromCharCode(...new Uint8Array(digest, 0, 12)));
            return pairs.has(id) || (previous && ref.numbered.includes(id));
        };
        const stock = new Map(), entries = [...en.map], old = en.raw.includes(MARK);
        for (let i = 0; i < entries.length; i += 128) {
            const batch = entries.slice(i, i + 128);
            const hits = await Promise.all(batch.map(([k, v]) => matches(k, v, old)));
            batch.forEach(([k, v], j) => { if (hits[j]) stock.set(k, v); });
            if (stock.size + entries.length - i - batch.length < minimum) return;
        }
        log('[lang] 识别原版英文词典，保留客户端本地化：' + stock.size + ' 条');

        // 旧稿只认 LFMC 补全段中逐字相同的副本，保留自写行、注释及译文。
        // 旧版可能已对英文或译文的混用占位符自动编号，这种变体也要验证指纹。
        if (fill) for (const [lang, e] of langs) {
            if (lang === 'en_US' || !e.raw.includes(FILL_MARK)) continue;
            const notes = NS.langNotes(en.raw, MARK), kept = [];
            let generated = false, removed = 0;
            for (const line of e.raw.split('\n')) {
                const text = line.replace(/\r$/, '');
                if (text.trimStart().startsWith(MARK)) generated = text === FILL_MARK;
                if (generated && !text.startsWith('#') && text.includes('=')) {
                    const k = text.slice(0, text.indexOf('='));
                    const v = e.map.get(k);
                    // 英文也可能已被作者改名。此时校验旧副本，交由正常补全流程写入新名。
                    if (en.map.has(k) && v != null && text === k + '=' + v + (notes.get(k)?.tail || '') &&
                        (stock.get(k) === v || await matches(k, v, true))) {
                        removed++;
                        continue;
                    }
                }
                kept.push(line);
            }
            if (removed) {
                e.raw = kept.join('\n');
                e.map = parseLang(e.raw);
                pending.set(e.path, e.raw);
            }
        }
        return stock;
    }

    function isJunk(path) {
        const parts = path.split('/');
        const name = parts[parts.length - 1];
        if (name.startsWith('._') || ['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(name)) return true;
        return parts.some(p => ['__MACOSX', 'node_modules', '.git', '.vscode', '.idea'].includes(p));
    }

    function packTypeOf(manifest) {
        const types = (manifest.modules || []).map(m => m && m.type).filter(Boolean);
        if (types.includes('resources')) return 'RP';
        if (types.some(t => t === 'data' || t === 'script' || t === 'javascript' || t === 'client_data')) return 'BP';
        if (types.includes('skin_pack')) return 'skin';
        if (types.includes('world_template')) return 'world';
        return 'unknown';
    }

    function detectSourceLang(values) {
        let cjk = 0, kana = 0, hangul = 0, total = 0;
        for (const v of values) {
            total++;
            if (/[぀-ヿ]/.test(v)) kana++;
            else if (/[가-힯]/.test(v)) hangul++;
            else if (hasCJK(v)) cjk++;
        }
        if (!total) return 'en_US';
        if (kana / total > 0.2) return 'ja_JP';
        if (hangul / total > 0.2) return 'ko_KR';
        if (cjk / total > 0.3) return 'zh_CN';
        return 'en_US';
    }

    function csvCell(s) {
        const t = String(s == null ? '' : s);
        return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    }

    /** 只记写入、不改原文件的预演文件系统 */
    class OverlayFS {
        constructor(base) { this.base = base; this.w = new Map(); this.gone = new Set(); }
        list() { const s = new Set(this.base.list().filter(p => !this.gone.has(p))); for (const k of this.w.keys()) s.add(k); return [...s]; }
        async readText(p) { if (this.w.has(p)) { const v = this.w.get(p); return typeof v === 'string' ? v : new TextDecoder().decode(v); } return this.base.readText(p); }
        async readBytes(p) { if (this.w.has(p)) { const v = this.w.get(p); return typeof v === 'string' ? new TextEncoder().encode(v) : v; } return this.base.readBytes(p); }
        writeText(p, t) { this.w.set(p, t); this.gone.delete(p); }
        writeBytes(p, b) { this.w.set(p, b); this.gone.delete(p); }
        async move(a, b) { const v = this.w.has(a) ? this.w.get(a) : await this.base.readBytes(a); this.w.delete(a); this.gone.add(a); this.w.set(b, v); this.gone.delete(b); }
    }

    /** 原版名字的其他语言表（约 1 MB）：转换时才加载，加载失败就只用英文 */
    let intlLoading = null;
    NS.ensureVanillaIntl = function () {
        if (!NS.VANILLA || NS.VANILLA.intl) return Promise.resolve();
        if (typeof document === 'undefined') return Promise.resolve();
        if (!intlLoading) intlLoading = new Promise((resolve) => {
            const me = document.querySelector('script[src*="src/pipeline.js"]');
            const v = me ? (me.getAttribute('src').split('?')[1] || '') : '';
            const el = document.createElement('script');
            el.src = 'src/vanilla-names-intl.js' + (v ? '?' + v : '');
            el.onload = () => resolve();
            el.onerror = () => resolve();
            document.head.appendChild(el);
        });
        return intlLoading;
    };

    async function writeLanguagesJson(fs, pending, root, langs) {
        const p = root ? `${root}/texts/languages.json` : 'texts/languages.json';
        let list = [];
        if (pending.has(p)) list = JSON.parse(pending.get(p));
        else if (fs.list().includes(p)) {
            const d = parseJsonLenient(await fs.readText(p));
            if (Array.isArray(d)) list = d;
        }
        let changed = false;
        for (const l of langs) if (!list.includes(l)) { list.push(l); changed = true; }
        if (changed) pending.set(p, JSON.stringify(list, null, 2));
    }

    // #213: the client cannot strip colors from a translation. Use each locale's
    // full name to fill only untouched (or just added) plain names.
    function trackerNames(raw, lang, ctx, old, parent) {
        if (!ctx.trackerNames?.size || !raw.includes(MARK)) return raw;
        const map = parseLang(raw);
        const at = raw.indexOf(MARK);
        return raw.slice(0,at) + raw.slice(at).replace(/^([^#\s=]+)=([^\r\n]*)$/gm, (line,key,value) => {
            const full = ctx.trackerNames.get(key);
            if (!full || !map.has(full)) return line;
            const tr = ctx.translations.get(key);
            const initial = tr.get(lang) ?? tr.get('en_US');
            const text = map.get(full).replace(/§./g,'');
            const printed = map.get(key);
            // A newly filled child row may already carry an explicitly
            // translated short name from the parent. Inherit that choice.
            if (parent?.get(key) === printed && printed !== initial &&
                printed !== parent.get(full)?.replace(/§./g,'')) return line;
            if ((old?.has(key) && old.get(key) !== initial) || !text.trim() || /\\n|~LINEBREAK~/.test(text) ||
                !value.startsWith(printed) || !/^(?:$|##|\t#)/.test(value.slice(printed.length))) return line;
            return key + '=' + text + value.slice(printed.length);
        });
    }

    // #211: subpack texts overlay the same paths in their own RP. Keep them
    // out of the global history indices and use the final parent lang files.
    async function fillSubpackTexts(fs, pending, pk, packOf, sourceLang, targets, ctx) {
        const folders = pk.manifest.subpacks;
        if (!Array.isArray(folders) || !folders.length) return;
        const root = pk.root ? pk.root + '/' : '';
        const paths = new Set(fs.list().filter(p => packOf(p) === pk));
        const tables = async dir => {
            const out = new Map();
            for (const p of paths) {
                if (!p.startsWith(dir)) continue;
                const m = /^([a-z]{2,3}_[a-z]{2,4})\.lang$/i.exec(p.slice(dir.length));
                if (!m) continue;
                const raw = pending.get(p) ?? await fs.readText(p);
                out.set(m[1], {raw, map:parseLang(raw)});
            }
            return out;
        };
        for (const p of pending.keys()) if (p.startsWith(root + 'texts/')) paths.add(p);
        const parent = await tables(root + 'texts/');
        const main = parent.get(sourceLang)?.map ?? parent.get('en_US')?.map;
        const marker = MARK + ' subpack', section = new RegExp('^' + marker + '\\r?$','m');
        const seen = new Set();
        for (const item of folders) {
            const name = item?.folder_name;
            if (typeof name !== 'string' || !name.trim() || /[\\/:]|\x00|^\.{1,2}$/.test(name) || seen.has(name)) continue;
            seen.add(name);
            const base = root + 'subpacks/' + name, dir = base + '/texts/';
            const local = await tables(dir);
            if (!local.size) continue; // No language overlay in a texture-only subpack.
            const index = dir + 'languages.json';
            if (paths.has(index) && !Array.isArray(parseJsonLenient(await fs.readText(index)))) continue;
            // Ignore rows generated on the last pass when selecting a source.
            let own = new Map();
            for (const lang of new Set([sourceLang,'en_US',...local.keys()])) {
                const table = local.get(lang);
                if (!table) continue;
                const at = table.raw.search(section);
                own = at < 0 ? table.map : parseLang(table.raw.slice(0,at));
                if (own.size) break;
            }
            const written = new Set(paths.has(index) ? [] : local.keys());
            for (const lang of new Set(targets)) {
                if (!/^[a-z]{2,3}_[a-z]{2,4}$/i.test(lang)) continue;
                const to = parent.get(lang)?.map;
                const old = local.get(lang), additions = [], refresh = new Map();
                const keys = new Set([...own.keys(), ...(to?.keys() || [])]);
                for (const k of keys) {
                    if (k === 'contentKey') continue;
                    const v = own.get(k), translated = to?.get(k);
                    // A subpack can force Spanish even in en_US. Prefer a
                    // parent translation only for the same authored resource.
                    // Parent-only keys (e.g. script labels) keep their locale.
                    const fallback = v ?? main?.get(k);
                    const shared = v == null || [...parent.values()].some(t => t.map.get(k) === v);
                    const value = shared && translated?.trim() && translated !== main?.get(k) ? translated : fallback;
                    if (value == null) continue;
                    if (!old?.map.has(k)) additions.push(k + '=' + value);
                    else {
                        const original = old.map.get(k), style = ctx.numberedScriptKeys.get(k);
                        const current = typeof style === 'string' && style.startsWith('gh:')
                            ? NS.numberedValue(original, style) : original;
                        if (current === fallback || ctx.sourceOverride.get(k)?.oldLabels?.get(lang) === original) {
                            if (original !== value) refresh.set(k,value);
                        } else if (current !== original) refresh.set(k,current);
                    }
                }
                let raw = old?.raw ?? '';
                // Refresh only untouched generated fallbacks. Leave authored
                // lines, comments and subpack-specific translations untouched.
                const at = raw.search(section);
                if (refresh.size && at >= 0) {
                    raw = raw.slice(0,at) + raw.slice(at).replace(/^([^#=\s]+)=([^\r\n]*)$/gm, (line,k,v) => {
                        if (!refresh.has(k)) return line;
                        const previous = old.map.get(k), style = ctx.numberedScriptKeys.get(k);
                        if (v !== previous && !(typeof style === 'string' && style.startsWith('gh:') &&
                            v.startsWith(previous) && /^(?:##|\t#)/.test(v.slice(previous.length)))) return line;
                        return k + '=' + refresh.get(k) + v.slice(previous.length);
                    });
                }
                if (additions.length) {
                    if (raw && !raw.endsWith('\n')) raw += '\n';
                    raw += marker + '\n' + additions.join('\n') + '\n';
                }
                raw = trackerNames(raw,lang,ctx,old?.map,to);
                if (raw !== (old?.raw ?? '')) pending.set(dir + lang + '.lang',raw);
                if (old || additions.length) written.add(lang);
            }
            await writeLanguagesJson(fs, pending, base, written);
        }
    }

    // #193: resolve only the two header references against this pack's own
    // languages. Never use the RP's pack.name, or copy gameplay rows/contentKey.
    NS.fillManifestTexts = async function (fs, pending, root, header, opt, ctx) {
        if (opt.fillMissing === false || !header) return;
        const keys = new Set([header.name, header.description].filter(s => typeof s === 'string')
            .map(s => s.trim().replace(/^%/, '')).filter(k => k && k !== 'contentKey' && !ctx.packEntries.get(root)?.has(k)));
        if (!keys.size) return;
        const dir = (root ? root + '/' : '') + 'texts/';
        const tables = new Map();
        for (const path of fs.list()) {
            if (!path.startsWith(dir)) continue;
            const m = /^([a-z]{2,3}_[a-z]{2,4})\.lang$/i.exec(path.slice(dir.length));
            if (!m) continue;
            const raw = pending.get(path) ?? await fs.readText(path);
            tables.set(m[1], { raw, map: parseLang(raw) });
        }
        const source = new Map();
        for (const key of keys) {
            for (const lang of [opt.sourceLang, 'en_US', ...tables.keys()]) {
                const value = tables.get(lang)?.map.get(key);
                if (value?.trim() && value !== key) { source.set(key, value); break; }
            }
        }
        if (!source.size) return;
        const written = new Set(tables.keys());
        for (const lang of new Set(opt.targetLangs)) {
            const path = dir + lang + '.lang', table = tables.get(lang);
            const lines = [];
            for (const [k, v] of source) {
                if (table?.map.has(k)) continue;
                lines.push(k + '=' + v);
                ctx.setPackEntry(root, k, v);
            }
            if (!lines.length) continue;
            const raw = table?.raw ?? pending.get(path) ?? '';
            pending.set(path, raw + (raw && !raw.endsWith('\n') ? '\n' : '') + MARK + ' manifest\n' + lines.join('\n') + '\n');
            written.add(lang);
        }
        await writeLanguagesJson(fs, pending, root, written);
    };

    // #298: an original single BP and the complete translation pack from an
    // earlier export. Folder names alone cannot identify a generated RP.
    async function returnedCompanion(fs, files, bp, rp, opt) {
        if (!bp || !rp || opt.newRpRoot || !/^[^/]+_texts_RP$/.test(rp.root)) return false;
        const base = rp.root.slice(0, -'_texts_RP'.length);
        if (bp.root ? bp.root !== base + '_BP' : NS.sanitizeKeyPart(opt.baseName) !== base) return false;
        if (!bp.root && fs.list().some(f => f.startsWith(base + '_BP/'))) return false;
        const { header, modules } = rp.manifest;
        if (!header.uuid || header.uuid === bp.manifest.header.uuid ||
            header.name !== 'pack.name' || header.description !== 'pack.description' ||
            modules.length !== 1 || rp.manifest.dependencies?.length) return false;
        const langs = [], scripts = new Set();
        for (const f of files) {
            if (!f.startsWith(rp.root + '/')) {
                if (/\.js$/i.test(f) && f.startsWith((bp.root ? bp.root + '/' : '') + 'scripts/')) scripts.add('script.' + fileBaseOf(f));
                continue;
            }
            const rel = f.slice(rp.root.length + 1);
            if (rel === 'manifest.json' || rel === 'texts/languages.json') continue;
            if (!/^texts\/[A-Za-z]{2,3}_[A-Za-z]{2,4}\.lang$/.test(rel)) return false;
            langs.push(f);
        }
        for (const path of langs) {
            const raw = await fs.readText(path), at = raw.indexOf(MARK);
            if (at < 0) continue;
            const previous = parseLang(raw.slice(at));
            if (previous.has('pack.name') && previous.has('pack.description') &&
                [...previous.keys()].some(k => scripts.has(k.slice(0, k.lastIndexOf('.'))))) return true;
        }
        return false;
    }

    // #343: shared dialogue is allocated by the first module using it. When
    // repacking changed the script order, replay the owner's first appearance
    // in the generated section. Leave author keys and other packs alone.
    function dialogueOrder(files, previous, authorKeys) {
        if (!files.size || !previous.size) return;
        const byName = new Map([...files].map(p => [fileBaseOf(p), p]));
        if (byName.size !== files.size) return;
        const owners = new Set();
        for (const key of previous) {
            if (authorKeys.has(key)) continue;
            const match = /^script\.(.+)\.(?:str|fmt|sendmessage)(?:_\d+)?$/.exec(key);
            if (match && byName.has(match[1])) owners.add(byName.get(match[1]));
        }
        const current = [...files].filter(p => owners.has(p));
        const order = [...owners];
        if (order.every((p, i) => p === current[i])) return;
        for (const p of files) if (!owners.has(p)) order.push(p);
        return new Map([...files].map((file, i) => [file, order[i]]));
    }

    // #348. The standalone serializer also occurs inside the bundled
    // script. The first script to register its type labels owns them.
    function enchantmentOrder(scripts, ctx, authorKeys) {
        const previous = ctx.prevKeys;
        if (!previous.size || scripts.size !== 2) return;
        const files = [...scripts.keys()];
        const main = files.find(p => p.endsWith('/main.js'));
        if (!main || !scripts.has(main.replace(/main\.js$/, 'con-database.js'))) return;
        const declares = (p, name) => scripts.get(p).ast?.body.some(n =>
            n.declarations?.some(d => d.id.name === name && d.init?.type === 'ObjectExpression'));
        if (!declares(main, 'SOUL_MAPPING') || !files.every(p => declares(p, 'SerializableKinds'))) return;
        const history = [...previous].filter(k => /^script\.(main|con-database)\.str(?:_\d+)?$/.test(k));
        if (history.some(k => authorKeys.has(k)) || !history.some(k => k.startsWith('script.main.'))) return;
        const library = files.find(p => p !== main);
        if (!history.some(k => k.startsWith('script.con-database.'))) {
            if (files[0] === library) ctx.tryBundleFirst = new Map([[main,library],[library,main]]);
            return;
        }
        ctx.enchantmentLibrary = library;
        return dialogueOrder(new Set(files), new Set(history), authorKeys);
    }

    // #340. A form opening a second form can share its literal title.
    // Only the two verified playback consumers tell us which module owned
    // their common fallback. Try both panel orders without sorting the ZIP.
    function nativePanelOrders(group, owner, scripts) {
        if (group.length !== 2 || !owner) return;
        const panel = file => {
            const ore = scripts.get(file)?.nativeDisplays?.ore;
            if (ore?.options.size && ore.views.size) return ore;
        };
        const fallback = group.map(([p,site]) => scripts.get(p).nativeDisplays.songs.get(site.ref)?.init?.right?.value);
        if (!fallback[0] || fallback[0] !== fallback[1]) return;
        const screens = group.map(([p]) => p).filter(panel);
        if (screens.length !== 1) return;
        const game = screens[0], player = group.find(([p]) => p !== game)[0];
        const titles = new Set([...panel(game).titles].map(n => n.value).filter(Boolean));
        const callers = [...scripts.keys()].filter(p => p !== game && panel(p) &&
            [...panel(p).setters.keys()].some(call => titles.has(call.arguments[0]?.value)));
        if (callers.length !== 1) return;
        const caller = callers[0], panels = [game,caller];
        const files = [...scripts.keys()].filter(p => p === player || panels.includes(p));
        const orders = [[game,caller],[caller,game]].map(order => {
            order.splice(order.indexOf(game) + (owner === game ? 1 : 0),0,player);
            return new Map(files.map((file,i) => [file,order[i]]));
        });
        return {panels,orders,player,fallback:fallback[0],base:'script.' + fileBaseOf(owner) + '.str'};
    }

    // #437：超维的装备、辅助方块和放置限制在创造栏外显示。只采用同包函数
    // 实际发放的物品及其提示，不能把 clear、setblock 或盔甲架上的物品当作玩家名称。
    async function diversityNames(bp, defs, source, fs, allFiles, packOf) {
        const local = v => typeof v.id === 'string' && v.id.startsWith('div:') && packOf(v.file) === bp;
        const blocks = new Map(defs.blocks.filter(local).map(b => [b.id,b]));
        const gear = new Map(defs.items.filter(v => v.hidden && local(v)).map(v => [v.id,v]));
        if (!blocks.size && !gear.size) return;
        const names = new Set();
        const add = (key,field) => {
            if (field === key && source.get(key)?.trim()) names.add(key);
        };
        const block = id => {
            const def = blocks.get(id);
            if (def?.hidden) add('tile.' + id + '.name',def.displayKey);
        };
        const folder = (bp.root ? bp.root + '/' : '') + 'functions/';
        for (const name of ['boss/replace_boss_weapons','hub/give_red_items','admin/give_barrels',
            'adventure/give_king_heads','adventure/load_source_furnaces']) {
            const path = folder + name + '.mcfunction';
            if (!allFiles.includes(path) || packOf(path) !== bp) continue;
            for (const raw of (await fs.readText(path)).split(/[\r\n]+/)) {
                const line = raw.trim();
                if (!line || line.startsWith('#')) continue;
                if (name === 'boss/replace_boss_weapons') {
                    const start = NS.findCommandStart(line);
                    if (start < 0 || !/^execute\s+as\s+@s(?:\[hasitem=\{[^{}\[\]]+\}\])?\s+run\s+$/.test(line.slice(0,start))) continue;
                    const swap = /^replaceitem\s+entity\s+@s\s+(slot\.(?:weapon\.mainhand|armor\.\w+))\s+0\s+(div:\w+)$/.exec(line.slice(start));
                    if (!swap) continue;
                    const item = gear.get(swap[2])?.data['minecraft:item'].components;
                    if (swap[1] === 'slot.weapon.mainhand' ? item?.['minecraft:hand_equipped'] !== true :
                        item?.['minecraft:wearable']?.slot !== swap[1]) continue;
                    const field = item['minecraft:display_name'];
                    add('item.' + swap[2] + '.name',typeof field === 'string' ? field : field?.value);
                } else if (name === 'hub/give_red_items') {
                    const give = /^give\s+@a\[tag=ClosestPlayer\]\s+(div:\w+)(?:\s+1\s+0(?:\s+(\{.*\}))?)?$/.exec(line);
                    if (!give) continue;
                    if (give[2]) try { JSON.parse(give[2]); } catch { continue; }
                    block(give[1]);
                } else if (name === 'admin/give_barrels') {
                    const give = /^give\s+@s\s+(div:\w+)$/.exec(line);
                    if (give) block(give[1]);
                } else {
                    // 可放置的头颅在背包内也会列出支撑方块。
                    const give = /^(?:give\s+@s|replaceitem\s+block(?:\s+(?:~|~?-?\d+)){3}\s+slot\.container\s+0)\s+(div:\w+)\s+1\s+0\s+(\{.*\})$/.exec(line);
                    if (!give || !blocks.has(give[1])) continue;
                    let data;
                    try { data = JSON.parse(give[2]); } catch { continue; }
                    const ids = (data['minecraft:can_place_on'] || data.can_place_on)?.blocks;
                    if (Array.isArray(ids)) for (const id of ids) block(id);
                }
            }
        }
        return names;
    }

    // #371: 按本次仍共享标题的脚本分组。只有同一行为包内、文件名能唯一定位的
    // 脚本才可沿用原来的共享键。无关脚本、已删除的脚本都不参与。
    function matchSharedTitles(ctx, scripts, packOf, pairOf, packLangs) {
        const titles = ctx.commandTitles, uses = new Map(), files = new Map(), history = new Map();
        const text = token => token.slice(token.indexOf('\0') + 1);
        for (const [base, values] of titles) for (const value of values.keys()) {
            if (!uses.has(value)) uses.set(value, []);
            uses.get(value).push(base);
        }
        if (![...uses.values()].some(group => group.length > 1)) return;
        for (const path of scripts.keys()) {
            const base = 'script.' + fileBaseOf(path) + '.command';
            files.set(base, files.has(base) ? null : packOf(path));
        }
        for (const key of ctx.prevKeys) {
            const base = key.replace(/_[1-9]\d*$/, '');
            if (!titles.has(base) || ctx.commandHistory?.has(key)) continue;
            if (!history.has(base)) history.set(base, []);
            history.get(base).push(key);
        }
        const signature = s => (s.match(/%[1-9]\d*\$s/g) || []).sort().join(',');
        const plan = new Map(), visited = new Set();
        const route = (base, token, key, local = false) => {
            const scope = local ? 'command:shared:' + base : token.slice(0,token.indexOf('\0'));
            for (const id of titles.get(base).get(token)) plan.set(id, {key, scope});
        };
        for (const bases of uses.values()) {
            if (bases.length < 2 || visited.has(bases[0])) continue;
            const group = new Set(bases), seen = new Set();
            for (const base of group) {
                visited.add(base);
                for (const value of titles.get(base).keys()) if (!seen.has(value)) {
                    seen.add(value);
                    for (const file of uses.get(value)) group.add(file);
                }
            }
            const bp = files.get(bases[0]), rp = bp && pairOf.get(bp.root);
            if (!rp || [...group].some(base => files.get(base) !== bp)) continue;
            if ([...group].some(base => {
                const texts = new Set([...titles.get(base).keys()].map(text));
                return ctx.seriesLog.get(base)?.some(row => !texts.has(row.text));
            })) continue;
            const langs = packLangs.get(rp.root), english = langs?.get('en_US')?.map;
            const rows = [...group].flatMap(base => history.get(base) || []);
            if (!langs || !rows.length || rows.some(k => ctx.authorKeys.has(k) || ctx.referenced.has(k) ||
                !ctx.existingValues.has(k) || ![...langs.values()].some(e => e.map.has(k)) ||
                [...packLangs.values()].some(other => other !== langs && [...other.values()].some(e => e.map.has(k))))) continue;

            // 先核对保有完整系列的脚本，再从其他脚本扣除已确认共享的行。
            // 仅中文时，必须整组行数和参数编号都吻合，避免借用相邻的同形译稿。
            const owners = new Map(), pending = new Set(group);
            while (pending.size) {
                const found = new Map();
                for (const base of pending) {
                    const keys = history.get(base) || [];
                    const values = [...titles.get(base).keys()].filter(v => !owners.has(v));
                    const index = k => k === base ? 0 : Number(k.slice(base.length + 1));
                    keys.sort((a,b) => index(a) - index(b));
                    if (keys.length === values.length && keys.every((k,i) => english
                        ? english.get(k) === NS.toLangValue(text(values[i]))
                        : [...ctx.existingValues.get(k)].every(v => signature(v) === signature(text(values[i])))))
                        found.set(base, values);
                }
                if (!found.size) break;
                for (const [base, values] of found) {
                    pending.delete(base);
                    values.forEach((value,i) => {
                        if (!owners.has(value)) owners.set(value, new Map());
                        owners.get(value).set(base, history.get(base)[i]);
                    });
                }
            }
            if (pending.size && !english && rows.length < seen.size &&
                new Set([...seen].map(text)).size === seen.size) {
                // 仅中文缺行：完整脚本已经确认的归属仍然有效。剩余行必须在
                // 原脚本内双向唯一，避免按导入顺序把相邻同形译稿借给共享标题。
                const complete = new Set(owners.keys());
                for (const base of pending) {
                    const slots = new Map();
                    for (const value of titles.get(base).keys()) {
                        if (complete.has(value)) continue;
                        const id = signature(text(value));
                        if (!slots.has(id)) slots.set(id, { values: [], keys: [] });
                        slots.get(id).values.push(value);
                    }
                    for (const key of history.get(base) || []) {
                        const forms = new Set([...ctx.existingValues.get(key)].map(signature));
                        if (forms.size === 1) slots.get(forms.values().next().value)?.keys.push(key);
                    }
                    for (const { values, keys } of slots.values()) {
                        if (!keys.length) continue;
                        if (keys.length === 1 && values.length === 1) {
                            const [value] = values;
                            if (!owners.has(value)) owners.set(value, new Map());
                            owners.get(value).set(base, keys[0]);
                        } else {
                            // 分脚本回退，否则下次换序时重新填写的译稿也会错位。
                            for (const value of values) for (const file of uses.get(value)) route(file, value, null, true);
                        }
                    }
                }
                for (const key of rows) (ctx.unmatchedTitles ||= new Set()).add(key);
            } else if (pending.size) {
                // 有增删或重排时，仍可按唯一英文核对。仅中文则不猜新位置。
                owners.clear();
                for (const value of seen) {
                    if (!english && seen.size !== 1) continue;
                    const hits = new Map();
                    let conflict = false;
                    for (const base of uses.get(value)) {
                        const matches = (history.get(base) || []).filter(k => english
                            ? english.get(k) === NS.toLangValue(text(value))
                            : [...ctx.existingValues.get(k)].every(v => signature(v) === signature(text(value))));
                        if (matches.length > 1) conflict = true;
                        if (matches.length === 1) hits.set(base, matches[0]);
                    }
                    const changed = english && !hits.size && uses.get(value).some(base =>
                        (history.get(base) || []).some(k => english.has(k) &&
                            signature(english.get(k)) === signature(text(value))));
                    if (conflict && seen.size === 1 || !conflict && changed) {
                        // 只有同形但英文不同的行，或多条同样可能的候选，不能拿给新标题用。
                        for (const base of uses.get(value)) route(base, value);
                    } else if (english && !conflict && hits.size &&
                        ![...seen].some(other => other !== value && text(other) === text(value))) {
                        owners.set(value, hits);
                    }
                }
                for (const key of rows) (ctx.unmatchedTitles ||= new Set()).add(key);
            }
            for (const [value, keys] of owners) for (const base of uses.get(value)) {
                // 原有多份独立译稿时，各自保留；其他脚本不能随意选取其中一份。
                const local = keys.size > 1;
                const key = local ? keys.get(base) : keys.values().next().value;
                route(base, value, key, local);
            }
        }
        if (plan.size) ctx.sharedTitles = plan;
    }

    async function runPipeline(fs, userOptions = {}, log = () => {}) {
        await NS.ensureVanillaIntl();
        // 重新转换时只放回了译文 lang（没有上次的原文）：先预演一遍记下这次的分配顺序，
        // 和上次的键整体对齐后再正式转换，避免新版本多 / 少提取几条后译文整体错位
        if (!userOptions._alignDry && !userOptions.alignPlan) {
            let hasPrev = false;
            for (const p of fs.list()) {
                if (!/\/texts\/[a-z]{2}_[A-Z]{2}\.lang$|^texts\/[a-z]{2}_[A-Z]{2}\.lang$/.test(p)) continue;
                try { if ((await fs.readText(p)).includes(MARK)) { hasPrev = true; break; } } catch (e) { /* 读不了就算了 */ }
            }
            if (hasPrev) {
                try {
                    log('[lang] 只放回了译文，先按这次的提取顺序和上次的键对齐');
                    const dry = await runPipeline(new OverlayFS(fs), { ...userOptions, _alignDry: true }, () => {});
                    // The archive may have been repacked since the previous
                    // export. Apply an alternate allocation order only if it
                    // alone accounts for both complete panel histories.
                    const retry = dry?.ctx?.panelOrders;
                    const verified = ({ctx}) => {
                        // The two screens may align even when the shared
                        // fallback moved into a new slot after their labels.
                        const key = ctx.dedupe.get('script\u0000' + retry.fallback);
                        const uses = ctx.keyFiles.get(key);
                        return key?.replace(/_[1-9]\d*$/,'') === retry.base &&
                            uses?.has(retry.player) && uses.has(retry.panels[0]) &&
                            retry.panels.every(p => ctx.checkedPanels?.has(p));
                    };
                    if (retry && !verified(dry)) {
                        let match;
                        for (const order of retry.orders) {
                            if ([...order].every(([a,b]) => a === b)) continue;
                            const trial = await runPipeline(new OverlayFS(fs),
                                {...userOptions,_alignDry:true,_panelOrder:order}, () => {});
                            if (!verified(trial)) continue;
                            if (match) { match = null; break; }
                            match = trial._alignPlan;
                            match.set('#nativeOrder',order);
                        }
                        if (match) dry._alignPlan = match;
                    }
                    // A missing library history alone does not prove ownership.
                    // Retry only if the old bundle extends past this allocation.
                    const order = dry?.ctx?.tryBundleFirst, base = 'script.main.str';
                    const size = order && dry.ctx.seriesLog.get(base)?.length;
                    if (size && dry.ctx.enchantmentSeries?.has(base) &&
                        dry.ctx._seriesIdx.get(base).some(([i]) => i >= size)) {
                        const trial = await runPipeline(new OverlayFS(fs),
                            {...userOptions,_alignDry:true,_panelOrder:order}, () => {});
                        if (trial.ctx.verifiedBundle) {
                            dry._alignPlan = trial._alignPlan;
                            dry._alignPlan.set('#nativeOrder',order);
                        }
                    }
                    // #354: 两条不同的旧命令可能折叠到同一英文。正式认领前需看到整份脚本。
                    if (dry?.ctx.commandVariants) dry._alignPlan.set('#commandVariants', dry.ctx.commandVariants);
                    if (dry?.ctx.sharedTitles) dry._alignPlan.set('#sharedTitles', dry.ctx.sharedTitles);
                    if (dry?.ctx.unmatchedTitles) dry._alignPlan.set('#unmatchedTitles', dry.ctx.unmatchedTitles);
                    if (dry && dry._alignPlan && dry._alignPlan.size) {
                        let n = 0;
                        for (const m of dry._alignPlan.values()) n += m.size;
                        log(`[lang] 只放回了译文：已按占位符、格式代码、数字和长度把 ${n} 条和上次的键整体对齐`);
                        return runPipeline(fs, { ...userOptions, alignPlan: dry._alignPlan }, log);
                    }
                } catch (e) { /* 预演失败就按原来的方式转换 */ }
            }
        }
        const opt = { ...DEFAULT_OPTIONS, ...userOptions };
        let allFiles = fs.list().filter(p => !isJunk(p));
        // 整段转换原来都挤在同一次事件循环里。只放回译文时要扫两遍，浏览器会显示“此页面没有响应”。
        let lastBreathe = Date.now();
        const breathe = async () => {
            const now = Date.now();
            if (now - lastBreathe < 32) return;
            lastBreathe = now;
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        const trackerFields = new Map();
        const soldierFormScripts = new Map();
        const shopCatalogs = new Map(), shopNameTables = new Map();
        const pending = new Map();                 // 路径 → 新内容
        const jsonCache = new Map();
        const readJson = async (p) => {
            if (jsonCache.has(p)) return jsonCache.get(p);
            let data;
            try { data = parseJsonLenient(await fs.readText(p)); } catch (e) { data = undefined; }
            jsonCache.set(p, data);
            return data;
        };

        // ---------------- 1. 识别包 ----------------
        const packs = [];
        for (const p of allFiles) {
            if (!(p === 'manifest.json' || p.endsWith('/manifest.json'))) continue;
            const data = await readJson(p);
            if (data === undefined) log(`[跳过] ${p}：JSON 解析失败`, 'warn');   // 整个包都会被跳过，得让人看到
            if (!data || !data.header) continue;
            const rootDir = p === 'manifest.json' ? '' : p.slice(0, -'/manifest.json'.length);
            // Malformed module lists provide no executable entry points.
            const manifest = Array.isArray(data.modules) ? data : {...data,modules:[]};
            packs.push({ root: rootDir, type: packTypeOf(manifest), manifestPath: p, manifest });
        }
        if (!packs.length) throw new Error('没有找到任何 manifest.json，这不是有效的附加包');
        let restructured = false;
        if (packs.length === 2) {
            const bp = packs.find(p => p.type === 'BP'), rp = packs.find(p => p.type === 'RP');
            if (await returnedCompanion(fs, allFiles, bp, rp, opt)) {
                rp.reusedTexts = true;
                if (!bp.root) {
                    // Resolve paths before recording script, structure and manual-edit locations.
                    bp.root = NS.sanitizeKeyPart(opt.baseName) + '_BP';
                    for (const f of fs.list()) if (!f.startsWith(rp.root + '/')) await fs.move(f, bp.root + '/' + f);
                    bp.manifestPath = bp.root + '/manifest.json';
                    jsonCache.set(bp.manifestPath, bp.manifest);
                    jsonCache.delete('manifest.json');
                    allFiles = fs.list().filter(p => !isJunk(p));
                    restructured = true;
                }
            }
        }
        packs.sort((a, b) => b.root.length - a.root.length);
        const packOf = (p) => packs.find(pk => pk.root === '' || p.startsWith(pk.root + '/'));
        const relOf = (p, pk) => pk.root === '' ? p : p.slice(pk.root.length + 1);
        for (const pk of packs) log(`[包] ${pk.root || '(根目录)'} → ${pk.type}  ${pk.manifest.header.name || ''}`);

        // ---- 包自身的版本号 / 最低可用版本（在日志最后输出，见 app.js） ----
        const packVersions = packs.map(pk => ({ root: pk.root, type: pk.type, name: String(pk.manifest.header.name || ''), version: Array.isArray(pk.manifest.header.version) ? pk.manifest.header.version.join('.') : String(pk.manifest.header.version || '') }));
        // 包名写成翻译键（pack.name）时，等读完 lang 再换成实际名称
        let minVersion = null;
        if (NS.MinVersion) {
            const formats = [];
            for (const p of allFiles) {
                const pk = packOf(p);
                if (!pk || !/^(items|blocks|entities|entity|attachables)\/.+\.json$/i.test(relOf(p, pk))) continue;
                try {
                    const m = /"format_version"\s*:\s*"(\d+\.\d+(?:\.\d+)?)"/.exec(await fs.readText(p));
                    if (m) formats.push({ file: p, version: m[1] });
                } catch (e) { /* 读不了的文件跳过 */ }
            }
            minVersion = NS.MinVersion.estimateAddon({ manifests: packs.map(pk => ({ path: pk.manifestPath, manifest: pk.manifest })), formats });
            // 可能的版本上限：已知在新版本里失效的写法
            const cfiles = [];
            for (const p of allFiles) {
                const pk = packOf(p);
                if (!pk || pk.type !== 'BP') continue;
                const m = /^(blocks|items|biomes)\/.+\.json$/i.exec(relOf(p, pk));
                if (!m) continue;
                try { cfiles.push({ file: p, kind: m[1].toLowerCase().replace(/s$/, ''), data: parseJsonLenient(await fs.readText(p)) }); } catch (e) { /* 坏文件跳过 */ }
            }
            const ceiling = NS.MinVersion.checkCeiling({ manifests: packs.map(pk => ({ path: pk.manifestPath, manifest: pk.manifest })), files: cfiles });
            if (ceiling.length) { if (!minVersion) minVersion = { version: null, label: '', basis: [], beta: null }; minVersion.ceiling = ceiling; }
        }

        // ---------------- 2. 读取已有 lang ----------------
        const knownKeys = new Set();
        const existingValues = new Map();
        const keyLangs = new Map();
        const prevKeys = new Set();
        const authorKeys = new Set();
        const packLangs = new Map();   // 包根 → Map(语言 → {path, map, raw})
        // #296: an exported texts folder can be returned without its RP
        // manifest. Include its marked script rows in normal history alignment.
        const single = !opt.newRpRoot && packs.length === 1 && packs[0].type === 'BP' && !packs[0].root;
        const looseRoot = single && `${NS.sanitizeKeyPart(opt.baseName)}_texts_RP/`;
        const looseRows = new Map();
        const remember = (k, v, lang) => {
            knownKeys.add(k);
            if (!keyLangs.has(k)) keyLangs.set(k, new Set());
            keyLangs.get(k).add(lang);
            if (!existingValues.has(k)) existingValues.set(k, new Set());
            existingValues.get(k).add(v);
        };
        // 资源包的 lang 优先：游戏显示文字只读资源包的；行为包里的 lang（作者放错位置）只在资源包没有时参考
        for (const pk of [...packs].sort((a, b) => (a.type === 'RP' ? 0 : 1) - (b.type === 'RP' ? 0 : 1))) {
            const langs = new Map();
            for (const p of allFiles) {
                if (packOf(p) !== pk) continue;
                const loose = looseRoot && p.startsWith(looseRoot);
                const m = /^texts\/([A-Za-z]{2,3}_[A-Za-z]{2,4})\.lang$/.exec(loose ? p.slice(looseRoot.length) : relOf(p, pk));
                if (!m) continue;
                const raw = await fs.readText(p);
                // 上次转换写进去的键（标记行之后）：再次转换时按顺序认领，保留已有译文
                const at = raw.indexOf(MARK);
                const previous = at >= 0 ? parseLang(raw.slice(at)) : new Map();
                const map = loose ? new Map([...previous].filter(([k]) => k.startsWith('script.'))) : parseLang(raw);
                if (loose) {
                    if (map.size) looseRows.set(p, map);
                } else {
                    langs.set(m[1], { path: p, map, raw });
                    // 标记行之前（或没有标记行的整个文件）是包作者自己的键：不会被当成旧键删除
                    for (const k of parseLang(at >= 0 ? raw.slice(0, at) : raw).keys()) authorKeys.add(k);
                }
                for (const k of (loose ? map : previous).keys()) prevKeys.add(k);
                for (const [k, v] of map) remember(k, v, m[1]);
            }
            packLangs.set(pk.root, langs);
        }
        log(`已有翻译键：${knownKeys.size} 条`);
        for (const pv of packVersions) {
            if (!/^[\w.:-]+$/.test(pv.name) || !/[.:]/.test(pv.name)) continue;
            const langs = packLangs.get(pv.root);
            if (!langs) continue;
            const order = ['en_US', 'zh_CN', ...langs.keys()];
            for (const l of order) { const e = langs.get(l); if (e && e.map.has(pv.name)) { pv.name = e.map.get(pv.name).trim(); break; } }
        }
        for (const pv of packVersions) pv.name = pv.name.replace(/§./g, '').trim();

        if (typeof NS.ExtractContext !== 'function') throw new Error('页面文件没有完整加载（context.js），请刷新页面后重试');
        const ctx = new NS.ExtractContext({ knownKeys, existingValues, keyLangs, prevKeys, splitNewlines: opt.splitNewlines, alignPlan: opt.alignPlan || null, recordSeries: !!opt._alignDry });
        ctx.sayMode = opt.sayMode;
        // #354: 保留旧版写入内部标记的命令行，不能用序号认领或当作废键删除。
        for (const key of prevKeys) {
            if (authorKeys.has(key) || !/^script\..+\.command(?:_[1-9]\d*)?$/.test(key) ||
                ![...existingValues.get(key)].some(v => v.match(NS.SENTINEL_RE))) continue;
            const owners = [...packLangs.values()].filter(langs => [...langs.values()].some(e => e.map.has(key)));
            const english = owners.length === 1 ? owners[0].get('en_US')?.map : undefined;
            if (!ctx.commandHistory) ctx.existingValues = new Map(existingValues);
            (ctx.commandHistory ||= new Map()).set(key, {english, source:english?.get(key), rows:existingValues.get(key)});
            ctx.existingValues.delete(key);
            ctx.claimed.add(key);
        }
        ctx.listCommandBlockNames = !!opt.listCommandBlockNames;
        if (opt._alignDry) {
            ctx.authorKeys = authorKeys;
            ctx.oreSources = Array.from(packLangs.values(), langs => langs.get('en_US')?.map)
                .concat(looseRows.get(looseRoot + 'texts/en_US.lang')).filter(Boolean);
        }
        ctx.includeHiddenItems = !!opt.includeHiddenItems;
        ctx.hiddenKeys = new Set();
        const info = { defs: { items: [], blocks: [], entities: [], spawnEggs: [] }, packRoot: '' };

        // 资源包界面里拿来比较的文字：(#title_text = 'Magic')、(#text = 'Advancements II')、('Foo' = #x)。
        // 这些文字翻译后比较就失败，自定义界面不再生效 → 脚本和界面里都保持原文
        ctx.uiCompared = new Set();
        ctx.uiPrefixes = new Set();
        ctx.uiMarkers = new Set();
        ctx.uiDataChannels = new Set();
        for (const p of allFiles) {
            const pk = packOf(p);
            if (!pk || pk.type !== 'RP' || !/^ui\/.+\.json$/i.test(relOf(p, pk))) continue;
            let txt;
            try { txt = await fs.readText(p); } catch (e) { continue; }
            // 也认 $变量（chest_screen 里常见："requires": "($temp_container_title = 'dorios trinkets')"）
            for (const m of txt.matchAll(/[#$][\w.]+\s*(=|-)\s*'([^']+)'|'([^']+)'\s*=\s*[#$][\w.]+/g)) {
                const v = (m[2] || m[3]).trim();
                if (v && /\p{L}{2,}/u.test(NS.stripFormatting(v))) ctx.uiCompared.add(v);
                // (#title_text - 'inspecting:')：界面减掉这个前缀再显示，前缀后面的文字照常翻译
                if (m[1] === '-' && m[2] && /[:|]$/.test(m[2])) ctx.uiPrefixes.add(m[2]);
                // (#title_text - 'ACHV')：界面靠标题开头的路由标记识别成就表单，标记不能进译文（只保护 ACHV，其他标记不动）
                if (m[1] === '-' && m[2] === 'ACHV') ctx.uiMarkers.add('ACHV');
            }
            // 界面把标题 / 动作栏文字当数据读（按字符位置截取 '%.172s' * #text）：脚本发过去的是数据，不能翻译
            if (/'%\.\d+s'\s*\*/.test(txt)) {
                if (/#hud_title_text_string/.test(txt)) ctx.uiDataChannels.add('settitle');
                if (/#hud_actionbar_text_string/.test(txt)) ctx.uiDataChannels.add('setactionbar');
            }
        }
        if (ctx.uiCompared.size) log(`[界面] 资源包界面里有 ${ctx.uiCompared.size} 段文字用来判断显示哪个自定义界面（如标题等于 'Magic'），这些文字保持原文不翻译`, 'warn');

        // 可见物品对应的方块 ID（同 ID 的物品，或 block_placer + replace_block_item 指向的方块）
        ctx.visibleItemBlocks = new Set();
        for (const p of allFiles) {
            const pk = packOf(p);
            if (!pk || pk.type !== 'BP' || !/^items\/.+\.json$/i.test(relOf(p, pk))) continue;
            let d;
            try { d = parseJsonLenient(await fs.readText(p)); } catch (e) { continue; }
            const it = d && d['minecraft:item'];
            if (!it || !it.description || typeof it.description.identifier !== 'string') continue;
            if (NS.isHiddenFromCreative(it.description)) continue;
            ctx.visibleItemBlocks.add(it.description.identifier);
            const bp = it.components && it.components['minecraft:block_placer'];
            if (bp && bp.replace_block_item) { const b = typeof bp.block === 'string' ? bp.block : bp.block && bp.block.name; if (b) ctx.visibleItemBlocks.add(b); }
        }

        // ---------------- 3. 预扫描 UI / 脚本 ----------------
        const uiData = [];
        const scriptInfos = new Map();
        const importsTeamText = file => scriptInfos.get(file)?.ast?.body.some(n =>
            n.type === 'ImportDeclaration' && n.source.value === './i18n.js' &&
            n.specifiers.some(s => s.type === 'ImportSpecifier' && s.imported.name === 't' && s.local.name === 't'));
        let colonPrefix = false;
        const convertedScripts = new Set();
        const playbackSites = new Map();
        let upgradedRuntimes = 0;
        for (const p of allFiles) {
            await breathe();
            const pk = packOf(p);
            if (!pk) continue;
            const rel = relOf(p, pk);
            if (pk.type === 'RP' && /^ui\/.*\.json$/i.test(rel)) {
                const d = await readJson(p);
                if (d) uiData.push({ path: p, data: d });
            }
            if (opt.processScripts && pk.type === 'BP' && /^scripts\/.*\.(js|mjs)$/i.test(rel)) {
                const txt = await fs.readText(p);
                // 已经转换过的脚本（带运行时）：再处理会重复注入、把已登记的文字再提取一遍 → 跳过
                if (txt.includes('// ---- end i18n runtime ----')) {
                    convertedScripts.add(p);
                    // 运行时换成当前版本（修复旧版本的问题，如小地图字形画卡死）
                    const up = NS.upgradeRuntime ? NS.upgradeRuntime(txt) : null;
                    if (up) { pending.set(p, up); upgradedRuntimes++; }
                    continue;
                }
                scriptInfos.set(p, NS.collectScriptInfo(txt));
                const info = scriptInfos.get(p);
                if (/(?:^|\/)scripts\/kingdom\.js$/.test(p) && !String(opt.scriptLangFields || '').trim()) {
                    const groups = NS.kingdomTemplates(info.ast,txt);
                    if (groups) (ctx.kingdomGroups ||= new Map()).set(p,groups);
                }
                if (opt.injectRuntime && prevKeys.size) {
                    const site = NS.playbackSite(info,txt);
                    if (site) {
                        if (!playbackSites.has(pk)) playbackSites.set(pk,new Map());
                        const sites = playbackSites.get(pk);
                        if (!sites.has(site.whole)) sites.set(site.whole,[]);
                        sites.get(site.whole).push([p,site]);
                    }
                }
                if (info.ast && txt.includes('itemGive')) info.hasItemGive = true;
                if (info.ast && txt.includes('nameTag')) info.nameSites = NS.manualNameSites(info.ast);
                if (info.ast && /\bsummon[ \t]/.test(txt) && txt.includes('minecraft:entity_spawned')) {
                    (info.nameSites ||= []).push(...NS.summonNameSites(info.ast));
                }
                // 代码按冒号截取前半段（label.slice(0, label.indexOf(":"))、split(":")[0]）再显示
                if (/\.indexOf\(\s*["'`]:["'`]\s*\)|\.split\(\s*["'`]:["'`]\s*\)\s*\[\s*0\s*\]/.test(txt)) colonPrefix = true;
            }
        }
        // #337. Playback and the rhythm screen can share a deduplicated
        // message even when the archive visits the two modules in reverse.
        // Limit this choice to one paired pack and one unambiguous history.
        for (const [bp, sites] of playbackSites) {
            const resources = packs.filter(p => p.type === 'RP');
            const paired = resources.filter(rp => bp.manifest.dependencies?.some?.(d => d.uuid && d.uuid === rp.manifest.header?.uuid) ||
                rp.manifest.dependencies?.some?.(d => d.uuid && d.uuid === bp.manifest.header?.uuid));
            const rp = paired.length === 1 ? paired[0] :
                !paired.length && resources.length === 1 && packs.filter(p => p.type === 'BP').length === 1 ? resources[0] : null;
            if (!rp) continue;
            const tables = packLangs.get(rp.root);
            for (const [whole, group] of sites) {
                const bases = new Set(group.map(([p]) => 'script.' + fileBaseOf(p) + '.setactionbar'));
                if ([...scriptInfos.keys()].some(p => !group.some(([file]) => file === p) &&
                    bases.has('script.' + fileBaseOf(p) + '.setactionbar'))) continue;
                const keys = [...prevKeys].filter(k => bases.has(k.replace(/_[1-9]\d*$/, '')));
                if (keys.length !== 1) continue;
                const key = keys[0], title = group[0][1].title;
                if (authorKeys.has(key) || [...packLangs].some(([root, langs]) => root !== rp.root &&
                    [...langs.values()].some(({map}) => map.has(key)))) continue;
                const original = tables.get('en_US')?.map.get(key);
                const exact = [toLangValue(whole),toLangValue(title)];
                if (original != null && !exact.includes(original)) continue;
                // Don't claim an arbitrary numbered neighbour from translated text.
                if (!bases.has(key) && original == null) continue;
                const translated = [...ctx.existingValues.get(key)].filter(v => !exact.includes(v));
                const signatures = new Set(translated.map(v => (v.match(/%[1-9]\d*\$s/g) || []).sort().join('')));
                if (signatures.size > 1 || translated.some(v => /%(?:s|d)|\{\d+\}/.test(v))) continue;
                const [signature] = signatures;
                if (translated.length && signature !== '%1$s' && signature !== '%1$s%2$s%3$s%4$s') continue;
                // Follow the current option on fresh or untranslated rows.
                // A translated template must keep its original argument list.
                const split = translated.length ? signature === '%1$s' : ctx.splitNewlines;
                if (opt._alignDry && !opt._panelOrder && sites.size === 1 && packs.filter(p => p.type === 'BP').length === 1) {
                    const owner = group.find(([p]) => key === 'script.' + fileBaseOf(p) + '.setactionbar');
                    ctx.panelOrders = nativePanelOrders(group,owner?.[0],scriptInfos);
                }
                for (const [file, site] of group) scriptInfos.get(file).playback = {
                    ref:site.ref, key, split, value:split ? title : whole, old:split ? whole : title
                };
            }
        }
        if (convertedScripts.size) {
            const msg = `有 ${convertedScripts.size} 个脚本已经转换过（含 i18n 运行时），已原样保留不再处理${upgradedRuntimes ? `（其中 ${upgradedRuntimes} 个的运行时已更新到当前版本）` : ''}。这像是转换后的附加包：想修正提取结果，请用原始附加包重新转换`;
            log(msg, 'warn');
            ctx.warn(msg);
        }
        for (const [file, info] of scriptInfos) if (info.hasItemGive) {
            (info.nameSites ||= []).push(...NS.itemNameSites(info.ast, file, scriptInfos));
        }
        const nameSites = [...scriptInfos.values()].flatMap(info => info.nameSites || []);
        if (nameSites.length) {
            // #203: protect names that also serve as selector or comparison
            // identities. Probe the same references as the static rename path.
            const candidates = new Map(nameSites.map(u => [u, u.text.includes('%1$s') ?
                u.text.split(/%1\$s|§.|\r?\n/).map(s=>s.trim()).filter(Boolean) : [u.text]]));
            for (const file of allFiles) {
                if (packOf(file)?.type !== 'BP' || !/\.(m?js|mcfunction|json)$/i.test(file) || /(^|\/)texts\//.test(file)) continue;
                let src;
                try { src = await fs.readText(file); } catch { continue; }
                if (!/name|getEntities|summon/i.test(src)) continue;
                for (const [u, parts] of candidates) {
                    const probeText = u.summon ? src.replace(/\\(?:x[aA]7|u00[aA]7)/g,'§') : src;
                    if (!parts.some(s => probeText.includes(s) || probeText.includes(JSON.stringify(s).slice(1,-1)))) continue;
                    const pairs = new Map(parts.map(s => [s, s]));
                    const probe = /\.m?js$/i.test(file) ? NS.renameNameRefsInScript : /\.json$/i.test(file) ? NS.renameNamesInJsonText : NS.renameSelectorNames;
                    if (probe(probeText, pairs).n) {
                        candidates.delete(u);
                        u.identity = true;
                    }
                }
            }
        }
        const indexedLanguages = new Set();
        const indexedPacks = new Set();
        const offlineLanguages = new Set(), dialogueScripts = new Set();
        for (const pk of packs) {
            if (pk.type !== 'BP' || !Array.isArray(pk.manifest.modules)) continue;
            if (scriptInfos.size && ![...convertedScripts].some(p => packOf(p) === pk)) {
                const files = new Set([...scriptInfos.keys()].filter(p => packOf(p) === pk));
                const offline = NS.offlineLanguageFiles(pk.root ? pk.root + '/' : '', pk.manifest.modules, files, scriptInfos);
                if (offline.length) {
                    // #227/#343: both sides allocate from the same sequence of
                    // shared dialogue. Missing translations must leave their slots free.
                    for (const file of files) dialogueScripts.add(file);
                    for (const file of offline) {
                        offlineLanguages.add(file);
                        indexedLanguages.add(file);
                    }
                }
            }
            for (const mod of pk.manifest.modules) {
                if (mod?.type !== 'script' || mod.entry !== 'scripts/main.js') continue;
                const entry = (pk.root ? pk.root + '/' : '') + mod.entry;
                const tables = NS.indexedLanguageFiles(entry, scriptInfos);
                if (tables.length) indexedPacks.add(pk);
                for (const file of tables) indexedLanguages.add(file);
            }
        }
        const gangTags = new Map(), menuAmountSites = new Map(), rouletteOptions = new Map(), returnedWagers = new Map();
        const warMenus = new Set(), sharedMenus = new Map();
        const skillHuds = new Map(), hudSeries = new Map(), hudFiles = new Set();
        if (opt.injectRuntime) for (const bp of packs.filter(pk => pk.type === 'BP')) {
            const folder = (bp.root ? bp.root + '/' : '') + 'scripts/';
            if (bp.manifest.header?.version?.join?.('.') === '2.7.0') {
                for (const [path,site] of NS.btaGangTagSites(folder,scriptInfos) || []) gangTags.set(path,site);
                const casino = folder + 'casino/';
                menuAmountSites.set(casino, await NS.btaMenuAmountSites(casino, scriptInfos, fs));
                const game = casino + 'games/shared.js', lang = casino + 'lang.js';
                const options = scriptInfos.has(game) && NS.btaRouletteOptions(scriptInfos.get(game).ast,
                    scriptInfos.get(lang)?.ast, await fs.readText(game));
                if (options) rouletteOptions.set(lang,options);
            }
            // #173: the HUD transmits byte offsets, and uses the order of the dispatch and mode tables.
            const file = folder + 'system/ce_gauge.js', life = folder + 'system/player_lifecycle.js';
            if (!scriptInfos.get(file)?.ast || !scriptInfos.get(life)?.ast) continue;
            const resources = packs.filter(pk => pk.type === 'RP');
            const paired = resources.filter(pk => bp.manifest.dependencies?.some?.(d => d.uuid && d.uuid === pk.manifest.header?.uuid));
            const rp = paired.length === 1 ? paired[0] : !paired.length && resources.length === 1 ? resources[0] : null;
            if (!rp || skillHuds.has(rp.root)) continue;
            const ui = uiData.find(u => u.path === (rp.root ? rp.root + '/' : '') + 'ui/hud_screen.json');
            const site = ui && NS.skillHudSite(folder, scriptInfos, await fs.readText(file), await fs.readText(life), ui.data);
            if (!site) continue;
            skillHuds.set(rp.root, site);
            hudFiles.add(ui.path);
            for (const path of scriptInfos.keys()) if (packOf(path) === bp) hudFiles.add(path);
            // Some skill labels are registered earlier by the gauge or the item menu.
            hudSeries.set(file, new Set(['script.ce_gauge.str']));
            hudSeries.set(folder + 'shop/jugu_enchant.js', new Set(['script.jugu_enchant.str']));
            hudSeries.set(folder + 'combat/taijutsu.js', new Set(['script.taijutsu.str', 'script.taijutsu.word']));
            hudSeries.set(folder + 'techniques/tokusa.js', new Set(['script.tokusa.word']));
            hudSeries.set(folder + 'system/dispatch.js', new Set(['script.dispatch.str']));
            hudSeries.set(life, new Set(['script.player_lifecycle.str', 'script.player_lifecycle.fmt']));
        }
        const collections = new Map(), collectionTags = new Map();
        if (opt.injectRuntime) for (const bp of packs.filter(pk => pk.type === 'BP')) {
            const dir = (bp.root ? bp.root + '/' : '') + 'scripts/';
            const config = dir + 'config.js', bases = dir + 'bases.js', ui = dir + 'ui.js';
            if (![config, bases, ui].every(p => scriptInfos.get(p)?.ast)) continue;
            const rps = packs.filter(pk => pk.type === 'RP');
            const paired = rps.filter(rp => bp.manifest.dependencies?.some?.(d => d.uuid && d.uuid === rp.manifest.header?.uuid) ||
                rp.manifest.dependencies?.some?.(d => d.uuid && d.uuid === bp.manifest.header?.uuid));
            const rp = paired.length === 1 ? paired[0] : rps.length === 1 ? rps[0] : null;
            if (!rp) continue;
            const names = NS.collectionEntityNames(scriptInfos.get(config).ast, await fs.readText(bases), await fs.readText(ui));
            const tables = packLangs.get(rp.root);
            if (names) collections.set(config, { names, source: tables.get('en_US')?.map,
                targets: opt.targetLangs.map(l => tables.get(l)?.map).filter(Boolean) });
            if (names) {
                const tags = NS.collectionTagSites(dir,scriptInfos,names);
                if (tags?.get(bases)?.identity) ctx.warn(bases + ' 角色或基地标签存在独立读取用途，保留原文');
                for (const [file,site] of tags || []) collectionTags.set(file,site);
            }
        }
        // #230: the equipment renderer uses ordered tables, including shared
        // gem and material names. A missing translation must not slide the table.
        const equipmentLore = new Map(), equipmentTables = new Set(), inspections = new Map();
        const equipmentTags = new Map();
        if (opt.injectRuntime) for (const bp of packs.filter(p => p.type === 'BP')) {
            const folder = (bp.root ? bp.root + '/' : '') + 'scripts/';
            const site = NS.equipmentLoreSite(folder, scriptInfos);
            if (!site) continue;
            equipmentLore.set(folder + 'core/itemData.js', site);
            for (const file of ['core/render.js', 'data/tables.js', 'data/gems.js', 'data/categories.js']) equipmentTables.add(folder + file);
            const commands = folder + 'systems/commands.js';
            const names = NS.equipmentNames(scriptInfos.get(folder + 'data/categories.js')?.ast, scriptInfos.get(commands)?.ast);
            if (names) {
                inspections.set(commands, names);
                equipmentTables.add(commands);
                const tag = NS.equipmentTagSite(folder, scriptInfos, site, names);
                if (tag) equipmentTags.set(folder + 'core/itemData.js',tag);
            }
        }
        // #301: sibling texts without an RP manifest are normally opened
        // after processing the scripts. Read just their marked inspection
        // formats now, before allocating any keys, to preserve moved rows.
        const inspectionSources = [];
        if (inspections.size && !opt.newRpRoot && packs.length === 1 &&
            packs[0].root === NS.sanitizeKeyPart(opt.baseName) + '_BP') {
            const folder = NS.sanitizeKeyPart(opt.baseName) + '_texts_RP/texts/';
            const occupied = new Set(knownKeys), previous = new Map();
            for (const lang of ['en_US', 'zh_CN']) {
                const file = folder + lang + '.lang';
                if (!allFiles.includes(file)) continue;
                const raw = await fs.readText(file), at = raw.indexOf(MARK);
                for (const k of parseLang(at < 0 ? raw : raw.slice(0, at)).keys()) occupied.add(k);
                if (at >= 0) previous.set(lang, parseLang(raw.slice(at)));
            }
            for (const [lang, map] of previous) {
                const rows = new Map([...map].filter(([k]) =>
                    /^script\.commands\.fmt(?:_\d+)?$/.test(k) && !occupied.has(k)));
                if (lang === 'en_US') inspectionSources.push(rows);
                for (const [k, v] of rows) {
                    remember(k, v, lang);
                    ctx.used.add(k);
                    prevKeys.add(k);
                }
            }
        }
        if (indexedLanguages.size || ctx.kingdomGroups || hudSeries.size || collections.size || equipmentTables.size || nameSites.some(s => s.prefix)) ctx.indexedTables = {
            files: new Set([...indexedLanguages, ...dialogueScripts, ...(ctx.kingdomGroups?.keys() || [])]), hudSeries, hudFiles, collections, equipmentTables, next: new Map(), authorKeys,
            sources: Array.from(packLangs.values(), langs => langs.get('en_US')?.map)
                .concat(looseRows.get(looseRoot + 'texts/en_US.lang'), inspectionSources).filter(Boolean),
            scripts: new Set([...scriptInfos.keys()].filter(file => indexedPacks.has(packOf(file)))),
        };
        const validNumberedLine = (value, { style, slots }) => {
            const normalized = NS.numberedValue(value, style);
            let rest = normalized;
            for (let i = 1; i <= slots; i++) {
                const slot = style === 'bta-slot-jackpot' ? '%1$s%%' : `%${i}$s`;
                if (rest.split(slot).length !== 2) return false;
                rest = rest.replace(slot, '');
            }
            return !/%|\{\d+\}|[\r\n]|\\n|~LINEBREAK~/.test(rest);
        };
        const salarySites = new Map(), overflowSites = new Map(), protectTitles = new Map();
        const noticeScript = (file, site) => pending.get(file) ?? (site.salaryPaid ? salarySites.get(file)?.code :
            site.cashOverflow ? overflowSites.get(file)?.code : undefined);
        const ballSelections = new Set();
        const wheelHistory = [], displacedControls = new Map();
        const uniqueBallLine = (entry, key) => entry.raw.split('\n').filter(line => {
            const i = line.indexOf('=');
            return i > 0 && line.slice(0, i).trim() === key;
        }).length === 1;
        const recentBallLine = /球[^%{]*(?:\{0\}|%1\$s)$/;
        const sharedLine = (site,source,value) => {
            if (!value) return false;
            let rest = NS.numberedValue(value,site.slotStyle);
            if (String(rest.match(/§./g)) !== String(source.match(/§./g))) return false;
            for (const slot of site.slots) {
                if (rest.split(slot).length !== 2) return false;
                rest = rest.replace(slot,'');
            }
            return !/[{}%\r\n]|\\n|~LINEBREAK~/.test(rest);
        };
        // Pin verified display fields when a partial history cannot establish their order.
        // Keep the regular series ordinals so surrounding fields still use the alignment plan.
        if (opt.injectRuntime || opt._alignDry) for (const bp of packs.filter(pk => pk.type === 'BP')) {
            const folder = (bp.root ? bp.root + '/' : '') + 'scripts/';
            const bta = bp.manifest?.header?.version?.join?.('.') === '2.7.0';
            const menu = folder + 'gh/i18n.js';
            const picker = opt.injectRuntime && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                scriptInfos.has(folder + 'gh/settings.js') && scriptInfos.get(menu)?.ast;
            if (!bta && !picker) continue;
            const jobs = folder + 'bta/jobs.js', dictionary = folder + 'bta/i18n.js', coreFile = folder + 'bta/core.js';
            const economy = folder + 'bta/economy.js';
            if (opt.injectRuntime && bta && scriptInfos.has(economy) && scriptInfos.has(dictionary) && scriptInfos.has(coreFile) &&
                !String(opt.scriptLangFields || '').trim()) {
                const code = await fs.readText(economy);
                const sites = NS.btaOverflowSites(scriptInfos.get(economy).ast, code,
                    scriptInfos.get(dictionary).ast, await fs.readText(coreFile));
                if (sites.length) overflowSites.set(economy, { code, sites });
            }
            if (opt.injectRuntime && bta && scriptInfos.has(jobs) && scriptInfos.has(dictionary) && scriptInfos.has(coreFile) &&
                !String(opt.scriptLangFields || '').trim()) {
                const code = await fs.readText(jobs);
                const fields = NS.btaSalaryFields(scriptInfos.get(jobs).ast, code,
                    scriptInfos.get(dictionary).ast, await fs.readText(coreFile));
                if (fields.length) salarySites.set(jobs, { fields, code });
            }
            const resources = packs.filter(pk => pk.type === 'RP');
            const deps = bp.manifest.dependencies || [];
            const paired = resources.filter(pk => deps.some(dep => dep.uuid && dep.uuid === pk.manifest.header?.uuid));
            const rp = paired.length === 1 ? paired[0] :
                !paired.length && resources.length === 1 && packs.filter(pk => pk.type === 'BP').length === 1 ? resources[0] : null;
            const languages = rp && packLangs.get(rp.root);
            const zh = languages?.get('zh_CN');
            const marker = zh?.raw.indexOf(MARK) ?? -1;
            if (marker < 0) continue;
            const historical = parseLang(zh.raw.slice(marker));
            const reserve = (file, fields) => {
                if (fields.some(([key]) => authorKeys.has(key) || [...packLangs].some(([root, tables]) =>
                    root !== rp.root && [...tables.values()].some(({ map }) => map.has(key))))) return;
                if (!opt.injectRuntime) {
                    // Only the dry run needs these bindings. No runtime aliases are emitted.
                    ctx.btaParagraphs ??= new Map();
                    for (const [key, source] of fields) ctx.btaParagraphs.set(source, { file, key });
                    return;
                }
                ctx.btaPinnedScriptKeys ??= new Map();
                for (const [key, source] of fields) {
                    ctx.btaPinnedScriptKeys.set(key, { file, source });
                    ctx.used.add(key);
                }
            };
            const reserveParagraphs = () => {
                const ast = scriptInfos.get(dictionary)?.ast;
                const en = languages.get('en_US'), start = en?.raw.indexOf(MARK) ?? -1;
                if (!ast || opt.splitNewlines || String(opt.scriptLangFields || '').trim() || start < 0) return;
                const rows = NS.btaMultilineHistory(ast, parseLang(en.raw.slice(start)), historical, !opt.injectRuntime);
                if (!rows.length) return;
                const seen = new Set(), duplicate = new Set();
                for (const raw of [en.raw,zh.raw]) {
                    seen.clear();
                    for (const line of raw.split('\n')) {
                        const key = /^\s*(script\.i18n\.str_\d+)\s*=/.exec(line)?.[1];
                        if (!key) continue;
                        if (seen.has(key)) duplicate.add(key);
                        seen.add(key);
                    }
                }
                for (const row of rows) if (!duplicate.has(row[0])) reserve(dictionary, [row]);
            };
            if (!opt.injectRuntime) {
                reserveParagraphs();
                continue;
            }
            if (picker) {
                const fields = NS.namedMessageHistory(picker, historical, languages.get('en_US')?.map,
                    NS.trackerIds(menu, scriptInfos));
                if (fields.length) reserve(menu, fields);
                const body = NS.languageMenuBody(picker, historical);
                if (body) {
                    const en = languages.get('en_US')?.map.get(body[0]);
                    if (en == null || en === toLangValue(body[1])) reserve(menu, [body]);
                }
            }
            if (!bta) continue;
            const missions = folder + 'bta/missions.js';
            if (scriptInfos.get(dictionary)?.ast && scriptInfos.has(missions) && !String(opt.scriptLangFields || '').trim()) {
                const rows = NS.btaProtectTitles(scriptInfos.get(dictionary).ast, historical, languages)
                    .filter(({ key, alias, entity }) => !authorKeys.has(key) && !authorKeys.has(alias) &&
                        ![...packLangs].some(([root, tables]) => root !== rp.root &&
                            [...tables.values()].some(({ map }) => map.has(key) || map.has(alias) || map.has(entity))));
                if (rows.length) protectTitles.set(missions, rows);
                const menu = await fs.readText(missions);
                if (menu.includes('export async function missionsMenu(p, cat)') &&
                    menu.includes('t(p, "mis." + id + ".t")')) {
                    const entries = NS.btaEditedMissionNames(scriptInfos.get(dictionary).ast, historical,
                        languages.get('en_US')?.map, zh.raw);
                    for (const entry of entries) reserve(dictionary, [entry]);
                    // A previous bulk import could move BOTH untranslated
                    // capture names into the empty protect slots. Only reuse
                    // the verified NPC fallback when both edited capture
                    // owners are present and no dedicated title exists.
                    if (rows.length === 2 && rows.every(row => {
                        const key = 'script.i18n.str_' + (row.lang === 'en' ? 683 : 1603);
                        const pinned = ctx.btaPinnedScriptKeys?.get(key);
                        return row.shared && !row.retained && !languages.get('en_US')?.map.has(row.key) &&
                            pinned?.file === dictionary && pinned.source === row.title;
                    })) {
                        for (const row of rows) row.title = null;
                    }
                }
            }
            // #408: only consider the original choice arrays of the paired
            // 2.7.0 pack. A separate edited script label takes precedence over
            // the default entity name when the source table proves its owner.
            if (!String(opt.scriptLangFields || '').trim()) {
                for (const [name, path] of [['core', 'ball/core.js'], ['npcpoints', 'bta/npcpoints.js']]) {
                    const file = folder + path, base = 'script.' + name + '.str';
                    const ast = scriptInfos.get(file)?.ast;
                    if (!ast || !(historical.has(base) || historical.has(base + '_1'))) continue;
                    const slots = NS.btaChoiceSlots(ast, name, languages);
                    if (!slots || [...slots.labels.values()].some(s => typeof s !== 'string' || !s)) continue;
                    const elsewhere = [...packLangs].filter(([root]) => root !== rp.root);
                    if (elsewhere.some(([, tables]) => [...tables.values()].some(({ map }) =>
                        [...map.keys()].some(k => k === base || k.startsWith(base + '_')) ||
                        [...slots.shared.values()].some(k => map.has(k))))) continue;
                    const en = languages.get('en_US')?.map, own = new Set();
                    // Count every choice in both passes even if the first
                    // label is untranslated and happens to match exactly.
                    const translationOnly = !en?.has(base) && !en?.has(base + '_1');
                    for (const [i, entity] of slots.shared) {
                        const key = base + '_' + i, label = slots.labels.get(i), translated = historical.get(key);
                        if (translationOnly || historical.has(entity) && en?.get(key) === label && translated &&
                            translated !== label && translated !== historical.get(entity)) own.add(label);
                    }
                    if (own.size) (ctx.btaChoiceNames ??= new Map()).set(file, own);
                    if (ctx.seriesLog) (ctx.btaChoiceMenus ??= new Map()).set(base, { file, history: historical, ...slots });
                }
            }
            const city = folder + 'bta/city2.js';
            if (scriptInfos.has(city) && !String(opt.scriptLangFields || '').trim()) {
                const fields = NS.btaCityHistory(scriptInfos.get(city).ast, historical, languages.get('en_US')?.map);
                if (fields.length) reserve(city, fields);
            }
            // A missing change notice must not take the cash reward's translation, or vice versa.
            const overflow = overflowSites.get(economy);
            if (overflow) for (const fields of NS.btaOverflowHistory(overflow.sites, scriptInfos.get(dictionary).ast,
                historical, languages.get('en_US')?.map)) reserve(dictionary, fields);
            // A numbered zh-only edit can otherwise displace the neighboring hired notice.
            for (const [key, source] of salarySites.get(jobs)?.fields || []) {
                if (historical.has(key) && !languages.get('en_US')?.map.has(key)) reserve(dictionary, [[key, source]]);
            }
            const bank = folder + 'bta/bank.js', bankDictionary = folder + 'bta/i18n.js';
            const shops = folder + 'bta/shops.js';
            if (scriptInfos.has(shops) && scriptInfos.has(bankDictionary) &&
                !String(opt.scriptLangFields || '').trim()) {
                const ast = scriptInfos.get(bankDictionary).ast;
                const products = NS.btaProductHistory(ast, bankDictionary, scriptInfos.get(shops).ast,
                    historical, languages.get('en_US')?.map);
                if (products.length) reserve(bankDictionary, products);
                for (const [node, key] of NS.btaCatalogAliases(ast, bankDictionary,
                    scriptInfos.get(shops).ast, languages, historical, MARK)) {
                    if ([...packLangs].some(([root, tables]) => root !== rp.root &&
                        [...tables.values()].some(({ map }) => map.has(key)))) continue;
                    (ctx.btaCatalogAliases ??= new WeakMap()).set(node, key);
                }
                const core = folder + 'bta/core.js';
                if (scriptInfos.has(core)) {
                    for (const pair of NS.btaReceiptHistory(ast, scriptInfos.get(shops).ast,
                        await fs.readText(core), historical, languages.get('en_US')?.map)) reserve(bankDictionary, pair);
                }
                const groups = scriptInfos.has(folder + 'bta/jobs.js')
                    ? NS.btaDirectoryHistory(ast, historical, languages.get('en_US')?.map, languages) : [];
                for (const rows of groups) {
                    reserve(bankDictionary, rows);
                    for (const [key, , node, shared] of rows) if (ctx.btaPinnedScriptKeys?.get(key)?.file === bankDictionary) {
                        (ctx.btaDirectoryNodes ??= new WeakMap()).set(node, { key, shared, retain: historical.has(key) });
                    }
                }
            }
            // #387: a missing translation-only row must not let another description
            // take its place. Older tables have two phone rows where this version
            // records WASTED and the first description, so require the current marker.
            const index = folder + 'bta/index.js';
            const zoneAst = scriptInfos.get(index)?.ast;
            if (zoneAst && scriptInfos.has(folder + 'bta/hud.js') &&
                historical.get('script.index.str_4')?.startsWith('§4§l') &&
                NS.btaZoneNotice(await fs.readText(index))) {
                const fields = NS.btaZoneFields(zoneAst, scriptInfos.get(bankDictionary)?.ast);
                const en = languages.get('en_US')?.map;
                for (const file of [index, bankDictionary]) {
                    const rows = fields.filter(({ kind }) => (kind === 'safe') === (file === bankDictionary));
                    if (rows.some(({ key }) => !historical.has(key) && !en?.has(key)) &&
                        rows.some(({ key }) => historical.has(key)) &&
                        rows.every(({ key, source }) => !en?.has(key) || en.get(key) === source)) {
                        reserve(file, rows.map(({ key, source }) => [key, source]));
                    }
                }
            }
            reserveParagraphs();
            // #203: the same author role is used by the live nameTag and the
            // saved-label refresh. A missing historical role must not be
            // allocated to a different field before the dictionary reaches it.
            const group = gangTags.get(folder + 'bta/bod.js');
            if (group && !opt.splitNewlines) {
                const roles = new Map(group.fields.map(([id,text]) => [id,text]));
                const fields = [
                    ['EN.gang', 'script.i18n.str_953', 'Gang'],
                    ['EN.gang_leader', 'script.i18n.str_954', 'Gang leader'],
                    ['ES.gang', 'script.i18n.str_1847', 'Pandilla'],
                    ['ES.gang_leader', 'script.i18n.str_1848', 'Líder de pandilla'],
                ];
                const missing = fields.filter(([,k,s]) => !historical.get(k)?.trim() || historical.get(k) === s);
                if (missing.length === 1 && !languages.get('en_US')?.map.has(missing[0][1]) && fields.every(([id,k,s]) => {
                    const en = languages.get('en_US')?.map.get(k);
                    return roles.get(id) === s && (!en || en === s) &&
                        (!historical.get(k) || NS.validNameEdit(s,historical.get(k),'gang.' + id));
                })) reserve(bankDictionary, missing.map(([,k,s]) => [k,s]));
            }
            if (scriptInfos.get(bank)?.ast && scriptInfos.get(bankDictionary)?.ast) {
                const fields = NS.btaTransferFields(await fs.readText(bank), scriptInfos.get(bankDictionary).ast);
                const normalize = value => NS.numberedValue(value, 'bta-daily');
                const translated = fields.filter(([key, source]) => historical.get(key)?.trim() &&
                    normalize(historical.get(key)) !== normalize(source));
                if (translated.length && translated.length < fields.length) reserve(bankDictionary, fields);
            }
            const stats = folder + 'casino/stats.js', casinoDictionary = folder + 'casino/lang.js';
            if (!opt.splitNewlines && !String(opt.scriptLangFields || '').trim()) {
                const protect = (file, controls) => {
                    if (controls && [...controls.evidence,...controls.fields.map(([k]) => k)].every(k =>
                        !authorKeys.has(k) && !ctx.referenced.has(k) && (!zh.map.has(k) ||
                            historical.has(k) && uniqueBallLine(zh,k)) && ![...packLangs.values()].some(tables =>
                            [...tables.values()].some(e => e !== zh && e.map.has(k))))) {
                        reserve(file,controls.fields);
                        if (controls.aliases && !languages.get('en_US')?.raw.includes(MARK) &&
                            !languages.get('es_ES')?.raw.includes(MARK)) {
                            const path = folder+'bod/sando/lang.js';
                            const names = NS.btaMenuAliases(scriptInfos.get(path)?.ast,zh.map,authorKeys);
                            if (names && [...names.values()].every(k => uniqueBallLine(zh,k))) {
                                ctx.btaMenuNames ??= new Map();
                                ctx.btaMenuNames.set(path,names);
                                reserve(path,[['script.lang.str_92','Thompson'],['script.lang.str_93','Glock']]);
                                reserve(file,[['script.lang.str_94','My stats'],['script.lang.str_95','Rules']]);
                            }
                        }
                        if (controls.displaced.size) {
                            if (!displacedControls.has(zh)) displacedControls.set(zh,new Map());
                            for (const [key,source] of controls.displaced) displacedControls.get(zh).set(key,source);
                        }
                    }
                };
                const options = rouletteOptions.get(casinoDictionary);
                const english = languages.get('en_US');
                if (opt._alignDry && english?.raw.includes(MARK) &&
                    NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast) &&
                    NS.btaNoBetSources(scriptInfos.get(casinoDictionary)?.ast,
                        scriptInfos.get(folder+'casino/ui.js')?.ast).length === 2) {
                    const notes = NS.langNotes(zh.raw,MARK);
                    const source = parseLang(english.raw.slice(english.raw.indexOf(MARK)));
                    const held = NS.btaReturnedCash(source,historical,key =>
                        !authorKeys.has(key) && uniqueBallLine(english,key));
                    for (const key of held) {
                        if (!notes.get(key)?.tail || !historical.get(key)?.trim() || !uniqueBallLine(zh,key) ||
                            authorKeys.has(key) || ctx.referenced.has(key) ||
                            [...packLangs.values()].some(tables => [...tables.values()].some(t =>
                                t !== zh && t.map.has(key)))) continue;
                        ctx.referenced.set(key,casinoDictionary);
                    }
                }
                if (options?.tickets && english?.raw.includes(MARK) && scriptInfos.has(folder+'casino/ui.js') &&
                    NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast) &&
                    NS.btaWagerMenu(await fs.readText(folder+'casino/ui.js'))) {
                    const held = NS.btaReturnedWagers(options,historical,english.map,k =>
                        !authorKeys.has(k) && !ctx.referenced.has(k) && historical.has(k) && english.map.has(k) &&
                        [...packLangs].every(([root,tables]) => [...tables].every(([locale,e]) =>
                            !e.map.has(k) || root === rp.root && uniqueBallLine(e,k) &&
                            (e === zh || ['en_US','es_ES','es_MX'].includes(locale) &&
                                e.raw.includes(MARK) && e.map.get(k) === english.map.get(k)))));
                    if (held) {
                        returnedWagers.set(casinoDictionary,held);
                        for (const k of held) ctx.referenced.set(k,casinoDictionary);
                    }
                }
                // A previous output may carry both source labels reversed.
                // Recover only bare LFMC fallbacks in the auto-extracted
                // section. Keep the translated hand and any manual lines.
                const numbers = NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast) ?
                    NS.btaNumberHistory(scriptInfos.get(casinoDictionary)?.ast,
                        rouletteOptions.get(casinoDictionary), historical) : null;
                if (numbers?.stale.size) {
                    const repairs = [];
                    const check = ([k,source]) => {
                        if (authorKeys.has(k) || ctx.referenced.has(k) || !uniqueBallLine(zh,k)) return false;
                        const prior = numbers.stale.get(k);
                        for (const [pack,tables] of packLangs) for (const [locale,e] of tables) {
                            if (!e.map.has(k)) continue;
                            if (pack !== rp.root || !uniqueBallLine(e,k)) return false;
                            if (e === zh && (!prior || e.map.get(k) !== prior)) continue;
                            if (e !== zh && (!['en_US','es_ES','es_MX'].includes(locale) ||
                                e.map.get(k) !== (prior || source))) return false;
                            if (!prior) continue;
                            const mark = MARK + ' 自动提取（源语言 en_US' + (locale === 'en_US' ? '' : '，待翻译') + '）';
                            const row = k+'='+prior, pos = e.raw.indexOf('\n'+row);
                            const section = e.raw.lastIndexOf(MARK,pos);
                            if (pos < 0 || section < 0 || !/^(?:\r?\n|$)/.test(e.raw.slice(pos+1+row.length)) ||
                                e.raw.slice(section,pos).split(/\r?\n/,1)[0] !== mark) return false;
                            // Old outputs append the orphaned fallback in
                            // a later section. An in-place edit is ambiguous.
                            if (e === zh && ![...numbers.stale].some(([hand,number]) => number === source &&
                                e.raw.slice(0,section).includes('\n'+hand+'='))) return false;
                            repairs.push([e,k,source,row]);
                        }
                        return true;
                    };
                    if (numbers.fields.every(check)) {
                        reserve(casinoDictionary,numbers.fields);
                        for (const [e,k,source,row] of repairs) {
                            e.map.set(k,source);
                            e.raw = e.raw.replace('\n'+row,() => '\n'+k+'='+source);
                        }
                    }
                } else protect(casinoDictionary,numbers);
                protect(bankDictionary, NS.btaNavigationHistory(scriptInfos.get(bankDictionary)?.ast, historical));
                if (opt.injectRuntime && NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast)) {
                    protect(casinoDictionary, NS.btaPickupHistory(scriptInfos.get(casinoDictionary)?.ast,
                        scriptInfos.get(folder+'casino/ui.js')?.ast, historical));
                    protect(casinoDictionary, NS.btaCashHistory(scriptInfos.get(casinoDictionary)?.ast,
                        scriptInfos.get(folder+'casino/ui.js')?.ast, historical));
                }
                protect(casinoDictionary, NS.btaCasinoControlHistory(scriptInfos.get(casinoDictionary)?.ast,
                    scriptInfos.get(folder+'casino/ui.js')?.ast, historical));
            }
            // #465. Detect callers only after confirming the paired, marked
            // language file. Unmarked text must not affect key allocation.
            const wheel = folder + 'casino/games/shared.js';
            if (opt.injectRuntime && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                scriptInfos.has(wheel) && scriptInfos.has(folder+'casino/ui.js')) {
                const sites = NS.btaSharedMenuSites(await fs.readText(wheel),
                    scriptInfos.get(wheel)?.ast, scriptInfos.get(casinoDictionary)?.ast);
                if (sites?.size) {
                    // Malformed or missing rows must not change how the
                    // ordinary dictionary chooses a key during alignment.
                    const english = languages.get('en_US');
                    const numbered = [...sites].map(site => ({ ...site,
                        keys:site.keys.filter(([,key,source]) =>
                            (/%[123]\$s/.test(historical.get(key)) || site.field === 'bg.last' && recentBallLine.test(historical.get(key))) &&
                            uniqueBallLine(zh,key) &&
                            !authorKeys.has(key) && sharedLine(site,source,historical.get(key)) &&
                            (!english?.map.has(key) || uniqueBallLine(english,key) &&
                             NS.numberedValue(english.map.get(key),site.slotStyle) === NS.numberedValue(source,site.slotStyle)))
                    }));
                    sharedMenus.set(casinoDictionary,{sites:[...sites],numbered});
                }
            }
            // #463. In a Chinese-only FULL return the old Spanish colour
            // ordinals can belong to other descriptions. Require the same
            // translation in the corresponding English field.
            const colours = opt.splitNewlines || String(opt.scriptLangFields || '').trim() ? [] :
                NS.btaWheelFields(scriptInfos.get(wheel)?.ast,scriptInfos.get(casinoDictionary)?.ast);
            if (colours.length) {
                const id = n => 'script.lang.str_'+n;
                const local = key => !authorKeys.has(key) && !ctx.referenced.has(key) &&
                    ![...packLangs.values()].some(tables => [...tables.values()].some(e => e !== zh && e.map.has(key)));
                const unique = key => historical.has(key) && local(key) && uniqueBallLine(zh,key);
                for (const {en,es,original,prior,offset,valid} of colours) {
                    const peer = id(original), old = id(prior), value = historical.get(old);
                    if (!valid.test(value) || historical.get(peer) !== value || !unique(old) || !unique(peer)) continue;
                    wheelHistory.push({wheel,casinoDictionary,zh,peer,old,en,es,offset,value,local,unique});
                }
            }
            // Only the paired 2.7.0 script dictionaries and the author's own
            // resource names can establish the old menu layout.
            const sandoLang = folder + 'bod/sando/lang.js';
            if (!opt.splitNewlines && scriptInfos.has(sandoLang) && scriptInfos.has(casinoDictionary) &&
                ![...packLangs].some(([root,tables]) => root !== rp.root && [...tables.values()].some(({map}) =>
                    [...map.keys()].some(k => /^script\.lang\.str(?:_\d+)?$/.test(k))))) {
                const names = NS.btaMenuHistory(scriptInfos.get(sandoLang).ast, scriptInfos.get(casinoDictionary).ast,
                    languages.get('en_US')?.map, languages.get('es_ES')?.map, historical, authorKeys, rouletteOptions.get(casinoDictionary));
                if (names && [...names.controls, ...names.itemControls].every(([k,v]) =>
                    !authorKeys.has(k) && (!languages.get('en_US').map.has(k) || languages.get('en_US').map.get(k) === v))) {
                    ctx.btaMenuNames ??= new Map();
                    ctx.btaMenuNames.set(sandoLang,names.items);
                    ctx.btaMenuNames.set(casinoDictionary,names.menu);
                    reserve(sandoLang, names.itemControls);
                    reserve(casinoDictionary, names.controls);
                }
                if (opt.injectRuntime && !String(opt.scriptLangFields || '').trim() &&
                    NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast)) {
                    const en = languages.get('en_US'), notes = NS.langNotes(zh.raw,MARK);
                    const english = en?.raw.includes(MARK) ? parseLang(en.raw.slice(en.raw.indexOf(MARK))) : null;
                    const receipt = NS.btaTitleNotes(scriptInfos.get(casinoDictionary)?.ast,english,historical,notes,zh.map);
                    const fields = (receipt?.fields || [])
                        .filter(([k,v]) => !authorKeys.has(k) && !ctx.referenced.has(k) &&
                            !ctx.btaPinnedScriptKeys?.has(k) && uniqueBallLine(zh,k) &&
                            [...languages.values()].every(t => t === zh || !t.map.has(k) ||
                                uniqueBallLine(t,k) && t.map.get(k) === v));
                    if (receipt) {
                        ctx.btaTitleHistory ??= new Map();
                        ctx.btaTitleHistory.set(rp.root,{mode:receipt.mode,fields:new Map(fields),
                            notices:!english && new Map(receipt.notices)});
                    }
                    if (fields.length) {
                        ctx.btaMenuNames ??= new Map();
                        const map = ctx.btaMenuNames.get(casinoDictionary) || new Map();
                        for (const [,v] of fields) map.set(v,null);
                        ctx.btaMenuNames.set(casinoDictionary,map);
                        reserve(casinoDictionary,fields);
                    }
                }
            }
            if (bta && opt.injectRuntime && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                NS.btaCasinoHasLanguage(scriptInfos.get(folder+'casino/core.js')?.ast)) {
                const en = languages.get('en_US');
                const source = en?.raw.includes(MARK) ? parseLang(en.raw.slice(en.raw.indexOf(MARK))) : null;
                const ast = scriptInfos.get(casinoDictionary)?.ast;
                const caption = !source && scriptInfos.has(sandoLang) && NS.btaGuideFallback(ast,historical,zh.raw,MARK);
                const edits = opt._alignDry ? [] : NS.btaGuideNotes(ast,historical,zh.map,NS.langNotes(zh.raw,MARK),source);
                if (caption) edits.push(caption);
                const verified = edits.filter(([k,v]) => uniqueBallLine(zh,k) && !authorKeys.has(k) &&
                    !ctx.referenced.has(k) && !ctx.btaPinnedScriptKeys?.has(k) &&
                    [...languages.values()].every(t => t === zh || !t.map.has(k) ||
                        uniqueBallLine(t,k) && t.map.get(k) === v));
                if (verified.length) reserve(casinoDictionary,verified);
            }
            // #315: missing menu amounts can be assigned to other labels (e.g.
            // the neighbouring fold action). Pin only verified partial pairs.
            const buttons = menuAmountSites.get(folder + 'casino/');
            for (const site of NS.btaMenuAmountKeys(buttons,scriptInfos.get(casinoDictionary)?.ast)) {
                const fields = site.keys.map(([,k,s]) => [k,s]);
                const format = {style: site.numbered || true, slots: site.numbered ? 2 : 1};
                const norm = s => NS.numberedValue(s,format.style);
                if (!fields.every(([k,s]) => {
                    const prior = languages.get('en_US')?.map.get(k);
                    return !prior || norm(prior) === norm(s);
                })) continue;
                const translated = fields.filter(([k,s]) => {
                    const v = historical.get(k);
                    return v && norm(v) !== norm(s) && validNumberedLine(v,format);
                });
                if (translated.length === 1) reserve(casinoDictionary, fields);
                if (site.field !== 'war.go') continue;
                const english = languages.get('en_US'), en = english?.map;
                const once = (raw, k) => raw.match(new RegExp('^\\s*' + k.replace(/\./g,'\\.') + '\\s*=', 'gm'))?.length === 1;
                // A Chinese-only pass exports numbered menu entries alongside
                // ordinary {0} literals. On bilingual reimport require both
                // numbered rows and check the exact literal owner below.
                const replay = fields.every(([k,s]) => en?.get(k) === norm(s) &&
                    historical.get(k) === norm(historical.get(k) || '') && once(english.raw,k));
                // #205: only the original menu amount pair can reuse these
                // stakes when the earlier tie message displaced both labels.
                if (translated.length === 2 && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                    fields.every(([k,s]) => {
                        const prior = historical.get(k);
                        return hasCJK(prior) && /^[^{}%§()\r\n]+ \(\+%1\$s\)$/.test(norm(prior)) &&
                            !authorKeys.has(k) && ![...packLangs].some(([root, tables]) =>
                                root !== rp.root && [...tables.values()].some(({map}) => map.has(k))) &&
                            (replay || !en?.has(k) && ![...(en?.values() || [])].some(v => norm(v) === norm(s))) &&
                            once(zh.raw,k);
                    })) warMenus.add(casinoDictionary);
            }
            if (scriptInfos.get(stats)?.ast && scriptInfos.get(casinoDictionary)?.ast) {
                const fields = NS.btaCasinoAmountFields(await fs.readText(stats), scriptInfos.get(casinoDictionary).ast);
                const normalize = value => NS.numberedValue(value, true);
                const untranslated = fields.filter(([key, source]) => {
                    const value = normalize(historical.get(key) || '');
                    return !value || value === normalize(source);
                });
                if (untranslated.length === 1 && fields.every(([key, source]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || normalize(value) === normalize(source);
                })) reserve(casinoDictionary, fields);
            }
            const dice = folder + 'casino/games/dice.js';
            if (scriptInfos.get(dice)?.ast && scriptInfos.get(casinoDictionary)?.ast) {
                const sourceScript = await fs.readText(dice), dictionaryAst = scriptInfos.get(casinoDictionary).ast;
                const groups = [
                    ...NS.btaLuckyPinnedFields(sourceScript, dictionaryAst).map(fields => ({ fields, slots: 1 })),
                    ...NS.btaCoinPinnedFields(sourceScript, dictionaryAst),
                ];
                const normalize = value => NS.numberedValue(value, true);
                for (const { fields, slots } of groups) {
                    const translated = fields.filter(([key, source]) => {
                        const value = historical.get(key);
                        return value && normalize(value) !== normalize(source) &&
                            validNumberedLine(value, { style: true, slots });
                    });
                    if (translated.length === 1 && fields.every(([key, source]) => {
                        const value = languages.get('en_US')?.map.get(key);
                        return !value || normalize(value) === normalize(source);
                    })) reserve(casinoDictionary, fields);
                }
            }
            const slots = folder + 'casino/games/slots.js';
            if (scriptInfos.get(slots)?.ast && scriptInfos.get(casinoDictionary)?.ast) {
                const slotScript = await fs.readText(slots), casinoAst = scriptInfos.get(casinoDictionary).ast;
                const betFields = NS.btaSlotBetFields(slotScript, casinoAst);
                const normalizeBet = value => NS.numberedValue(value, true);
                const translatedBet = betFields.filter(([key, source]) => {
                    const value = normalizeBet(historical.get(key) || '');
                    return value && value !== normalizeBet(source) && value.split('%1$s').length === 2;
                });
                if (betFields.length === 2 && translatedBet.length === 1 && betFields.every(([key, source]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || normalizeBet(value) === normalizeBet(source);
                })) reserve(casinoDictionary, betFields);
                const winFields = NS.btaSlotWinFields(slotScript, casinoAst);
                const normalizeWin = value => NS.numberedValue(value, true);
                const translatedWin = winFields.filter(([key, source]) => {
                    const value = historical.get(key);
                    return value && normalizeWin(value) !== normalizeWin(source) &&
                        validNumberedLine(value, { style: true, slots: 1 });
                });
                if (winFields.length === 2 && translatedWin.length === 1 && winFields.every(([key, source]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || normalizeWin(value) === normalizeWin(source);
                })) reserve(casinoDictionary, winFields);
                const casinoUi = folder + 'casino/ui.js';
                const balanceFields = scriptInfos.has(casinoUi)
                    ? NS.btaSlotBalanceFields(slotScript, await fs.readText(casinoUi), casinoAst) : [];
                const balanceFormat = { style: 'bta-daily', slots: 2 };
                const normalizeBalance = value => NS.numberedValue(value, balanceFormat.style);
                const translatedBalance = balanceFields.filter(([key, source]) => {
                    const value = historical.get(key);
                    return value && normalizeBalance(value) !== normalizeBalance(source) && validNumberedLine(value, balanceFormat);
                });
                if (balanceFields.length === 2 && translatedBalance.length === 1 && balanceFields.every(([key, source]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || normalizeBalance(value) === normalizeBalance(source);
                })) reserve(casinoDictionary, balanceFields);
                const noteGroups = NS.btaPaytableNoteGroups(slotScript, casinoAst);
                const mega = NS.btaPaytableMegaField(slotScript, casinoAst);
                if (mega && (!historical.get(mega.key)?.trim() || historical.get(mega.key) === mega.source)) {
                    const previousSource = languages.get('en_US')?.map.get(mega.key);
                    const nearbyTranslation = noteGroups.flat().some(note => {
                        const value = historical.get(note.key);
                        return note.kind === 'jackpot' && value && validNumberedLine(value, note) &&
                            NS.numberedValue(value, note.style) !== NS.numberedValue(note.source, note.style);
                    });
                    if (nearbyTranslation && (!previousSource || previousSource === mega.source)) {
                        reserve(casinoDictionary, [[mega.key, mega.source]]);
                    }
                }
                for (const notes of noteGroups) {
                    if (notes.length !== 2) continue;
                    const normalize = value => NS.numberedValue(value, notes[0].style);
                    const translated = notes.filter(note => {
                        const value = historical.get(note.key);
                        return value && validNumberedLine(value, note) && normalize(value) !== normalize(note.source);
                    });
                    // A changed order of parameters or literal counts can defeat ordinal alignment.
                    const order = value => (normalize(value).match(/%[123]\$s|\d+/g) || []).join(',');
                    const needsPin = translated.length === 1 || translated.some(({ key, source }) =>
                        order(historical.get(key)) !== order(source));
                    if (needsPin && notes.every(({ key, source }) => {
                        const value = languages.get('en_US')?.map.get(key);
                        return !value || normalize(value) === normalize(source);
                    })) reserve(casinoDictionary, notes.map(({ key, source }) => [key, source]));
                }
                const fields = NS.btaPaytablePinnedFields(slotScript, casinoAst);
                const untranslated = fields.filter(([key, source]) => {
                    const value = historical.get(key)?.trim();
                    return !value || value === source;
                });
                if (untranslated.length === 1 && fields.every(([key, source]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || value === source;
                })) reserve(casinoDictionary, fields);
            }
            const match = folder + 'ball/match.js', narrator = folder + 'ball/i18n.js';
            // #422: the English and Spanish fields share one historical key.
            // A moved slot or an edited color can break Chinese-only alignment.
            const ballCore = folder + 'ball/core.js', items = folder + 'ball/items.js', player = folder + 'ball/player.js';
            const selection = NS.btaSingleSlotSites.find(s => s.selection);
            if (!String(opt.scriptLangFields || '').trim() && importsTeamText(ballCore) && scriptInfos.has(items) &&
                scriptInfos.has(player) && scriptInfos.has(folder + 'bta/hud.js') &&
                NS.btaBallSelectionSource(await fs.readText(ballCore), await fs.readText(items),
                    await fs.readText(player), scriptInfos.get(narrator)?.ast, selection)) {
                ballSelections.add(ballCore);
                const [, key, source] = selection.keys[0];
                const prior = historical.get(key), english = languages.get('en_US')?.map;
                if (prior && hasCJK(prior) && !english?.has(key) && uniqueBallLine(zh, key) &&
                    ![...(english?.values() || [])].some(s => NS.numberedValue(s, selection.slotStyle) ===
                        NS.numberedValue(source, selection.slotStyle)) && !/\\n|~LINEBREAK~/.test(prior) &&
                    /^(?:[^{}%\r\n]|%%)*(?:\{b\}|%1\$s)(?:[^{}%\r\n]|%%)*$/.test(prior)) reserve(narrator, [[key, source]]);
            }
            // #205: a colour reset after the argument changes the signature.
            // Allow only these verified dictionary fields and historical shapes.
            if (!opt.splitNewlines && !String(opt.scriptLangFields || '').trim()) {
                const english = languages.get('en_US')?.map;
                const recover = (file, id, source, pattern) => {
                    const key = 'script.i18n.str_' + id, prior = historical.get(key);
                    if (!prior || !hasCJK(prior) || !pattern.test(prior) || prior.includes('\\n') ||
                        english?.has(key) || [...(english?.values() || [])].includes(source)) return;
                    if (zh.raw.match(new RegExp('^\\s*script\\.i18n\\.str_' + id + '\\s*=', 'gm'))?.length === 1)
                        reserve(file, [[key, source]]);
                };
                const ball = scriptInfos.get(narrator)?.ast;
                if (ball) {
                    const table = ball.body.flatMap(n => n.declaration?.declarations || [])
                        .find(d => d.id.name === 'L')?.init;
                    const groups = NS.collectTranslationGroups(ball, { mode:'auto' }).groups;
                    const field = (id, name, en, es, pattern) => {
                        const rows = groups.filter(g => g.get('en_US')?.value === en);
                        if (rows.length === 1 && rows[0].entryId === table?.start + ':' + name &&
                            rows[0].get('es_ES')?.value === es) recover(narrator, id, en, pattern);
                    };
                    field(148, 'c_joined', '§a[Blockball] You now play for {t}', '§a[Blockball] Ahora juegas en {t}',
                        /^§a\[[^\]{}%§\r\n]+\] [^{}%§\r\n]*(?:\{t\}|%1\$s)\s*§a[^{}%§\r\n]+$/);
                    field(127, 't_foul_sub', '§f{a} §7on §f{b}', '§f{a} §7sobre §f{b}',
                        /^§f\{a\} §7[^{}%§\r\n]+ §f\{b\} §7[^{}%§\r\n]+$/);
                }
                const dictionary = scriptInfos.get(bankDictionary)?.ast;
                if (dictionary) for (const [id, source] of NS.btaSurroundedFields(dictionary))
                    recover(bankDictionary, id, source,
                        /^§c§l[^{}%§\r\n]+§r§f[^{}%§\r\n]+§e\{0\}[^{}%§\r\n]*§f[^{}%§\r\n]+$/);
            }
            if (scriptInfos.get(match)?.ast && scriptInfos.get(narrator)?.ast) {
                const fields = NS.btaNarratorFields(await fs.readText(match), scriptInfos.get(narrator).ast);
                const normalize = value => NS.numberedValue(value, 'bta-narrator');
                // A missing row can make the next variant claim its neighbour's translation.
                // Require the full author table and the other four translated historical slots.
                const untranslated = fields.filter(([key, en, es]) => {
                    const value = normalize(historical.get(key) || '');
                    return !value || [normalize(en), normalize(es)].includes(value);
                });
                if (untranslated.length === 1 && fields.every(([key, en, es]) => {
                    const value = languages.get('en_US')?.map.get(key);
                    return !value || [normalize(en), normalize(es)].includes(normalize(value));
                })) reserve(narrator, fields);
            }
        }
        const dailySites = new Map(), dailyDictionaries = new Map();
        const walletSites = new Map(), walletDictionaries = new Map(), walletKeys = new Map(), walletRuntimes = new Map();
        const reputationSites = new Map(), reputationDictionaries = new Map(), reputationBod = new Set();
        const dutyProviders = new Map(), dutyHudSites = new Map(), dutyDictionaries = new Map();
        const dutyKeys = new Map(), dutyRuntimes = new Map();
        const wantedSites = new Map(), wantedHudSites = new Map(), wantedDictionaries = new Map();
        const wantedKeys = new Map(), wantedRuntimes = new Map();
        const hiredSites = new Map(), hiredDictionaries = new Map(), hiredKeys = new Map(), hiredRuntimes = new Map();
        if (opt.injectRuntime) for (const [file, script] of scriptInfos) {
            if (!script.ast) continue;
            const daily = NS.btaDailySite(script.ast, file);
            const reputation = NS.btaReputationSite(script.ast, file);
            const hired = NS.btaHiredSite(script.ast, file);
            const wallet = NS.btaWalletSite(script.ast, file);
            const duty = NS.btaDutyProvider(script.ast, file);
            const wanted = NS.btaWantedSite(script.ast, file);
            if (!daily && !reputation && !hired && !wallet && !duty && !wanted) continue;
            const dictionary = file.replace(/[^/]+$/, 'i18n.js');
            const core = file.replace(/[^/]+$/, 'core.js');
            const exports = path => scriptInfos.get(path)?.ast?.body
                .filter(node => node.type === 'ExportNamedDeclaration').map(node => node.declaration) ?? [];
            if (!exports(dictionary).some(node => node?.type === 'FunctionDeclaration' && node.id.name === 'getLang')) continue;
            if (wanted) {
                const hud = file.replace(/[^/]+$/, 'hud.js');
                const hudAst = scriptInfos.get(hud)?.ast;
                const site = hudAst && NS.btaWantedHud(hudAst, hud);
                if (site) {
                    wantedSites.set(file, wanted);
                    wantedHudSites.set(hud, site);
                    wantedDictionaries.set(dictionary, file);
                }
                continue;
            }
            if (duty) {
                const hud = file.replace(/[^/]+$/, 'hud.js');
                const hudAst = scriptInfos.get(hud)?.ast;
                const site = hudAst && NS.btaDutyHud(hudAst, hud);
                if (site) {
                    dutyProviders.set(file, duty);
                    dutyHudSites.set(hud, site);
                    dutyDictionaries.set(dictionary, file);
                }
            }
            if (wallet) {
                walletSites.set(file, wallet);
                walletDictionaries.set(dictionary, file);
                continue;
            }
            const coreExports = exports(core);
            if (!coreExports.some(node => node?.type === 'VariableDeclaration' &&
                node.declarations.some(({ id, init }) => id.name === 'PREFIX' && typeof init?.value === 'string')) ||
                !coreExports.some(node => node?.type === 'FunctionDeclaration' && node.id.name === 'valid')) continue;
            if (daily) {
                dailySites.set(file, daily);
                dailyDictionaries.set(dictionary, file);
            } else if (reputation) {
                reputationSites.set(file, reputation);
                reputationDictionaries.set(dictionary, file);
                reputationBod.add(file.replace(/[^/]+$/, 'bod.js'));
            } else if (hired) {
                hiredSites.set(file, hired);
                hiredDictionaries.set(dictionary, file);
            }
        }
        const dailyKeys = new Map(), dailyRuntimes = new Map();
        const reputationKeys = new Map(), reputationRuntimes = new Map(), factionKeys = new Map(), gangKeys = new Map();
        info.uiVarUsage = NS.collectUiVarUsage(uiData);
        const userMethods = new Set();
        let usesServerUi = false;
        const paramTexts = NS.collectParamTexts(scriptInfos);
        // 包作者自己的“按玩家语言返回纯文字”函数（localizeText(player, …)）：调用处套 BL(player, …)，
        // 把转换时已有的各语言译文写进脚本，作者没做的语言也能显示译文
        const questionInputs = NS.questionInputStages(scriptInfos);
        const localizers = NS.collectLocalizers ? NS.collectLocalizers(scriptInfos) : new Set();
        let localeBakeOf = null;
        if (localizers.size) {
            const unesc = (v) => String(v).replace(/\\n/g, '\n');
            const langNames = new Set();
            for (const langs of packLangs.values()) for (const l of langs.keys()) langNames.add(l);
            for (const t of ctx.translations.values()) for (const l of t.keys()) langNames.add(l);
            const enOf = (k) => { for (const langs of packLangs.values()) { const e = langs.get('en_US'); if (e && e.map.has(k)) return e.map.get(k); } return undefined; };
            localeBakeOf = (k) => {
                const out = {};
                const src = ctx.entries.has(k) ? ctx.entries.get(k).value : undefined, en = enOf(k);
                for (const l of langNames) {
                    if (/^en_/.test(l)) continue;
                    let v;
                    for (const langs of packLangs.values()) { const e = langs.get(l); if (e && e.map.has(k)) { v = unesc(e.map.get(k)); break; } }
                    if (v == null) { const t = ctx.translations.get(k); if (t && t.has(l)) v = t.get(l); }
                    if (v == null || v === src || v === (en == null ? en : unesc(en))) continue;
                    out[l] = v;
                }
                return out;
            };
            log(`[脚本] 发现包作者自己的按语言返回文字的函数：${[...localizers].join('、')}。调用处按玩家语言换成已有译文（翻好的 lang 放回后重新转换即可生效）`);
        }
        ctx.enchantLocales = String(opt.scriptLangFields || '').trim() ? [] : NS.enchantLocaleSites(scriptInfos);
        const crossDicts = NS.collectCrossFileDicts(scriptInfos, ctx);
        const asciiTexts = NS.collectAsciiPacketTexts ? NS.collectAsciiPacketTexts(scriptInfos) : new Map();
        if (asciiTexts.size) log(`[脚本] 发现固定长度 ASCII 的 HUD 数据包：${asciiTexts.size} 条流进它的文字无法本地化，已列入“无法本地化”`, 'warn');
        for (const si of scriptInfos.values()) {
            si.methods.forEach(m => userMethods.add(m));
            if (si.usesServerUi) usesServerUi = true;
        }
        const collidingMethods = new Set(Object.keys(NS.SCRIPT_SINKS).filter(n => userMethods.has(n)));
        ctx.achvTitles = ctx.uiMarkers.has('ACHV') && NS.collectAchvTitles ? NS.collectAchvTitles(scriptInfos) : null;
        const bpManifest = packs.find(p => p.type === 'BP');
        // @minecraft/server 2.2.0（1.21.110）起 ItemStack.setLore 接受 RawMessage，物品描述也能翻译
        // 同一存档可以同时带有不同 API 版本的行为包。
        const loreOptions = new Map();
        for (const pk of packs) {
            if (pk.type !== 'BP' || !Array.isArray(pk.manifest.dependencies)) continue;
            const dep = pk.manifest.dependencies.find(d => d?.module_name === '@minecraft/server');
            if (!dep) continue;
            const version = dep.version;
            const tuple = Array.isArray(version);
            if (tuple && (version.length !== 3 || !version.every(n => Number.isSafeInteger(n) && n >= 0))) continue;
            const v = tuple ? version.join('.') : String(version || '');
            const m = /^(\d+)\.(\d+)/.exec(v);
            if (/^beta$/i.test(v) || (m && (+m[1] > 2 || (+m[1] === 2 && +m[2] >= 2)))) {
                loreOptions.set(pk, { rawLore: true, deferLoreKeys: tuple });
            }
        }
        const langFields = (() => {
            const raw = String(opt.scriptLangFields || '').trim();
            if (!raw || raw.toLowerCase() === 'auto') return { mode: 'auto', map: new Map() };
            if (/^(off|none|关闭|否)$/i.test(raw)) return { mode: 'off', map: new Map() };
            // 全局：s=en_US, v=vi_VN    按文件：dialogue_es.js:v=es_ES
            const map = new Map();
            const fileMaps = new Map();
            for (const part of raw.split(/[,，;；\s]+/)) {
                const m = /^(?:([^:=]+\.(?:js|mjs)):)?([^=:]+)=([a-z]{2,3}_[A-Za-z]{2,4})$/.exec(part.trim());
                if (!m) continue;
                if (m[1]) {
                    if (!fileMaps.has(m[1])) fileMaps.set(m[1], new Map());
                    fileMaps.get(m[1]).set(m[2].trim(), m[3]);
                } else map.set(m[2].trim(), m[3]);
            }
            return { mode: 'manual', map, fileMaps: [...fileMaps] };
        })();
        const runtimeKey = '__ADDON_I18N_' + NS.hash6(JSON.stringify(bpManifest ? bpManifest.manifest.header.uuid : opt.baseName));

        // 固定写入简体中文：用户上传的译文 > 包自带的 zh_CN.lang > 脚本字典里的中文 > 游戏自带的中文名
        let bakeOf = null;
        if (opt.bakeZh) {
            const userLang = opt.bakeLang instanceof Map ? opt.bakeLang : (opt.bakeLang ? new Map(Object.entries(opt.bakeLang)) : null);
            // #230: the companion RP is created after script generation. Make
            // its marked Chinese rows available to the plain-text writer too.
            const base = NS.sanitizeKeyPart(opt.baseName);
            const path = base + '_texts_RP/texts/zh_CN.lang';
            let returned = equipmentLore.size ? looseRows.get(path) : null;
            if (equipmentLore.size && !opt.newRpRoot && packs.length === 1 && packs[0].type === 'BP' &&
                packs[0].root === base + '_BP' && allFiles.includes(path)) {
                const raw = await fs.readText(path), marker = raw.indexOf(MARK);
                if (marker >= 0) returned = parseLang(raw.slice(marker));
            }
            const unesc = (v) => String(v).replace(/\\n/g, '\n');
            const equipmentKey = k => equipmentTables.size && [...(ctx.keyFiles.get(k) || [])].some(file => equipmentTables.has(file));
            const lookup = (k) => {
                if (userLang && userLang.has(k)) return unesc(userLang.get(k));
                for (const langs of packLangs.values()) { const e = langs.get('zh_CN'); if (e && e.map.has(k)) return unesc(e.map.get(k)); }
                if (returned?.has(k) && !authorKeys.has(k) && equipmentKey(k)) return unesc(returned.get(k));
                const t = ctx.translations.get(k);
                if (t && t.has('zh_CN')) return t.get('zh_CN');
                const V = NS.VANILLA;
                return V && V.zh && V.zh[k] != null ? V.zh[k] : undefined;
            };
            bakeOf = k => {
                const value = lookup(k);
                if (typeof value === 'string' && (!value.trim() || /[\r\n]/.test(value)) && equipmentKey(k)) return undefined;
                return value;
            };
            log(`[脚本] 名字标签等只认纯文字的位置按简体中文固定写入${userLang ? `（使用上传的译文 ${userLang.size} 条）` : ''}`, 'warn');
        }

        // #225: a custom name may differ from the entity's default name.
        // Only use a uniquely owned resource with the same original label.
        if (bakeOf && opt.injectRuntime) for (const site of nameSites) {
            if (!site.summon || site.identity) continue;
            const k = 'entity.' + site.summon + '.name';
            const owners = [...packLangs.values()].filter(langs => [...langs.values()].some(t => t.map.has(k)));
            const original = owners.length === 1 && owners[0].get('en_US')?.map.get(k);
            const color = site.text.match(/^(?:§.)*/)[0];
            if (!original || (original !== site.text && original !== site.text.slice(color.length))) continue;
            const translated = bakeOf(k);
            if (!translated || typeof translated !== 'string') continue;
            const value = translated.startsWith('§') ? translated : color + translated;
            if (value !== site.text && NS.validNameEdit(site.text,value,site.id)) site.summonFixed = value;
        }

        // 包里自定义的物品 / 方块 / 实体 ID → 名称翻译键（给“把 ID 拼成英文名”的脚本函数用）
        // 名字键的值带了说明行（"Copper Pillar~LINEBREAK~~LINEBREAK~§9Pack Name"，物品栏悬停时显示）：
        // 脚本拼名字（准星方块名、掉落物名…）时只要第一行 → 另建一个只有名字的键，各语言取各自译文的第一行
        const shortKeys = new Map();
        const nameOnly = (k) => {
            if (shortKeys.has(k)) return shortKeys.get(k);
            let res = k, src = null, lp = null;
            const per = new Map();
            for (const [root, langs] of packLangs) for (const [lang, e] of langs) {
                if (!e.map.has(k)) continue;
                const v = e.map.get(k);
                if (!per.has(lang)) per.set(lang, v);
                if (!lp || lang === 'en_US') { lp = e.path; if (lang === 'en_US' || src == null) src = v; }
            }
            const multi = (v) => /~LINEBREAK~|\\n|\n/.test(v);
            if (src != null && multi(src)) {
                const first = (v) => NS.stripFormatting(String(v).split(/~LINEBREAK~|\\n|\n/)[0]).trim();
                const name = first(src);
                if (name) {
                    res = `${k}.short`;
                    if (!ctx.entries.has(res)) {
                        ctx.entries.set(res, { value: name, file: lp, kind: 'name' });
                        ctx.keyFiles.set(res, new Set([lp]));
                        for (const [lang, v] of per) { const f = first(v); if (f) ctx.addTranslation(res, lang, f); }
                    }
                }
            }
            shortKeys.set(k, res);
            return res;
        };
        const idKeys = () => {
            const out = new Map();
            const has = (k) => knownKeys.has(k) || ctx.entries.has(k);
            for (const it of info.defs.items) { const k = [`item.${it.id}.name`, `item.${it.id}`].find(has); if (k) out.set(it.id, nameOnly(k)); }
            for (const b of info.defs.blocks) if (has(`tile.${b.id}.name`)) out.set(b.id, nameOnly(`tile.${b.id}.name`));
            for (const e of info.defs.entities) if (!out.has(e.id) && has(`entity.${e.id}.name`)) out.set(e.id, nameOnly(`entity.${e.id}.name`));
            return out;
        };

        // ---------------- 4. 逐文件处理 ----------------
        let processed = 0;
        const deferredScriptTopics = [];
        const total = allFiles.length;
        const books = String(opt.scriptLangFields || '').trim() ? [] : NS.ackBooks(scriptInfos);
        const splitGuide = new Map();
        if (opt.injectRuntime && (knownKeys.size || opt.splitNewlines)) {
            const bps = packs.filter(b => b.type === 'BP'), rps = packs.filter(r => r.type === 'RP');
            if (bps.length === 1 && rps.length === 1) {
                const file = (bps[0].root ? bps[0].root + '/' : '') + 'scripts/GearGuideBook/data.js';
                const guide = NS.gearGuideTable(file, scriptInfos);
                if (guide) {
                    const langs = packLangs.get(rps[0].root), source = langs.get('en_US')?.map;
                    const history = [...knownKeys].some(k => /^script\.data\.str(?:_\d+)?$/.test(k));
                    const code = history && await fs.readText(file);
                    const match = split => NS.gearGuideFits(code, file, scriptInfos.get(file), ctx, authorKeys, source, split, guide.bodies);
                    let split = ctx.splitNewlines, fit = history && match(split);
                    if (history && (!fit || fit.weakParagraphs)) {
                        const other = match(!split);
                        // 译者可以给单行手动换行。整段稿有缺口且分段证据不足时，
                        // 仅当拆行版也通过全表校验、能解释同一份旧稿且缺口更少，才改用拆行。
                        if (other && (!fit || other.slots.size < fit.slots.size)) {
                            fit = other;
                            split = !split;
                            ctx.warn(file + ' 沿用指南书旧稿的多行拆分设置，避免书页错位。');
                        }
                    }
                    if (fit) {
                        const {slots} = fit;
                        (ctx.bookTables ||= new Map()).set(file, 'script.' + fileBaseOf(file) + '.');
                        // 仅实体有译文时，保留原有的同名显示，不占用相邻的书页。
                        const names = new Map();
                        for (const [key, text] of source || []) {
                            if (!key.startsWith('entity.' + guide.pack + ':') || !key.endsWith('.name') || !guide.names.has(text)) continue;
                            names.set(text, names.has(text) ? null : key);
                        }
                        ctx.gearGuide = {split, file, root:rps[0].root, slots, names, source,
                            targets:opt.targetLangs.map(l => langs.get(l)?.map).filter(Boolean)};
                    } else if (history) ctx.warn(file + ' 指南书旧稿的分隔标记、原文或书页结构无法确认。请保留原稿并核对回填结果。');
                    if (split) {
                        splitGuide.set(file, {guideLines:guide.bodies});
                        splitGuide.set(file.replace(/data\.js$/, 'main.js'), {guideBody:guide.bodyCall});
                    }
                }
            }
        }
        const bookOrder = new Map();
        for (const {ack, guide} of books) {
            const files = new Set([...scriptInfos.keys()].filter(p => p === ack.path || p === guide.path));
            (ctx.bookTables ||= new Map()).set(ack.path,ack.base).set(guide.path,guide.base);
            if (books.length !== 1) continue;
            // 先读到的语言可能只翻了配方或目录中的一项。以同时覆盖两表、
            // 已标记键最多的一份稿为准，避免多种语言的并集颠倒共享文字的归属。
            // #501：两份稿件包含完全相同的键，优先采用仍保持两张完整导出表顺序的稿。
            // 不把手动排序后最先出现的表当作共享原文的归属依据。
            const intact = keys => {
                const counts = new Map();
                let last;
                for (const k of keys) {
                    const base = k.startsWith(ack.base) ? ack.base : guide.base;
                    const i = counts.get(base) || 0;
                    if (i && last !== base || k !== base + 'str' + (i ? '_' + i : '')) return false;
                    counts.set(base, i + 1);
                    last = base;
                }
                return true;
            };
            let best;
            for (const langs of packLangs.values()) for (const {map} of langs.values()) {
                const keys = new Set();
                let a = false, g = false;
                for (const k of map.keys()) {
                    if (!prevKeys.has(k) || authorKeys.has(k) || !/^script\.(ack|guide)_data\.str(?:_\d+)?$/.test(k)) continue;
                    keys.add(k);
                    if (k.startsWith(ack.base)) a = true;
                    if (k.startsWith(guide.base)) g = true;
                }
                if (!a || !g) continue;
                if (!best || keys.size > best.size || keys.size === best.size &&
                    [...keys].every(k => best.has(k)) && !intact(best) && intact(keys)) best = keys;
            }
            for (const [from,to] of dialogueOrder(files,best || prevKeys,authorKeys) || []) bookOrder.set(from,to);
        }
        const scriptOrder = opt._panelOrder || ctx.alignPlan?.get('#nativeOrder') ||
            (bookOrder.size ? bookOrder : null) ||
            (dialogueScripts.size && packs.filter(pk => pk.type === 'BP').length === 1
                ? dialogueOrder(dialogueScripts, prevKeys, authorKeys) : undefined) ||
            enchantmentOrder(scriptInfos, ctx, authorKeys);
        for (let i = 0; i < allFiles.length; i++) {
            await breathe();
            const p = scriptOrder?.get(allFiles[i]) || allFiles[i];
            if (opt.onProgress && i % 20 === 0) opt.onProgress(i / total, p);
            const pk = packOf(p);
            if (!pk) continue;
            const rel = relOf(p, pk);
            const lower = rel.toLowerCase();
            info.packRoot = pk.root;

            // ---- mcfunction ----
            if (pk.type === 'BP' && lower.startsWith('functions/') && lower.endsWith('.mcfunction')) {
                const content = await fs.readText(p);
                const base = `function.${fileBaseOf(p)}.message`;
                let changed = false;
                // 按行处理，保留原来的换行符（\r\n、\n，以及老式 Mac 的单独 \r）
                const out = content.split(/(\r\n|\n|\r)/).map((line, i) => {
                    if (i % 2) return line;
                    const m = /^(\s*)([^]*?)(\s*)$/.exec(line);
                    if (!m[2] || m[2].startsWith('#')) return line;
                    const r = translateCommand(m[2], ctx, base, p);
                    if (!r.changed) return line;
                    changed = true;
                    return m[1] + r.cmd + m[3];
                }).join('');
                if (changed) { pending.set(p, out); processed++; log(`[函数] ${p}`); }
                continue;
            }

            // ---- 脚本 ----
            if (pk.type === 'BP' && /^scripts\/.*\.(js|mjs)$/i.test(rel)) {
                if (!opt.processScripts || convertedScripts.has(p)) continue;
                const content = await fs.readText(p);
                let placement;
                if (rel === 'scripts/main.js' && content.includes('eb.bar.placed')) {
                    const resources = packs.filter(r => r.type === 'RP');
                    const paired = resources.filter(r => pk.manifest.dependencies?.some?.(d =>
                        d.uuid && d.uuid === r.manifest.header?.uuid));
                    const rp = paired.length === 1 ? paired[0] : !paired.length && resources.length === 1 &&
                        packs.filter(b => b.type === 'BP').length === 1 ? resources[0] : null;
                    if (rp) placement = NS.ebPlacement(p, scriptInfos, packLangs.get(rp.root), opt.fillMissing);
                }
                const r = NS.processScript(content, p, ctx, {
                    ...splitGuide.get(p),
                    info: scriptInfos.get(p), formSinksEnabled: usesServerUi, collidingMethods, placement,
                    cameraForms: rel === 'scripts/cinematic_camera/studio.js'
                        ? scriptInfos.get(p.replace(/cinematic_camera\/studio\.js$/, 'smartphone/forms.js'))?.ast : null,
                    seedSources: content.includes('BIOME_NAMES') && {
                        palette: scriptInfos.get(p.replace(/[^/]+$/, 'palette.js'))?.ast,
                        structures: scriptInfos.get(p.replace(/[^/]+$/, 'gen/structures.js'))?.ast,
                        dimensions: scriptInfos.get(p.replace(/[^/]+$/, 'gen/nether_end.js'))?.ast,
                    },
                    offlineLanguage: offlineLanguages.has(p), questionInputs,
                    incantationDefinitions: rel === 'scripts/octovon/drag/forms.js'
                        ? scriptInfos.get(p.replace(/forms\.js$/, 'spells_v2/definitions.js'))?.ast : null,
                    barUtil: rel === 'scripts/main.js' ? scriptInfos.get(p.replace(/main\.js$/, 'util.js'))?.ast : null,
                    prefixChat: opt.injectRuntime && !collidingMethods.has('sendMessage') &&
                        /^scripts\/(main|belt|carry)\.js$/.test(rel) &&
                        NS.coloredChatPrefix(scriptInfos.get(p.replace(/[^/]+$/, 'util.js'))?.ast),
                    masteryGuide: rel === 'scripts/core/masteryProfiles.js'
                        ? scriptInfos.get(p.replace(/masteryProfiles\.js$/, 'masteryGuide.js'))?.ast : null,
                    btaDailySite: dailySites.get(p), btaDailyDictionary: dailyDictionaries.has(p),
                    btaEquipmentButton: rel === 'scripts/bta/npcpoints.js' && pk.manifest?.header?.version?.join?.('.') === '2.7.0',
                    btaSellButtons: rel === 'scripts/bta/shops.js' && pk.manifest?.header?.version?.join?.('.') === '2.7.0',
                    btaSingleSlotSites: pk.manifest?.header?.version?.join?.('.') === '2.7.0'
                        ? NS.btaSingleSlotSites.filter(site => {
                            const folder = 'scripts/' + (site.directory || 'bta') + '/';
                            if (rel !== folder + (site.dictionary || 'i18n.js') && rel !== site.sharedDictionary) return false;
                            const root = pk.root ? pk.root + '/' : '';
                            if (site.salaryPaid && !salarySites.has(root + folder + site.file)) return false;
                            if (site.cashOverflow && !overflowSites.get(root + folder + site.file)?.sites.includes(site)) return false;
                            if (site.menuAmount && !menuAmountSites.get(root + folder)?.has(site)) return false;
                            if (site.joined && !importsTeamText(root + folder + site.file)) return false;
                            if (site.selection && !ballSelections.has(root + folder + site.file)) return false;
                            return scriptInfos.has(root + folder + site.file) &&
                                (!site.sharedDictionary || NS.btaSharedSlotDictionaries(
                                    scriptInfos.get(root + 'scripts/bta/i18n.js')?.ast,
                                    scriptInfos.get(root + site.sharedDictionary)?.ast, site));
                        }).concat(sharedMenus.get(p)?.numbered || []) : [],
                    btaHiredSite: hiredSites.get(p), btaHiredDictionary: hiredDictionaries.has(p),
                    btaDutyProvider: dutyProviders.get(p), btaDutyHud: dutyHudSites.get(p),
                    btaWantedSite: wantedSites.get(p), btaWantedHud: wantedHudSites.get(p),
                    btaWantedDictionary: wantedDictionaries.has(p),
                    btaDutyDictionary: dutyDictionaries.has(p),
                    btaWalletSite: walletSites.get(p), btaWalletDictionary: walletDictionaries.has(p),
                    btaReputationSite: reputationSites.get(p), btaReputationDictionary: reputationDictionaries.has(p), btaReputationBod: reputationBod.has(p),
                    ...loreOptions.get(pk), equipmentLore: equipmentLore.get(p), inspectionNames: inspections.get(p),
                    equipmentTag: equipmentTags.get(p), collectionTag: collectionTags.get(p), gangTag: gangTags.get(p),
                    linkedLoreReads: loreOptions.has(pk) && content.includes('getLore') && !/\.setLore\b/.test(content)
                        ? NS.linkedLoreReads(p, scriptInfos) : undefined,
                    runtimeKey, injectRuntime: opt.injectRuntime, langFields, paramTexts: paramTexts.get(p), crossDict: crossDicts.get(p), asciiTexts, refSyntax: !!crossDicts.refSyntax, idKeys, uiCompared: ctx.uiCompared, uiPrefixes: ctx.uiPrefixes, uiMarkers: ctx.uiMarkers, achvTitles: ctx.achvTitles, uiDataChannels: ctx.uiDataChannels, colonPrefix, deferTopics: true, bakeOf, localizers, localeBakeOf,
                });
                // Keep the normal allocation order for keys also used by other scripts,
                // but never inject a second translation runtime into the author's data arrays.
                if (indexedLanguages.has(p)) continue;
                if (r.changed) {
                    pending.set(p, r.content);
                    if (r.trackerFields) trackerFields.set(p, r.trackerFields);
                    if (r.soldierForms) soldierFormScripts.set(p, r.rtName);
                    if (dailySites.has(p)) dailyRuntimes.set(p, r.rtName);
                    if (r.dailyKeys?.length === 2) dailyKeys.set(p, r.dailyKeys);
                    if (hiredSites.has(p)) hiredRuntimes.set(p, r.rtName);
                    if (r.hiredKeys?.length === 2) hiredKeys.set(p, r.hiredKeys);
                    if (dutyProviders.has(p)) dutyRuntimes.set(p, r.rtName);
                    if (r.dutyKeys?.length === 2) dutyKeys.set(p, r.dutyKeys);
                    if (walletSites.has(p)) walletRuntimes.set(p, r.rtName);
                    if (r.walletKeys?.length === 2) walletKeys.set(p, r.walletKeys);
                    if (wantedSites.has(p)) wantedRuntimes.set(p, r.rtName);
                    if (r.wantedKeys?.length === 2) wantedKeys.set(p, r.wantedKeys);
                    if (reputationSites.has(p)) reputationRuntimes.set(p, r.rtName);
                    if (r.reputationKeys?.length === 4) reputationKeys.set(p, r.reputationKeys);
                    if (r.factionKeys?.length) factionKeys.set(p, r.factionKeys);
                    if (r.gangKeys?.length) gangKeys.set(p, r.gangKeys);
                    if (r.shopIds?.length) shopCatalogs.set(p, { ids: r.shopIds, runtime: r.rtName });
                    if (r.shopNames?.length) shopNameTables.set(p, r.shopNames);
                    if (r.deferredTopics && r.deferredTopics.length) deferredScriptTopics.push({ file: p, topics: r.deferredTopics, rtName: r.rtName, keyBaseWord: r.keyBaseWord });
                    processed++;
                    log(`[脚本] ${p}（静态改写 ${r.stats.overrides} 处，运行时登记 ${r.stats.exact + r.stats.patterns} 条${r.stats.tables ? `，合并自带多语言 ${r.stats.tables} 条` : ''}）`);
                }
                continue;
            }

            // ---- 结构文件 ----
            if (pk.type === 'BP' && lower.startsWith('structures/') && lower.endsWith('.mcstructure') && NS.convertStructureBytes && fs.readBytes) {
                try {
                    const r = NS.convertStructureBytes(await fs.readBytes(p), p, ctx);
                    if (r.changed) { fs.writeBytes(p, r.bytes); processed++; log(`[结构] ${p}`); }
                } catch (e) { log(`[跳过] ${p}：${e.message}`, 'warn'); }
                continue;
            }

            if (!lower.endsWith('.json')) continue;
            const data = await readJson(p);
            if (data === undefined) { log(`[跳过] ${p}：JSON 解析失败`, 'warn'); continue; }
            if (!data || typeof data !== 'object') continue;

            let changed = false;
            if (rel === 'manifest.json') {
                changed = NS.processManifest(data, p, ctx, info);
            } else if (pk.type === 'BP') {
                if (lower.startsWith('items/')) changed = NS.processItem(data, p, ctx, info);
                else if (lower.startsWith('blocks/')) changed = NS.processBlock(data, p, ctx, info);
                else if (lower.startsWith('entities/')) changed = NS.processEntity(data, p, ctx, info);
                else if (lower.startsWith('dialogue/')) changed = NS.processDialogue(data, p, ctx, info);
                else if (lower.startsWith('animation_controllers/')) changed = NS.processAnimationCommands(data, p, ctx, 'animctrl');
                else if (lower.startsWith('animations/')) changed = NS.processAnimationCommands(data, p, ctx, 'animation');
                else if (lower.startsWith('loot_tables/') || lower.startsWith('trading/')) changed = NS.reportLootNames(data, p, ctx);
            } else if (pk.type === 'RP') {
                if (lower.startsWith('ui/')) changed = NS.processUI(data, p, ctx, info);
                else if (lower === 'splashes.json') NS.reportSplashes(data, p, ctx);
                else if (lower.startsWith('entity/') && data['minecraft:client_entity']) {
                    const d = data['minecraft:client_entity'].description || {};
                    if (d.identifier && d.spawn_egg) info.defs.spawnEggs.push(d.identifier);
                }
            }
            if (changed) {
                pending.set(p, NS.stringifyJson(data, 2));
                processed++;
                if (rel !== 'manifest.json') log(`[JSON] ${p}`);
            }
        }

        if (opt.injectRuntime && localeBakeOf) for (const group of ctx.enchantLocales) {
            const original = await fs.readText(group.index);
            NS.routeEnchantLocale(group, ctx, pending, original, k => bakeOf?.(k) ?? localeBakeOf(k).zh_CN);
        }

        for (const [file,fields] of trackerFields) NS.bindTracker(file,fields,scriptInfos,pending,ctx);

        // 被翻译文本所在标签原来是 "localize": false 的，已改成 true —— 这些文件可能不是当前处理的文件
        if (info.uiDirty && info.uiDirty.size) {
            for (const p of info.uiDirty) {
                if (!pending.has(p)) processed++;
                pending.set(p, NS.stringifyJson(jsonCache.get(p), 2));
            }
            log(`[UI] ${info.localizeFlips} 个标签原为 "localize": false，已改为 true，否则会直接显示键名`, 'warn');
        }

        // 方块藏在创造栏里、但有同 ID（或 block_placer + replace_block_item 指向它）的可见物品代替它出现：
        // 名称照常提取 / 补全（如 sert:pink_lotus_waterlily）
        if (ctx.hiddenKeys && ctx.hiddenKeys.size) {
            for (const it of info.defs.items) {
                if (it.hidden) continue;
                for (const id of [it.id, it.placesBlock].filter(Boolean)) {
                    for (const k of [`item.${id}.name`, `item.${id}`, `tile.${id}.name`]) ctx.hiddenKeys.delete(k);
                }
            }
        }

        // #203: one editable source for direct and saved nameTag displays.
        for (const [file,tag] of gangTags) {
            const src = pending.get(file), marker = '/* LFMC gang labels */ []';
            if (!tag.fields || !src?.includes(marker)) continue;
            const rows = tag.fields.map(([id,text,owner]) => {
                const nameSite = 'gang.' + id;
                (ctx.manualNames ||= []).push({file, where:'.nameTag ' + nameSite, text, nameSite,
                    reason:'帮派标签仅修改显示文字，颜色、星标与存档原名保持不变'});
                const row = [id,text,text], key = ctx.dedupe.get('script\u0000' + text);
                const value = bakeOf && key && ctx.keyFiles.get(key)?.has(owner) && bakeOf(key);
                if (value && value !== text && NS.validNameEdit(text,value,nameSite)) row.push(value);
                return row;
            });
            pending.set(file,src.replace(marker, () => JSON.stringify(rows)));
        }
        // #203: accept a complete existing label first. Split-line histories
        // number their slots locally. Put them back in the enclosing template
        // without running a player's name through a text dictionary.
        for (const [file,tag] of collectionTags) {
            const src = pending.get(file), marker = '/* LFMC collection labels */ []';
            if (!tag.fields.length || !src?.includes(marker)) continue;
            const rows = tag.fields.map(([id,text,owner]) => {
                const nameSite = 'collection.' + id, row = [id,text,text];
                (ctx.manualNames ||= []).push({file,where:'.nameTag ' + nameSite,text,nameSite,
                    reason:'实体标签为纯文本，保留颜色、换行以及玩家名和数值的参数'});
                if (!bakeOf || !owner) return row;
                const lookup = s => {
                    const k = ctx.dedupe.get('script\u0000' + s);
                    const v = k && ctx.keyFiles.get(k)?.has(owner) && bakeOf(k);
                    if (v && v !== s && NS.validNameEdit(s,v,nameSite)) return v;
                    const group = collections.get(owner), entity = group?.names.get(s);
                    if (entity && group.source?.get(entity) === s) {
                        const other = bakeOf(entity);
                        if (other && NS.validNameEdit(s,other,nameSite)) return other;
                    }
                    return s;
                };
                let fixed = lookup(text);
                if (fixed === text && text.includes('\n')) fixed = text.split('\n').map(line => {
                    const slots = [];
                    const local = line.replace(/%\d+\$s/g, m => '%' + slots.push(m) + '$s');
                    return lookup(local).replace(/%(\d+)\$s/g, (_,i) => slots[i-1]);
                }).join('\n');
                if (fixed !== text && NS.validNameEdit(text,fixed,nameSite)) row.push(fixed);
                return row;
            });
            pending.set(file, src.replace(marker, () => JSON.stringify(rows)));
        }
        // #203: the classifier and inspection formatter can be visited after
        // the item writer. Reuse only keys belonging to those exact files.
        for (const [file,tag] of equipmentTags) {
            const src = pending.get(file), marker = '/* LFMC equipment labels */ []';
            if (!tag.fields || !src?.includes(marker)) continue;
            const rows = tag.fields.map(([id,text,owner]) => {
                const nameSite = 'equipment.' + id;
                (ctx.manualNames ||= []).push({file, where:'.nameTag ' + nameSite, text, nameSite,
                    reason:id === 'format' ? '装备名格式，保留材质 %1$s 和类别 %2$s，可调整顺序' : '装备名称，仅修改显示文字，保留原分类和颜色'});
                const row = [id, text, text], key = ctx.dedupe.get('script\u0000' + text);
                const fixed = bakeOf && key && ctx.keyFiles.get(key)?.has(owner) && bakeOf(key);
                if (fixed && fixed !== text && NS.validNameEdit(text, fixed, nameSite)) row.push(fixed);
                return row;
            });
            pending.set(file, src.replace(marker, () => JSON.stringify(rows)));
        }
        // 所有脚本提取完毕后再补登记升级冒号主题：已在其他脚本登记过的词直接复用其键（不新分配、不抢占），
        // 同时仍写入当前脚本的 reg()，确保即使其他脚本未加载或加载顺序不同，运行时查表也不会缺失
        for (const item of deferredScriptTopics) {
            const extra = [];
            for (const entry of item.topics) {
                const topic = Array.isArray(entry) ? entry[0] : entry;
                const suffix = Array.isArray(entry);
                const base = suffix ? entry[1] : item.keyBaseWord;
                if (ctx.isKey(topic)) continue;
                if (suffix && base.endsWith('.split') && ctx.uiCompared && ctx.uiCompared.has(topic.replace(/^(?:\u00a7.|\s)+|(?:\u00a7.|\s)+$/g, ''))) continue;
                const existing = ctx.dedupe.get('script\0' + topic);
                const k = existing || ctx.alloc(base, topic, { file: item.file, kind: 'script', scope: 'script', hint: suffix ? 'suffix' : 'word' });
                extra.push([topic, k]);
            }
            if (!extra.length) continue;
            const cur = pending.get(item.file);
            const mark = '// ---- end i18n runtime ----';
            const mi = cur ? cur.indexOf(mark) : -1;
            if (mi >= 0) pending.set(item.file, cur.slice(0, mi) + `${item.rtName}.reg(${JSON.stringify(extra)}, []);\n` + cur.slice(mi));
        }

        for (const [dictionary, file] of dailyDictionaries) {
            const rt = dailyRuntimes.get(file), keys = dailyKeys.get(dictionary);
            if (!rt || !keys || keys.some(([, key]) => ctx.keyFiles.get(key)?.size !== 1)) continue;
            const marker = `const ${rt}_dailyKeys = new Map(/* LFMC daily reward keys */ []);`;
            const script = pending.get(file);
            if (!script?.includes(marker)) continue;
            pending.set(file, script.replace(marker, () => `const ${rt}_dailyKeys = new Map(${JSON.stringify(keys)});`));
            for (const [, key] of keys) ctx.numberedScriptKeys.set(key, 'bta-daily');
        }

        for (const [dictionary, file] of reputationDictionaries) {
            const rt = reputationRuntimes.get(file), keys = reputationKeys.get(dictionary);
            if (!rt || !keys || new Set(keys.map(([, key]) => key)).size !== 4 ||
                keys.some(([, key]) => ctx.keyFiles.get(key)?.size !== 1)) continue;
            const marker = `const ${rt}_repRoutes = /* LFMC reputation routes */ [[], [], []];`;
            const script = pending.get(file);
            if (!script?.includes(marker)) continue;
            // Other modules can reuse these names after the defining node has allocated the key.
            const owned = (rows, owner) => (rows.get(owner) || []).filter(([, [, key]]) => ctx.keyFiles.get(key)?.has(owner));
            const bod = file.replace(/[^/]+$/, 'bod.js');
            const data = [keys, owned(factionKeys, dictionary), owned(gangKeys, bod)];
            pending.set(file, script.replace(marker, () => `const ${rt}_repRoutes = ${JSON.stringify(data)};`));
            for (const [, key] of keys) ctx.numberedScriptKeys.set(key, 'bta-daily');
        }

        for (const [dictionaries, runtimes, templateKeys, adapter] of [
            [hiredDictionaries, hiredRuntimes, hiredKeys, 'hired'],
            [dutyDictionaries, dutyRuntimes, dutyKeys, 'duty'],
            [wantedDictionaries, wantedRuntimes, wantedKeys, 'wanted'],
        ]) for (const [dictionary, file] of dictionaries) {
            const rt = runtimes.get(file), keys = templateKeys.get(dictionary);
            const owns = key => ctx.keyFiles.get(key)?.size === 1 && ctx.keyFiles.get(key).has(dictionary);
            if (!rt || !keys || keys[0][1] === keys[1][1] || keys.some(([, key]) => !owns(key))) continue;
            const marker = `const ${rt}_${adapter}Routes = new Map(/* LFMC ${adapter} routes */ []);`;
            const script = pending.get(file);
            if (!script?.includes(marker)) continue;
            const data = keys.map(([locale, key, labels]) => [locale, [key,
                labels.map(([id, name, nameKey]) => {
                    if (owns(nameKey)) return [id, name, nameKey];
                    const isMurder = adapter === 'wanted' && id === 'murder' &&
                        (locale === 'en' ? name === 'murder' : name === 'asesinato');
                    const displayKey = isMurder
                        ? ctx.alloc(`script.i18n.crime_murder_${locale}`, name, { file: dictionary, kind: 'str' }) : null;
                    return [id, name, displayKey];
                })]]);
            let patched = script.replace(marker, () => `const ${rt}_${adapter}Routes = new Map(${JSON.stringify(data)});`);
            // #393: the Spanish police role has no separate key here. The
            // shared registration belongs to the station, not the job menu.
            if (adapter === 'hired' && packOf(file)?.manifest?.header?.version?.join?.('.') === '2.7.0') {
                const labels = new Map(data);
                const police = locale => labels.get(locale)?.[1].find(([id]) => id === 'police');
                const es = police('es');
                const city = file.replace(/jobs\.js$/, 'city2.js');
                const key = ctx.dedupe.get('script\u0000Policía');
                const station = JSON.stringify(['Policía', key]);
                if (police('en')?.[1] === 'Police officer' && es?.[1] === 'Policía' && !es[2] &&
                    /^script\.city2\.str(?:_\d+)?$/.test(key) &&
                    pending.get(city)?.includes(station) && pending.get(dictionary)?.includes(station)) {
                    const name = 't(p, "job." + id)';
                    const label = `${rt}.T(${name})`;
                    const line = opt.splitNewlines ? '{"text":"\\n"},{"text":"§7"}' : '{"text":"\\n§7"}';
                    const button = `for (const id of ids) { f.button({"rawtext":[${label},${line},${rt}.T(t(p, "job.salary", SALARY[id]))]}); acts.push(id); }`;
                    if (script.includes(button) && script.indexOf(button) === script.lastIndexOf(button)) {
                        const role = `((name) => id === "police" && name === "Policía" ? { text: name } : ${rt}.T(name))(${name})`;
                        patched = patched.replace(button, () => button.replace(label, () => role));
                    }
                }
            }
            pending.set(file, patched);
            for (const [, key] of keys) ctx.numberedScriptKeys.set(key, true);
        }

        if (opt.injectRuntime) for (const pack of packs) {
            const version = pack.manifest?.header?.version;
            if (pack.type !== 'BP' || !Array.isArray(version) || version.join('.') !== '2.7.0') continue;
            const folder = (pack.root ? pack.root + '/' : '') + 'scripts/bta/';
            const files = { dictionary: folder + 'i18n.js', phone: folder + 'phone.js',
                hud: folder + 'hud.js', missions: folder + 'missions.js' };
            const scripts = Object.fromEntries(Object.entries(files).map(([role, path]) => [role, pending.get(path)]));
            const patched = NS.patchBtaPlaces(scripts, key => ctx.keyFiles.get(key)?.has(files.dictionary));
            if (patched) for (const [role, content] of Object.entries(patched)) pending.set(files[role], content);
            const chat = ['core.js', 'life.js', 'traffic.js'].map(name => folder + name);
            const npc = NS.patchBtaNpcChat(...chat.map(file => pending.get(file)), scripts.dictionary,
                key => ctx.keyFiles.get(key)?.has(files.dictionary));
            if (npc) chat.forEach((file, i) => { if (npc[i]) pending.set(file, npc[i]); });
            const hud = files.hud;
            const combatHud = NS.patchBtaCombatHud(pending.get(hud), pending.get(folder.replace(/bta\/$/, 'bod/sando/lang.js')));
            if (combatHud) pending.set(hud, combatHud);
            const { dictionary, missions } = files;
            const withLockedLabel = NS.patchBtaLockedLabel(pending.get(missions), pending.get(dictionary), (locale, name) =>
                ctx.alloc(`script.i18n.mis_locked_${locale}`, name, { file: dictionary, kind: 'str' }));
            if (withLockedLabel) {
                // #412: resolve after allocation. Adding a word to the numbered
                // series here would displace unrelated captions in split mode.
                const titles = NS.patchBtaProtectTitle(withLockedLabel, protectTitles.get(missions), row => {
                    const { label, key, alias, title, entity, retained } = row;
                    const owner = ctx.dedupe.get('script\u0000' + label);
                    if (!owner || !pending.get(dictionary).includes(JSON.stringify([label, owner]))) return;
                    // A previous import may have filled the empty slot with
                    // an unrelated source that is still registered there.
                    const occupied = title && !retained && ctx.dedupe.get('script\u0000' + title) === key;
                    if (!title || occupied) {
                        row.useEntity = row.shared;
                        return row.shared && owner !== entity ? entity : null;
                    }
                    if (!retained && owner === key) return;
                    if (ctx.entries.has(alias) || ctx.referenced.has(alias) || ctx.keyFiles.has(alias)) return;
                    ctx.used.add(alias);
                    ctx.entries.set(alias, { value: label, file: dictionary, kind: 'str' });
                    ctx.keyFiles.set(alias, new Set([dictionary]));
                    ctx.addTranslation(alias, 'zh_CN', title);
                    return alias;
                });
                pending.set(missions, titles || withLockedLabel);
            }
        }

        // ---------------- 5. 缺失的默认名称 ----------------
        const placeholders = [];
        if (opt.placeholderNames) {
            // 同 ID 的物品已有名字（投掷物实体 ↔ 物品）：实体名直接用物品的名字和各语言译文，不用再翻一遍
            const sameItemName = (id) => {
                const per = new Map();
                for (const k of [`item.${id}.name`, `item.${id}`]) {
                    if (ctx.entries.has(k)) per.set(sourceLangGuess, ctx.entries.get(k).value);
                    for (const langs of packLangs.values()) for (const [l, e] of langs) if (e.map.has(k) && !per.has(l)) per.set(l, NS.fromLangValue ? NS.fromLangValue(e.map.get(k)) : e.map.get(k));
                    if (per.size) return per;
                }
                return null;
            };
            const sourceLangGuess = 'en_US';
            let skippedProjectiles = 0;
            const addPh = (key, id, kind, file = '') => {
                if (knownKeys.has(key) || ctx.entries.has(key)) return;
                const same = kind === 'entity' || kind === 'spawn_egg' ? sameItemName(id) : null;
                if (same) {
                    const src = same.get('en_US') || [...same.values()][0];
                    ctx.entries.set(key, { value: src, file, kind: 'name' });
                    for (const [l, v] of same) if (v !== src) ctx.addTranslation(key, l, v);
                    if (file) ctx.keyFiles.set(key, new Set([file]));
                    ctx.used.add(key);
                    return;
                }
                ctx.entries.set(key, { value: humanizeIdentifier(id), file, kind: 'placeholder' });
                if (file) ctx.keyFiles.set(key, new Set([file]));
                ctx.used.add(key);
                placeholders.push(key);
            };
            for (const b of info.defs.blocks) if (!b.hasName && !b.hidden) addPh(`tile.${b.id}.name`, b.id, 'block', b.file);
            for (const e of info.defs.entities) {
                // 不能生成的弹射物：名字只会出现在“没有发射者”的死亡消息里，不值得翻译；同 ID 物品已有名称的照样沿用（不用另翻）
                if (e.projectile && !e.spawnable && !ctx.includeHiddenItems && !sameItemName(e.id)) { skippedProjectiles++; continue; }
                addPh(`entity.${e.id}.name`, e.id, 'entity', e.file);
            }
            if (skippedProjectiles) log(`[实体] 跳过 ${skippedProjectiles} 个弹射物的占位名（玩家基本看不到；勾选“提取创造物品栏里不显示的物品”可生成）`);
            for (const id of info.defs.spawnEggs) if (!ctx.hiddenKeys.has(`item.spawn_egg.entity.${id}.name`)) addPh(`item.spawn_egg.entity.${id}.name`, id, 'spawn_egg', (info.defs.entities.find(e => e.id === id) || {}).file);
            for (const it of info.defs.items) {
                if (it.hasName || !it.isDataDriven || it.hidden) continue;   // 创造栏隐藏的物品多为技术用途，不生成占位名
                const cands = [`item.${it.id}.name`, `item.${it.id}`, `tile.${it.id}.name`];
                if (cands.some(k => knownKeys.has(k))) continue;
                // lang 里的键名和 ID 大小写不一致（item.x:decitem_mold_bud ↔ ID decitem_Mold_bud）：游戏找不到它，
                // 用 display_name 指向这个现成的键，沿用已有译文，不另建
                const lower = new Set(cands.map(k => k.toLowerCase()));
                const ci = [...knownKeys].find(k => lower.has(k.toLowerCase()));
                if (ci) {
                    it.data['minecraft:item'].components['minecraft:display_name'] = { value: ci };
                    pending.set(it.file, NS.stringifyJson(it.data, 2));
                    ctx.ref(ci, it.file);
                    continue;
                }
                const key = `item.${it.id}.name`;
                it.data['minecraft:item'].components['minecraft:display_name'] = { value: key };
                pending.set(it.file, NS.stringifyJson(it.data, 2));
                addPh(key, it.id, 'item', it.file);
            }
            if (placeholders.length) log(`为 ${placeholders.length} 个没有名称的物品/方块/实体生成了占位名称（按 ID 推测，建议人工确认）`, 'warn');
        }

        // #441: discard the reserved slots unless another display owns them.
        for (const key of ctx.protocolTags || []) {
            if (authorKeys.has(key) || ctx.referenced.has(key)) continue;
            ctx.entries.delete(key);
            ctx.keyFiles.delete(key);
            ctx.hiddenKeys.add(key);
            ctx.claimed.delete(key);
        }

        // #224: discard only allocations still exclusive to request headers.
        // Keep the numbering gap so later UI labels retain their identities.
        for (const [key,value] of ctx.requestHeaders || []) {
            if (authorKeys.has(key) || ctx.referenced.has(key)) continue;
            ctx.entries.delete(key);
            ctx.keyFiles.delete(key);
            ctx.hiddenKeys.add(key);
            // Retire only unchanged generated rows. Keep any local edits
            // in the existing language file, outside the translation sheet.
            const old = ctx.existingValues.get(key);
            if (old?.size === 1 && old.has(value)) ctx.claimed.delete(key);
        }

        // Only suppress dictionary-only allocations. Shared display keys keep their original
        // identity and are attributed to the consuming script in the translation workbook.
        const indexedOnly = new Set(ctx.kingdomInactive);
        for (const [key,file] of ctx.kingdomDuplicates || []) {
            const owners = ctx.keyFiles.get(key);
            if (owners?.size !== 1 || !owners.has(file) || authorKeys.has(key) || ctx.referenced.has(key)) continue;
            indexedOnly.add(key);
            ctx.entries.delete(key);
            ctx.claimed.delete(key);
            ctx.keyFiles.delete(key);
        }
        if (indexedLanguages.size || indexedOnly.size) {
            for (const [key, owners] of ctx.keyFiles) {
                const row = ctx.entries.get(key);
                const callers = [...owners].filter(f => !indexedLanguages.has(f));
                if (callers.length === owners.size) continue;
                if (callers.length) {
                    ctx.keyFiles.set(key, new Set(callers));
                    if (row && indexedLanguages.has(row.file)) row.file = callers[0];
                } else if (!ctx.referenced.has(key) && !authorKeys.has(key)) {
                    indexedOnly.add(key);
                    if (offlineLanguages.has(row?.file)) {
                        // Retire unedited generated rows only. Leave a user's
                        // existing translation in its original language file.
                        const old = ctx.existingValues.get(key);
                        if (old?.size === 1 && old.has(toLangValue(row.value))) ctx.claimed.delete(key);
                    }
                    ctx.entries.delete(key);
                    ctx.translations.delete(key);
                    ctx.keyFiles.delete(key);
                }
            }
            for (const [text, key] of ctx.dedupe) if (indexedOnly.has(key)) ctx.dedupe.delete(text);
        }

        // 引用了但哪都没定义的键
        const missingRefs = [...ctx.referenced.entries()].filter(([k]) =>
            !knownKeys.has(k) && !ctx.entries.has(k) && !/^(gui|options|menu|item|tile|entity|action|container|commands|death|effect|enchantment|potion|block|key|chat|selectWorld|createWorld|accessibility|tooltip|record|structure_block|hbui|xbox)\./.test(k));

        // ---------------- 6. 确定源语言 ----------------
        const values = [...ctx.entries.values()].map(e => e.value);
        for (const m of ctx.packEntries.values()) values.push(...m.values());
        const sourceLang = opt.sourceLang === 'auto' ? detectSourceLang(values) : opt.sourceLang;
        log(`源语言：${sourceLang}${opt.sourceLang === 'auto' ? '（自动识别）' : ''}`);
        if (ctx.reusedPrev) log(`[lang] 沿用了 ${ctx.reusedPrev} 个上次转换生成的键（包里只有它们的译文），已有译文保留；附加包如果更新过内容，建议把上次输出的 en_US.lang 一起放回去，按原文核对更准确`, 'warn');

        // ---------------- 7. 行为包与资源包配对；没有资源包的行为包新建一个 ----------------
        // 多个附加包放在一起时，每个包的文字写进它自己的资源包，互不混合
        const uuidOf = (pk) => pk.manifest.header && String(pk.manifest.header.uuid || '').toLowerCase();
        const depsOf = (pk) => (Array.isArray(pk.manifest.dependencies) ? pk.manifest.dependencies : []).map(d => String(d.uuid || '').toLowerCase()).filter(Boolean);
        // 去掉 BP / RP 等后缀后的名字：Foo_BP ↔ Foo_RP、Foo/BP ↔ Foo/RP、Foo [BP] ↔ Foo [RP]
        const stripKind = (t) => String(t || '').toLowerCase().replace(/[\[\]()]/g, ' ').trim()
            .replace(/[\s_\-.\/]*(bp|rp|behaviou?r[\s_-]*packs?|resources?[\s_-]*packs?|behaviou?r|resources?|beh|res|b|r)$/i, '').replace(/[\s_\-.\/]+$/, '');
        // 比较最后一级文件夹名（behavior_packs/Foo_BP ↔ resource_packs/Foo_RP）；最后一级只是 BP/RP 时用整个路径
        const baseName = (pk) => stripKind(pk.root.split('/').pop()) || stripKind(pk.root) || stripKind(pk.manifest.header && pk.manifest.header.name);
        const pairOf = new Map();   // BP.root → RP
        {
            const bpsAll = packs.filter(p => p.type === 'BP'), rpsAll = packs.filter(p => p.type === 'RP');
            const verOf = (v) => Array.isArray(v) ? v.join('.') : String(v || '');
            const lastSeg = (pk) => pk.root.split('/').pop().toLowerCase();
            const used = new Set();
            // 同一个资源包有多份（存档里常见：Foo、Foo(1)、Foo(2)）：优先版本和依赖一致的，再优先同名文件夹、还没配上的
            const best = (bp, cands, wantVer) => {
                if (cands.length <= 1) return cands[0];
                const score = (r) => (wantVer && verOf(r.manifest.header && r.manifest.header.version) === wantVer ? 4 : 0)
                    + (lastSeg(r) === lastSeg(bp) ? 2 : 0) + (baseName(r) === baseName(bp) ? 1 : 0) + (used.has(r) ? 0 : 0.5);
                return cands.slice().sort((a, b) => score(b) - score(a))[0];
            };
            for (const bp of bpsAll) {
                const deps = Array.isArray(bp.manifest.dependencies) ? bp.manifest.dependencies : [];
                let rp = null;
                for (const d of deps) {
                    const id = String(d.uuid || '').toLowerCase();
                    const c = rpsAll.filter(r => uuidOf(r) === id);
                    if (c.length) { rp = best(bp, c, verOf(d.version)); break; }
                }
                if (!rp) { const c = rpsAll.filter(r => depsOf(r).includes(uuidOf(bp))); if (c.length) rp = best(bp, c, null); }
                // 行为包和资源包误用了同一个 uuid（作者复制 manifest 忘了改）
                if (!rp) { const c = rpsAll.filter(r => uuidOf(r) && uuidOf(r) === uuidOf(bp)); if (c.length) rp = best(bp, c, verOf(bp.manifest.header && bp.manifest.header.version)); }
                if (rp) used.add(rp);
                if (!rp) { const n = baseName(bp); if (n) rp = rpsAll.find(r => baseName(r) === n); }
                // 包名只差一两个字（Keyyards Floating Texts ↔ Keyyard Floating Texts）：唯一一个相近且还没配上的资源包
                if (!rp) {
                    const nm = (pk) => stripKind(NS.stripFormatting(String((ctx.packEntries.get(pk.root) && ctx.packEntries.get(pk.root).get('pack.name')) || (pk.manifest.header && pk.manifest.header.name) || ''))).replace(/[^a-z0-9\u00c0-\uffff]+/g, '');
                    const lev = (a, b) => { if (Math.abs(a.length - b.length) > 2) return 9; let prev = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[b.length]; };
                    const a = nm(bp);
                    if (a.length >= 8) { const c = rpsAll.filter(r => !used.has(r) && ![...pairOf.values()].includes(r) && lev(a, nm(r)) <= 2); if (c.length === 1) rp = c[0]; }
                }
                // 本工具上次为它新建的翻译资源包（Foo_texts / Foo_texts_RP）又放回来了
                if (!rp) {
                    const want = NS.sanitizeKeyPart(bp.root.split('/').pop() || opt.baseName);
                    rp = rpsAll.find(r => { const n = r.root.split('/').pop(); return n === `${want}_texts` || n === `${want}_texts_RP`; });
                    if (rp) rp.reusedTexts = true;
                }
                if (!rp && bpsAll.length === 1 && rpsAll.length === 1) rp = rpsAll[0];
                if (rp) pairOf.set(bp.root, rp);
            }
            if (packs.length > 2) for (const bp of bpsAll) log(`[配对] ${bp.root || '(根目录)'} → ${pairOf.has(bp.root) ? (pairOf.get(bp.root).root || '(根目录)') : '无资源包'}`);
        }
        // #187. Creative visibility and an existing item's displayed name
        // are separate. Only fill missing keys in the matching resource pack.
        const displayedItems = new Map();
        if (opt.fillMissing && !opt.includeHiddenItems) for (const [root,rp] of pairOf) {
            const source = packLangs.get(rp.root)?.get('en_US')?.map;
            if (!source) continue;
            const bp = packs.find(p => p.root === root);
            const names = await diversityNames(bp,info.defs,source,fs,allFiles,packOf);
            if (names?.size) {
                if (!displayedItems.has(rp)) displayedItems.set(rp,new Set());
                for (const key of names) displayedItems.get(rp).add(key);
            }
            const candidates = new Set();
            const sling = 'sg_vtng:slingshot', emptySling = sling+'_empty';
            const tank = /^rc:(?:empty_tank|(?:water|lava)_tank_(?:[1-7]|full))$/;
            const machineButtons = new Map([
                ['rc:ui_start_quarry_slot', 'startQuarry'], ['rc:ui_stop_quarry_slot', 'stopQuarry'],
                ['rc:ui_assemble_slot', 'assembleQuarry'], ['rc:ui_disassemble_slot', 'disassembleQuarry'],
                ['fluffyalien_energistics:ui_options_button', 'optionsButton']
            ]);
            const hook = 'cc_bv:hook.2', orb = 'oct_drag:dragon_orb';
            const reagent = 'gs_cp:frog_lump_essence', potion = 'gs_cp:heat_potion';
            const driveDrops = new Map([
                ['fluffyalien_asn:storage_drive','fluffyalien_asn:used_storage_disk'],
                ['fluffyalien_asn:fluid_drive','fluffyalien_asn:used_fluid_storage_disk']
            ]);
            const disks = new Set([...driveDrops.values(),'fluffyalien_asn:fluid_storage_disk','fluffyalien_asn:fluid_storage_disk_core']);
            for (const it of info.defs.items) {
                if (!it.hidden || it.hasName || packOf(it.file) !== bp || !source.get('item.' + it.id)?.trim()) continue;
                const tags = it.data['minecraft:item'].components?.['minecraft:tags']?.tags;
                if (tank.test(it.id) || it.id === emptySling && it.data['minecraft:item'].components?.['minecraft:icon'] === sling ||
                    (it.id === hook || it.id === orb) && it.data['minecraft:item'].components?.[it.id] ||
                    disks.has(it.id) || it.id === reagent || it.id === potion || it.id === 'vtng_pb:honey_treat_type' || Array.isArray(tags) && (
                    machineButtons.has(it.id) && tags.includes('fluffyalien_energisticscore:ui_item') ||
                    it.id.startsWith('fluffyalien_asn:storage_viewer_ui_') && tags.includes('fluffyalien_asn:ui_item') ||
                    it.id.startsWith('vtng_pb:upgrade_') && tags.includes('vtng_pb:bee_upgrade'))) candidates.add(it.id);
            }
            if (!candidates.size) continue;
            const add = id => {
                if (!candidates.has(id)) return;
                if (!displayedItems.has(rp)) displayedItems.set(rp,new Set());
                displayedItems.get(rp).add('item.' + id);
            };
            // Adrift crafts empty fluid disks and cores. Used disks are different
            // stacks, dropped only by the corresponding registered drive component.
            for (const [drive,id] of driveDrops) {
                const block = candidates.has(id) && info.defs.blocks.find(b => b.id === drive && packOf(b.file) === bp);
                if (!block || !(await readJson(block.file))?.['minecraft:block']?.components?.[drive]) driveDrops.delete(drive);
            }
            for (const [name,type] of [['fluid_storage_disk','shapeless'],['fluid_storage_disk_core','shaped']]) {
                const id = 'fluffyalien_asn:' + name;
                if (!candidates.has(id)) continue;
                const path = (root ? root + '/' : '') + 'recipes/asn/' + name + '.bec.json';
                const recipe = allFiles.includes(path) && packOf(path) === bp && (await readJson(path))?.['minecraft:recipe_' + type];
                if (recipe?.description?.identifier === id && recipe.result?.item === id &&
                    Array.isArray(recipe.tags) && recipe.tags.includes('crafting_table')) add(id);
            }
            // Caves & Kingdoms hides both the brewing ingredient and the drink
            // in Creative. Bind them to the same pack's actual brewing recipe.
            if (candidates.has(reagent) || candidates.has(potion)) {
                const path = (root ? root + '/' : '') + 'recipes/gs/cp/magma_caves/heat_potion.json';
                const recipe = allFiles.includes(path) && packOf(path) === bp &&
                    (await readJson(path))?.['minecraft:recipe_brewing_container'];
                const item = id => info.defs.items.find(it => it.id === id && packOf(it.file) === bp);
                if (recipe?.description?.identifier === potion && recipe.output === potion &&
                    recipe.input === 'minecraft:potion_type:awkward' && recipe.reagent === reagent &&
                    Array.isArray(recipe.tags) && recipe.tags.includes('brewing_stand') &&
                    Array.isArray(recipe.unlock) && recipe.unlock.some(u => u?.item === reagent) &&
                    item(reagent) && item(potion)?.data['minecraft:item'].components?.['minecraft:use_animation'] === 'drink') {
                    add(reagent);
                    add(potion);
                }
            }
            if ([...candidates].some(id => id.startsWith('vtng_pb:upgrade_'))) {
                for (const p of allFiles) {
                    if (packOf(p) !== bp || !/^recipes\/vtng_pb\/upgrades\/.+\.json$/i.test(relOf(p,bp))) continue;
                    const recipe = (await readJson(p))?.['minecraft:recipe_shaped'];
                    if (Array.isArray(recipe?.tags) && recipe.tags.includes('crafting_table') &&
                        typeof recipe.result?.item === 'string' && recipe.result.item.startsWith('vtng_pb:upgrade_')) add(recipe.result.item);
                }
            }
            const slots = new Set();
            const active = node => node && node.enabled !== false && node.visible !== false && node.ignored !== true &&
                ![node.size,node.$slot_size].some(size => Array.isArray(size) && size.includes(0));
            for (const {path,data} of uiData) {
                if (packOf(path) !== rp || data.namespace !== 'fluffyalien_asn:storage_interface' ||
                    data.item_slot?.collection_name !== 'container_items' || !Array.isArray(data.top_half?.controls)) continue;
                // Follow $index down to the actual chest cell, not just the slot wrapper.
                if (!active(data.top_half) || !active(data.item_slot) || !Array.isArray(data.item_slot.controls) ||
                    !data.item_slot.controls.some(row => {
                        const cell = row?.['slot@chest.chest_grid_item'];
                        return active(cell) && cell.collection_index === '$index';
                    })) continue;
                for (const row of data.top_half.controls) for (const [name,slot] of Object.entries(row || {})) {
                    if (name.endsWith('_btn_slot@' + data.namespace + '.item_slot') &&
                        active(slot) && Number.isInteger(slot.$index)) slots.add(slot.$index);
                }
            }
            if (!opt.processScripts || !Array.isArray(bp.manifest.modules)) continue;
            const machines = new Map(), tanks = new Set();
            if ([...candidates].some(id => machineButtons.has(id) || tank.test(id))) {
                // Stone Factory uses a transparent cell background but a normal
                // chest slot. Require the active RP route and its actual index.
                const ui = new Map(uiData.filter(u => packOf(u.path) === rp).map(u => [relOf(u.path,rp),u.data]));
                const defs = ui.get('ui/_ui_defs.json')?.ui_defs;
                const screen = path => Array.isArray(defs) && defs.includes(path) && ui.get(path);
                const chest = screen('ui/chest_screen.json'), small = chest?.small_chest_screen;
                const routed = (content,...conditions) => chest?.namespace === 'chest' && active(small) &&
                    Array.isArray(small.modifications) && small.modifications.some(r => r?.array_name === 'variables' &&
                        r.operation === 'insert_back' && Array.isArray(r.value) && r.value.some(v =>
                            active(v) && v.$screen_content === content && conditions.includes(v.requires)));
                function control(root,key) {
                    const pending = [root];
                    while (pending.length) {
                        const node = pending.pop();
                        if (!active(node) || !Array.isArray(node.controls)) continue;
                        for (const row of node.controls) for (const [name,child] of Object.entries(row || {})) {
                            if (name === key && active(child)) return child;
                            pending.push(child);
                        }
                    }
                }
                // The backpack hides the slot background, not the tooltip.
                // Check the hover binding and the two complete rows of cells.
                const backpack = screen('ui/backpacks/backpack_screen.json'), utils = screen('ui/backpacks/ui_utils.json');
                const grid = utils?.invisible_grid_item, entity = info.defs.entities.find(e =>
                    e.id === 'rc:backpack_container' && packOf(e.file) === bp);
                if (entity && backpack?.namespace === 'backpack' && utils?.namespace === 'ui_utils' &&
                    active(grid) && grid.collection_name === 'container_items' &&
                    routed('backpack.backpack_panel',"($new_container_title = 'screen.backpack')",
                        "(($new_container_title - ($new_container_title - 'screen.backpack')) = 'screen.backpack')")) {
                    const inventory = (await readJson(entity.file))?.['minecraft:entity']?.components?.['minecraft:inventory'];
                    const cell = control(grid,'grid_item@chest.chest_grid_item');
                    const hover = control(utils.highlight_slot_panel,'hover_text@common.hover_text');
                    if (inventory?.inventory_size === 46 && cell?.collection_index === '$index' &&
                        cell.$highlight_control === 'ui_utils.highlight_slot_panel' &&
                        control(backpack.backpack_panel,'tanks_panel@backpack.tanks_panel') &&
                        hover?.['$hover_text_binding_name|default'] === '#hover_text' && Array.isArray(hover.bindings) &&
                        hover.bindings.some(b => b?.binding_name === '$hover_text_binding_name' &&
                            b.binding_name_override === '#hover_text' && b.binding_collection_name === '$item_collection_name')) {
                        for (const [name,start] of [['primary',38],['secondary',43]]) {
                            const group = control(backpack.tanks_panel,name+'_tank_panel');
                            if (['bottom','middle','top'].every((level,i) =>
                                control(group,level+'_tank_slot@ui_utils.invisible_grid_item')?.$index === start+i)) tanks.add(start);
                        }
                    }
                }
                const common = screen('ui/fluffyalien/energisticscore/common.json'), slot = common?.container_item_slot;
                const base = 'fluffyalien_energisticscore:common.container_item_slot';
                if (common?.namespace === 'fluffyalien_energisticscore:common' && active(common['container_item_slot_nobg@'+base]) &&
                    active(slot) && slot.collection_name === 'container_items' && Array.isArray(slot.controls) &&
                    slot.controls.some(row => {
                        const cell = row?.['slot@chest.chest_grid_item'];
                        return active(cell) && cell.collection_index === '$index';
                    })) {
                    for (const [id,path,ns] of [['rc:quarry','ui/quarry/quarry.json','rc_quarry'],
                        ['fluffyalien_energistics:tesseract','ui/fluffyalien/energistics/tesseract.json','fluffyalien_energistics:tesseract']]) {
                        const panel = screen(path);
                        if (panel?.namespace !== ns || !active(panel.top_half) || !Array.isArray(panel.top_half.controls) ||
                            !routed(ns+'.root',"($new_container_title = '" + id + "')") ||
                            !control(panel.root,'small_chest_panel_top_half@'+ns+'.top_half')) continue;
                        const cells = new Set();
                        for (const row of panel.top_half.controls) for (const [name,cell] of Object.entries(row || {}))
                            if (name.endsWith('_button@'+base+'_nobg') && active(cell) && Number.isInteger(cell.$index)) cells.add(cell.$index);
                        if (cells.size) machines.set(id,cells);
                    }
                }
            }
            const slingSwap = candidates.has(emptySling) && info.defs.items.some(it => it.id === sling && packOf(it.file) === bp);
            if (!slots.size && !driveDrops.size && !machines.size && !tanks.size && !slingSwap &&
                !candidates.has(orb) && !candidates.has(hook) && !candidates.has('vtng_pb:honey_treat_type')) continue;
            const firedHook = candidates.has(hook) && info.defs.items.some(it => it.id === 'cc_bv:hook' &&
                packOf(it.file) === bp && it.data['minecraft:item'].components?.[it.id]);
            for (const mod of bp.manifest.modules) {
                if (mod?.type !== 'script' || typeof mod.entry !== 'string') continue;
                const file = (root ? root + '/' : '') + mod.entry;
                const scan = scriptInfos.get(file);
                if (candidates.has(orb) && mod.entry === 'scripts/octovon/drag/main.js') {
                    const folder = file.slice(0,-'main.js'.length) + 'spells_v2/';
                    const imports = (ast, name) => ast?.body.some(n => n.type === 'ImportDeclaration' && n.source.value === name);
                    const events = scriptInfos.get(folder + 'events.js')?.ast;
                    const path = (root ? root + '/' : '') + 'entities/octovon/drag/spells/dragon_orb.json';
                    const entity = allFiles.includes(path) && packOf(path) === bp && (await readJson(path))?.['minecraft:entity'];
                    const sensors = entity?.component_groups?.['oct_drag:item']?.['minecraft:entity_sensor']?.subsensors;
                    if (Array.isArray(sensors) && sensors.some(s => s?.event === 'oct_drag:pickup') &&
                        entity?.description?.identifier === orb &&
                        entity.events?.['oct_drag:pickup']?.queue_command?.command === 'scriptevent ' + orb + ' pickup' &&
                        entity.component_groups?.['oct_drag:filled']?.['minecraft:variant']?.value === 1 &&
                        imports(scan?.ast,'./spells_v2/main.js') && imports(scriptInfos.get(folder + 'main.js')?.ast,'./events.js') &&
                        events && NS.orbPickup(events,orb)) add(orb);
                }
                if (scan?.ast && firedHook && NS.hookSlot(scan.ast,hook)) add(hook);
                if (scan?.ast && machines.size) NS.machineButtonLabels(scan.ast,machines,machineButtons,add);
                if (scan?.ast && tanks.size) NS.backpackTankLabels(scan.ast,tanks,add);
                if (scan?.ast && slingSwap && NS.slingshotSwap(scan.ast,sling,emptySling)) add(emptySling);
                if (scan?.ast) NS.hiddenItemDisplays(scan.ast,slots,add,driveDrops);
            }
        }
        // 每个新键属于哪些包
        const keyPacks = (k) => {
            const files = ctx.keyFiles.get(k) || new Set([ctx.entries.get(k) && ctx.entries.get(k).file].filter(Boolean));
            const set = new Set();
            for (const f of files) { const pk = packOf(f); if (pk) set.add(pk); }
            return set;
        };
        const unpairedBpsWithText = new Set();
        for (const k of ctx.entries.keys()) for (const pk of keyPacks(k)) if (pk.type === 'BP' && !pairOf.has(pk.root)) unpairedBpsWithText.add(pk);

        // #296: a lone BP can be given the previous export's texts. An exact
        // match claims the old key without adding a new entry, but a script
        // still needs the corresponding RP even when every key was reused.
        const reusedScripts = new Set();
        if (single) for (const k of ctx.claimed) {
            if (!k.startsWith('script.') || !prevKeys.has(k) || authorKeys.has(k)) continue;
            if ([...(ctx.keyFiles.get(k) || [])].some(f => scriptInfos.has(f) && pending.has(f))) reusedScripts.add(k);
        }
        if (reusedScripts.size) unpairedBpsWithText.add(packs[0]);

        let rps = packs.filter(p => p.type === 'RP');
        let createdRP = null;
        const createdRPs = [];
        for (const bpNeedingRp of unpairedBpsWithText) {
            const bps = [bpNeedingRp];
            // 包在压缩包根目录（单个 .mcpack）→ 挪进子文件夹，才能和新资源包一起打成 .mcaddon
            const rootPack = packs.find(p => p.root === '');
            if (rootPack) {
                const newRoot = `${NS.sanitizeKeyPart(opt.baseName)}_BP`;
                // An exported translation folder without a manifest must stay
                // beside the BP. Only recognize its marked language files.
                const keep = new Set();
                for (const [f, rows] of looseRows) if ([...rows.keys()].some(k => reusedScripts.has(k))) keep.add(f);
                if (keep.size) keep.add(looseRoot + 'texts/languages.json');
                for (const f of fs.list()) if (!keep.has(f)) fs.move(f, `${newRoot}/${f}`);
                for (const rec of ctx.structureRecords || []) rec.file = `${newRoot}/${rec.file}`;
                for (const u of ctx.manualNames || []) u.file = newRoot + '/' + u.file;
                for (const u of ctx.untranslatable) if (u.where === '.nameTag =') u.file = newRoot + '/' + u.file;
                for (const [k, v] of [...pending]) { pending.delete(k); pending.set(`${newRoot}/${k}`, v); }
                if (ctx.packEntries.has('')) { ctx.packEntries.set(newRoot, ctx.packEntries.get('')); ctx.packEntries.delete(''); }
                if (packLangs.has('')) {
                    const l = packLangs.get('');
                    for (const v of l.values()) v.path = `${newRoot}/${v.path}`;
                    packLangs.set(newRoot, l);
                    packLangs.delete('');
                }
                rootPack.root = newRoot;
                rootPack.manifestPath = `${newRoot}/manifest.json`;
                restructured = true;
                log(`[结构] 行为包移入 ${newRoot}/ 以便附带新的资源包`, 'warn');
            }
            const bpName = (bps[0] && bps[0].manifest.header.name) || opt.baseName;
            const realBpName = ctx.packEntries.get(bps[0] && bps[0].root)?.get('pack.name') || bpName;
            const rpRoot = opt.newRpRoot ? opt.newRpRoot(bpNeedingRp) : packs.filter(p => p.type === 'BP').length > 1
                ? `${NS.sanitizeKeyPart(bpNeedingRp.root.split('/').pop() || opt.baseName)}_texts_RP`
                : `${NS.sanitizeKeyPart(opt.baseName)}_texts_RP`;
            const uuid = () => (root.crypto && root.crypto.randomUUID) ? root.crypto.randomUUID()
                : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
                    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
                });
            // 上次转换为它新建的翻译资源包又放回来了（用原包再次转换）：沿用它和里面的译文
            const prevRp = packs.find(p => p.type === 'RP' && p.root === rpRoot);
            if (prevRp || fs.list().some(f => f.startsWith(rpRoot + '/texts/') && /\.lang$/i.test(f))) {
                let reuse = prevRp;
                if (!reuse) {
                    let man = null;
                    if (fs.list().includes(`${rpRoot}/manifest.json`)) { try { man = parseJsonLenient(await fs.readText(`${rpRoot}/manifest.json`)); } catch (e) { man = null; } }
                    reuse = { root: rpRoot, type: 'RP', manifestPath: `${rpRoot}/manifest.json`, manifest: man && man.header && man.header.uuid ? man : null };
                }
                if (!packLangs.has(rpRoot) || !packLangs.get(rpRoot).size) {
                    const lm = new Map();
                    for (const f of fs.list()) {
                        const m = f.startsWith(rpRoot + '/texts/') && /\/([A-Za-z]{2,3}_[A-Za-z]{2,4})\.lang$/.exec(f);
                        if (m) { const raw = await fs.readText(f); lm.set(m[1], { path: f, map: parseLang(raw), raw }); }
                    }
                    packLangs.set(rpRoot, lm);
                }
                if (reuse.manifest) {
                    if (!prevRp) packs.push(reuse);
                    for (const bp of bps) {
                        const m = bp.manifest;
                        m.dependencies = Array.isArray(m.dependencies) ? m.dependencies : [];
                        if (!m.dependencies.some(d => String(d.uuid || '').toLowerCase() === String(reuse.manifest.header.uuid).toLowerCase())) {
                            m.dependencies.push({ uuid: reuse.manifest.header.uuid, version: reuse.manifest.header.version || [1, 0, 0] });
                            pending.set(bp.manifestPath, JSON.stringify(m, null, 2));
                        }
                    }
                    createdRP = reuse;
                    createdRPs.push(reuse);
                    pairOf.set(bpNeedingRp.root, reuse);
                    rps = packs.filter(p => p.type === 'RP');
                    log(`[沿用] ${bpNeedingRp.root} 的翻译资源包 ${rpRoot}/ 已存在，沿用其中的译文`);
                    continue;
                }
            }
            const minEngine = (bps[0] && bps[0].manifest.header.min_engine_version) || [1, 20, 0];
            const manifest = {
                format_version: 2,
                header: { name: 'pack.name', description: 'pack.description', uuid: uuid(), version: [1, 0, 0], min_engine_version: minEngine },
                modules: [{ type: 'resources', uuid: uuid(), version: [1, 0, 0] }],
            };
            pending.set(`${rpRoot}/manifest.json`, JSON.stringify(manifest, null, 2));
            createdRP = { root: rpRoot, type: 'RP', manifestPath: `${rpRoot}/manifest.json`, manifest };
            packs.push(createdRP);
            if (!packLangs.has(rpRoot)) packLangs.set(rpRoot, new Map());
            if (reusedScripts.size) for (const [lang, table] of packLangs.get(bpNeedingRp.root)) {
                const target = packLangs.get(rpRoot), prior = target.get(lang);
                const rows = [...table.map].filter(([k]) => reusedScripts.has(k) && !prior?.map.has(k));
                if (!rows.length) continue;
                const path = `${rpRoot}/texts/${lang}.lang`;
                const raw = (prior?.raw || '') + `\n${MARK} 恢复脚本译文\n` + rows.map(([k, v]) => k + '=' + v).join('\n') + '\n';
                target.set(lang, { raw, path, map: parseLang(raw) });
                pending.set(path, raw);
            }
            ctx.setPackEntry(rpRoot, 'pack.name', `${realBpName} - Texts`);
            ctx.setPackEntry(rpRoot, 'pack.description', `Translations for ${realBpName}`);
            // 行为包依赖新资源包，保证一起启用
            for (const bp of bps) {
                const m = bp.manifest;
                m.dependencies = Array.isArray(m.dependencies) ? m.dependencies : [];
                m.dependencies.push({ uuid: manifest.header.uuid, version: [1, 0, 0] });
                pending.set(bp.manifestPath, JSON.stringify(m, null, 2));
            }
            createdRPs.push(createdRP);
            pairOf.set(bpNeedingRp.root, createdRP);
            rps = packs.filter(p => p.type === 'RP');
            log(`[新建] ${bpNeedingRp.root || '行为包'} 没有资源包，翻译只能放在资源包里 → 已新建 ${rpRoot}/ 并让行为包依赖它`, 'warn');
        }
        // 沿用的旧翻译资源包：行为包依赖它，并当作新建的包交给存档登记
        for (const [bpRoot, rp] of pairOf) {
            if (!rp.reusedTexts || createdRPs.includes(rp) || !rp.manifest || !rp.manifest.header) continue;
            const bp = packs.find(p => p.root === bpRoot);
            const m = bp.manifest;
            m.dependencies = Array.isArray(m.dependencies) ? m.dependencies : [];
            if (!m.dependencies.some(d => String(d.uuid || '').toLowerCase() === String(rp.manifest.header.uuid).toLowerCase())) {
                m.dependencies.push({ uuid: rp.manifest.header.uuid, version: rp.manifest.header.version || [1, 0, 0] });
                pending.set(bp.manifestPath, JSON.stringify(m, null, 2));
            }
            createdRPs.push(rp);
            log(`[沿用] ${bpRoot} 的翻译资源包 ${rp.root}/ 已存在，沿用其中的译文`);
        }
        // 键 → 要写入的资源包
        const rpTargets = (k) => {
            const out = new Set();
            for (const pk of keyPacks(k)) {
                if (pk.type === 'RP') out.add(pk);
                else if (pairOf.has(pk.root)) out.add(pairOf.get(pk.root));
            }
            if (!out.size && rps.length) out.add(rps[0]);   // 找不到来源时退回第一个资源包
            return out;
        };

        // ---------------- 8. 写 lang ----------------
        // ---- 语言文件黑名单：模板残留的无效条目 ----
        // 键和值都与黑名单相同，且包里没有对应实体 / 没有引用这个键 → 从所有语言里删除
        if (ctx.commandTitles) matchSharedTitles(ctx, scriptInfos, packOf, pairOf, packLangs);
        for (const key of ctx.alignPlan?.get('#unmatchedTitles') || []) {
            if (ctx.entries.has(key) || ctx.claimed.has(key)) continue;
            ctx.claimed.add(key);
            ctx.warn(`保留旧标题译文 ${key}，无法确认共享命令所属的脚本，请核对原文。`);
        }
        if (ctx.commandHistory) ctx.existingValues = existingValues;
        if (ctx.commandHistory) for (const key of ctx.commandHistory.keys()) {
            ctx.warn(`保留旧命令译文 ${key}，无法确认参数对应关系，请核对原文。`);
        }
        const vanillaByRp = new Map();
        for (const pk of packs) if (pk.type === 'RP') {
            const stock = await vanillaEnglish(packLangs.get(pk.root), opt.fillMissing, pending, log);
            if (stock) vanillaByRp.set(pk.root, stock);
        }
        const junkByPack = new Map();
        if (opt.removeJunkLang && NS.getLangBlacklist) {
            const bl = NS.getLangBlacklist();
            const definedIds = new Set([...info.defs.entities.map(e => e.id), ...info.defs.spawnEggs, ...info.defs.items.map(e => e.id), ...info.defs.blocks.map(e => e.id)]);
            let refText = null;
            const refs = async () => {
                if (refText === null) {
                    const parts = [];
                    for (const f of allFiles) if (/\.(json|js|mjs|mcfunction|material)$/i.test(f)) { try { parts.push(await fs.readText(f)); } catch (e) { /* 读不了的文件跳过 */ } }
                    refText = parts.join('\n');
                }
                return refText;
            };
            let total = 0;
            for (const pk of packs) {
                const langs = packLangs.get(pk.root);
                if (!langs) continue;
                const junk = new Set();
                for (const e of langs.values()) for (const [k, v] of e.map) {
                    if (junk.has(k) || vanillaByRp.get(pk.root)?.has(k)) continue;
                    const bv = bl.get(k);
                    if (bv == null || bv !== v.trim()) continue;
                    const m = /^(?:item\.spawn_egg\.)?entity\.(.+)\.name$/.exec(k);
                    if (m ? definedIds.has(m[1]) : (await refs()).includes(k)) continue;
                    junk.add(k);
                }
                if (junk.size) { junkByPack.set(pk.root, junk); total += junk.size; }
            }
            if (total) log(`[lang] 发现 ${total} 条模板残留的无效条目（别的包的刷怪蛋 / 实体名等），将从各语言文件中删除`, 'warn');
        }

        for (const site of skillHuds.values()) {
            if (site.prefix && pending.has(site.file)) {
                site.prefixKey = ctx.alloc('script.player_lifecycle.hud_prefix', site.prefix.slice(2),
                    { file: site.producer, kind: 'script', scope: 'script' });
            }
        }

        const combatByRp = new Map();
        const combatAlias = (key, index) => `${key}.lfmc_combat_${index === 0 ? 'en' : 'es'}`;
        const combatAliases = new Set(NS.btaCombatLabels.flatMap(([key]) => [combatAlias(key, 0), combatAlias(key, 1)]));
        for (const [bp, resource] of pairOf) {
            const hud = (bp ? bp + '/' : '') + 'scripts/bta/hud.js';
            if (pending.get(hud)?.includes(NS.btaCombatMarker)) combatByRp.set(resource.root, hud);
        }
        const welcomeByRp = new Map();
        const welcomeAuto = '\t# LFMC welcome frame';
        for (const [bp, resource] of pairOf) {
            const pack = packs.find(pk => pk.root === bp);
            if (pack?.manifest?.header?.version?.join?.('.') !== '2.7.0') continue;
            const folder = (bp ? bp + '/' : '') + 'scripts/bta/';
            const file = folder + 'mapintro.js', dictionary = folder + 'i18n.js';
            const groups = NS.btaMapWelcomeSources.map(([lang, key, source]) => ({
                lang, key, source, frames: Array.from({ length: source.length - 1 }, (_, i) => `${key}.lfmc_welcome_${i + 1}`),
            }));
            if (!pending.has(dictionary) || groups.some(({ key }) =>
                ctx.keyFiles.get(key)?.size !== 1 || !ctx.keyFiles.get(key).has(dictionary))) continue;
            const routes = Object.fromEntries(groups.map(({ lang, source, frames }) => [lang, { source, frames }]));
            const patched = NS.patchBtaMapWelcome(pending.get(file), pending.get(dictionary), routes);
            if (!patched) continue;
            const aliases = new Set(groups.flatMap(group => group.frames));
            const input = packLangs.get(resource.root) || new Map();
            const notes = [...input.values()].map(({ map, raw }) => ({ map, notes: NS.langNotes(raw, MARK) }));
            if ([...aliases].some(key => authorKeys.has(key) || ctx.entries.has(key) || ctx.referenced.has(key) ||
                notes.some(({ map, notes }) => map.has(key) && notes.get(key)?.tail !== welcomeAuto))) continue;
            welcomeByRp.set(resource.root, { file, patched, groups, aliases });
        }
        const singleSlotSitesByRp = new Map(), bankHistoryByRp = new Map(), zoneEntryByRp = new Map();
        // Only route a control when the paired output kept the exact conflicting line.
        const controlRoutes = (actions, input, output, navigation = false) => {
            const checks = output.map(({locale,table}) => {
                const entry = input.get(locale);
                if (!entry?.raw.includes(MARK)) return;
                return {locale,table,entry,conflict:NS.btaGuideConflicts(entry.map)};
            }).filter(Boolean);
            const routes = [];
            for (const {field,lang,source,literal,key} of actions) {
                const baked = literal !== source;
                const locales = checks.filter(({table,entry,conflict}) => {
                    const value = entry.map.get(key);
                    return value && uniqueBallLine(entry,key) && table.get(key) === value &&
                        (!baked || NS.toLangValue(literal) === value) &&
                        (field !== 'exit' && conflict(field,value) || displacedControls.get(entry)?.get(key) === source);
                }).map(({locale}) => locale.toLowerCase());
                if (locales.length) {
                    const row = [navigation ? lang : field,literal,source,baked ? null : locales];
                    if (navigation === 'help') row.unshift(field);
                    routes.push(row);
                }
            }
            return routes;
        };
        const betMenusByRp = new Map(), navigationByRp = new Map(), wagersByRp = new Map(), quickByRp = new Map();
        const paytableByRp = new Map();

        const ballAlias = (kind, key, language) => `${key}.lfmc_${kind}_${language}`;
        const ballAliasesByRp = new Map();
        for (const [bp, resource] of pairOf) {
            const pack = packs.find(pk => pk.root === bp);
            if (pack?.manifest?.header?.version?.join?.('.') !== '2.7.0') continue;
            const folder = (bp ? bp + '/' : '') + 'scripts/bta/';
            const dictionary = folder + 'i18n.js';
            const input = packLangs.get(resource.root);
            if (!input) continue;
            const index = folder + 'index.js';
            // #413: leave the dictionary's {0} entries untouched. The phone
            // uses its own display keys, with one independently translated title.
            const missions = folder + 'missions.js';
            const current = !String(opt.scriptLangFields || '').trim() &&
                NS.patchBtaCurrentMission(pending.get(missions), scriptInfos.get(dictionary)?.ast, (lang, prior, source) => {
                    const alias = 'script.i18n.mis_current_' + lang;
                    const owned = ctx.dedupe.get('script\u0000' + source);
                    if (!ctx.keyFiles.get(owned)?.has(dictionary) ||
                        !pending.get(dictionary)?.includes(JSON.stringify([source, owned]))) return;
                    const norm = s => NS.numberedValue(s, true);
                    const valid = s => {
                        const value = norm(s).replace(/%%/g, ' ');
                        return value.split('%1$s').length === 2 &&
                            !/[{}%\r\n]|\\n|~LINEBREAK~/.test(value.replace('%1$s', ''));
                    };
                    if (ctx.prevKeys.has(alias) && [...input.values()].some(e => e.map.has(alias))) ctx.claimed.add(alias);
                    const keys = [alias];
                    if ([...input.values()].some(e => !e.map.has(alias) && e.map.has(prior))) keys.push(prior);
                    const blocked = k => authorKeys.has(k) || [...packLangs].some(([root, tables]) =>
                        root !== resource.root && [...tables.values()].some(e => e.map.has(k)));
                    const busy = k => ctx.entries.has(k) || ctx.keyFiles.has(k) || ctx.referenced.has(k);
                    if (busy(alias) || keys.some(blocked)) return;
                    const english = input.get('en_US')?.map;
                    if (keys.some(k => english?.has(k) && norm(english.get(k)) !== norm(source))) return;
                    const values = new Map();
                    for (const [locale, entry] of input) {
                        const k = entry.map.has(alias) ? alias : prior;
                        if (!entry.map.has(k)) continue;
                        const value = entry.map.get(k);
                        if (!valid(value) || entry.raw.match(new RegExp('^\\s*' + k.replace(/\./g, '\\.') + '\\s*=', 'gm'))?.length !== 1) return;
                        if (norm(value) !== norm(source)) values.set(locale, norm(value));
                    }
                    if (!values.size) return;
                    ctx.used.add(alias);
                    ctx.entries.set(alias, { value: norm(source), file: dictionary, kind: 'str' });
                    ctx.keyFiles.set(alias, new Set([dictionary]));
                    ctx.translations.set(alias, values);
                    ctx.numberedScriptKeys.set(alias, true);
                    // A missing #412 title can use the client-localized NPC name.
                    // Use the author's language for the entire untranslated line.
                    const route = { key: alias };
                    const row = protectTitles.get(missions)?.find(r => r.lang === lang && r.useEntity);
                    if (row) {
                        const key = 'script.i18n.mis_current_protect_' + lang;
                        if (busy(key) || blocked(key) || english?.has(key) && english.get(key) !== row.label) return route;
                        const value = input.get('zh_CN').map.get(row.entity);
                        ctx.used.add(key);
                        ctx.entries.set(key, { value: row.label, file: dictionary, kind: 'str' });
                        ctx.keyFiles.set(key, new Set([dictionary]));
                        ctx.addTranslation(key, 'zh_CN', value);
                        route.role = { key, label: row.label };
                    }
                    return route;
                });
            if (current) pending.set(missions, current);
            const zones = NS.btaZoneEntryLabels(pending.get(index), pending.get(folder + 'hud.js'),
                scriptInfos.get(index)?.ast, scriptInfos.get(dictionary)?.ast).filter(({ kind, lang, key, source }) => {
                const owners = ctx.keyFiles.get(key);
                if (authorKeys.has(key) || !owners?.has(index) || [...packLangs].some(([root, tables]) =>
                    root !== resource.root && [...tables.values()].some(({ map }) => map.has(key)))) return false;
                // The regular tour shares the casino captions and English bank caption.
                // The map tour also shares the casino captions. Reject any other consumer.
                const shared = kind === 'casino' ? [folder + 'intro.js', folder + 'mapintro.js'] :
                    kind === 'bank' && lang === 'en' ? [folder + 'intro.js'] : kind === 'safe' ? [dictionary] : [];
                if (kind === 'safe' && !owners.has(dictionary)) return false;
                return [...owners].every(file => file === index ||
                    shared.includes(file) && pending.get(file)?.includes(JSON.stringify([source, key])));
            });
            if (zones.length) {
                if (!zoneEntryByRp.has(resource.root)) zoneEntryByRp.set(resource.root, []);
                zoneEntryByRp.get(resource.root).push({ index, zones });
            }
            const bank = folder + 'bank.js';
            const ownsControl = ({key,source}) => {
                const english = input.get('en_US');
                return !authorKeys.has(key) && (!english?.map.has(key) ||
                    uniqueBallLine(english,key) && english.map.get(key) === source) &&
                    ![...packLangs].some(([root,tables]) => root !== resource.root &&
                        [...tables.values()].some(({map}) => map.has(key)));
            };
            const addNavigation = async (base, kinds, actions) => {
                for (const kind of kinds) {
                    const path = base+kind+'.js', field = kind === 'shops' || kind === 'ui' ? 'exit' : 'back';
                    const matches = actions.filter(a => a.field === field);
                    if (!matches.length || !pending.has(path) && !convertedScripts.has(path)) continue;
                    if (!navigationByRp.has(resource.root)) navigationByRp.set(resource.root, []);
                    navigationByRp.get(resource.root).push({path,kind,actions:matches,
                        script:pending.get(path) || await fs.readText(path)});
                }
            };
            if (opt.injectRuntime && (pending.has(dictionary) || convertedScripts.has(dictionary)) &&
                [...input.values()].some(entry => entry.raw.includes(MARK))) {
                const script = pending.get(dictionary) || await fs.readText(dictionary);
                await addNavigation(folder,['bank','jobs','shops'],NS.btaNavigationActions(script).filter(ownsControl));
            }
            const history = NS.btaBankHistoryLabels(pending.get(bank), pending.get(dictionary), scriptInfos.get(dictionary)?.ast)
                .filter(({ key }) => ctx.keyFiles.get(key)?.size === 1 && ctx.keyFiles.get(key).has(dictionary));
            if (history.length) {
                if (!bankHistoryByRp.has(resource.root)) bankHistoryByRp.set(resource.root, []);
                bankHistoryByRp.get(resource.root).push({ bank, history });
            }
            const casino = folder.replace(/bta\/$/, 'casino/');
            const slots = casino + 'games/slots.js', casinoCore = casino + 'core.js', casinoDict = casino + 'lang.js';
            const slotScript = pending.get(slots), casinoLang = pending.get(casinoDict), casinoAst = scriptInfos.get(casinoDict)?.ast;
            const ownsCasinoKey = ({ key }) => ctx.keyFiles.get(key)?.size === 1 && ctx.keyFiles.get(key).has(casinoDict);
            if (opt.injectRuntime && (casinoLang || convertedScripts.has(casinoDict))) {
                const stats = casino+'stats.js';
                const board = pending.get(stats) || (convertedScripts.has(stats) && await fs.readText(stats));
                const ranked = NS.patchBtaLeaderNames(board);
                if (ranked !== board) pending.set(stats,ranked);
                const sources = casinoLang ? NS.btaNoBetSources(casinoAst, scriptInfos.get(casino + 'ui.js')?.ast) : [];
                const fields = [];
                for (const source of sources) {
                    const key = ctx.dedupe.get('script\u0000' + source);
                    const english = input.get('en_US');
                    if (!/^script\.lang\.str(?:_\d+)?$/.test(key) || authorKeys.has(key) || !ownsCasinoKey({key}) ||
                        !casinoLang.includes(JSON.stringify([source, key])) || (english?.map.has(key) &&
                        (!uniqueBallLine(english,key) || english.map.get(key) !== source)) ||
                        [...packLangs].some(([root, tables]) => root !== resource.root &&
                            [...tables.values()].some(({map}) => map.has(key)))) continue;
                    fields.push({source, key});
                }
                const npc = casino+'npcs.js';
                // Read existing registrations too, without extracting a translated dictionary again.
                const gameScript = convertedScripts.has(npc) ? pending.get(npc) || await fs.readText(npc) : null;
                const history = casinoLang || (convertedScripts.has(casinoDict) && await fs.readText(casinoDict));
                const actions = scriptInfos.has(npc) || gameScript ? NS.btaGuideActions(casinoAst,history).filter(ownsControl) : [];
                const captions = actions.filter(a => ['stats','rules','paytable'].includes(a.field));
                const guide = actions.filter(a => a.field !== 'exit' && !captions.includes(a));
                if (actions.length) {
                    const core = pending.get(casinoCore) || (convertedScripts.has(casinoCore) && await fs.readText(casinoCore));
                    const language = NS.btaCasinoHasLanguage(scriptInfos.get(casinoCore)?.ast,core);
                    if (language) await addNavigation(casino,['npcs','stats','ui'],actions);
                    if (language && captions.length && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim()) {
                        const zh = input.get('zh_CN');
                        if (casinoLang && zh?.raw.includes(MARK)) {
                            const read = key => uniqueBallLine(zh,key) ? zh.map.get(key) : undefined;
                            const key = captions.find(a => a.word)?.word;
                            const word = key && ownsControl({key,source:'Stats'}) && ownsCasinoKey({key}) &&
                                zh.raw.split(/\r?\n/).includes('script.lang.str_94='+read('script.lang.str_94')) && read(key);
                            const known = NS.btaReturnedHelp(actions,fields,read,word);
                            if (known.size) {
                                if (!displacedControls.has(zh)) displacedControls.set(zh,new Map());
                                for (const [key,s] of known) displacedControls.get(zh).set(key,s);
                            }
                        }
                        for (const file of ['npcs','cards','dice','poker','shared','slots']) {
                            const path = casino+(file === 'npcs' ? '' : 'games/')+file+'.js';
                            if (!pending.has(path) && !convertedScripts.has(path)) continue;
                            if (!navigationByRp.has(resource.root)) navigationByRp.set(resource.root, []);
                            navigationByRp.get(resource.root).push({
                                path,kind:file,help:true,actions:captions,script:pending.get(path) || await fs.readText(path)
                            });
                        }
                    }
                }
                if (fields.length || guide.length) {
                    if (!betMenusByRp.has(resource.root)) betMenusByRp.set(resource.root, []);
                    betMenusByRp.get(resource.root).push({casino, fields, guide, npc, gameScript});
                }
            }
            const options = rouletteOptions.get(casinoDict), game = casino + 'games/shared.js';
            const shared = pending.get(game);
            const received = input.get('zh_CN');
            // #479. Check the menu owners independently of the ticket
            // mapper. A fully translated script can already contain the
            // wrong words without any new dictionary extraction.
            if (opt.injectRuntime && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                received?.raw.includes(MARK) && (casinoLang || convertedScripts.has(casinoDict))) {
                const core = pending.get(casinoCore) || (convertedScripts.has(casinoCore) && await fs.readText(casinoCore));
                const ui = casino+'ui.js', menu = pending.get(ui) || (convertedScripts.has(ui) && await fs.readText(ui));
                if (NS.btaSlotBetUi(menu) && NS.btaCasinoHasLanguage(scriptInfos.get(casinoCore)?.ast,core)) {
                    // Only inspect the marked translation of the paired 2.7.0
                    // resource pack. Capture the dictionary after registrations.
                    const peers = packs.filter(p => p.type === 'RP');
                    const linked = peers.filter(p => depsOf(pack).includes(uuidOf(p)));
                    const guidePair = linked.length === 1 ? linked[0] === resource :
                        !linked.length && peers.length === 1 && packs.filter(p => p.type === 'BP').length === 1;
                    const path = casino+'npcs.js';
                    const code = pending.get(path) || (convertedScripts.has(path) && await fs.readText(path));
                    if (code) {
                        // A saved translation may have its own key even
                        // though the script now uses an entity alias. Keep
                        // the author registration for all other languages.
                        const pointFile = folder+'npcpoints.js', aliases = new Map();
                        const people = casinoLang || await fs.readText(casinoDict);
                        const notes = NS.langNotes(received.raw, MARK);
                        for (const key of NS.btaCashDrafts(people,received.map)) {
                            if (!notes.get(key)?.tail || !received.map.get(key)?.trim() ||
                                !ctx.prevKeys.has(key) || !uniqueBallLine(received,key) ||
                                authorKeys.has(key) || ctx.claimed.has(key) || ctx.referenced.has(key) ||
                                ctx.keyFiles.has(key) || ctx.entries.has(key) ||
                                [...packLangs.values()].some(langs => [...langs.values()].some(t =>
                                    t !== received && t.map.has(key)))) continue;
                            ctx.claimed.add(key);
                            ctx.hiddenKeys.add(key);
                        }
                        const en = input.get('en_US');
                        if (en?.raw.includes(MARK)) {
                            const ast = scriptInfos.get(pointFile)?.ast;
                            const slots = ast && NS.btaChoiceSlots(ast,'npcpoints',input);
                            const dictionary = scriptInfos.get(casinoDict)?.ast;
                            // Switching from a Chinese-only import can leave a
                            // guest, cashier or purchase label on the dealer.
                            const prior = source => {
                                const rows = [...en.map].filter(([k,v]) => /^script\.i18n\.str_\d+$/.test(k) && v === source);
                                if (rows.length === 1) return received.map.get(rows[0][0]);
                            };
                            const casino = prior('Casino'), buy = prior('Buy'), chips = prior('Casino chips');
                            const purchase = casino && buy && chips?.startsWith(casino) && buy+chips.slice(casino.length);
                            const misplaced = value => value === purchase || ['customer','cashier'].some(role => {
                                const key = 'entity.sando:npc_'+role+'.name', name = received.map.get(key);
                                return name && name === received.map.get('item.spawn_egg.'+key) &&
                                    (name === value || casino && name === casino+value);
                            });
                            for (const {source,entity,lang} of NS.btaPeopleAliases(dictionary,people)) {
                                const shared = entity !== 'entity.sando:npc_exchange.name';
                                const format = shared ? /^script\.npcpoints\.str_\d+$/ : /^script\.lang\.str_\d+$/;
                                const labels = [...en.map].filter(([k,v]) => format.test(k) && v === source);
                                if (labels.length !== 1 || !authorKeys.has(entity) ||
                                    input.get(lang)?.map.get(entity) !== source) continue;
                                const key = labels[0][0], value = received.map.get(key);
                                if (shared && (!slots || ![...slots.shared].some(([i,k]) =>
                                    k === entity && slots.labels.get(i) === source && key === 'script.npcpoints.str_'+i))) continue;
                                if (!value?.trim() || value === source || value === received.map.get(entity) ||
                                    !received.map.get(entity) || !uniqueBallLine(received,key) ||
                                    !uniqueBallLine(received,entity) || !uniqueBallLine(input.get(lang),entity) ||
                                    !ownsControl({key,source}) || !ctx.prevKeys.has(key) || ctx.referenced.has(key) ||
                                    ctx.keyFiles.has(key) || ctx.entries.has(key) || ctx.claimed.has(key) ||
                                    [...packLangs].some(([root,tables]) => root !== resource.root &&
                                        [...tables.values()].some(t => t.map.has(entity)))) continue;
                                if (source === 'Receptionist' && value === received.map.get('entity.sando:npc_exchange.name') ||
                                    source === 'Gambler' && /^1 [^=]+ = 1 [^=]+$/.test(value) ||
                                    !shared && misplaced(value) || !shared && /^§b[^§\r\n]+ 1 [^§\r\n]+[!！]$/.test(value)) continue;
                                ctx.claimed.add(key);
                                // Keep the pair in its original files only.
                                ctx.hiddenKeys.add(key);
                                aliases.set(source,key);
                            }
                        }
                        if (!navigationByRp.has(resource.root)) navigationByRp.set(resource.root,[]);
                        const games = [];
                        const titlePack = guidePair || !linked.length && packs.filter(p => p.type === 'BP').length === 1 &&
                            peers.every(p => p === resource || !packLangs.get(p.root)?.get('zh_CN')?.raw.includes(MARK));
                        for (const file of titlePack ? ['cards.js','dice.js','poker.js','shared.js','slots.js'] : []) {
                            const path = casino+'games/'+file;
                            const before = pending.get(path) || (convertedScripts.has(path) && await fs.readText(path));
                            if (before) games.push({file,path,before});
                        }
                        navigationByRp.get(resource.root).push({
                            path, script:code, people,pointFile,aliases,casinoCore,core,games,ui,menu,
                            paired:guidePair,stats:casino+'stats.js',board:convertedScripts.has(casino+'stats.js') && await fs.readText(casino+'stats.js')
                        });
                    }
                    const scripts = [];
                    for (const file of ['games/shared.js','games/dice.js','games/cards.js']) {
                        const path = casino+file;
                        const before = pending.get(path) || (convertedScripts.has(path) && await fs.readText(path));
                        if (before) scripts.push({path,file,before});
                    }
                    if (scripts.length) {
                        if (!quickByRp.has(resource.root)) quickByRp.set(resource.root,[]);
                        const hud = folder+'hud.js';
                        const display = pending.get(hud) || (convertedScripts.has(hud) && await fs.readText(hud));
                        quickByRp.get(resource.root).push({scripts,hud,display,casinoDict,dictionary:casinoLang || await fs.readText(casinoDict),ownsControl});
                    }
                }
            }
            if (opt.injectRuntime && !opt.splitNewlines && !String(opt.scriptLangFields || '').trim() &&
                received?.raw.includes(MARK) && (options || convertedScripts.has(game))) {
                const before = shared || await fs.readText(game);
                const source = casinoLang || (convertedScripts.has(casinoDict) && await fs.readText(casinoDict));
                const core = pending.get(casinoCore) || (convertedScripts.has(casinoCore) && await fs.readText(casinoCore));
                const ui = casino+'ui.js', menu = pending.get(ui) || (convertedScripts.has(ui) && await fs.readText(ui));
                const wagers = NS.btaSlotBetUi(menu) && NS.btaCasinoHasLanguage(scriptInfos.get(casinoCore)?.ast,core) &&
                    NS.btaRouletteTickets(options,before,source,ownsControl);
                if (wagers) {
                    // The Spanish entity alias can leave the saved English
                    // option unclaimed. Retain a verified pair for this
                    // menu only. Do not re-register the entity or move the
                    // general translation series.
                    const red = 'script.lang.str_312', english = input.get('en_US');
                    const alias = wagers.rows.find(r => r.id === 'red')?.both.find(r => r.alias);
                    if (alias && english?.raw.includes(MARK) && english.map.get(red) === alias.source &&
                        english.map.get(alias.key) === 'Net' && input.get('es_ES')?.map.get(alias.key) === 'Red' &&
                        received.map.get(red)?.trim() && uniqueBallLine(received,red) && ownsControl({key:red,source:alias.source}) &&
                        ctx.prevKeys.has(red) && !ctx.referenced.has(red) && !ctx.keyFiles.has(red) &&
                        !ctx.entries.has(red) && !ctx.claimed.has(red)) {
                        ctx.claimed.add(red);
                        alias.saved = red;
                    }
                    const held = returnedWagers.get(casinoDict);
                    const saved = NS.btaSavedWagers(wagers.rows,received.map,k => {
                        if (!ctx.prevKeys.has(k) || authorKeys.has(k) || !uniqueBallLine(received,k)) return false;
                        if (held) return held.has(k) ? ctx.referenced.get(k) === casinoDict : !ctx.referenced.has(k);
                        return !ctx.referenced.has(k) && ![...packLangs.values()].some(tables =>
                            [...tables.values()].some(e => e !== received && e.map.has(k)));
                    },!!held);
                    // Keep the hand pair as evidence for the next import.
                    if (saved.length) {
                        ctx.claimed.add('script.lang.str_312');
                        ctx.claimed.add('script.lang.str_758');
                    }
                    for (const [row,key] of saved) {
                        if (key) {
                            row.saved = key;
                            ctx.claimed.add(key);
                        } else row.alias = true;
                    }
                    if (!wagersByRp.has(resource.root)) wagersByRp.set(resource.root,[]);
                    wagersByRp.get(resource.root).push({game,before,ui,menu,...wagers});
                }
            }
            const roundFields = NS.btaRoundFields(shared,casinoAst);
            const rt = roundFields.length && /^(\w+)\.reg\(/m.exec(casinoLang)?.[1];
            if (rt && pending.get(casinoCore)?.includes('export function bar(p, text)')) {
                const rules = [];
                const norm = value => NS.numberedValue(value,true);
                const valid = value => validNumberedLine(value,{style:true,slots:1}) && !/[{}]/.test(norm(value));
                const foreign = k => authorKeys.has(k) || [...packLangs].some(([root,tables]) =>
                    root !== resource.root && [...tables.values()].some(({map}) => map.has(k)));
                const unique = (entry,k) => entry.raw.match(new RegExp('^\\s*' + k.replace(/\./g,'\\.') + '\\s*=', 'gm'))?.length === 1;
                const routes = roundFields.map(row => [...row,ctx.dedupe.get('script\u0000' + row[2])])
                    .filter(([,,source,key]) => ownsCasinoKey({key}) && casinoLang.includes(JSON.stringify([source,key])));
                const english = input.get('en_US'), en = english?.map, zh = input.get('zh_CN')?.map;
                for (const [locale,prior,source,key] of routes) {
                    // #384. A display template must not renumber the dictionary
                    // or change its {0} literals during a subsequent import.
                    const alias = 'script.lang.round_in.' + locale;
                    // A malformed or conflicting language must not erase other
                    // translations when the route is disabled.
                    if (ctx.prevKeys.has(alias) && [...input.values()].some(e => e.map.has(alias))) ctx.claimed.add(alias);
                    if (foreign(alias) || ctx.keyFiles.has(alias) || ctx.entries.has(alias) || ctx.referenced.has(alias) ||
                        en?.has(alias) && norm(en.get(alias)) !== norm(source) ||
                        [...input.values()].some(e => e.map.has(alias) && (!valid(e.map.get(alias)) || !unique(e,alias)))) continue;
                    const translations = new Map();
                    const verified = en?.has(key) && norm(en.get(key)) === norm(source) && unique(english,key);
                    for (const [lang,entry] of input) {
                        const value = entry.map.get(key), old = entry.map.get(prior);
                        if (entry.map.has(alias) && norm(entry.map.get(alias)) !== norm(source)) continue;
                        // In a partial Chinese import both countdowns have the same
                        // shape. A positional match alone cannot identify the language.
                        if (verified && value && valid(value) && norm(value) !== norm(source) && unique(entry,key) &&
                            !foreign(key)) translations.set(lang,norm(value));
                        else if (lang === 'zh_CN' && old && valid(old) && /%1\$s(?:§.)*\s*秒/.test(norm(old)) &&
                            ![...(en || [])].some(([k,v]) => k !== alias && norm(v) === norm(source)) &&
                            !en?.has(prior) && (routes.some(r => r[3] === prior) || !ctx.keyFiles.has(prior) && !ctx.claimed.has(prior)) &&
                            !ctx.referenced.has(prior) && ctx.prevKeys.has(prior) && !foreign(prior) && unique(entry,prior)) {
                            translations.set(lang,norm(old));
                        }
                    }
                    const fallback = zh?.get(alias);
                    if (fallback && norm(fallback) === norm(source) && translations.has('zh_CN')) {
                        ctx.sourceOverride.set(alias,{value:translations.get('zh_CN'),olds:[fallback],oldLabels:new Map([['zh_CN',fallback]])});
                    }
                    ctx.keyFiles.set(alias,new Set([casinoDict]));
                    ctx.entries.set(alias,{value:norm(source),file:casinoDict,kind:'script'});
                    ctx.translations.set(alias,translations);
                    ctx.numberedScriptKeys.set(alias,true);
                    rules.push([alias,...source.split('{0}')]);
                }
                if (rules.length) pending.set(casinoDict, casinoLang + '\n' + rt + '.regNumbered(' + JSON.stringify(rules) + ');\n');
            }
            if (options && shared && options.fields.every(row => ownsCasinoKey(row) &&
                    casinoLang?.includes(JSON.stringify([row.source,row.key])))) {
                const head = /f\.dropdown\(([\w$]+)\.M\(t\(pp, key\)\), \[\1\.M\(t\(pp, 'none'\)\), \.\.\./.exec(shared);
                if (head && shared.startsWith(options.anchor,head.index + head[0].length)) {
                    pending.set(game,shared.replace(options.anchor, () => `${head[1]}.MA(${options.anchor})`));
                }
            }
            const symbols = NS.btaPaytableRoutes(slotScript, pending.get(casinoCore), casinoLang, casinoAst).filter(ownsCasinoKey);
            if (symbols.length) {
                const notes = NS.btaPaytableNoteGroups(slotScript, casinoAst).flat().filter(({ key, source }) =>
                    ownsCasinoKey({ key }) && casinoLang?.includes(JSON.stringify([source, key])));
                for (const note of notes) {
                    const { key, source, style } = note;
                    const normalize = value => NS.numberedValue(value, style);
                    if ([...input.values()].some(({ map }) => {
                        const value = map.get(key);
                        return value && normalize(value) !== normalize(source) && validNumberedLine(value, note);
                    })) ctx.numberedScriptKeys.set(key, style);
                }
                const field = NS.btaPaytableMegaField(slotScript, casinoAst);
                const mega = field && ownsCasinoKey(field) && casinoLang?.includes(JSON.stringify([field.source, field.key]))
                    ? field : null;
                if (!paytableByRp.has(resource.root)) paytableByRp.set(resource.root, []);
                paytableByRp.get(resource.root).push({ slots, casinoCore, symbols, notes, mega });
            }
            for (const site of NS.btaSingleSlotSites.concat(sharedMenus.get(casinoDict)?.sites || [])) {
                if (site.paytableNote) continue;
                const siteFolder = site.directory ? folder.replace(/bta\/$/, site.directory + '/') : folder;
                const file = siteFolder + site.file;
                if (site.joined && !importsTeamText(file)) continue;
                if (site.salaryPaid && !salarySites.has(file)) continue;
                if (site.cashOverflow && !overflowSites.get(file)?.sites.includes(site)) continue;
                if (site.receipt && (!shopCatalogs.has(file) || !shopNameTables.has(folder + 'i18n.js') ||
                    !scriptInfos.has(folder + 'core.js') || !NS.btaReceiptCaller(scriptInfos.get(file)?.ast,
                        await fs.readText(folder + 'core.js'), site))) continue;
                const dictionary = siteFolder + (site.dictionary || 'i18n.js');
                let selection;
                if (site.selection) {
                    const display = folder + 'hud.js';
                    if (!ballSelections.has(file)) continue;
                    selection = NS.btaBallSelection(pending.get(file), pending.get(display));
                    if (!selection) continue;
                    selection.hud = display;
                }
                const luckyResult = site.luckyWin || site.luckyMult || site.luckyDaily;
                const ui = site.currentBet || site.slotBalance || site.slotWin || luckyResult || site.coinResult || site.sharedMenu ? siteFolder + 'ui.js' : null;
                if (ui && !NS.btaSlotBetUi(pending.get(ui))) continue;
                const hud = site.escort || site.countdown ? folder + 'hud.js' : null;
                const missions = site.countdown ? folder + 'missions.js' : null;
                // The caller may have no literals of its own and thus no pending rewrite.
                const balanceScript = site.menuBalance && scriptInfos.get(file)?.ast &&
                    NS.btaMenuBalanceCalls(pending.get(file) ?? await fs.readText(file), site.file);
                if (site.sharedMenu ? !pending.get(file) :
                    site.menuAmount ? !menuAmountSites.get(siteFolder)?.has(site) :
                    site.menuBalance ? !balanceScript :
                    !NS.btaSingleSlotSite(noticeScript(file, site),
                        pending.get(dictionary), scriptInfos.get(dictionary)?.ast,
                    site, pending.get(hud), pending.get(missions))) continue;
                if ((site.balanceBody || site.slotBalance || site.coinBalance) && !NS.btaBalanceLine(pending.get(siteFolder + 'ui.js'))) continue;
                const shared = site.sharedDictionary && (bp ? `${bp}/${site.sharedDictionary}` : site.sharedDictionary);
                if (shared && !NS.btaSingleSlotDictionary(pending.get(shared), scriptInfos.get(shared)?.ast, site, true)) continue;
                const style = site.slotStyle || site.numbered || true;
                const slotTemplate = value => NS.numberedValue(value, style);
                const slots = site.sharedMenu ? site.slots : site.coinFace ? [] : site.receipt ? ['%1$s', '%2$s', '%3$s'] :
                    site.numbered ? ['%1$s', '%2$s'] : ['%1$s'];
                // A translation-only import can contain the other notice's original text from an older export.
                const sources = site.receipt || site.cashOverflow ? NS.btaSingleSlotSites
                    .filter(s => site.receipt ? s.receipt : s.cashOverflow).flatMap(s => s.keys) : site.keys;
                const originals = new Set(sources.flatMap(key => key.slice(2).map(slotTemplate)));
                const templates = [];
                // In an older translation-only return the two recent-ball
                // captions can have different IDs. Require both actual
                // dictionary registrations and the same labelled history.
                let variants = site.keys;
                if (site.sharedMenu && site.field === 'bg.last') {
                    const live = site.keys.map(([l,,s]) => [l,ctx.dedupe.get('script\u0000'+s),s]);
                    const zh = input.get('zh_CN'), en = input.get('en_US')?.map;
                    const values = live.map(([,k]) => zh?.map.get(k));
                    if (values[0] && values[0] === values[1] && hasCJK(values[0]) &&
                        recentBallLine.test(values[0]) &&
                        live.every(([,k]) => /^script\.lang\.str_\d+$/.test(k) &&
                            !en?.has(k) && uniqueBallLine(zh,k))) variants = live;
                }
                for (const variant of variants) {
                    const [lang, key, source, alternate] = variant;
                    if (site.sharedMenu) {
                        const english = input.get('en_US');
                        if (authorKeys.has(key) || ctx.referenced.has(key) ||
                            english?.map.has(key) && (!uniqueBallLine(english,key) ||
                                slotTemplate(english.map.get(key)) !== slotTemplate(source)) ||
                            [...packLangs].some(([root,tables]) => root !== resource.root &&
                                [...tables.values()].some(e => e.map.has(key)))) continue;
                    }
                    // Keep the ordinary literal registration. A numbered menu
                    // button can independently claim its unused historical key.
                    if (site.field === 'war.go' && warMenus.has(dictionary) && !ctx.keyFiles.has(key) &&
                        !ctx.entries.has(key) && !ctx.claimed.has(key) && !ctx.referenced.has(key)) {
                        const literal = ctx.dedupe.get('script\u0000' + source);
                        const en = input.get('en_US')?.map;
                        if (en?.has(key) && (en.get(literal) !== source || authorKeys.has(literal) ||
                            [...en].some(([k,v]) => k !== key && k !== literal &&
                                NS.numberedValue(v,true) === NS.numberedValue(source,true)))) continue;
                        if (ownsCasinoKey({key:literal}) && /^script\.lang\.str(?:_\d+)?$/.test(literal) &&
                            (!knownKeys.has(literal) || input.get('zh_CN')?.map.get(literal) === source) &&
                            NS.btaSingleSlotDictionary(pending.get(dictionary), scriptInfos.get(dictionary)?.ast,
                                { ...site, keys: [[lang,literal,source]] })) {
                            ctx.claimed.add(key);
                            ctx.entries.set(key,{value:source,file:dictionary,kind:'script'});
                            ctx.keyFiles.set(key,new Set([dictionary]));
                        } else continue;
                    } else if ((site.receipt || site.chatName || site.chatValue || site.narrator || site.casinoButton || site.menuAmount || site.balanceBody || site.statsRow || ui) &&
                        !NS.btaSingleSlotDictionary(pending.get(dictionary), scriptInfos.get(dictionary)?.ast,
                            { ...site, keys: [variant] })) continue;
                    if (site.receipt || site.salaryPaid || site.cashOverflow || site.selection) {
                        const en = input.get('en_US')?.map.get(key);
                        if (en != null && slotTemplate(en) !== slotTemplate(source)) continue;
                        if (site.selection && en != null && !uniqueBallLine(input.get('en_US'), key)) continue;
                    }
                    const owners = ctx.keyFiles.get(key);
                    if (owners?.size !== (shared ? 2 : 1) || !owners.has(dictionary) || (shared && !owners.has(shared))) continue;
                    const translations = new Map();
                    for (const [locale, entry] of input) {
                        const value = entry.map.get(key);
                        if (!value) continue;
                        const normalized = slotTemplate(value);
                        if (site.sharedMenu && (!uniqueBallLine(entry,key) || !sharedLine(site,source,value))) continue;
                        if (site.joined && (/[{}\r\n]|\\n|~LINEBREAK~/.test(normalized) ||
                            entry.raw.match(/^\s*script\.i18n\.str_148\s*=/gm)?.length !== 1)) continue;
                        if ((site.slotBalance || site.coinBalance) && (!normalized.endsWith('§r') || /[\r\n]|\\n|~LINEBREAK~/.test(normalized))) continue;
                        if (site.selection && (!uniqueBallLine(entry, key) || /[{}\r\n]|\\n|~LINEBREAK~/.test(normalized))) continue;
                        if ((site.receipt || site.salaryPaid || site.cashOverflow) && (entry.raw.split('\n').filter(line => line.trimStart().startsWith(key + '=')).length !== 1 ||
                            /[{}\r\n]|\\n|~LINEBREAK~/.test(normalized))) continue;
                        if ((site.slotWin || luckyResult || site.coinResult || site.menuAmount) && /[\r\n]|\\n|~LINEBREAK~/.test(normalized)) continue;
                        const valueToCheck = site.selection ? normalized.replaceAll('%%', '') : normalized;
                        if (!originals.has(normalized) && slots.every(slot => valueToCheck.split(slot).length === 2) &&
                            !/%|\{\d+\}/.test(slots.reduce((rest, slot) => rest.replace(slot, ''), valueToCheck))) {
                            translations.set(locale, normalized);
                        }
                    }
                    if (!translations.size) continue;
                    templates.push({ lang, key, sources: [source, alternate].filter(Boolean).map(slotTemplate), translations });
                    if (!site.coinFace) ctx.numberedScriptKeys.set(key, style);
                }
                if (!templates.length && !site.narrator && !site.joined && !site.selection) continue;
                if (!singleSlotSitesByRp.has(resource.root)) singleSlotSitesByRp.set(resource.root, []);
                singleSlotSitesByRp.get(resource.root).push({ file, site, templates, hud, missions, ui, balanceScript, selection });
                if (site.narrator || site.joined || site.selection) {
                    if (!ballAliasesByRp.has(resource.root)) ballAliasesByRp.set(resource.root, new Set());
                    const aliases = ballAliasesByRp.get(resource.root);
                    const kind = site.joined ? 'joined' : site.selection ? 'selection' : 'narrator';
                    for (const [, key] of site.keys) for (const language of ['en', 'es']) aliases.add(ballAlias(kind, key, language));
                }
            }
        }
        const walletByRp = new Map(), walletAliasesByRp = new Map();
        const walletAuto = '\t# LFMC wallet name';
        for (const [dictionary, file] of walletDictionaries) {
            const rp = pairOf.get(packOf(file)?.root);
            const rt = walletRuntimes.get(file), templates = walletKeys.get(dictionary);
            const marker = `const ${rt}_walletRoutes = /* LFMC wallet routes */ [{}, []];`;
            const owns = key => ctx.keyFiles.get(key)?.size === 1 && ctx.keyFiles.get(key).has(dictionary);
            if (!rp || !rt || !templates || templates[0][1] === templates[1][1] ||
                templates.some(([, key]) => !owns(key)) || !pending.get(file)?.includes(marker)) continue;

            const input = [...(packLangs.get(rp.root)?.values() || [])];
            const notes = input.map(({ raw }) => NS.langNotes(raw, MARK));
            const names = (shopNameTables.get(dictionary) || []).filter(name => name.wallet != null);
            const bills = [...new Set(names.map(name => name.id))].flatMap(id => {
                const pair = names.filter(name => name.id === id);
                const en = pair.find(name => name.wallet === 0), es = pair.find(name => name.wallet === 1);
                if (pair.length !== 2 || !en || !es) return [];
                const key = owns(es.key) ? es.key : null;
                const alias = key && key + '.lfmc_wallet_name';
                // Never overwrite a key that the pack already uses independently.
                const collision = alias && (authorKeys.has(alias) || ctx.entries.has(alias) || ctx.referenced.has(alias) ||
                    input.some(({ map }, i) => map.has(alias) && notes[i].get(alias)?.tail !== walletAuto));
                return [{ id: es.id, labels: [en.label, es.label], key, alias: collision ? null : alias }];
            });
            if (!bills.length) continue;
            if (!walletByRp.has(rp.root)) walletByRp.set(rp.root, []);
            walletByRp.get(rp.root).push({ file, rt, marker, templates, bills });
            for (const [, key] of templates) ctx.numberedScriptKeys.set(key, true);
            if (!walletAliasesByRp.has(rp.root)) walletAliasesByRp.set(rp.root, new Set());
            for (const { alias } of bills) if (alias) walletAliasesByRp.get(rp.root).add(alias);
        }

        // ---- 上次转换生成、这次已经用不到的键（放回的译文 lang 里多出来的）：从各语言里删除 ----
        // 只看本工具生成的键（上次写在标记行之后的，或 script. 开头的）；改写后的文件里都找不到这个键名才删
        {
            const cand = new Set();
            for (const langs of packLangs.values()) for (const e of langs.values()) for (const k of e.map.keys()) {
                if (!(prevKeys.has(k) || /^script\./.test(k)) || authorKeys.has(k)) continue;
                if (ctx.entries.has(k) || ctx.claimed.has(k) || ctx.referenced.has(k)) continue;
                if (/^(item|tile|entity|action|pack|potion|enchantment|effect|biome|container|commands|death|chat|gui|options|menu|key|block|accessibility|tooltip|record|structure_block|hbui|xbox|selectWorld|createWorld)\./.test(k)) continue;
                cand.add(k);
            }
            if (cand.size) {
                const used = new Set();
                const scan = (t) => { const re = /[A-Za-z0-9_:.\-]{3,}/g; let m; while ((m = re.exec(t))) if (cand.has(m[0])) used.add(m[0]); };
                for (const f of allFiles) {
                    if (/\.lang$/i.test(f)) continue;
                    try {
                        if (pending.has(f)) scan(String(pending.get(f)));
                        else if (/\.(json|js|mjs|mcfunction|material|txt)$/i.test(f)) scan(await fs.readText(f));
                        else if (/\.(mcstructure|nbt)$/i.test(f) && fs.readBytes) { const b = await fs.readBytes(f); let t = ''; for (let i = 0; i < b.length; i += 65536) t += String.fromCharCode.apply(null, b.subarray(i, i + 65536)); scan(t); }
                    } catch (e) { /* 读不了的文件跳过 */ }
                }
                for (const [f, c] of pending) if (!/\.lang$/i.test(f) && !allFiles.includes(f)) scan(String(c));
                let n = 0;
                for (const pk of packs) {
                    const langs = packLangs.get(pk.root);
                    if (!langs) continue;
                    let junk = junkByPack.get(pk.root);
                    for (const e of langs.values()) for (const k of e.map.keys()) {
                        if (!cand.has(k) || used.has(k) || walletAliasesByRp.get(pk.root)?.has(k) ||
                            ballAliasesByRp.get(pk.root)?.has(k)) continue;
                        if (!junk) { junk = new Set(); junkByPack.set(pk.root, junk); }
                        if (!junk.has(k)) { junk.add(k); n++; }
                    }
                }
                if (n) log(`[lang] ${n} 个上次转换生成的键这次已经用不到（附加包更新后删掉或改了文字），将从各语言文件中删除`, 'warn');
            }
        }

        // Serialize numbered author placeholders only for the display keys
        // proven to take an argument, after alignment has used the original values.
        const numberedLangValue = (key, value) => {
            const style = ctx.numberedScriptKeys.get(key);
            return style ? NS.numberedValue(value, style) : value;
        };
        const numberedByRp = new Map();
        for (const key of ctx.numberedScriptKeys.keys()) for (const rp of rpTargets(key)) {
            if (!numberedByRp.has(rp.root)) numberedByRp.set(rp.root, new Set());
            numberedByRp.get(rp.root).add(key);
        }
        const soldierFormByRp = new Map();
        for (const key of ctx.soldierFormKeys) for (const rp of rpTargets(key)) {
            if (!soldierFormByRp.has(rp.root)) soldierFormByRp.set(rp.root, new Set());
            soldierFormByRp.get(rp.root).add(key);
        }
        const noCommanderKey = 'sando.ui.none';
        const noCommanderByRp = new Map();
        for (const file of soldierFormScripts.keys()) {
            const resource = pairOf.get(packOf(file)?.root);
            const dictionary = scriptInfos.get(file.replace(/warfare\.js$/, 'lang.js'))?.ast;
            const pack = resource && packLangs.get(resource.root);
            if (!dictionary || !pack || ![...pack.values()].some(lang => lang.map.has(noCommanderKey))) continue;
            // This field already belongs to the paired RP. Keep it out of script key allocation.
            const authored = NS.sandoNoCommanderSource(dictionary, noCommanderKey);
            if (authored) noCommanderByRp.set(resource.root, { file, authored });
        }
        const soldierAlias = (key, language) => `${key}.lfmc_form_${language}`;
        const soldierRoutes = new Map();
        // These BTA blocks each add one separator. When moving a block past
        // another section or a translator's note, take that separator along.
        const writeBtaBlock = (raw, heading, rows, owns, input = raw) => {
            const blank = line => line === '' || line === '\r';
            const title = line => line === heading || line === heading + '\r';
            // Obsolete-key cleanup can already have stripped the rows. Check
            // ownership in the input, matching repeated headings in file order.
            const separators = [];
            if (input.includes(heading)) input.split('\n').forEach((line, i, lines) => {
                if (!title(line)) return;
                const first = lines[i + 1];
                separators.push(blank(lines[i - 1]) && first?.includes('=') && owns(first));
            });
            let index = 0;
            const kept = raw.split('\n').filter((line, i, lines) => {
                if (blank(line) && title(lines[i + 1]) && separators[index]) return false;
                if (title(line)) index++;
                return line.trim() !== heading && !owns(line);
            }).join('\n');
            if (!rows.length) return kept;
            return kept + (kept.endsWith('\n') ? '' : '\n') + `\n${heading}\n${rows.join('\n')}\n`;
        };
        const writeSoldierFallbacks = (pk, languages) => {
            const sources = new Map([...(soldierFormByRp.get(pk.root) || [])].map(key => [key, ctx.translations.get(key)]));
            const noCommander = noCommanderByRp.get(pk.root);
            if (noCommander) sources.set(noCommanderKey, noCommander.authored);
            if (!sources.size || !soldierFormScripts.size) return;
            const pack = packLangs.get(pk.root) || new Map();
            const files = languages.map(lang => {
                const existing = pack.get(lang);
                const file = existing?.path || (pk.root ? pk.root + '/' : '') + `texts/${lang}.lang`;
                const raw = pending.get(file) ?? existing?.raw ?? '';
                return { lang, existing, file, raw, final: parseLang(raw), added: new Map() };
            });
            const routes = [], aliases = new Set();
            const slots = value => [...new Set(Array.from(value.matchAll(/%%|%(\d+)\$s/g), m => m[1]).filter(Boolean))].sort().join(',');
            for (const [key, authored] of sources) {
                const originals = new Set([...authored.values()].map(value => numberedLangValue(key, toLangValue(value)).trim()));
                const expected = slots(originals.values().next().value);
                const translated = new Map();
                for (const { lang, existing, final } of files) {
                    const input = existing?.map.get(key);
                    const value = final.get(key);
                    if (input == null || value == null) continue;
                    const raw = numberedLangValue(key, input).trim();
                    if (raw && !originals.has(raw) && slots(value) === expected) translated.set(lang, value);
                }
                const fallbackKeys = {};
                for (const [language, locale] of [['en', 'en_US'], ['es', 'es_ES']]) {
                    const alias = soldierAlias(key, language);
                    if (authorKeys.has(alias)) continue;
                    aliases.add(alias);
                    const source = authored.get(locale);
                    if (source == null || !translated.size) continue;
                    fallbackKeys[language] = alias;
                    const fallback = numberedLangValue(key, toLangValue(source));
                    for (const file of files) file.added.set(alias, translated.get(file.lang) ?? fallback);
                }
                if (translated.size) routes.push([key, [...translated.keys()].map(lang => lang.toLowerCase()), fallbackKeys]);
            }
            soldierRoutes.set(pk.root, routes);
            const heading = `${MARK} BTA soldier form fallback`;
            for (const { file, raw, final, added, existing } of files) {
                if (!added.size && ![...aliases].some(key => final.has(key))) continue;
                const rows = [...added].map(([key, value]) => `${key}=${value}`);
                pending.set(file, writeBtaBlock(raw, heading, rows, line => {
                    const eq = line.indexOf('=');
                    return eq > 0 && aliases.has(line.slice(0, eq).trim());
                }, existing?.raw));
            }
        };
        // Shop aliases are view-only keys. The original item/name entries remain the translation source.
        const shopAliasSuffix = '.lfmc_shop_name';
        const shopAuto = '\t# LFMC shop auto=';
        const shopManual = '\t# LFMC shop manual';
        const shopFallback = '%1$s';
        const usableShopName = value => value?.trim() && !/~LINEBREAK~|\\n/.test(value);
        const shopCatalogsByRp = new Map();
        for (const [file, catalog] of shopCatalogs) {
            const rp = pairOf.get(packOf(file)?.root);
            const names = shopNameTables.get(file.replace(/shops\.js$/, 'i18n.js'));
            if (!rp || !names) continue;
            if (!shopCatalogsByRp.has(rp)) shopCatalogsByRp.set(rp, []);
            shopCatalogsByRp.get(rp).push([file, catalog, names]);
        }
        const writeShopNames = (pk, languages) => {
            const catalogs = shopCatalogsByRp.get(pk) || [];
            if (!catalogs.length) return;
            const pack = packLangs.get(pk.root) || new Map();
            const locales = languages.map(lang => {
                const input = pack.get(lang), file = input?.path ?? `${pk.root ? pk.root + '/' : ''}texts/${lang}.lang`;
                const raw = pending.get(file) ?? input?.raw ?? '';
                return { lang, input: input?.map, notes: NS.langNotes(input?.raw, MARK), file, raw, final: parseLang(raw), added: new Map() };
            });
            const itemIds = new Set(info.defs.items.map(item => item.id));
            const generated = new Set(), prepared = new Map();
            const nameAlias = (key, labels, item) => {
                if (!key) return null;
                if (prepared.has(key)) return prepared.get(key);
                const alias = key + shopAliasSuffix;
                if (authorKeys.has(alias)) return null;
                generated.add(alias);
                const source = new Set(item
                    ? locales.filter(({ lang }) => /^(en|es)_/.test(lang)).map(({ input }) => input?.get(key)?.trim()).filter(Boolean)
                    : labels);
                const values = locales.map(({ lang, input, notes, final }) => {
                    const incoming = input?.get(key)?.trim(), value = final.get(key);
                    const auto = incoming && usableShopName(value) &&
                        (item && /^(en|es)_/.test(lang) || !source.has(incoming)) ? NS.pctArgs(value) : null;
                    const previous = input?.get(alias), tail = notes.get(alias)?.tail;
                    // Compare against the last generated value. Legacy rows without provenance
                    // are preserved when they differ from what we would generate today.
                    const priorAuto = tail?.startsWith(shopAuto);
                    const edited = usableShopName(previous) && previous !== shopFallback && (priorAuto
                        ? tail !== shopAuto + encodeURIComponent(previous)
                        : tail === shopManual || previous !== auto);
                    return edited ? { value: previous, edited } : { value: auto, edited: false };
                });
                // A missing locale delegates to the same-ID item node or the author's original text.
                const usable = values.some(({ value }) => value != null);
                if (usable) locales.forEach((locale, i) => {
                    const { value, edited } = values[i];
                    const text = value ?? shopFallback;
                    locale.added.set(alias, edited ? text + shopManual : text + shopAuto + encodeURIComponent(text));
                });
                prepared.set(key, usable ? alias : null);
                return prepared.get(key);
            };
            for (const [file, { ids, runtime }, names] of catalogs) {
                const bp = packOf(file);
                const blockNames = new Map();
                for (const block of info.defs.blocks) {
                    if (packOf(block.file) === bp && block.displayKey === `tile.${block.id}.name` &&
                        locales.some(locale => locale.input?.has(block.displayKey) && locale.final.has(block.displayKey))) {
                        blockNames.set(block.id, block.displayKey);
                    }
                }
                const dictionary = pending.get(file.replace(/shops\.js$/, 'i18n.js'))?.replace(/\r\n/g, '\n');
                const zh = locales.find(l => l.lang === 'zh_CN' && l.input);
                const snackMenu = zh && bp.manifest?.header?.version?.join?.('.') === '2.7.0' &&
                    dictionary?.includes('export function itemName(p, id) {\n  if (getLang(p) === "es" && id.startsWith("sando:") && SNACK_ES[id.slice(6)]) return SNACK_ES[id.slice(6)];') &&
                    dictionary.includes('export function getLang(p)');
                const snacks = [];
                const sources = snackMenu ? locales.filter(l => /^(en|es)_/.test(l.lang) && l.input)
                    .map(l => ({ ...l, original: parseLang(pack.get(l.lang).raw.split(MARK, 1)[0]) })) : [];
                const spanish = sources.filter(l => /^es_/.test(l.lang));
                const catalogCaptions = new Set();
                if (snackMenu) {
                    const remember = label => {
                        if (!label) return;
                        const text = NS.pctArgs(label);
                        catalogCaptions.add(text + shopAuto + encodeURIComponent(text));
                    };
                    for (const key of blockNames.values()) remember(zh.input.get(key));
                    for (const name of names) if (name.snack) {
                        remember(name.label);
                        remember(zh.input.get('item.' + name.id));
                    }
                }
                // #402: some item names are already used by other dictionary
                // fields. Only trust the paired item's explicit display key.
                const declaredName = (id, pair) => {
                    if (!zh || bp.manifest?.header?.version?.join?.('.') !== '2.7.0' ||
                        pair.length !== 2 || pair.some(n => n.key || n.snack)) return null;
                    const defs = info.defs.items.filter(item => item.id === id);
                    if (defs.length !== 1 || packOf(defs[0].file) !== bp) return null;
                    const display = defs[0].data['minecraft:item']?.components?.['minecraft:display_name'];
                    const field = typeof display === 'string' ? display : display?.value;
                    if (field !== 'item.' + id.replace(':', '.') + '.name') return null;
                    const labels = pair.map(n => n.label);
                    const en = locales.find(l => l.lang === 'en_US')?.input;
                    const es = locales.filter(l => /^es_/.test(l.lang) && l.input?.has(field));
                    if (en?.get(field) !== labels[0] || !es.length ||
                        es.some(l => l.input.get(field) !== labels[1])) return null;
                    // Both originals must pass through the author's chosen language unchanged.
                    return nameAlias(field, labels, false);
                };
                const rows = ids.map(id => {
                    const variants = new Map(), pair = names.filter(n => n.id === id);
                    for (const { label, key } of pair) {
                        if (key || !variants.has(label)) variants.set(label, nameAlias(key, [label], false));
                    }
                    const native = id.startsWith('minecraft:') && NS.VANILLA?.ids?.[id];
                    const key = itemIds.has(id) && [`item.${id}.name`, `item.${id}`].find(k => locales.some(l => l.final.has(k)));
                    const defaultKey = key || blockNames.get(id);
                    const itemKey = native || (defaultKey ? nameAlias(defaultKey, null, true) : declaredName(id, pair));
                    const snack = snackMenu && names.find(name => name.id === id && name.snack);
                    if (snack && key === 'item.' + id && itemKey &&
                        info.defs.items.some(item => item.id === id && packOf(item.file) === bp) &&
                        spanish.every(l => !l.original.get(key) || l.original.get(key) === snack.label) &&
                        (zh.input.get(key) || spanish.some(l => l.original.get(key) === snack.label))) {
                        const variant = variants.get(snack.label);
                        // A script slot can move when one translation is absent. Reject a generated
                        // caption belonging to a different product, without changing the slot,
                        // manual edits or legitimate alternate translations.
                        const caption = zh.added.get(variant);
                        if (variant && catalogCaptions.has(caption) && caption !== zh.added.get(itemKey) &&
                            !locales.some(l => l.added.get(variant)?.endsWith(shopManual))) {
                            variants.set(snack.label, null);
                        }
                        // Auto-filling a missing author locale from a different language must
                        // not turn its fallback into a new translation on the next import.
                        for (const l of sources) {
                            if (!l.original.has(key) && l.input.get(itemKey) === shopFallback &&
                                l.notes.get(itemKey)?.tail === shopAuto + encodeURIComponent(shopFallback) &&
                                sources.some(s => s.original.has(key) && s.original.get(key) === l.input.get(key))) {
                                l.added.set(itemKey, shopFallback + shopAuto + encodeURIComponent(shopFallback));
                            }
                        }
                        snacks.push([id, [snack.label, itemKey, variants.get(snack.label)]]);
                    }
                    return [id, [...variants], itemKey, !!native];
                }).filter(([, variants, key]) => variants.length || key);
                const bank = file.replace(/shops\.js$/, 'bank.js');
                if (snacks.length && pending.has(bank)) pending.set(bank, NS.patchBtaSnackDeliveries(pending.get(bank), snacks));
                const marker = `const ${runtime}_shopRows = /* LFMC shop routes */ [];`;
                pending.set(file, pending.get(file).replace(marker, () => `const ${runtime}_shopRows = ${JSON.stringify(rows)};`));
            }
            const heading = `${MARK} BTA shop display names`;
            for (const { file, raw, final, added } of locales) {
                if (!added.size && ![...generated].some(key => final.has(key))) continue;
                const kept = raw.split('\n').filter(line => {
                    const eq = line.indexOf('=');
                    return line.trim() !== heading && !(eq > 0 && generated.has(line.slice(0, eq).trim()));
                }).join('\n');
                const rows = [...added].map(([key, value]) => `${key}=${value}`);
                pending.set(file, rows.length ? kept + (kept.endsWith('\n') ? '' : '\n') + `${heading}\n${rows.join('\n')}\n` : kept);
            }
        };
        const writeWalletNames = (pk, languages) => {
            const wallets = walletByRp.get(pk.root);
            if (!wallets) return;
            const pack = packLangs.get(pk.root);
            const locales = languages.map(lang => {
                const input = pack?.get(lang);
                const file = input?.path ?? `${pk.root ? pk.root + '/' : ''}texts/${lang}.lang`;
                const raw = pending.get(file) ?? input?.raw ?? '';
                return { input: input?.map, file, raw, final: parseLang(raw), aliases: new Map() };
            });
            const validTemplate = value => value?.split('%1$s').length === 2 &&
                !/[{}%]/.test(value.replace('%1$s', '').replace(/%%/g, ''));
            for (const { file, rt, marker, templates, bills } of wallets) {
                if (!locales.length || templates.some(([, key]) => locales.some(({ final }) => !validTemplate(final.get(key))))) continue;
                const translated = templates.some(([, key, source]) => locales.some(({ input }) => {
                    const value = input?.get(key);
                    return value && NS.numberedValue(value, true) !== NS.numberedValue(source, true);
                }));
                const rows = bills.map(({ id, labels, key, alias }) => {
                    const values = alias ? locales.map(({ input, final }) => {
                        const incoming = input?.get(key)?.trim(), value = final.get(key);
                        return incoming && !labels.includes(incoming) && value && !/~LINEBREAK~|\\n/.test(value)
                            ? NS.pctArgs(value) : null;
                    }) : [];
                    const useAlias = values.some(value => value != null);
                    if (useAlias) locales.forEach((locale, i) => locale.aliases.set(alias, values[i] ?? '%1$s'));
                    return [id, ...labels, useAlias ? alias : null];
                });
                if (!translated && !rows.some(row => row[3])) continue;
                const routes = [Object.fromEntries(templates.map(([lang, key]) => [lang, key])), rows];
                pending.set(file, pending.get(file).replace(marker, () => `const ${rt}_walletRoutes = ${JSON.stringify(routes)};`));
            }
            const heading = `${MARK} BTA wallet display names`;
            for (const { file, raw, aliases } of locales) {
                if (!aliases.size) continue;
                // Update only LFMC-owned rows. The original wallet names remain editable in place.
                const kept = raw.split('\n').map(line => {
                    const eq = line.indexOf('='), key = line.slice(0, eq).trim();
                    if (eq < 1 || !aliases.has(key)) return line;
                    const value = aliases.get(key);
                    aliases.delete(key);
                    return `${key}=${value}${walletAuto}`;
                }).join('\n');
                const rows = [...aliases].map(([key, value]) => `${key}=${value}${walletAuto}`);
                const block = rows.length ? `${kept.endsWith('\n') ? '' : '\n'}${heading}\n${rows.join('\n')}\n` : '';
                if (kept !== raw || block) pending.set(file, kept + block);
            }
        };
        const writeSkillHud = (pk, languages) => {
            const site = skillHuds.get(pk.root);
            if (!site || !pending.has(site.file) || !languages.length) return;
            const keyOf = text => ctx.dedupe.get('script\u0000' + text);
            const mode = keyOf('%1$s§f (Cursed Energy cost:§6 %2$s§f) ');
            const cost = keyOf(' §f(Cursed Energy cost: §6 %1$s§f)');
            if (!mode || !cost) return;
            const known = names => [...names].map(t => [t, keyOf(t)]).filter(([, key]) => key);
            const slots = languages.map(lang => {
                const entry = packLangs.get(pk.root)?.get(lang);
                const path = entry?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${lang}.lang`;
                const raw = pending.get(path) ?? entry?.raw ?? '';
                return { path, raw, table: parseLang(raw), rows: [] };
            });
            // The client, not the script, picks the locale. Derive the entire 36-byte
            // cell per language so a long translation cannot move the HP and armor fields.
            const enc = new TextEncoder();
            const center = s => {
                let text = '', bytes = 0;
                for (const ch of s) {
                    const n = enc.encode(ch).length;
                    if (bytes + n > 36) break;
                    text += ch;
                    bytes += n;
                }
                if (text.endsWith('§')) { text = text.slice(0, -1); bytes -= 2; }
                const left = Math.floor((36 - bytes) / 2);
                return ' '.repeat(left) + text + ' '.repeat(36 - bytes - left);
            };
            const rolls = [], aliases = new Set();
            for (const [id, text] of site.rolls) {
                const key = keyOf(text), alias = 'script.player_lifecycle.lfmc_roll_' + id;
                if (!key || authorKeys.has(alias) || ctx.entries.has(alias) || ctx.referenced.has(alias) || aliases.has(alias)) continue;
                const source = center(text);
                if (site.rolls.some(([, other]) => other !== text && center(other) === source)) continue;
                aliases.add(alias);
                const cells = slots.map(({ table }) => {
                    const value = table.get(key)?.trim();
                    if (!value || /[\r\n%]|\\n|~LINEBREAK~/.test(value)) return source;
                    const color = text.match(/^(?:§.)+/)?.[0] || '';
                    return center((value.startsWith('§') ? '' : color) + value);
                });
                if (cells.every(cell => cell === source)) continue;
                rolls.push([source, alias]);
                slots.forEach((slot, i) => slot.rows.push(alias + '=' + cells[i]));
            }
            const patched = NS.patchSkillHud(pending.get(site.file), {
                names: known(site.names), spirits: known(site.spirits), rolls, mode, cost, prefix: site.prefix, prefixKey: site.prefixKey,
            });
            if (patched === pending.get(site.file)) return;
            pending.set(site.file, patched);
            const heading = `${MARK} JKHUD 36-byte slots`;
            for (const { path, raw, rows } of slots) {
                const kept = raw.split('\n').filter(line => line.trim() !== heading && !aliases.has(line.split('=')[0].trim())).join('\n');
                if (rows.length || kept !== raw) pending.set(path, kept.replace(/\n+$/, '\n') + (rows.length ? `\n${heading}\n${rows.join('\n')}\n` : ''));
            }
        };
        const writeCombatNames = (pk, languages) => {
            const hud = combatByRp.get(pk.root);
            if (!hud || [...combatAliases].some(key => authorKeys.has(key) || ctx.entries.has(key))) return;
            const pack = packLangs.get(pk.root);
            let hasTranslation = false;
            const entries = languages.map(lang => {
                const existing = pack?.get(lang), path = existing?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${lang}.lang`;
                const raw = pending.get(path) ?? existing?.raw ?? '';
                const final = parseLang(raw);
                const rows = NS.btaCombatLabels.flatMap(([key, ...originals], group) => {
                    const normalize = text => group === 0 ? NS.numberedValue(text, 'sando') : text;
                    const value = existing?.map.get(key), rendered = final.get(key);
                    const candidate = value && rendered && normalize(rendered);
                    const valid = candidate && !originals.map(normalize).includes(normalize(value)) &&
                        !/[\r\n]|\\n|~LINEBREAK~/.test(candidate) &&
                        (group !== 0 || candidate.split('%1$s').length === 2);
                    if (valid) hasTranslation = true;
                    return originals.map((text, index) => `${combatAlias(key, index)}=${valid ? candidate : normalize(text)}`);
                });
                return { path, raw, rows, existing };
            });
            if (!hasTranslation) return;
            const heading = `${MARK} BTA combat HUD`;
            for (const { path, raw, rows, existing } of entries) {
                pending.set(path, writeBtaBlock(raw, heading, rows,
                    line => combatAliases.has(line.split('=')[0].trim()), existing?.raw));
            }
            const keys = NS.btaCombatLabels.map(([key]) => [combatAlias(key, 0), combatAlias(key, 1)]);
            pending.set(hud, pending.get(hud).replace(NS.btaCombatMarker, () => `const __lfmcBtaCombatKeys = ${JSON.stringify(keys)};`));
        };
        const writeWelcomeFrames = (pk, languages) => {
            const welcome = welcomeByRp.get(pk.root);
            if (!welcome) return;
            const { file, patched, groups, aliases } = welcome;
            const pack = packLangs.get(pk.root);
            const originals = new Set(groups.map(group => group.source));
            const heading = `${MARK} BTA welcome animation`;
            const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
            let translated = false;
            const files = languages.map(lang => {
                const existing = pack?.get(lang);
                const path = existing?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${lang}.lang`;
                const raw = pending.get(path) ?? existing?.raw ?? '';
                const final = parseLang(raw);
                const rows = groups.flatMap(({ key, source, frames }) => {
                    const value = existing?.map.get(key);
                    // Only use an explicit, single-line translation of this short display label.
                    const usable = value && value === final.get(key) && value === value.trim() && !originals.has(value) &&
                        value.length <= 80 && !/[§%\\\r\n\t]|~LINEBREAK~/.test(value);
                    if (usable) translated = true;
                    const characters = usable && (segmenter ? [...segmenter.segment(value)].map(g => g.segment) : [...value]);
                    return frames.map((alias, i) => {
                        const count = usable ? Math.max(1, Math.min(characters.length - 1,
                            Math.round((i + 1) * characters.length / source.length))) : 0;
                        const prefix = usable ? characters.slice(0, count).join('') : source.slice(0, i + 1);
                        return `${alias}=${prefix}§7_${welcomeAuto}`;
                    });
                });
                return { path, raw, rows, existing };
            });
            for (const { path, raw, rows, existing } of files) {
                const next = writeBtaBlock(raw, heading, translated ? rows : [],
                    line => aliases.has(line.split('=')[0].trim()), existing?.raw);
                if (translated || next !== raw) pending.set(path, next);
            }
            if (translated) pending.set(file, patched);
        };
        const writeBallFallbacks = (file, site, aliases, templates, output, input, selection) => {
            const kind = site.joined ? 'joined' : site.selection ? 'selection' : 'narrator';
            const heading = `${MARK} BTA ${kind} fallback`;
            const automatic = '\t# LFMC ' + kind + ' fallback';
            const files = output.map(({ locale, path, raw, table }) => {
                raw = pending.get(path) ?? raw;
                // A hand-written duplicate can follow an old automatic line.
                const manual = new Set();
                for (const line of raw.split('\n')) {
                    const i = line.indexOf('=');
                    if (i > 0 && !line.trimEnd().endsWith(automatic)) {
                        const key = line.slice(0,i).trim();
                        if (aliases.has(key)) manual.add(key);
                    }
                }
                return { locale, path, raw, table, manual, added: new Map() };
            });
            const hasDefault = files.some(({ locale }) => locale === 'en_US');
            const routes = {};
            for (const { lang, key, sources, translations } of templates) {
                const localized = files.filter(({ locale, table }) =>
                    translations.has(locale) && translations.get(locale) === table.get(key));
                if (!localized.length) continue;
                const fallbackKeys = {};
                if (hasDefault) for (const [i, language] of ['en', 'es'].entries()) {
                    const alias = ballAlias(kind, key, language);
                    if (authorKeys.has(alias) || ctx.entries.has(alias) || ctx.referenced.has(alias) ||
                        files.some(({ manual }) => manual.has(alias))) continue;
                    fallbackKeys[language] = alias;
                    for (const row of files) {
                        const value = localized.includes(row) ? row.table.get(key) : sources[i];
                        row.added.set(alias, value);
                    }
                }
                routes[lang] = { key, locales: localized.map(({ locale }) => locale.toLowerCase()), fallbackKeys };
            }
            for (const { path, raw, added } of files) {
                const rows = [...added].map(([key, value]) => `${key}=${value}${automatic}`);
                const next = writeBtaBlock(raw, heading, rows,
                    line => line.trimEnd().endsWith(automatic) && aliases.has(line.split('=')[0].trim()));
                if (added.size || next !== raw) pending.set(path, next);
            }
            if (selection && routes.f_ball_sel) {
                const labels = selection.labels.map(([id, name, key]) => {
                    // Use the same registration as the menu, including #408's
                    // entity alias. An unverified name stays literal.
                    const owners = ctx.keyFiles.get(key);
                    const owns = /^script\.core\.str(?:_\d+)?$/.test(key) && owners?.size === 1 && owners.has(file) ||
                        key === 'entity.' + id + '.name' && input.get('en_US')?.map.get(key) === name;
                    const valid = owns && files.every(({ locale, table }) => {
                        const value = table.get(key), entry = input.get(locale);
                        return value === name || value && value === entry?.map.get(key) && locale !== 'en_US' &&
                            !/[{}%\r\n]|\\n|~LINEBREAK~/.test(value) && uniqueBallLine(entry, key);
                    });
                    return [id, name, valid ? key : null];
                });
                const [core, hud] = NS.patchBtaBallSelection(pending.get(file), pending.get(selection.hud),
                    site, routes.f_ball_sel, { ...selection, labels });
                pending.set(file, core);
                pending.set(selection.hud, hud);
            } else if (Object.keys(routes).length) pending.set(file, site.joined
                ? NS.patchBtaJoined(pending.get(file), site, routes.c_joined)
                : NS.patchBtaNarrator(pending.get(file), routes));
        };
        const writeSingleSlotSites = (pk, languages) => {
            const sites = singleSlotSitesByRp.get(pk.root) || [];
            const menus = betMenusByRp.get(pk.root) || [];
            const wagers = wagersByRp.get(pk.root) || [];
            const prompts = quickByRp.get(pk.root) || [];
            if (!sites.length && !menus.length && !wagers.length && !prompts.length) return;
            const input = packLangs.get(pk.root);
            const output = languages.map(locale => {
                const entry = input.get(locale);
                const path = entry?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${locale}.lang`;
                const raw = pending.get(path) ?? entry?.raw ?? '';
                return { locale, path, raw, table: parseLang(raw) };
            });
            const countdowns = new Map();
            const statsForms = new Map();
            const slotMenus = new Map();
            const luckyResults = new Map();
            const coinResults = new Map(), menuBalances = new Map(), amountButtons = new Map();
            const roundBodies = new Map();
            for (const { file, site, templates, hud, missions, ui, balanceScript, selection } of sites) {
                if (site.narrator || site.joined || site.selection) {
                    writeBallFallbacks(file, site, ballAliasesByRp.get(pk.root), templates, output, input, selection);
                    continue;
                }
                const routes = {};
                for (const { lang, key, sources, translations } of templates) {
                    // #467 Old coin histories can carry the green, bold win template
                    // in a loss field even when the corresponding win row is missing.
                    // Skip only that display route. Keep the history available for edits.
                    const coinLoss = site.coinOutcome && site.field === 'you_lose';
                    const localized = ({ locale, table }) => translations.has(locale) &&
                        translations.get(locale) === table.get(key) &&
                        !(coinLoss && table.get(key).startsWith('§a§l'));
                    const locales = output.filter(localized).map(({ locale }) => locale.toLowerCase());
                    if (!locales.length) continue;
                    const legacy = output.some(({ locale }) => locale === 'en_US') &&
                        output.every(entry => localized(entry) || sources.includes(entry.table.get(key)));
                    routes[lang] = { key, locales, legacy };
                }
                if (!Object.keys(routes).length) continue;
                if (missions) {
                    pending.set(file, NS.patchBtaCountdownObjective(pending.get(file), site));
                    if (!countdowns.has(missions)) countdowns.set(missions, { hud, sites: [] });
                    countdowns.get(missions).sites.push([site, routes]);
                } else if (hud) {
                    const [mission, display] = NS.patchBtaEscort(pending.get(file), pending.get(hud), site, routes);
                    pending.set(file, mission);
                    pending.set(hud, display);
                } else if (site.sharedMenu) {
                    if (!roundBodies.has(file)) roundBodies.set(file, {ui,sites:[]});
                    roundBodies.get(file).sites.push([site,routes]);
                } else if (site.menuAmount) {
                    if (!amountButtons.has(file)) amountButtons.set(file, []);
                    amountButtons.get(file).push([site, routes]);
                } else if (site.casinoButton) {
                    pending.set(file, NS.patchBtaCasinoButton(pending.get(file), site, routes));
                } else if (site.luckyWin || site.luckyMult || site.luckyDaily) {
                    if (!luckyResults.has(file)) luckyResults.set(file, { ui });
                    luckyResults.get(file)[site.luckyDaily ? 'daily' : site.luckyMult ? 'mult' : 'win'] = routes;
                } else if (site.menuBalance) {
                    pending.set(file, balanceScript);
                    menuBalances.set(ui, routes);
                } else if (site.coinResult) {
                    if (!coinResults.has(file)) coinResults.set(file, { ui });
                    coinResults.get(file)[site.field] = routes;
                } else if (ui) {
                    if (!slotMenus.has(file)) slotMenus.set(file, { ui });
                    slotMenus.get(file)[site.slotWin ? 'win' : site.slotBalance ? 'balance' : 'bet'] = routes;
                } else if (site.balanceBody) {
                    pending.set(file, NS.patchBtaLuckyBalance(pending.get(file), site, routes));
                } else if (site.statsRow) {
                    if (!statsForms.has(file)) statsForms.set(file, []);
                    statsForms.get(file).push([site, routes]);
                } else if (site.chat) {
                    pending.set(file, NS.patchBtaChatNotice(noticeScript(file, site), site, routes));
                } else if (site.dropdown) {
                    pending.set(file, NS.patchBtaBankAmount(pending.get(file), site, routes));
                } else pending.set(file, NS.patchBtaAmountSubtitle(pending.get(file), site, routes));
            }
            for (const [file, { ui, ...routes }] of slotMenus) {
                const [slotScript, casinoUi] = NS.patchBtaSlotMenu(pending.get(file), pending.get(ui), routes);
                pending.set(file, slotScript);
                pending.set(ui, casinoUi);
            }
            for (const [file, { ui, ...routes }] of luckyResults) {
                pending.set(file, NS.patchBtaLuckyResult(pending.get(file), routes));
                pending.set(ui, NS.patchBtaCasinoMenuBody(pending.get(ui)));
            }
            for (const [file, { ui, ...routes }] of coinResults) {
                if (!routes['cf.result'] && !routes.you_win && !routes.you_lose && !routes.pays_x && !routes.balance) continue;
                pending.set(file, NS.patchBtaCoinResult(pending.get(file), routes));
                pending.set(ui, NS.patchBtaCasinoMenuBody(pending.get(ui)));
            }
            for (const [file, buttons] of amountButtons) {
                const site = buttons[0][0], folder = file.slice(0,-site.file.length);
                const script = pending.get(file) ?? menuAmountSites.get(folder).get(site);
                pending.set(file, NS.patchBtaMenuAmounts(script, buttons));
            }
            for (const [ui, routes] of menuBalances) pending.set(ui, NS.patchBtaMenuBalances(pending.get(ui), routes));
            for (const [file, {ui,sites}] of roundBodies) {
                const labels = Object.create(null), dictionary = ui.replace(/ui\.js$/,'lang.js');
                for (const words of NS.btaRoundLabels(scriptInfos.get(dictionary).ast,scriptInfos.get(file).ast)) {
                    const owner = words.length === 1 ? file : dictionary;
                    const keys = words.map(word => ctx.dedupe.get('script\u0000'+word));
                    if (keys.some((key,i) => !/^script\.(?:shared|lang)\.str(?:_\d+)?$/.test(key) ||
                        ctx.keyFiles.get(key)?.size !== 1 || !ctx.keyFiles.get(key).has(owner) ||
                        !pending.get(owner)?.includes(JSON.stringify([words[i],key])))) continue;
                    // Old translations sometimes contain whole instructions in
                    // a colour slot. Conflicting labels stay literal.
                    const safe = ({table}) => {
                        const values = keys.map(key => table.get(key));
                        return values.every(v => v && !/[{}%\r\n]|\\n/.test(v)) &&
                            new Set(values.filter((v,i) => v !== words[i])).size <= 1;
                    };
                    if (words.length === 1 && !output.some(x => safe(x) && x.table.get(keys[0]) !== words[0])) continue;
                    const locales = output.filter(safe).map(x => x.locale.toLowerCase());
                    const legacy = output.some(x => x.locale === 'en_US') && output.every(safe);
                    words.forEach((word,i) => { labels[word] = {key:keys[i],locales,legacy}; });
                }
                pending.set(file, NS.patchBtaSharedMenu(pending.get(file),sites,labels));
                pending.set(ui, NS.patchBtaCasinoMenuBody(pending.get(ui)));
            }
            for (const {game,before,ui,menu,rows,hands,anchor} of wagers) {
                const table = output.find(t => t.locale === 'zh_CN')?.table;
                const routes = NS.btaWagerRoutes(rows,input.get('zh_CN'),table,uniqueBallLine,hands);
                const script = pending.get(game) || before;
                const patched = NS.patchBtaRouletteTickets(script,anchor,routes,rows);
                if (patched === script) continue;
                pending.set(game,patched);
                pending.set(ui,NS.patchBtaCasinoMenuBody(pending.get(ui) || menu));
            }
            for (const {scripts,hud,display,casinoDict,dictionary,ownsControl} of prompts) {
                const zh = input.get('zh_CN'), entry = output.find(t => t.locale === 'zh_CN');
                if (!entry) continue;
                const clean = s => s?.replace(/\\n/g,'\n').replace(/%([12])\$s/g,(_,n) => '{'+(n-1)+'}');
                const dice = scripts.find(s => s.file === 'games/dice.js');
                const english = input.get('en_US');
                if (convertedScripts.has(casinoDict) && dice && convertedScripts.has(dice.path) &&
                    english?.raw.includes(MARK)) {
                    const code = pending.get(casinoDict) || dictionary;
                    const patched = NS.patchBtaBakedResults(code,dice.before,(key,source) => {
                        if (ctx.entries.has(key) || !ownsControl({key,source})) return;
                        if (!english.map.has(key)) {
                            // A missing English line can be confirmed by the
                            // two separate source copies in the Spanish files.
                            if (!['es_ES','es_MX'].every(locale => {
                                const t = input.get(locale);
                                return t?.raw.includes(MARK) && uniqueBallLine(t,key) && t.map.get(key) === source;
                            })) return;
                        }
                        if (!zh.map.has(key)) return source;
                        const saved = zh.map.get(key);
                        if (entry.table.get(key) !== saved) return;
                        if (!uniqueBallLine(zh,key)) {
                            const copies = zh.raw.split(/\r?\n/).filter(s => s.includes('=') &&
                                s.slice(0,s.indexOf('=')).trim() === key);
                            if (copies.length < 2 || copies.some(s => s !== key+'='+saved)) return;
                        }
                        return clean(saved) || source;
                    });
                    if (patched !== code) pending.set(casinoDict,patched);
                }
                const actions = NS.btaQuickPrompts(dictionary,key => {
                    const v = clean(zh.map.get(key));
                    if (v && uniqueBallLine(zh,key) && v === clean(entry.table.get(key))) return v;
                },({key,source}) => {
                    const stored = input.get('en_US')?.map.get(key) ?? source;
                    return clean(stored) === clean(source) && ownsControl({key,source:stored});
                },n => {
                    const key = 'script.lang.str_'+n;
                    if (!input.get('en_US')?.map.has(key) && uniqueBallLine(zh,key) &&
                        ownsControl({key,source:''})) return clean(zh.map.get(key));
                },convertedScripts.has(casinoDict) && (key => {
                    const en = input.get('en_US'), text = zh.map.get(key);
                    if (!en?.raw.includes(MARK) || !en.map.has(key) || !uniqueBallLine(entry,key) ||
                        entry.table.get(key) !== text || ctx.entries.has(key)) return false;
                    const row = key+'='+text, i = entry.raw.indexOf('\n'+row);
                    return i > entry.raw.indexOf(MARK) && entry.raw.includes(MARK) &&
                        /^(?:\r?\n|\t#|$)/.test(entry.raw.slice(i+1+row.length));
                }));
                if (!actions) continue;
                for (const {path,file,before} of scripts) {
                    const script = pending.get(path) || before;
                    let patched = NS.patchBtaQuickPrompts(script,file,actions);
                    if (patched === script) continue;
                    // A zh-only hand edit may be registered under a
                    // different source in the returned English table.
                    // Carry it into the unique, proven hint instead of
                    // ever taking a translation from that other source.
                    const hint = actions.hint;
                    if (hint?.[3] === 'script.lang.str_579' && patched.includes('function __lfmcQuickBody(')) {
                        const [,,key,prior] = hint, text = zh.map.get(prior);
                        const raw = pending.get(entry.path) ?? entry.raw;
                        const marker = raw.indexOf(MARK), old = key+'='+zh.map.get(key);
                        const owned = k => !ctx.referenced.has(k) && ctx.keyFiles.get(k)?.size === 1 &&
                            ctx.keyFiles.get(k).has(casinoDict) &&
                            ![...input.values()].some(e => e !== zh && e.map.has(k));
                        if (text && text !== zh.map.get('script.lang.str_116') && owned(key) && owned(prior) &&
                            marker >= 0 && uniqueBallLine({raw},key) && zh.raw.split(/\r?\n/).includes(old)) {
                            const next = raw.replace(/^[^\r\n]+/gm,(s,at) =>
                                at > marker && s === old ? key+'='+text : s);
                            if (next !== raw) {
                                pending.set(entry.path,next);
                                // Use the hint's own registration on the
                                // first run as well as on later imports.
                                patched = NS.patchBtaQuickPrompts(script,file,{...actions,hint:null});
                            }
                        }
                    }
                    if (patched === script) continue;
                    if (actions.amount && !script.includes('__lfmcMenuAmount') && patched.includes('__lfmcMenuAmount')) {
                        const raw = pending.get(entry.path) ?? entry.raw;
                        const keys = new Set(Object.values(actions.amount).map(r => r.key));
                        const next = raw.replace(/^(script\.lang\.str_\d+)=([^\r\n]*)/gm, (line,k,s) => {
                            if (!keys.has(k)) return line;
                            const text = zh.map.get(k);
                            return s.startsWith(text) ? k+'='+NS.numberedValue(text,'bta-daily')+s.slice(text.length) : line;
                        });
                        if (next !== raw) pending.set(entry.path,next);
                    }
                    pending.set(path,patched);
                    if (display && patched.includes('function __lfmcQuickWatch(')) {
                        const current = pending.get(hud) || display;
                        const after = NS.patchBtaQuickHud(current);
                        if (current !== after) pending.set(hud,after);
                    }
                }
            }
            // #471. Do not let a wheel promotion or betting rules conceal
            // the rebuild action, replacement warning or cancel button.
            for (const {guide, npc, gameScript} of menus) {
                if (!guide.length) continue;
                const routes = controlRoutes(guide, input, output);
                const code = pending.get(npc) || gameScript;
                const names = new Set(routes.map(row => row[0]));
                if (code && routes.length) pending.set(npc, NS.patchBtaGuideActions(code,names,routes));
            }
            // Write last: menuBalance can restore a saved form before patching it.
            // #469. Imported wheel rules can occupy the zero-bet label. Only
            // guard a unique, retained translation with both odds and equations.
            for (const {casino, fields} of menus) {
                const blocked = [];
                for (const {source, key} of fields) {
                    const locales = output.filter(({locale, table}) => {
                        const entry = input.get(locale), value = entry?.map.get(key);
                        return value && entry.raw.includes(MARK) && uniqueBallLine(entry,key) &&
                            table.get(key) === value && (displacedControls.get(entry)?.get(key) === source ||
                                !value.startsWith('--') && (value.match(/x\d+\b/gi) || []).length >= 2 &&
                                value.split('=').length >= 3);
                    }).map(({locale}) => locale.toLowerCase());
                    if (locales.length) blocked.push([source, locales]);
                }
                if (!blocked.length) continue;
                for (const game of ['shared','dice','cards']) {
                    const path = casino+'games/'+game+'.js', code = pending.get(path);
                    if (code) pending.set(path, NS.patchBtaBetOptions(code, game, blocked));
                }
            }
            for (const [file, fields] of statsForms) pending.set(file, NS.patchBtaCasinoStats(pending.get(file), fields));
            for (const [file, { hud, sites }] of countdowns) {
                const [mission, display] = NS.patchBtaCountdowns(pending.get(file), pending.get(hud), sites);
                pending.set(file, mission);
                pending.set(hud, display);
            }
        };
        const choiceTitles = new Map();
        const writeLanguageMenus = async rp => {
            if (!opt.injectRuntime || opt.splitNewlines || String(opt.scriptLangFields || '').trim()) return;
            const roots = [...pairOf].filter(([,pack]) => pack.root === rp.root);
            if (roots.length !== 1) return;
            const root = roots[0][0], bp = packs.find(p => p.type === 'BP' && p.root === root);
            if (bp?.manifest?.header?.version?.join?.('.') !== '2.7.0') return;
            const peers = packs.filter(p => p.type === 'RP');
            const linked = peers.filter(p => depsOf(bp).includes(uuidOf(p)));
            if (linked.length ? linked.length !== 1 || linked[0] !== rp :
                peers.length !== 1 || packs.filter(p => p.type === 'BP').length !== 1) return;
            const paths = {warfare:'bod/sando/warfare',radio:'bod/sando/lang',
                ball:'ball/i18n',items:'ball/items',core:'ball/core'};
            const files = {};
            for (const [id,name] of Object.entries(paths)) {
                const file = (root ? root+'/' : '')+'scripts/'+name+'.js';
                paths[id] = file;
                if (pending.has(file)) files[id] = pending.get(file);
                else if (convertedScripts.has(file)) files[id] = await fs.readText(file);
            }
            if (!files.warfare && !files.items) return;
            const input = packLangs.get(rp.root);
            const table = lang => {
                const old = input?.get(lang);
                const path = old?.path || (rp.root ? rp.root+'/' : '')+'texts/'+lang+'.lang';
                const raw = pending.get(path) ?? old?.raw ?? '';
                return {raw,map:parseLang(raw),old};
            };
            const zh = table('zh_CN'), en = table('en_US');
            const notes = NS.langNotes(zh.raw,MARK);
            const read = (key,source) => {
                if (!key || authorKeys.has(key) || en.map.get(key) !== source || !uniqueBallLine(en,key) ||
                    [zh,en].some(t => t.old?.map.has(key) && (!uniqueBallLine(t.old,key) ||
                        t.old.map.get(key) !== t.map.get(key))) ||
                    [...packLangs].some(([other,langs]) => other !== rp.root &&
                        [...langs.values()].some(t => t.map.has(key)))) return;
                if (zh.map.has(key) && !uniqueBallLine(zh,key)) return;
                return {value:zh.map.get(key),note:notes.get(key)?.tail};
            };
            const term = (source,notice = false) => {
                const hits = [...en.map].filter(([k,v]) => (notice ? /^script\.lang\.str_\d+$/ : /^script\.i18n\.str_\d+$/).test(k) && v === source);
                if (hits.length === 1) return read(hits[0][0],source)?.value;
            };
            const language = term('Language');
            const patched = NS.patchBtaLanguages(files,read,language === term('Idioma') && language,
                choiceTitles.get(rp.root), term('Language set to English.',true),term('Idioma cambiado a Español.',true));
            for (const [id,script] of Object.entries(patched)) pending.set(paths[id],script);
        };
        const writeBankHistory = (pk, languages) => {
            const sites = bankHistoryByRp.get(pk.root) || [], navigation = navigationByRp.get(pk.root) || [];
            if (!sites.length && !navigation.length) return;
            const input = packLangs.get(pk.root);
            const tables = languages.map(locale => {
                const entry = input.get(locale);
                const path = entry?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${locale}.lang`;
                return [locale, parseLang(pending.get(path) ?? entry?.raw ?? '')];
            });
            const output = navigation.length && tables.map(([locale,table]) => ({locale,table}));
            for (const {path,kind,actions,script,help,people,games,pointFile,aliases,casinoCore,core,paired,stats,board,ui,menu} of navigation) {
                if (people) {
                    const zh = input.get('zh_CN'), en = input.get('en_US');
                    const out = tables.find(([l]) => l === 'zh_CN')?.[1];
                    const sources = tables.find(([l]) => l === 'en_US')?.[1] || en?.map;
                    if (!zh || !out || !sources) continue;
                    const read = (key,source,missing,guide,heading) => {
                        const value = zh.map.get(key);
                        if (sources.get(key) !== source ||
                            key.startsWith('script.') && authorKeys.has(key) ||
                            en?.map.has(key) && (!uniqueBallLine(en,key) || en.map.get(key) !== source) ||
                            [...packLangs].some(([root,langs]) => root !== pk.root &&
                                [...langs.values()].some(t => t.map.has(key)))) return;
                        if (heading && missing && en?.map.get(key) === source && zh.map.has(key) &&
                            !value && uniqueBallLine(zh,key)) return source;
                        if (missing && !zh.map.has(key) && (guide || en?.map.has(key)) && out.get(key) === source) return source;
                        if (guide && value === '' && uniqueBallLine(zh,key) &&
                            out.get(key) === '') return value;
                        if (!value?.trim() || out.get(key) !== value) return;
                        if (uniqueBallLine(zh,key)) return value;
                        // A duplicated, byte-identical old label still reverses
                        // the setting. Never choose among conflicting edits.
                        if (heading && missing || source === 'Block survival pickup' || source === 'Bloquear recoger en supervivencia' ||
                            guide || source === 'Buy chips' || source === 'Comprar fichas' ||
                            source === '1 sandollar = 1 chip value.' || source === '1 sandollar = 1 de valor en fichas.') {
                            const copies = zh.raw.split(/\r?\n/).filter(s => s.includes('=') &&
                                s.slice(0,s.indexOf('=')).trim() === key);
                            if (copies.length > 1 && copies.every(s => s === key+'='+value)) return value;
                        }
                    };
                    const word = (source,keyOnly) => {
                        const hits = [...sources].filter(([k,s]) => /^script\.i18n\.str_\d+$/.test(k) && s === source);
                        if (hits.length === 1) return keyOnly ? hits[0][0] : read(hits[0][0],source);
                    };
                    const pickup = NS.btaPickupLabels(people,read,word);
                    const result = pickup && NS.patchBtaPickup(pending.get(path) || script,
                        pending.get(casinoCore) || core,pickup);
                    if (result) {
                        pending.set(path,result.script);
                        pending.set(casinoCore,result.core);
                    }
                    const cashLabels = NS.btaCashLabels(people,read,word,NS.langNotes(zh.raw,MARK),
                        (key,title) => tables.every(([locale,map]) =>
                            locale === 'zh_CN' || !map.has(key) || map.get(key) === title));
                    const guideLabels = paired && NS.btaGuideLabels(people,
                        (k,s,m) => read(k,toLangValue(s),m,true),word,NS.langNotes(zh.raw,MARK),
                        title => choiceTitles.set(pk.root,title));
                    const cashScripts = (cashLabels || guideLabels) && NS.patchBtaCash(pending.get(path) || script,
                        pending.get(casinoCore) || core,cashLabels,guideLabels);
                    if (cashScripts) {
                        pending.set(path,cashScripts.script);
                        pending.set(casinoCore,cashScripts.core);
                        if (cashScripts.guide?.options.some(row => row[1] === 'guide.body'))
                            pending.set(ui,NS.patchBtaCasinoMenuBody(pending.get(ui) || menu));
                        const current = pending.get(stats) || board;
                        const top = NS.patchBtaGuideTop(current,cashScripts.guide);
                        if (top !== current) pending.set(stats,top);
                        for (const [anchor,key,source,saved] of cashScripts.guide?.keep || []) {
                            const owner = ctx.btaPinnedScriptKeys?.get(anchor);
                            const file = path.replace(/npcs\.js$/,'lang.js');
                            // A later bilingual import can allocate a new key for the
                            // same multiline source. Verify its previous pair as well.
                            const prior = en && [...en.map].filter(([k,v]) => /^script\.lang\.str_\d+$/.test(k) &&
                                v === source && zh.map.get(k) === saved && uniqueBallLine(zh,k) && uniqueBallLine(en,k));
                            if (owner?.file !== file && prior?.length !== 1 ||
                                ctx.keyFiles.get(key)?.size !== 1 || !ctx.keyFiles.get(key).has(file) ||
                                zh.map.has(key) || out.get(key) !== source) continue;
                            const raw = pending.get(zh.path);
                            const marker = raw?.indexOf(MARK);
                            if (!(marker >= 0)) continue;
                            const next = raw.replace(/^(script\.lang\.str_\d+)=([^\r\n]*)$/gm, (line,k,v,at) =>
                                at > marker && k === key && v === source ? k+'='+saved : line);
                            if (next !== raw) pending.set(zh.path,next);
                        }
                    }
                    const restore = (key,value,source) => {
                        const raw = pending.get(zh.path);
                        const marker = raw?.indexOf(MARK);
                        if (!(marker >= 0) || out.get(key) !== value) return;
                        const next = raw.replace(/^(script\.lang\.str_\d+)=([^\r\n]*)$/gm, (line,k,v,at) =>
                            at > marker && k === key && v === value ? k+'='+source : line);
                        if (next !== raw) pending.set(zh.path,next);
                    };
                    const titles = games.length && NS.btaGameTitles(people,
                        (k,s,missing) => read(k,s,missing,false,true),NS.langNotes(zh.raw,MARK),ctx.btaTitleHistory?.get(pk.root),restore);
                    if (titles) for (const {path:target,file,before} of [
                        ...games,{path,file:'npcs.js',before:script},{path:stats,file:'stats.js',before:board}
                    ]) {
                        const current = pending.get(target) || before;
                        const next = NS.patchBtaGameTitles(current,file,titles);
                        if (next !== current) pending.set(target,next);
                    }
                    if (games.length && (board || pending.has(stats))) {
                        const current = pending.get(stats) || board;
                        const next = NS.patchBtaRankTitles(current,people,
                            (key,source,missing) => read(key,source,missing,false,true),titles);
                        if (next !== current) pending.set(stats,next);
                    }
                    const roles = NS.btaCasinoPeople(people,read,word,aliases);
                    if (roles) {
                        pending.set(path,NS.patchBtaCasinoPeople(pending.get(path) || script,roles));
                        const code = pending.get(pointFile);
                        if (code && roles.points.length)
                            pending.set(pointFile,NS.patchBtaPeoplePoints(code,roles.points));
                    }
                    continue;
                }
                if (help) {
                    const routes = controlRoutes(actions,input,output,'help');
                    if (routes.length) pending.set(path,NS.patchBtaHelp(pending.get(path) || script,kind,routes));
                    continue;
                }
                const routes = controlRoutes(actions, input, output, true);
                if (routes.length) pending.set(path, NS.patchBtaNavigation(pending.get(path) || script,kind,routes));
            }
            for (const { bank, history } of sites) {
                const routes = { en: [], es: [] };
                for (const { lang, kind, key, source } of history) {
                    const localized = ([locale, table]) => {
                        const value = input.get(locale)?.map.get(key);
                        return value?.trim() && value !== source && !/[\r\n]|\\n|~LINEBREAK~/.test(value) && value === table.get(key);
                    };
                    const locales = tables.filter(localized).map(([locale]) => locale.toLowerCase());
                    if (!locales.length) continue;
                    const legacy = languages.includes('en_US') &&
                        tables.every(entry => localized(entry) || entry[1].get(key) === source);
                    routes[lang].push([kind, { key, locales, legacy }]);
                }
                if (routes.en.length || routes.es.length) pending.set(bank, NS.patchBtaBankHistory(pending.get(bank), routes));
            }
        };
        const writePaytable = (pk, languages) => {
            const sites = paytableByRp.get(pk.root);
            if (!sites) return;
            const input = packLangs.get(pk.root);
            const tables = languages.map(locale => {
                const entry = input.get(locale);
                const path = entry?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${locale}.lang`;
                return [locale, parseLang(pending.get(path) ?? entry?.raw ?? '')];
            });
            for (const { slots, casinoCore, symbols, notes, mega } of sites) {
                const labelRoute = ({ key, source }) => {
                    const localized = ([locale, table]) => {
                        const value = input.get(locale)?.map.get(key);
                        return value?.trim() && value !== source && !/[\r\n]|\\n|~LINEBREAK~/.test(value) &&
                            value === table.get(key);
                    };
                    const locales = tables.filter(localized).map(([locale]) => locale.toLowerCase());
                    if (!locales.length) return null;
                    const legacy = languages.includes('en_US') &&
                        tables.every(entry => localized(entry) || entry[1].get(key) === source);
                    return { key, locales, legacy };
                };
                const routes = { en: {}, es: {} };
                for (const symbol of symbols) {
                    const route = labelRoute(symbol);
                    if (route) routes[symbol.lang][symbol.id] = route;
                }
                const megaRoute = mega && labelRoute(mega);
                const noteRoutes = { bonus: {}, wild: {}, jackpot: {} };
                for (const note of notes) {
                    const { lang, key, source, kind, style } = note;
                    const normalize = value => NS.numberedValue(value, style);
                    const author = normalize(source);
                    const localized = ([locale, table]) => {
                        const value = input.get(locale)?.map.get(key);
                        return value && validNumberedLine(value, note) && normalize(value) !== author &&
                            normalize(value) === table.get(key);
                    };
                    const locales = tables.filter(localized).map(([locale]) => locale.toLowerCase());
                    if (!locales.length) continue;
                    const legacy = languages.includes('en_US') && tables.every(entry => localized(entry) ||
                        normalize(entry[1].get(key) || '') === author);
                    noteRoutes[kind][lang] = { key, locales, legacy };
                }
                if (!megaRoute && !Object.keys(routes.en).length && !Object.keys(routes.es).length && Object.values(noteRoutes).every(group => !Object.keys(group).length)) continue;
                const [patchedSlots, patchedCore] = NS.patchBtaPaytable(pending.get(slots), pending.get(casinoCore), routes, noteRoutes, megaRoute);
                pending.set(slots, patchedSlots);
                pending.set(casinoCore, patchedCore);
            }
        };
        const writeZoneEntry = (pk, languages) => {
            const sites = zoneEntryByRp.get(pk.root);
            if (!sites) return;
            const input = packLangs.get(pk.root);
            const tables = languages.map(locale => {
                const entry = input.get(locale);
                const path = entry?.path ?? (pk.root ? pk.root + '/' : '') + `texts/${locale}.lang`;
                const seen = new Set(), duplicates = new Set();
                for (const match of (entry?.raw || '').matchAll(/^\s*(script\.(?:index|i18n)\.str_\d+)\s*=/gm)) {
                    if (seen.has(match[1])) duplicates.add(match[1]);
                    seen.add(match[1]);
                }
                return [locale, parseLang(pending.get(path) ?? entry?.raw ?? ''), duplicates];
            });
            for (const { index, zones } of sites) {
                const routes = {};
                for (const { kind, lang, key, source } of zones) {
                    const localized = ([locale, table, duplicates]) => {
                        if (duplicates.has(key)) return false;
                        const map = input.get(locale)?.map;
                        // Older FULL tables have a coloured death message in the casino slot.
                        if (kind !== 'safe' && map?.get('script.index.str_6')?.startsWith('§4§l')) return false;
                        const value = map?.get(key);
                        return value?.trim() && value !== source && !/[\r\n]|\\n|~LINEBREAK~/.test(value) && value === table.get(key);
                    };
                    const locales = tables.filter(localized).map(([locale]) => locale.toLowerCase());
                    if (!locales.length) continue;
                    const legacy = languages.includes('en_US') &&
                        tables.every(entry => localized(entry) || entry[1].get(key) === source);
                    (routes[kind] ??= {})[lang] = { key, locales, legacy };
                }
                if (Object.keys(routes).length) pending.set(index, NS.patchBtaZoneEntry(pending.get(index), routes));
            }
        };
        const existingUntranslated = new Map();   // 键 → { value, file, langs }
        const writeLangs = (pk, entries, isRP) => {
            const numberedKeys = numberedByRp.get(pk.root);
            const walletAliases = walletAliasesByRp.get(pk.root);
            const soldierKeys = soldierFormByRp.get(pk.root);
            const junk = junkByPack.get(pk.root) || new Set();
            const stock = vanillaByRp.get(pk.root);
            const langs = packLangs.get(pk.root) || new Map();
            const texts = pk.root ? `${pk.root}/texts` : 'texts';
            // 脚本多语言表里的语言：只算写进这个包的键
            const ownTableLangs = new Set();
            if (isRP) for (const k of entries.keys()) { const t = ctx.translations.get(k); if (t) for (const l of t.keys()) ownTableLangs.add(l); }
            for (const k of soldierKeys || []) for (const lang of ctx.translations.get(k).keys()) ownTableLangs.add(lang);
            const langSet = new Set([...langs.keys(), ...opt.targetLangs, sourceLang, 'en_US', ...ownTableLangs]);
            // 补全用：本包已有的所有键
            const fillFrom = (key) => {
                for (const l of [sourceLang, 'en_US', ...langs.keys()]) {
                    const e = langs.get(l);
                    if (e && e.map.has(key)) return e.map.get(key);
                }
                return null;
            };
            // 补全时带上源语言文件里的注释（所在分节、行尾说明），并按源语言里的顺序排
            const noteSrcs = [...new Set([sourceLang, 'en_US', ...langs.keys()])].map(l => langs.get(l)).filter(Boolean).map(e => NS.langNotes(e.raw, MARK));
            const noteOf = (k) => { for (const n of noteSrcs) if (n.has(k)) return n.get(k); return null; };
            const orderOf = new Map();
            for (const n of noteSrcs) for (const k of n.keys()) if (!orderOf.has(k)) orderOf.set(k, orderOf.size);
            const fmtFilled = (lines) => {
                const rows = lines.map((line, i) => { const k = line.slice(0, line.indexOf('=')).trim(); return { line, k, i, o: orderOf.has(k) ? orderOf.get(k) : Infinity, n: noteOf(k) }; });
                rows.sort((a, b) => (a.o - b.o) || (a.i - b.i));
                const out = [];
                let sec = null;
                for (const r of rows) {
                    const s = r.n && r.n.section;
                    if (s && s !== sec) out.push(s);
                    sec = s || sec;
                    out.push(r.n && r.n.tail && !r.line.includes(r.n.tail) ? r.line + r.n.tail : r.line);
                }
                return out.join('\n');
            };
            const allExistingKeys = new Set();
            for (const e of langs.values()) for (const k of e.map.keys()) allExistingKeys.add(k);
            const written = [];
            for (const lang of langSet) {
                const e = langs.get(lang);
                const map = e ? e.map : new Map();
                // 同一名称的另一种写法（item.x / item.x.name）：这个语言已有沿用的键 → 删掉；没有 → 改名成沿用的键（保留译文）
                let aliasN = 0, aliasRaw = null;
                const aliasOf = (k) => { const o = ctx.nameAliases.get(k); return o && entries.has(o) && !entries.has(k) && !ctx.referenced.has(k) ? o : null; };
                if (e && ctx.nameAliases.size) {
                    const seen = new Set(map.keys());
                    const out = [];
                    for (const line of e.raw.split('\n')) {
                        const t = line.trimStart(), eq = line.indexOf('=');
                        const o = t && !t.startsWith('#') && eq > 0 ? aliasOf(line.slice(0, eq).trim()) : null;
                        if (!o) { out.push(line); continue; }
                        aliasN++;
                        if (seen.has(o)) continue;
                        seen.add(o); map.set(o, line.slice(eq + 1));
                        out.push(`${o}=${line.slice(eq + 1)}`);
                    }
                    aliasRaw = out.join('\n');
                }
                // 改了名的键（%item.ntk:x.text → %item.ntk.x.text）：没有新键的语言照抄旧键的值
                let copyN = 0;
                if (e && ctx.keyCopies.size) {
                    const extra = [];
                    for (const [nk, ok] of ctx.keyCopies) if (map.has(ok) && !map.has(nk)) { map.set(nk, map.get(ok)); extra.push(`${nk}=${map.get(ok)}`); }
                    copyN = extra.length;
                    if (extra.length) aliasRaw = (aliasRaw != null ? aliasRaw : e.raw).replace(/\s*$/, '\n') + extra.join('\n') + '\n';
                }
                const added = [];
                for (const [k, v] of entries) {
                    if (map.has(k) || junk.has(k)) continue;
                    // #172: RawMessage cannot slice a client translation. Derive a separate
                    // per-locale list preview, never shorten the detail key or an edited preview.
                    const preview = ctx.achievementPreviews?.get(k);
                    if (preview) {
                        const full = map.get(preview.fullKey);
                        const text = full && full !== toLangValue(preview.source) ? full : map.get(preview.firstKey);
                        const first = text?.split(/\\n|\r?\n/)[0];
                        if (first) {
                            added.push(`${k}=${first.length > 30 ? first.slice(0, 29) + '…' : first}`);
                            continue;
                        }
                    }
                    // 脚本自带的多语言表里有这种语言的译文 → 直接使用
                    const tr = ctx.translations.get(k);
                    added.push(`${k}=${numberedLangValue(k, toLangValue(tr && tr.has(lang) ? tr.get(lang) : v))}`);
                }
                // #498：复用整张指南后，关闭补全也要保留从该脚本提取的原文。
                if (!opt.fillMissing && isRP && ctx.gearGuide?.root === pk.root &&
                    (lang === 'en_US' || lang === sourceLang || opt.targetLangs.includes(lang))) {
                    for (const [key, value] of ctx.gearGuide.slots) {
                        if (ctx.claimed.has(key) && !map.has(key) && !entries.has(key) && !junk.has(key))
                            added.push(key + '=' + value);
                    }
                }
                const filled = [];
                if (opt.fillMissing && isRP) {
                    for (const k of allExistingKeys) {
                        if (map.has(k) || entries.has(k) || junk.has(k) || aliasOf(k)) continue;
                        if (ctx.hiddenKeys.has(k) && !displayedItems.get(pk)?.has(k)) continue;
                        if (indexedOnly.has(k) || ctx.commandHistory?.has(k)) continue;   // 词库行和待核对的旧稿不复制到其他语言
                        if (shopCatalogsByRp.has(pk) && k.endsWith(shopAliasSuffix) && !authorKeys.has(k)) continue;
                        if (walletAliases?.has(k)) continue;
                        // #422: regenerate these display-only keys after language
                        // output. A hand-written row remains a normal translation.
                        if (ballAliasesByRp.get(pk.root)?.has(k) && noteOf(k)?.tail === '\t# LFMC selection fallback') continue;
                        if (combatByRp.has(pk.root) && combatAliases.has(k) && !authorKeys.has(k)) continue;
                        if (skillHuds.has(pk.root) && k.startsWith('script.player_lifecycle.lfmc_roll_') && !authorKeys.has(k)) continue;
                        if (welcomeByRp.get(pk.root)?.aliases.has(k)) continue;
                        const soldierBase = /^(.*)\.lfmc_form_(?:en|es)$/.exec(k)?.[1];
                        if (soldierKeys?.has(soldierBase) && !authorKeys.has(k)) continue;
                        // Reused form keys still have author-localized values for missing locales.
                        const authored = soldierKeys?.has(k) || ctx.trackerKeys?.has(k) ||
                            ctx.enchantLocales.some(g => ctx.keyFiles.get(k)?.has(g.en))
                            ? ctx.translations.get(k)?.get(lang) : undefined;
                        // #498：仅有多份译稿时，不能用先读到的译文补写本书的英文。
                        const source = ctx.gearGuide?.root === pk.root && ctx.claimed.has(k) &&
                            (lang === 'en_US' || sourceLang === 'en_US') ? ctx.gearGuide.slots.get(k) : undefined;
                        const v = authored == null ? (source ?? fillFrom(k)) : toLangValue(authored);
                        if (authored == null && lang !== 'en_US' && stock?.get(k) === v) continue;
                        if (v != null) {
                            const value = numberedKeys?.has(k) ? numberedLangValue(k, v) : v;
                            filled.push(`${k}=${value}`);
                            if (authored != null) continue;
                            // 包里原有、但这个语言还没有译文的键：也放进翻译表，不然只翻新提取的会漏掉它们
                            if (!existingUntranslated.has(k)) existingUntranslated.set(k, { value, file: `${pk.root ? pk.root + "/" : ""}texts/${lang}.lang`, langs: new Set() });
                            existingUntranslated.get(k).langs.add(lang);
                        }
                    }
                }
                // 包里原有、目标语言的值和源语言一字不差（作者直接复制了英文）的句子：也是没翻译，
                // 移到“待翻译”段并列入翻译表，不然只会翻新提取的
                const sameMoved = new Set();
                if (opt.fillMissing && isRP && e && lang !== sourceLang) {
                    const srcE = langs.get(sourceLang) || langs.get('en_US');
                    if (srcE && srcE !== e) for (const [k, v] of e.map) {
                        if (entries.has(k) || ctx.prevKeys.has(k) || ctx.hiddenKeys.has(k) || junk.has(k) || aliasOf(k)) continue;
                        if (stock?.get(k) === v || !srcE.map.has(k) || srcE.map.get(k) !== v) continue;
                        if (!/\p{L}{2,}[^\p{L}]+\p{L}{2,}/u.test(NS.stripFormatting(String(v).replace(/\\n/g, ' ')))) continue;
                        sameMoved.add(k);
                        filled.push(`${k}=${v}`);
                        if (!existingUntranslated.has(k)) existingUntranslated.set(k, { value: v, file: `${pk.root ? pk.root + "/" : ""}texts/${lang}.lang`, langs: new Set() });
                        existingUntranslated.get(k).langs.add(lang);
                    }
                }
                // 已有译文里 %1$s 和 %s 混用（游戏会显示成 “%3”）→ 自动改成全部带序号
                let raw = e ? (aliasRaw != null ? aliasRaw : e.raw) : '';
                let fixedN = 0;
                if (e) raw = raw.replace(/^([^#\s=][^=\r\n]*=)([^\r\n]*)$/gm, (line, k, v) => {
                    // 不修正待核对的原稿。已验证的行在下方按参数身份和注释边界写回。
                    const key = k.slice(0, -1).trim();
                    if (stock?.has(key) && stock.get(key) === map.get(key)) return line;
                    if (ctx.commandHistory?.has(key) || ctx.sourceOverride.get(key)?.commandValues) return line;
                    const f = fixMixedPlaceholders(v);
                    if (f == null || f === v) return line;
                    fixedN++;
                    ctx.warn(`${e.path}: ${k.slice(0, -1)} 混用了 %1$s 和 %s，已改为 ${f}`);
                    return k + f;
                });
                // 沿用的默认名称键：值还是旧原文的语言（源语言、还没翻译的）换成 display_name 的新原文
                let overN = 0;
                if (e && ctx.sourceOverride.size) raw = raw.replace(/^([ \t]*[^#\s=][^=\r\n]*)=([^\r\n]*)$/gm, (line, k, v) => {
                    const o = ctx.sourceOverride.get(k.trim());
                    if (!o || !entries.has(k.trim())) return line;
                    if (o.kingdom) {
                        // 旧版把英文原文复制给所有语言。只替换标记区内仍为该原文的行。
                        const text = o.kingdom.get(lang);
                        if (!text || authorKeys.has(k.trim()) || v !== toLangValue(o.value) || text === o.value) return line;
                        overN++;
                        return k + '=' + toLangValue(text);
                    }
                    if (o.commandValues) {
                        const at = v.search(/##|\t#/);
                        const text = at < 0 ? v : v.slice(0, at);
                        if (!o.commandValues.has(text)) return line;
                        overN++;
                        return k + '=' + o.commandValues.get(text) + v.slice(text.length);
                    }
                    if (/^[ \t]/.test(k)) return line;  // 其他类型的行仍按原来的边界处理
                    if (o.oldLabels && (authorKeys.has(k.trim()) || o.oldLabels.get(lang) !== v)) return line;
                    const nv = toLangValue(o.value);
                    if (v === nv) return line;
                    // 只替换还是旧原文的（源语言、还没翻译的语言）；已经翻好的译文保留
                    if (!o.olds.some(x => toLangValue(x) === v || x === v)) return line;
                    overN++;
                    return `${k}=${nv}`;
                });
                let tagN = 0;
                // 界面标识移到译文外以后：旧值开头的 "dingUI:quota_blue§z" 去掉
                if (e && ctx.tagStrip.size) raw = raw.replace(/^([^#\s=][^=\r\n]*)=([^\r\n]*)$/gm, (line, k, v) => {
                    const t = ctx.tagStrip.get(k.trim());
                    if (!t || !entries.has(k.trim()) || !v.startsWith(t)) return line;
                    // #203: keep malformed multi-part values intact on repeated imports.
                    if (/^[\w.-]+:[\w.-]+\|$/.test(t) && v.slice(t.length).includes('|')) return line;
                    tagN++;
                    return `${k}=${v.slice(t.length)}`;
                });
                let numberedN = 0;
                if (e && numberedKeys) raw = raw.replace(/^([^#\s=][^=\r\n]*)=([^\r\n]*)$/gm, (line, key, value) => {
                    const k = key.trim();
                    if (!numberedKeys.has(k)) return line;
                    const commentAt = value.search(/##|\t#/);
                    const text = commentAt < 0 ? value : value.slice(0, commentAt);
                    const next = numberedLangValue(k, text);
                    if (next === text) return line;
                    numberedN++;
                    return key + '=' + next + (commentAt < 0 ? '' : value.slice(commentAt));
                });
                let junkN = 0;
                if (e && (junk.size || sameMoved.size)) raw = raw.split('\n').filter((line) => {
                    const t = line.trimStart();
                    if (!t || t.startsWith('#')) return true;
                    const eq = line.indexOf('=');
                    if (eq <= 0) return true;
                    const k = line.slice(0, eq).trim();
                    if (sameMoved.has(k)) return false;
                    if (!junk.has(k)) return true;
                    junkN++;
                    return false;
                }).join('\n');
                const otherChanges = added.length || filled.length || fixedN || junkN || overN || aliasN || tagN || copyN;
                if (!otherChanges && !numberedN) {
                    if (e) {
                        const updated = isRP ? trackerNames(raw,lang,ctx,map) : raw;
                        if (updated !== raw) pending.set(e.path,updated);
                        written.push(lang);
                    }
                    continue;
                }
                // #439：词表的尾空格有意义。去掉后，重导时可能把手改的最后一个值认成原版副本。
                let out = e ? raw : '';
                if (e && otherChanges) out = raw.replace(stock ? /\n?$/ : /\s*$/, '\n');
                if (added.length) out += `\n${MARK} 自动提取（源语言 ${sourceLang}${lang === sourceLang ? '' : '，待翻译'}）\n${added.join('\n')}\n`;
                if (filled.length) out += `\n${FILL_MARK}\n${fmtFilled(filled)}\n`;
                const path = e ? e.path : `${texts}/${lang}.lang`;
                pending.set(path, isRP ? trackerNames(out,lang,ctx,map) : out);
                written.push(lang);
                log(`[lang] ${path}：新增 ${added.length}${filled.length ? `，补全 ${filled.length}` : ''}${fixedN + numberedN ? `，修正占位符 ${fixedN + numberedN}` : ''}${junkN ? `，删除无效条目 ${junkN}` : ''}${overN ? `，名称按 display_name 更新 ${overN}` : ''}${aliasN ? `，合并重复名称键 ${aliasN}` : ''}${tagN ? `，界面标识移出译文 ${tagN}` : ''}`);
            }
            return written;
        };

        const tableLangs = new Set();
        for (const m of ctx.translations.values()) for (const l of m.keys()) tableLangs.add(l);
        if (tableLangs.size) log(`脚本自带的多语言表包含：${[...tableLangs].join(', ')}，已写入对应语言文件`);
        const newEntries = new Map([...ctx.entries].map(([k, e]) => [k, e.value]));
        const entriesByRp = new Map();
        for (const [k, v] of newEntries) for (const rp of rpTargets(k)) {
            if (!entriesByRp.has(rp.root)) entriesByRp.set(rp.root, new Map());
            entriesByRp.get(rp.root).set(k, v);
        }
        for (const pk of packs) {
            const own = ctx.packEntries.get(pk.root) || new Map();
            let entries;
            if (pk.type === 'RP') entries = new Map([...(entriesByRp.get(pk.root) || []), ...own]);
            else entries = own;
            // 完整旧稿可没有新增条目，仍须登记原包清单中缺少的语言。
            if (!entries.size && pk.root !== ctx.gearGuide?.root && !(pk.type === 'RP' && opt.fillMissing) && !junkByPack.has(pk.root) && !numberedByRp.has(pk.root)) continue;
            // lang 里已有 pack.name / pack.description，但 manifest 写的是文字（游戏显示的是 manifest）：
            // 以 manifest 为准，删掉各语言里原来的这一行，按 manifest 原文重新写入（其他语言列为待翻译）
            const langs = packLangs.get(pk.root);
            for (const [k, v] of own) {
                if (!langs || !(ctx.manifestHard && ctx.manifestHard.has(`${pk.root}\u0000${k}`))) continue;
                if (prevKeys.has(k)) continue;   // 上次转换写进去的（放回的译文 lang）：保留译文
                let dropped = 0;
                for (const e of langs.values()) {
                    if (!e.map.has(k)) continue;
                    e.map.delete(k);
                    e.raw = e.raw.split('\n').filter(line => { const t = line.trimStart(), eq = line.indexOf('='); return !(t && !t.startsWith('#') && eq > 0 && line.slice(0, eq).trim() === k); }).join('\n');
                    dropped++;
                }
                if (dropped) ctx.warn(`${pk.manifestPath}: manifest 里直接写了${k === 'pack.name' ? '包名' : '简介'}「${v}」，lang 里另有 ${k}，以 manifest 为准，已删掉 ${dropped} 个语言里原来的 ${k}`);
            }
            const written = writeLangs(pk, entries, pk.type === 'RP');
            if (pk.type === 'RP') {
                writeSoldierFallbacks(pk, written);
                writeShopNames(pk, written);
                writeWalletNames(pk, written);
                writeCombatNames(pk, written);
                writeSkillHud(pk, written);
                writeWelcomeFrames(pk, written);
                writeSingleSlotSites(pk, written);
                // Map the paytable body before adapting its title.
                writePaytable(pk, written);
                writeBankHistory(pk, written);
                writeZoneEntry(pk, written);
                await writeLanguageMenus(pk);
                if (opt.fillMissing) await fillSubpackTexts(fs, pending, pk, packOf, sourceLang, opt.targetLangs, ctx);
            }
            if (written.length) await writeLanguagesJson(fs, pending, pk.root, written);
        }
        for (const pk of packs) {
            if (pk.type !== 'BP' && pk.type !== 'world') continue;
            await NS.fillManifestTexts(fs, pending, pk.root, pk.manifest.header, opt, ctx);
        }

        // #463. Write only an exact fallback in the marked Chinese output.
        // Check final registrations and owners after script processing.
        for (const field of wheelHistory) {
            const {wheel,casinoDictionary,zh,peer,old,en,es,offset,value,local,unique} = field;
            const script = pending.get(casinoDictionary), shared = pending.get(wheel);
            const route = name => ctx.dedupe.get('script\u0000'+name);
            const key = route(es), start = Number(/^script\.lang\.str_(\d+)$/.exec(route('Azul'))?.[1]);
            const owns = k => local(k) && ctx.keyFiles.get(k)?.size === 1 && ctx.keyFiles.get(k).has(casinoDictionary);
            if (![en,es,'Azul','Dorado'].every(name => owns(route(name)) &&
                script?.includes(JSON.stringify([name,route(name)]))) ||
                !/\b\w+\.T\(t\(pp, 'col\.' \+ W\.colors\[c\]\)\)/.test(shared)) continue;
            if (opt._alignDry) { field.verified = true; continue; }
            if (route(en) !== peer || !owns(old) || !(start > 571) || key !== 'script.lang.str_'+(start+offset) ||
                route('Dorado') !== 'script.lang.str_'+(start+4) ||
                zh.map.has(key) && (!unique(key) || zh.map.get(key) !== es)) continue;
            const raw = pending.get(zh.path) ?? zh.raw, marker = raw.indexOf(MARK);
            if (marker < 0) continue;
            const out = raw.replace(/^(script\.lang\.str_\d+)=([^\r\n]*)$/gm, (line,k,text,at) =>
                at > marker && k === key && text === es ? k+'='+value : line);
            if (out !== raw) pending.set(zh.path,out);
        }

        if (opt.injectRuntime) for (const book of books) {
            const resource = pairOf.get(packOf(book.file)?.root);
            const input = resource && packLangs.get(resource.root);
            if (input) NS.bindAckBook(book, ctx, pending, input, bakeOf);
        }

        for (const [file, runtime] of soldierFormScripts) {
            const resource = pairOf.get(packOf(file)?.root);
            const routes = resource && soldierRoutes.get(resource.root);
            if (!routes?.length) continue;
            const marker = '// ---- end i18n runtime ----';
            const noCommander = noCommanderByRp.get(resource.root);
            const registration = noCommander?.file === file && routes.some(([key]) => key === noCommanderKey)
                ? `${runtime}.regForm(${JSON.stringify([[noCommanderKey, noCommanderKey, [...noCommander.authored.values()]]])});\n` : '';
            pending.set(file, pending.get(file).replace(marker, () => `${registration}${runtime}.regFormLocales(${JSON.stringify(routes)});\n${marker}`));
        }

        // ---------------- 9. 写回 ----------------
        for (const [p, c] of pending) fs.writeText(p, c);

        // ---------------- 10. 翻译工作包 ----------------
        // #436：旧稿按原表的整套编号回填。只给译者列出新增或仍缺目标列的行。
        if (ctx.kingdomGroups) {
            const targets = opt.targetLangs.filter(lang => lang !== sourceLang);
            for (const [key,row] of ctx.entries) {
                if (ctx.kingdomGroups.has(row.file) && ctx.claimed.has(key) && targets.length &&
                    targets.every(lang => keyLangs.get(key)?.has(lang))) ctx.entries.delete(key);
            }
        }
        if (ctx.manualNames) ctx.untranslatable.push(...ctx.manualNames);
        const trLangs = [...new Set([...ctx.translations.values()].flatMap(m => [...m.keys()]))];
        const rows = [['key', 'source_text', 'file', 'type', ...trLangs.map(l => `existing_${l}`)]];
        for (const [k, e] of ctx.entries) {
            const tr = ctx.translations.get(k);
            rows.push([k, numberedLangValue(k, e.value), e.file, e.kind, ...trLangs.map(l => numberedLangValue(k, (tr && tr.get(l)) || ''))]);
        }
        for (const [rootDir, m] of ctx.packEntries) for (const [k, v] of m) rows.push([k, v, rootDir + '/manifest.json', 'manifest', ...trLangs.map(() => '')]);
        for (const [k, x] of existingUntranslated) if (!ctx.entries.has(k)) rows.push([k, NS.fromLangValue ? NS.fromLangValue(x.value) : x.value, x.file, 'existing', ...trLangs.map(() => '')]);
        if (existingUntranslated.size) log(`[lang] 包里原有的 ${existingUntranslated.size} 个键在目标语言里还没有译文（缺少的已先填入原文，和原文一字不差的移到待翻译段），一并列入翻译表`, 'warn');
        const stringsCsv = '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
        // 附加包里的结构：转换后可在编辑器里手动修改（用合并前的逐条列表）
        const structureSession = NS.makeAddonStructureSession ? NS.makeAddonStructureSession(ctx, opt) : null;
        // 同一文件、同一位置、同一文字只列一次（结构里堆叠的实体、交易表里重复的物品等），记录出现次数；
        // 带 ref 的合并后所有 ref 用 ; 连接，导入时一起写回
        {
            const seen = new Map();
            const merged = [];
            for (const u of ctx.untranslatable) {
                const k = `${u.file}\u0000${u.where}\u0000${u.text}`;
                if (seen.has(k)) { const f = seen.get(k); f.count++; if (u.ref) f.refs.push(u.ref); }
                else { const f = { ...u, count: 1, refs: u.ref ? [u.ref] : [] }; seen.set(k, f); merged.push(f); }
            }
            ctx.untranslatable = merged;
        }
        // 文件里的条目（战利品表 set_name、脚本 nameTag、say 命令……）：ref = F|序号，可在编辑器里改或导入翻译表写回
        ctx.untranslatable.forEach((u, i) => { if (!u.refs.length) u.refs.push(`F|${i}`); });
        const manualSession = makeAddonManualSession(ctx.untranslatable, structureSession);
        // 结构里的条目带 ref：在 translation 列填译文后可在编辑器里“导入翻译表”写回结构
        const untrRows = [['ref', 'file', 'where', 'text', 'reason', 'count', 'translation'], ...ctx.untranslatable.map(u => [u.refs.join(';'), u.file, u.where, u.text, u.reason, u.count, u.summonFixed ?? ''])];
        const untranslatableCsv = '﻿' + untrRows.map(r => r.map(csvCell).join(',')).join('\r\n');
        // 玩家输入匹配表：按内部标记 / 回答汇总，列出已支持的语言，留空列给要补充的语言
        let inputCsv = null;
        if (ctx.inputTables.length) {
            const want = [...new Set([...opt.targetLangs, sourceLang, 'en_US', ...tableLangs])];
            const merged = new Map();
            for (const r of ctx.inputTables) {
                const id = `${r.kind}\u0000${r.stage || ''}\u0000${r.kind === '触发' ? r.answer || r.regex : r.target}`;
                if (!merged.has(id)) merged.set(id, { ...r, phrases: [], keywords: [], langs: new Set(), regex: [], files: new Set() });
                const m = merged.get(id);
                m.phrases.push(...r.phrases); m.keywords.push(...r.keywords);
                r.langs.forEach(l => m.langs.add(l)); if (r.regex) m.regex.push(r.regex); m.files.add(r.file);
            }
            const head = ['type', 'maps_to', 'answer_key', 'phrases_now', 'keywords_now', 'languages_now', 'missing_languages', 'regex', 'file',
                ...want.map(l => `add_${l}`)];
            const staged = ctx.inputTables.some(r => r.stage);
            if (staged) head.push('input_stage');
            const lines = [head];
            for (const m of merged.values()) {
                const answerKey = m.answer ? (ctx.dedupe.get('script\u0000' + m.answer) || '') : '';
                const missing = want.filter(l => !m.langs.has(l));
                lines.push([m.kind, m.target || m.answer.slice(0, 60), answerKey, [...new Set(m.phrases)].join(' | '),
                    [...new Set(m.keywords)].join(' | '), [...m.langs].join(' '), missing.join(' '), m.regex.join(' '),
                    [...m.files].join(' '), ...want.map(() => ''), ...(staged ? [m.stage || ''] : [])]);
            }
            inputCsv = '\ufeff' + lines.map(r => r.map(csvCell).join(',')).join('\r\n');
            log(`玩家输入匹配（聊天关键词/正则）${merged.size} 组：游戏不会翻译玩家输入，已导出到翻译表 input_aliases.csv，可按语言补充说法`, 'warn');
        }
        const sourceLangFile = [...ctx.entries].map(([k, e]) => `${k}=${numberedLangValue(k, toLangValue(e.value))}`).join('\n') + '\n'
            + (existingUntranslated.size ? '\n## 包里原有、目标语言还没有译文的条目\n' + [...existingUntranslated].filter(([k]) => !ctx.entries.has(k)).map(([k, x]) => `${k}=${x.value}`).join('\n') + '\n' : '');

        const summary = {
            packs: packs.map(p => ({ root: p.root, type: p.type })),
            processedFiles: processed,
            newKeys: ctx.entries.size,
            packKeys: [...ctx.packEntries.values()].reduce((a, m) => a + m.size, 0),
            placeholders: placeholders.length,
            untranslatable: ctx.untranslatable.length,
            warnings: ctx.warnings,
            missingRefs,
            inputGroups: ctx.inputTables.length,
            sourceLang,
            createdRP: createdRP ? createdRP.root : null,
            createdRPs: createdRPs.map(p => ({ root: p.root, uuid: p.manifest.header.uuid })),
            restructured,
            minVersion,
            packVersions,
        };
        const alignPlan = opt._alignDry ? NS.alignSeries(ctx) : undefined;
        const langSlots = alignPlan?.get('script.lang.str');
        if (langSlots && wheelHistory.length) {
            // #463. Translated rows lose their exact source matches. Confirm
            // their neighbours, then consume the same vacant ordinal as an
            // unmatched paragraph so subsequent edits keep their numbers.
            const rows = ctx.seriesLog.get('script.lang.str');
            for (const {casinoDictionary,zh,peer,en,es,offset,unique,verified} of wheelHistory) {
                if (!verified) continue;
                const owner = source => rows.find(r => r.file === casinoDictionary && r.text === source);
                const english = owner(en), target = owner(es);
                if (!english || (english.exact || langSlots.get(english.j)) !== peer ||
                    !target || target.exact || langSlots.has(target.j)) continue;
                const start = Number(/^script\.lang\.str_(\d+)$/.exec(owner('Azul')?.exact)?.[1]);
                const id = i => 'script.lang.str_'+(start+i);
                const anchor = (source,i) => owner(source)?.exact === id(i) && unique(id(i));
                if (!(start > 571) || !unique(id(0)) || !anchor('Dorado',4) || !(anchor('Naranja',3) ||
                    anchor('§7Color = premio:',-1) && anchor('Negro',5))) continue;
                const key = id(offset), edit = zh.map.get(key);
                if (!unique(key) || !hasCJK(edit) || /[%{}\\\r\n]/.test(edit) || rows.some(r => r.exact === key) ||
                    [...langSlots.values()].includes(key)) continue;
                langSlots.set(target.j,{paragraph:key});
            }
        }
        return {
            _alignPlan: alignPlan,
            ctx, summary, structureSession, manualSession,
            workbook: {
                'strings.csv': stringsCsv,
                'untranslatable.csv': untranslatableCsv,
                ...(inputCsv ? { 'input_aliases.csv': inputCsv } : {}),
                [`source_${sourceLang}.lang`]: sourceLangFile,
            },
        };
    }


    /**
     * 附加包的“需人工翻译”编辑会话：结构条目交给结构会话；文件里的条目（F|序号）
     * 在下载时按文件类型写回：JSON 按值替换、脚本按字符串字面量替换、其他文本按子串替换。
     */
    function makeAddonManualSession(list, structureSession) {
        const fileItems = list.filter(u => u.refs[0] && u.refs[0].startsWith('F|'));
        if (!fileItems.length && !structureSession) return null;
        const byRef = new Map(fileItems.map(u => [u.refs[0], u]));
        const values = new Map();      // F 引用 → 新文字
        const writtenVals = new Map(); // F 引用 → 已写进文件的文字
        const initial = ref => byRef.get(ref).summonFixed ?? byRef.get(ref).text;
        const appliedNames = new Map(); // 实体原名 → 已同步进命令 / 脚本的新名
        const S = structureSession;
        const T = NS.NBT && NS.NBT.T;
        const editorList = [...(S ? S.ctx.untranslatable : []), ...fileItems.map(u => ({ ...u, ref: u.refs[0] }))];
        const ctxView = Object.create(S ? S.ctx : {});
        ctxView.untranslatable = editorList;
        const session = {
            records: S ? S.records : [], ctx: ctxView, hiddenCats: S ? S.hiddenCats : new Set(NS.DEFAULT_HIDDEN_CATS || []),
            get edits() { return (S ? S.edits : 0) + values.size; },
            set edits(v) { /* 由各自会话计数 */ },
            resolve(ref) {
                if (byRef.has(ref)) return { node: { t: T ? T.STRING : 8 }, path: [], rec: null };
                return S ? S.resolve(ref) : null;
            },
            getText(ref) {
                if (byRef.has(ref)) return values.has(ref) ? values.get(ref) : initial(ref);
                return S ? S.getText(ref) : null;
            },
            setValue(ref, v) {
                if (byRef.has(ref)) { if (v === initial(ref)) values.delete(ref); else values.set(ref, v); return v; }
                return S.setValue(ref, v);
            },
            limitOf(ref) { return byRef.has(ref) ? null : (S && S.limitOf ? S.limitOf(ref) : null); },
            search(q, max) { return S ? S.search(q, max) : []; },
            get notice() { return S ? S.notice : null; },
            get structureChanged() { return S ? S.structureChanged : false; },
            workbook({perFile = false} = {}) {
                // 和编辑器一样：原文、原因、类别都相同的合并成一行（ref 用 ; 连接，导入时一起写回）；
                // 已经在网页里改过的，把现在的译文填进 translation 列
                const catOf = (u) => NS.worldCategoryOf ? NS.worldCategoryOf(u) : u.where;
                const groups = new Map(), out = [];
                for (const u of list) {
                    if (!perFile && session.hiddenCats.has(catOf(u))) continue;
                    const lim = session.limitOf(u.refs[0]);
                    const key = perFile || u.nameSite || (lim && lim.auto) ? '\u0001' + u.refs[0] : `${u.text}\u0000${u.reason || ''}\u0000${catOf(u)}`;
                    let g = groups.get(key);
                    if (!g) { g = { u, refs: [], files: [], count: 0 }; groups.set(key, g); out.push(g); }
                    g.refs.push(...u.refs);
                    g.count += u.count || u.refs.length || 1;
                    if (!g.files.includes(u.file)) g.files.push(u.file);
                }
                const curOf = (g) => {
                    const vals = new Set(g.refs.map(r => session.getText(r)));
                    if (vals.size !== 1) return '';
                    const v = [...vals][0];
                    return v == null || v === g.u.text ? '' : v;
                };
                const todo = (g) => !session.exportOnlyTodo || g.refs.some(r => session.getText(r) === g.u.text);
                const rows = [['ref', 'file', 'where', 'text', 'reason', 'count', 'translation'],
                    ...out.filter(todo).map(g => [g.refs.join(';'), g.files.length > 1 ? `${g.files[0]} 等 ${g.files.length} 处` : g.files[0], g.u.where, g.u.text, g.u.reason, g.count, curOf(g)])];
                return { 'untranslatable.csv': '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') };
            },
            importCsv(text) {
                const rows = NS.worldParseCsv(String(text).replace(/^﻿/, ''));
                const head = rows[0] || [];
                const iRef = head.indexOf('ref'), iTr = head.indexOf('translation');
                const iText = head.indexOf('text'), iFile = head.indexOf('file');
                const iWhere = head.indexOf('where');
                if (iRef < 0 || iTr < 0) throw new Error('表格缺少 ref 或 translation 列');
                let applied = 0, skipped = 0;
                const rest = [head];
                // 表格来自另一次转换（选项不同，序号对不上）：按原文 + 文件找回对应条目
                const norm = (t) => String(t == null ? '' : t).replace(/\r\n/g, '\n');
                const byText = new Map();
                const byTextAny = new Map();
                for (const u of fileItems) {
                    if (u.nameSite) continue;
                    const k = u.file + '\u0000' + norm(u.text); if (!byText.has(k)) byText.set(k, []); byText.get(k).push(u.refs[0]);
                    const t = norm(u.text); if (!byTextAny.has(t)) byTextAny.set(t, []); byTextAny.get(t).push(u.refs[0]);
                }
                for (const r of rows.slice(1)) {
                    const tr = r[iTr];
                    if (!r[iRef] || tr == null || tr === '') { skipped++; continue; }
                    const refs = String(r[iRef]).split(';').map(x => x.trim()).filter(Boolean);
                    const sRefs = [];
                    const txt = iText >= 0 ? norm(r[iText]) : null;
                    for (const ref of refs) {
                        if (!ref.startsWith('F|')) { sRefs.push(ref); continue; }
                        let targets = [ref];
                        if (/^\.nameTag (?!=$)/.test(r[iWhere])) {
                            const hits = fileItems.filter(u => u.nameSite && u.file === r[iFile] && u.where === r[iWhere] && norm(u.text) === txt);
                            if (hits.length !== 1) { skipped++; continue; }
                            targets = hits[0].refs;
                        } else if (byRef.get(ref)?.nameSite || (txt != null && (!byRef.has(ref) || norm(byRef.get(ref).text) !== txt))) {
                            // 合并行的 file 是“a.js 等 3 处”：按原文在所有文件里找
                            targets = (iFile >= 0 && byText.get(r[iFile] + '\u0000' + txt)) || byTextAny.get(txt) || [];
                        }
                        if (!targets.length) { skipped++; continue; }
                        for (const t of targets) {
                            const site = byRef.get(t);
                            if (site?.nameSite && !NS.validNameEdit(site.text, norm(tr), site.nameSite)) { skipped++; continue; }
                            session.setValue(t, site?.nameSite ? norm(tr) : tr);
                            applied++;
                        }
                    }
                    if (sRefs.length) { const c = r.slice(); c[iRef] = sRefs.join(';'); rest.push(c); }
                }
                if (S && rest.length > 1) {
                    const res = S.importCsv(rest.map(r => r.map(csvCell).join(',')).join('\n'));
                    applied += res.applied; skipped += res.skipped;
                }
                return { applied, skipped };
            },
            /** 下载前写回：返回 { structures, files } */
            async applyTo(fs) {
                const structures = S ? S.applyTo(fs) : 0;
                const byFile = new Map();
                // 已经写回过一次（先下载、又改了）：从上次写进去的文字改起，改回原文也能写回
                for (const ref of new Set([...values.keys(), ...writtenVals.keys()])) {
                    const u = byRef.get(ref);
                    const cur = writtenVals.has(ref) ? writtenVals.get(ref) : initial(ref);
                    const to = values.has(ref) ? values.get(ref) : initial(ref);
                    if (cur === to) continue;
                    if (!byFile.has(u.file)) byFile.set(u.file, []);
                    byFile.get(u.file).push({ from: cur, to, sub: u.where.startsWith('/'), nameSite:u.nameSite, quoted:u.quoted, ref });
                }
                let files = 0, missed = 0;
                for (const [file, reps] of byFile) {
                    let src;
                    try { src = await fs.readText(file); } catch (e) { missed += reps.length; continue; }
                    const r = replaceInFile(file, src, reps);
                    missed += r.missed;
                    if (r.text !== src) { fs.writeText(file, r.text); files++; }
                    for (const x of (r.done || reps)) { if (x.to === initial(x.ref)) writtenVals.delete(x.ref); else writtenVals.set(x.ref, x.to); }
                }
                // 实体名（脚本 .nameTag = / 结构里的实体名字标签）改了：别的文件里按名字找它的地方一起改，
                // 不然 @e[name=旧名]、nameTag === "旧名"、getEntities({ name: "旧名" }) 会找不到这个实体
                const want = new Map(); // 原名 → 现在要的名字
                for (const u of fileItems) if (/^\.nameTag =$/.test(u.where)) want.set(u.text, values.has(u.refs[0]) ? values.get(u.refs[0]) : u.text);
                if (S && S.renames) for (const [o, v] of S.renames) want.set(o, v);
                for (const o of appliedNames.keys()) if (!want.has(o)) want.set(o, o);
                const pairs = new Map();
                for (const [o, v] of want) { const cur = appliedNames.has(o) ? appliedNames.get(o) : o; if (cur !== v && cur) pairs.set(cur, v); }
                let renamed = 0;
                if (pairs.size) {
                    for (const f of fs.list()) {
                        if (!/\.(mcfunction|json|m?js)$/i.test(f) || /(^|\/)texts\//.test(f)) continue;
                        let t; try { t = await fs.readText(f); } catch (e) { continue; }
                        const r = /\.m?js$/i.test(f) && NS.renameNameRefsInScript ? NS.renameNameRefsInScript(t, pairs) : /\.json$/i.test(f) ? NS.renameNamesInJsonText(t, pairs) : NS.renameSelectorNames(t, pairs);
                        if (r.n) { fs.writeText(f, r.text); renamed += r.n; }
                    }
                    for (const [o, v] of want) { if (v === o) appliedNames.delete(o); else appliedNames.set(o, v); }
                }
                return { structures, files, missed, renamed };
            },
        };
        return session;
    }

    function replaceInFile(file, src, reps) {
        let missed = 0;
        const plain = reps.filter(r => !r.nameSite);
        const sub = (str) => {
            let out = str;
            for (const r of plain) {
                if (out === r.from) out = r.to;
                else if (r.sub && out.includes(r.from)) out = out.split(r.from).join(r.to);
            }
            return out;
        };
        const hit = new Set();
        const mark = (before, after) => { for (const r of plain) if (before !== after && (before === r.from || (r.sub && before.includes(r.from)))) hit.add(r); };
        if (/\.json$/i.test(file)) {
            const data = parseJsonLenient(src);
            if (data === undefined) return { text: src, missed: reps.length, done: [] };
            const walkJ = (v) => {
                if (typeof v === 'string') { const n = sub(v); mark(v, n); return n; }
                if (Array.isArray(v)) return v.map(walkJ);
                if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = walkJ(v[k]); return v; }
                return v;
            };
            const out = walkJ(data);
            for (const r of reps) if (!hit.has(r)) missed++;
            return { text: hit.size ? JSON.stringify(out, null, 2) : src, missed, done: [...hit] };
        }
        if (/\.(m?js)$/i.test(file) && root.acorn) {
            let ast;
            try { ast = root.acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }); }
            catch (e) { return { text: src, missed: reps.length, done: [] }; }
            const edits = [];
            const protectedNodes = new Set();
            const hasLabels = src.includes('nameTag') || src.includes('_collectionLabels');
            const summons = /\bsummon[ \t]/.test(src) && src.includes('minecraft:entity_spawned');
            if (hasLabels || src.includes('itemGive') || summons) {
                const sites = hasLabels ? NS.manualNameSites(ast, true) : [];
                if (src.includes('itemGive')) sites.push(...NS.itemNameSites(ast));
                if (summons) sites.push(...NS.summonNameSites(ast));
                for (const site of sites) protectedNodes.add(site.protect || site.node);
                for (const r of reps) {
                    if (!r.nameSite || !NS.validNameEdit(r.from, r.to, r.nameSite)) continue;
                    const matches = sites.filter(s => s.id === r.nameSite && s.text === r.from);
                    if (matches.length !== 1) continue;
                    const {node, prefix = '', tail, renderName} = matches[0];
                    if (renderName) edits.push([tail.start, tail.end, renderName(r.to,r.quoted)]);
                    else if (node.type === 'TemplateLiteral') {
                        const parts = r.to.split('%1$s');
                        if (parts.length !== node.quasis.length) continue;
                        const escape = v => v.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\n/g, '\\n');
                        node.quasis.forEach((q,i) => edits.push([q.start, q.end, escape(parts[i])]));
                    } else edits.push([node.start, node.end, JSON.stringify(prefix + r.to)]);
                    hit.add(r);
                }
            }
            const visit = (n, inReg) => {
                if (!n || typeof n.type !== 'string' || protectedNodes.has(n)) return;
                if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object && n.callee.object.name === '__i18n') inReg = true;
                if (!inReg && n.type === 'Literal' && typeof n.value === 'string') {
                    const nv = sub(n.value);
                    if (nv !== n.value) { mark(n.value, nv); edits.push([n.start, n.end, JSON.stringify(nv)]); }
                } else if (!inReg && n.type === 'TemplateLiteral') {
                    for (const q of n.quasis) {
                        const v = q.value.cooked;
                        if (typeof v !== 'string') continue;
                        const nv = sub(v);
                        if (nv !== v) { mark(v, nv); edits.push([q.start, q.end, nv.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')]); }
                    }
                }
                for (const k in n) {
                    if (k === 'loc') continue;
                    const c = n[k];
                    if (Array.isArray(c)) c.forEach(x => visit(x, inReg));
                    else if (c && typeof c.type === 'string') visit(c, inReg);
                }
            };
            visit(ast, false);
            edits.sort((a, b) => b[0] - a[0]);
            let out = src;
            for (const [a, b, t] of edits) out = out.slice(0, a) + t + out.slice(b);
            for (const r of reps) if (!hit.has(r)) missed++;
            return { text: out, missed, done: [...hit] };
        }
        // 其他文本（.mcfunction 等）：按行替换
        const out = src.split('\n').map(line => { const n = sub(line); mark(line, n); return n; }).join('\n');
        for (const r of reps) if (!hit.has(r)) missed++;
        return { text: out, missed, done: [...hit] };
    }

    NS.runPipeline = runPipeline;
    NS.makeAddonManualSession = makeAddonManualSession;
    NS.DEFAULT_OPTIONS = DEFAULT_OPTIONS;
    NS.detectSourceLang = detectSourceLang;
})(typeof globalThis !== 'undefined' ? globalThis : this);
