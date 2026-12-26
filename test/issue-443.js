// Exercise genuine log records and reread the active values, including nested books.
module.exports = async function bookPages(NS, MemFS, check, readSyntheticWorld) {
    const {LevelDB, NBT:N}=NS, {T,child,setStr,getStr}=N;
    const dbFiles=mem=>new Map([...mem.files].filter(([p])=>p.startsWith('db/')).map(([p,v])=>[p.slice(3),v]));
    const entity=(tags,name)=>tags.find(t=>getStr(t.v,'id')===name).v;
    const pages=book=>child(child(book,'tag').v,'pages').v.items;
    const player=new TextEncoder().encode('~local_player');
    const intro='author.book.intro', hint='author.book.hint';
    const value={rawtext:[{translate:intro,with:['\n']}]};
    const escaped=JSON.stringify(value);
    const bare=escaped.replace('\\n','\n');
    const mixed=JSON.stringify({rawtext:[{translate:hint,with:['\r\n']},{text:'Find the blue key.'},{selector:'@p'}]},null,1)
        .replace('\\r\\n','\r\n');
    const draft=bare.replace(intro,'draft.intro');
    const valid=escaped.replace(intro,'author.book.nested');
    const nested=v=>child(child(child(v,'EnderChestInventory').v.items[0],'tag').v,'Items').v.items[0];
    for(const splitNewlines of [false,true]){
        const mem=new MemFS(readSyntheticWorld()),files=dbFiles(mem);
        const db=await LevelDB.openDb(files);
        const {key,value:blocks}=db.entries().find(e=>e.key.length===9 && e.key[8]===49);
        const tags=N.readAll(blocks), book=child(entity(tags,'Lectern'),'book').v, sign=entity(tags,'Sign');
        const users=N.readAll(db.get(player)),owner=users[0].v;
        setStr(pages(book)[0],'text',bare);
        setStr(pages(book)[1],'text',mixed);
        setStr(pages(nested(owner))[0],'text',valid);
        setStr(pages(child(owner,'Inventory').v.items[2])[0],'text',draft);
        setStr(child(sign,'FrontText').v,'Text','ID #6');
        setStr(child(sign,'BackText').v,'Text','F#');
        const log=LevelDB.appendPuts(files,db,[{key,value:N.writeAll(tags)},{key:player,value:N.writeAll(users)}]);
        mem.writeBytes('db/'+log.name,log.bytes);
        const before=new Map(mem.files);
        const session=await NS.openWorld(mem,{splitNewlines});
        const label=d=>'#443 '+d+' '+splitNewlines;
        const data=[...session.ctx.entries.values()].map(v=>v.value);
        check(label('只登记作者键和独立文字，整段 JSON 不入表'),
            session.ctx.referenced.has(intro) && session.ctx.referenced.has(hint) &&
            data.includes('Find the blue key.') && !data.some(v=>v.includes('"rawtext"') || v.includes('author.book.')));
        const result=await session.build(mem);
        const db2=await LevelDB.openDb(dbFiles(mem));
        const converted=N.readAll(db2.get(key));
        const [first,second]=pages(child(entity(converted,'Lectern'),'book').v).map(p=>getStr(p,'text'));
        check(label('讲台成书只含 translate，保留原始换行及页面字节'),first===bare);
        const parts=JSON.parse(second).rawtext;
        const en=result.summary.createdRP+'texts/en_US.lang',zh=result.summary.createdRP+'texts/zh_CN.lang';
        const lang=NS.parseLang(await mem.readText(en));
        check(label('混合页保留作者键、参数及选择器，只有 text 转键'),
            parts.length===3 && parts[0].translate===hint && parts[0].with[0]==='\r\n' &&
            lang.get(parts[1].translate)==='Find the blue key.' && parts[2].selector==='@p');
        const current=N.readAll(db2.get(player))[0].v;
        check(label('潜影盒内的已转义成书不再转换'),getStr(pages(nested(current))[0],'text')===valid &&
            session.ctx.referenced.has('author.book.nested'));
        const at=(v,i)=>getStr(pages(child(v,'Inventory').v.items[i])[0],'text');
        check(label('书与笔仍可编辑，普通页面照常提取'),
            at(current,2)===draft && session.ctx.untranslatable.some(v=>v.text===draft) &&
            lang.get(JSON.parse(at(current,0)).rawtext[0].translate)==='第一天：我来到了这片大陆。');
        const pick=(all,side)=>JSON.parse(getStr(child(entity(all,'Sign'),side).v,'Text')).rawtext[0].translate;
        const face=pick(converted,'FrontText'),back=pick(converted,'BackText');
        check(label('单个 # 经过存档和翻译表都不截断'),
            lang.get(face)==='ID #6' && lang.get(back)==='F#' &&
            ['ID #6','F#'].every(v=>NS.worldParseCsv(result.workbook['strings.csv'].slice(1)).some(row=>row[1]===v)));
        const replay=new MemFS(before);
        const history=(await mem.readText(zh)).replace('=ID #6','=编号 #6').replace('=F#','=升 F#');
        replay.writeText(zh,history);
        const next=await NS.openWorld(replay,{splitNewlines});
        await next.build(replay);
        const repeated=await LevelDB.openDb(dbFiles(replay));
        const nextTags=N.readAll(repeated.get(key)), nextLang=NS.parseLang(await replay.readText(zh));
        check(label('仅中文回填通过实际引用读回单个 #'),nextLang.get(pick(nextTags,'FrontText'))==='编号 #6' &&
            nextLang.get(pick(nextTags,'BackText'))==='升 F#');
        check(label('仅中文回填后成书沿用原文键'),getStr(pages(child(entity(nextTags,'Lectern'),'book').v)[0],'text')===bare);
    }
};
