const vm = require('node:vm');

module.exports = async function tutorialLabels(NS, MemFS, check) {
    const path = 'BP/scripts/rc_bv/main.js';
    const manifest = type => JSON.stringify({ format_version: 2, header: { name: 'Workshop', description: 'Workshop',
        uuid: (type === 'data' ? '0' : '1') + '1711711-aaaa-4bbb-8ccc-0123456789ab', version: [1,0,0] }, modules: [{type}] });
    const long = '§aLamp connected\n§7Channel 12', short = '§aLamp connected';
    const source = [
        'import { TextPrimitive as Caption } from "@minecraft/server";',
        'const Wn = [];',
        'Wn.push({events:[[1,{label:"pair",text:`' + long + '`}],',
        '[2,{label:"pair2",text:' + JSON.stringify(short) + '}]]});',
        'function abt(cache,key,text,pos){',
        ' if(cache.prim){if(cache.raw !== text)cache.prim.setText(text)}',
        ' else cache.prim=new Caption(pos,text);',
        ' cache.raw=text;return cache.prim;',
        '}',
        'function other(x,s){x.setText(s);return new Caption({},s)}',
        'function matches(x,s){return x.nameTag===s}'
    ].join('\n');
    async function build(opts={},src=source,file=path){
        const input = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],[file,src]]);
        await NS.runPipeline(input, {sourceLang:'en_US',targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
        const js = await input.readText(file);
        acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
        const env={Caption:class {constructor(pos,text){this.text=text;this.calls=0}setText(text){this.text=text;this.calls++}}};
        vm.runInNewContext(js.replace(/^import .*;$/gm,''),env);
        return {env,lang:NS.parseLang(await input.readText('RP/texts/en_US.lang'))};
    }
    const fresh=await build();
    const key=word=>[...fresh.lang].find(([,v])=>v.replace(/\\n/g,'\n')===word)?.[0];
    check('#171 tutorial rows use the existing dictionary',!!key(long)&&!!key(short));
    const bakeLang={[key(long)]:'§a已连接\\n§7频道 12',[key(short)]:'§a已接通'};
    const opts={bakeLang,bakeZh:true}, baked=await build(opts), cache={};
    const a='§f'+long,b='§f'+short;
    const label=baked.env.abt(cache,'lb:pair',a,{});
    check('#171 TextPrimitive creation bakes only its text argument',label.text==='§f§a已连接\n§7频道 12'&&cache.raw===a);
    baked.env.abt(cache,'lb:pair',a,{});
    baked.env.abt(cache,'lb:pair2',b,{});
    check('#171 setText preserves the raw comparison and update count',label.text==='§f§a已接通'&&cache.raw===b&&label.calls===1);
    check('#171 ignore other labels, input text and name comparisons',baked.env.abt({},'lb:other',a,{}).text===a&&
        baked.env.abt({},'lb:pair',b,{}).text===b&&baked.env.other(label,a).text===a&&label.text===a&&baked.env.matches({nameTag:a},a));
    const missing=await build({...opts,bakeLang:{[key(short)]:bakeLang[key(short)]}});
    check('#171 a short translation cannot replace a missing multiline row',missing.env.abt({},'lb:pair',a,{}).text===a);
    const off=await build({...opts,injectRuntime:false}),plain=await build({bakeLang}),local=await build(opts,source.replace('@minecraft/server','./mock')),
        elsewhere=await build(opts,source,'BP/scripts/main.js');
    check('#171 no plain-text bake outside the native tutorial path',[fresh,off,plain,local,elsewhere].every(x=>x.env.abt({},'lb:pair',a,{}).text===a));
};
