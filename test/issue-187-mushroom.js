// Command availability is separate from an explicit Creative category.
module.exports=async function creativeNames(NS, MemFS, check) {
    const en='RP/texts/en_US.lang',zh='RP/texts/zh_CN.lang';
    const uid=n=>'197'+n+'def0-dddd-4222-bbbb-0123456789ab';
    const manifest=(type,n)=>JSON.stringify({format_version:2,header:{
        name:'Garden',description:'Testing',version:[1,0,0],uuid:uid(n)
    },modules:[{type}],dependencies:type==='data'?[{uuid:uid(2),version:[1,0,0]}]:[]});
    const category={pot:'construction',plant:'nature',axe:'equipment',clay:'items',
        marker:'none',mask:undefined,test:'unknown',icon:'none',panel:'none'};
    const block=id=>['pot','plant','marker','panel'].includes(id);
    const key=id=>block(id)?'tile.garden:'+id+'.name':'item.garden:'+id;
    const visible=['pot','plant','axe','clay','panel'],hidden=['marker','mask','test','icon'];
    const label=id=>'Garden '+id;
    async function run({options={},history=[],restricted=true,placer='items',custom=false}={}) {
        const files=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)]]);
        const lines=[];
        for(const [id,group] of Object.entries({...category,placer})){
            const kind=block(id)?'block':'item';
            const components=id==='placer'?{'minecraft:block_placer':{block:'garden:panel',replace_block_item:true}}:{};
            if (custom && ['pot','clay','icon','marker'].includes(id)) components['minecraft:display_name']='Special '+id;
            else lines.push(key(id)+'='+label(id));
            files.writeText('BP/'+kind+'s/'+id+'.json',JSON.stringify({format_version:'1.21.60',['minecraft:'+kind]:{
                description:{identifier:'garden:'+id,menu_category:{category:group,is_hidden_in_commands:restricted}},components
            }}));
        }
        files.writeText(en,lines.join('\n')+'\n');
        for(const [k,t]of history)files.writeText(k,t);
        const {workbook}=await NS.runPipeline(files,{targetLangs:['en_US','zh_CN'],...options});
        const text=files.files.get(zh)||'';
        return {files,text,rows:NS.parseLang(text),csv:workbook['strings.csv']};
    }
    const current=await run(),ordinary=await run({restricted:false});
    check('#187 四种明确创造分类按可见物品与方块补全，命令限制保持不变',
        visible.slice(0,4).every(id=>current.rows.get(key(id))===label(id) &&
            current.rows.get(key(id))===ordinary.rows.get(key(id)) && current.csv.includes(key(id)+',')) &&
        ['blocks/pot','items/clay'].every(p=>current.files.files.get('BP/'+p+'.json').includes('"is_hidden_in_commands":true')));
    check('#187 命令受限时仍跳过隐藏、无类别和非法类别',
        hidden.every(id=>!current.rows.has(key(id))&&!current.csv.includes(key(id)+',')));
    check('#187 对应放置物品显式可见时才允许原有方块键',
        current.rows.get(key('panel'))===label('panel') && !(await run({placer:'none'})).rows.has(key('panel')));
    const all=await run({options:{includeHiddenItems:true}}),off=await run({options:{fillMissing:false}});
    check('#187 明确分类仍尊重包含全部和关闭补全选项',
        [...visible,...hidden].every(id=>all.rows.get(key(id))===label(id) && !off.rows.has(key(id))));
    const custom=await run({custom:true}),values=[...custom.rows.values()];
    check('#187 已写显示名只提取明确可见的物品和方块',
        ['pot','clay'].every(id=>values.includes('Special '+id)) && ['icon','marker'].every(id=>!values.includes('Special '+id)));
    for(const bi of [true,false]){
        let history=new Map([[en,current.files.files.get(en)],[zh,key('clay')+'=陶土\n'+key('marker')+'=作者已有隐藏译文\n']]);
        let stable=true;
        for(let i=0;i<3;i++){
            if (!bi)history.delete(en);
            const r=await run({history});
            stable &&= r.rows.get(key('clay'))==='陶土' && r.rows.get(key('pot'))===label('pot') &&
                r.rows.get(key('marker'))==='作者已有隐藏译文' && r.text.indexOf(key('clay'))<r.text.indexOf(key('marker'));
            history=new Map([[en,r.files.files.get(en)],[zh,r.text]]);
        }
        check('#187 可见分类'+(bi?'双语':'仅中文')+'三轮回填保持作者译文和缺行独立补全',stable);
    }
};
