module.exports = async function legacyExecute(NS, MemFS, check, readSyntheticWorld) {
    const prefixes = [
        'execute @p ~ ~ ~ ',
        '  /execute\t@e[name="run say",scores={wins=1..},hasitem=[{item=stick}]] ~1 -64 ~-0.5 /',
        'execute "Player One" 0 64 -2 ',
        'execute Player2 ^ ^1 ^-2 ',
        'execute at @p run execute @s ~ ~ ~ ',
        'execute @a ~ ~ ~ /execute @s ~ ~ ~ ',
    ];
    for (const [i, prefix] of prefixes.entries()) {
        const ctx = new NS.ExtractContext();
        ctx.sayMode = 'tellraw';
        let names = 0;
        const sender = () => { names++; return { translate: 'block.name' }; };
        const input = prefix + 'say Please run say hello to @p, 50% done!';
        const out = NS.translateCommand(input, ctx, 'msg', 'test', { sender });
        const raw = [{ text: '[' }, { selector: '@s' }, { text: '] ' },
            { translate: 'msg', with: { rawtext: [{ selector: '@p' }] } }];
        check('#429 保留旧版目标、坐标、执行者和正文 ' + i, out.changed && !names &&
            out.cmd === prefix + 'tellraw @a ' + JSON.stringify({ rawtext: raw }) &&
            ctx.entries.get('msg')?.value === 'Please run say hello to %1$s, 50%% done!');
    }

    const untouched = [
        'execute @p ~ ~ say Missing coordinate', 'execute @p ~ ~ ~oops say Bad coordinate',
        'execute @p ^ ^ ~ say Mixed frames', 'execute @p[name="Open" ~ ~ ~ say Broken selector',
        'execute @p ~ ~ ~ testfor @a', 'execute positioned ~ ~ ~ say Missing run',
        'execute @p ~ ~ ~ tellraw @a {"rawtext":[{"translate":"existing"}]}',
    ];
    const ctx = new NS.ExtractContext();
    ctx.sayMode = 'tellraw';
    check('#429 不消费残缺前缀或其他命令', untouched.every(line =>
        NS.translateCommand(line, ctx, 'msg', 'test').cmd === line) && !ctx.entries.size);

    const path = 'BP/functions/gate.mcfunction';
    const lines = ['execute @p ~ ~ ~ ', 'execute as @p run '].map(p => p + 'say Open the gate');
    for (const sayMode of ['tellraw', 'keep']) {
        const manifest = type => JSON.stringify({ format_version: 2,
            header: { name: type, description: type, uuid: '10000000-0000-4000-8000-00000000000' + (type === 'data' ? 1 : 2) },
            modules: [{ type }] });
        const pack = new MemFS([['BP/manifest.json', manifest('data')], ['RP/manifest.json', manifest('resources')],
            [path, lines.join('\n')]]);
        const result = await NS.runPipeline(pack, { sayMode });
        const out = (await pack.readText(path)).trim().split(/\r?\n/);
        const key = 'function.gate.message';
        check('#429 函数新旧语法 ' + sayMode, sayMode === 'keep'
            ? out.join('\n') === lines.join('\n') && !result.ctx.entries.has(key)
            : out.length === 2 && out.every((s,i) => s.startsWith(lines[i].split('say ')[0] + 'tellraw @a ') &&
                s.includes('"selector":"@s"') && s.includes('"translate":"' + key + '"')) &&
                result.ctx.entries.get(key)?.value === 'Open the gate');
    }

    // 写入比样板更新的一批记录，转换后重新打开有效数据库。
    const { LevelDB, NBT } = NS;
    const input = prefixes[0] + 'say Open the gate';
    const dbFiles = mem => new Map([...mem.files].filter(([p]) => p.startsWith('db/')).map(([p,v]) => [p.slice(3), v]));
    for (const sayMode of ['tellraw', 'actionbar', 'keep']) {
        const mem = new MemFS(readSyntheticWorld());
        const files = dbFiles(mem), db = await LevelDB.openDb(files);
        const { key, value } = db.entries().find(e => e.key.length === 9 && e.key[8] === 49);
        const tags = NBT.readAll(value);
        const block = rows => rows.find(t => NBT.getStr(t.v, 'id') === 'CommandBlock').v;
        NBT.setStr(block(tags), 'Command', input);
        NBT.setStr(block(tags), 'CustomName', 'Gate Keeper');
        const log = LevelDB.appendPuts(files, db, [{ key, value: NBT.writeAll(tags) }]);
        mem.writeBytes('db/' + log.name, log.bytes);
        const before = new Map(mem.files);
        const world = await NS.openWorld(mem, { sayMode });
        await world.build(mem);
        const after = await LevelDB.openDb(dbFiles(mem));
        const current = block(NBT.readAll(after.get(key)));
        const cmd = NBT.getStr(current, 'Command');
        const prefix = prefixes[0] + (sayMode === 'tellraw' ? 'tellraw @a ' : 'titleraw @a actionbar ');
        const raw = cmd.startsWith(prefix) && JSON.parse(cmd.slice(prefix.length)).rawtext;
        check('#429 命令方块最新有效记录 ' + sayMode, NBT.getStr(current, 'CustomName') === 'Gate Keeper' &&
            (sayMode === 'keep' ? cmd === input : raw && raw.at(-1).translate === 'world.command.5_64_2' &&
                (sayMode === 'tellraw' ? raw[1].selector === '@s' : raw.length === 1)));

        if (sayMode === 'tellraw') {
            const zh = mem.list().find(p => p.endsWith('/texts/zh_CN.lang'));
            const en = zh.replace('zh_CN', 'en_US');
            const key = 'world.command.5_64_2';
            const history = (await mem.readText(zh)) + '\nworld.unused=Unused words\n';
            for (const fillMissing of [true, false]) {
                const replay = new MemFS(before);
                replay.writeText(zh, history);
                const next = await NS.openWorld(replay, { sayMode, fillMissing });
                await next.build(replay);
                const restored = NS.parseLang(replay.files.has(en) ? await replay.readText(en) : '');
                check('#429 仅回填中文时按开关补回实际引用的英文原文 ' + fillMissing,
                    (fillMissing ? restored.get(key) === 'Open the gate' : !restored.has(key)) &&
                    !restored.has('world.unused') && await replay.readText(zh) === history);
            }
            const replay = new MemFS(before);
            replay.writeText(en, await mem.readText(en));
            replay.writeText(zh, history.replace('Open the gate', '请开门'));
            await (await NS.openWorld(replay, { sayMode })).build(replay);
            check('#429 双语回填保留译文和原文', NS.parseLang(await replay.readText(zh)).get(key) === '请开门' &&
                NS.parseLang(await replay.readText(en)).get(key) === 'Open the gate');
        }
    }
};
