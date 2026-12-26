const vm = require('node:vm');

module.exports = async function bookSpreads(NS, MemFS, check) {
    const root='BP/scripts/guide/', book=root+'ack_book.js', guide=root+'guide_data.js', ack=root+'ack_data.js';
    const en='RP/texts/en_US.lang', zh='RP/texts/zh_CN.lang';
    function tables(make) {
        return Object.fromEntries(['pt','en','es'].map(l=>[l,make(s=>s+' '+l)]));
    }
    const story=tables(t=>({
        ui:{menu_title:t('Field journal'),menu_body:t('Take a look'),crafts:t('Workshop')},
        cats:[{title:t('A chapter'),intro:t('Start here'),icon:'textures/blue',entries:[
            {title:t('Twin stars'),id:'north',pages:[t('§dA lake'),{t:t('§7A pier'),r:'north'}]},
            {title:t('Twin stars'),id:'south',pages:[t('§dA lake'),{t:'',r:'south'}]}
        ]}]
    }));
    const recipes=tables(t=>({ui:{crafts:t('Make things')},rcats:[{title:t('Bright tools'),key:'group'}],
        names:{'lab:orb':t('Moon stone'),note:t('Paper note')}}));
    const manifest=(type,n)=>JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Example',description:type,uuid:'43500000-0000-4000-8000-00000000000'+n}});
    const files=[
        ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
        ['BP/scripts/lore/lang.js','export function getLang(p){return p.lang;}'],
        [ack,'export const ACK = '+JSON.stringify(story)+';'],
        [guide,'export const GUIDE = '+JSON.stringify(recipes)+';'],
        [book,[
            'import {ActionFormData} from "@minecraft/server-ui";',
            'import {getLang} from "../lore/lang.js";',
            'import {ACK} from "./ack_data.js";',
            'import {GUIDE} from "./guide_data.js";',
            'const A=player=>ACK[getLang(player)], G=player=>GUIDE[getLang(player)];',
            'const paint=s=>s.replace(/§d/g,"§5").replace(/§7/g,"§8");',
            'function readPages(player,i){',
            ' const e=A(player).cats[0].entries[i], flags="¦B1¦L0¦R1¦";',
            ' const left=e.title+"|"+paint(e.pages[0]);',
            ' return new ActionFormData().title("enigpQ"+flags+left).body(paint(e.pages[1].t)).button(e.id);',
            '}',
            'function listScreen(player){',
            ' const cat=A(player).cats[0], left=cat.title+"|"+paint(cat.intro);',
            ' const f=new ActionFormData().title("enigpK"+left).body(" ");',
            ' f.button(cat.entries[0].title,cat.icon); f.button(G(player).names["lab:orb"]);',
            ' return f;',
            '}'
        ].join('\n')]
    ];
    class Form {
        buttons=[];
        title(x){this.head=x;return this;}
        body(x){this.text=x;return this;}
        button(...args){this.buttons.push(args);return this;}
    }
    async function run(history=[],options={},rows=files) {
        const fs=new MemFS([...rows,...history]);
        await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,...options});
        const context=vm.createContext({ActionFormData:Form,getLang:p=>p.lang});
        const code=await fs.readText(book);
        for(const [file,names] of [[ack,'ACK'],[guide,'GUIDE'],[book,'A,G,readPages,listScreen']]) {
            const src=await fs.readText(file);
            acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
            const body=src.replace(/^import .*$/gm,'').replace(/export const /g,'const ');
            const out=vm.runInContext('(()=>{'+body+'\nreturn {'+names+'}})()',context,{timeout:2000});
            Object.assign(context,out);
        }
        return {fs,api:context,code,en:NS.parseLang(await fs.readText(en)),zh:NS.parseLang(await fs.readText(zh))};
    }
    const first=await run(), old=await first.fs.readText(en), original=await first.fs.readText(zh);
    const key=(s,i=0)=>[...first.en].filter(([,v])=>v===s+' en')[i]?.[0];
    const words=new Map([
        [key('Field journal'),'记录'],[key('Take a look'),'翻开看看'],[key('Workshop'),'工坊'],
        [key('A chapter'),'章节'],[key('Start here'),'§7开始\\n下一行'],
        [key('Twin stars'),'北星'],[key('Twin stars',1),'南星'],
        [key('§dA lake'),'§d湖畔'],[key('§dA lake',1),'§d湖心'],[key('§7A pier'),'§7码头'],
        [key('Bright tools'),'用具'],[key('Make things'),'制作'],[key('Moon stone'),'月亮石']
    ]);
    check('#435 同源标题和书页按路径分别登记',words.size===13&&!words.has(undefined));
    const patch=(changes=words,skip=[])=>original.split(/\r?\n/).map(s=>{
        const k=s.split('=')[0];
        return skip.includes(k)?null:changes.has(k)?k+'='+changes.get(k):s;
    }).filter(x=>x!=null).join('\n');
    const bi=[[en,old],[zh,patch()]], {api,fs,code}=await run(bi);
    const who=(lang='en',locale='zh_CN')=>({lang,clientSystemInfo:{locale}});
    const page=api.readPages(who(),0), list=api.listScreen(who());
    check('#435 左页原文在标题和标志拼接前取译文',page.head==='enigpQ¦B1¦L0¦R1¦北星|§5湖畔');
    check('#435 右页先翻译再改色',page.text==='§8码头');
    check('#435 同文不同页和空配方页各自保留',api.readPages(who(),1).head.endsWith?.('南星|§5湖心')&&
        api.A(who()).cats[0].entries[1].pages[1].t==='');
    check('#435 列表标题、简介和条目不做二次词典匹配',list.head==='enigpK章节|§8开始\n下一行'&&list.buttons[0][0]==='北星');
    check('#435 配方名称按节点显示且不改作者编号和图标',list.buttons[1][0]==='月亮石'&&
        list.buttons[0][1]==='textures/blue'&&page.buttons[0][0]==='north'&&api.A(who()).cats[0].entries[0].pages[1].r==='north');
    check('#435 仅修改各自的展示字段',api.A(who()).ui.menu_title==='记录'&&api.G(who()).ui.crafts==='制作'&&
        api.G(who()).rcats[0].title==='用具'&&api.G(who()).rcats[0].key==='group');
    check('#435 不改变玩家所选语言的原表',JSON.stringify(api.ACK)===JSON.stringify(story)&&
        JSON.stringify(api.GUIDE)===JSON.stringify(recipes)&&api.A(who('pt','en_US'))===api.ACK.pt);
    check('#435 交替访问玩家不串语言，缺译回退该玩家所选语言',api.G(who('es','zh-Hans')).names.note==='Paper note es'&&
        api.G(who('pt','zh-CN')).names['lab:orb']==='月亮石'&&api.G(who('en','zh_TW')).names['lab:orb']==='Moon stone en');
    const missing=await run([[zh,patch(words,[key('§7A pier')])]],{splitNewlines:true});
    check('#435 仅回填中文且缺少一页时不挤占相邻键',missing.api.readPages(who('pt'),0).text==='§8A pier pt'&&
        missing.api.A(who()).cats[0].entries[1].pages[0]==='§d湖心');
    const again=await run([[zh,await missing.fs.readText(zh)]]);
    check('#435 连续只回填中文保留源语言和后续顺序',again.en.get(key('§7A pier'))==='§7A pier en'&&
        again.zh.get(key('§dA lake',1))==='§d湖心'&&again.api.listScreen(who()).buttons[1][0]==='月亮石');
    const unsafe=new Map(words).set(key('Twin stars'),'¦R0¦破坏布局').set(key('A chapter'),'enigpQ误用');
    const guarded=await run([[en,old],[zh,patch(unsafe)]]);
    check('#435 译文不能冒充标题协议或页面标志',guarded.api.A(who('es')).cats[0].title==='A chapter es'&&
        guarded.api.readPages(who(),0).head.endsWith?.('Twin stars en|§5湖畔'));
    // 两份表都有同文名。先读只有配方标题的法语稿时，仍以完整稿恢复这两个文件的先后。
    const shared=files.map(([p,s])=>[p,p===ack?s.replace(/"Twin stars [a-z]+"/g,'"Shared compass"'):
        p===guide?s.replace(/"Paper note [a-z]+"/g,'"Shared compass"'):s]);
    const basis=await run([],{},shared), fr='RP/texts/fr_FR.lang';
    const common=[...basis.en].find(([,s])=>s==='Shared compass')?.[0];
    const prior=await basis.fs.readText(zh);
    const partial=prior.split(/\r?\n/).filter(s=>!s.startsWith('script.')||s.endsWith('=Bright tools en')).join('\n');
    const mixed=await run([[fr,partial],[zh,prior.replace(common+'=Shared compass',common+'=共享罗盘')]],
        {targetLangs:['en_US','zh_CN','fr_FR']},shared);
    check('#435 部分语言先读不改变完整稿中重复名称的归属',common&&mixed.api.G(who()).names.note==='共享罗盘'&&
        mixed.api.A(who()).cats[0].entries[1].title==='共享罗盘'&&mixed.en.get(common)==='Shared compass');
    const baked=await run([],{bakeZh:true,bakeLang:Object.fromEntries(words)});
    check('#435 固定写入时也可用上传译稿',baked.api.G(who('pt','en_US')).names['lab:orb']==='月亮石');
    const off=await run(bi,{injectRuntime:false}), fields=await run(bi,{scriptLangFields:'off'});
    check('#435 关闭运行时或多语字段时不启用书页改写',off.code===new Map(files).get(book)&&
        fields.api.A(who())===fields.api.ACK.en);
    const unrelated=await run(bi,{},files.map(([k,s])=>[k,k===book?s.replace('./ack_data.js','./other.js'):s]));
    check('#435 不匹配导入的同名脚本维持原行为',unrelated.api.G(who())===unrelated.api.GUIDE.en);
    await NS.runPipeline(fs,{processScripts:true,injectRuntime:true});
    check('#435 重复处理同一成品不重写业务脚本',await fs.readText(book)===code);
};
