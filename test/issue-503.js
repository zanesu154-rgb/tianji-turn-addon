'use strict';
const vm = require('node:vm');

module.exports = async function selectedLanguage(NS,MemFS,check) {
    const folder='BP/scripts/guide/', reader=folder+'ack_book.js', pages=folder+'ack_data.js', recipes=folder+'guide_data.js';
    const file=l=>'RP/texts/'+l+'.lang', clients=['en_US','es_ES','pt_BR','zh_CN'], codes=['pt','en','es'];
    const prompt='§lSelect a language\n\nRead the options below.\nYou can choose once.';
    const tables=f=>Object.fromEntries(codes.map(code=>[code,f(s=>s+' '+code,code)]));
    const book=tables(t=>({ui:{menu_title:t('Field notes'),menu_body:t('Choose a topic'),crafts:t('Materials'),lang_body:prompt},
        cats:[{title:t('Stone samples'),entries:[{title:t('Workshop'),pages:[t('First step'),t('The second step')]}]},
              {title:t('Timber'),entries:[]}]}));
    const recipe=tables((t,l)=>({ui:{crafts:t('Fittings'),back:t('Return'),lang_body:prompt,
        confirm_title:t('Save these settings'),confirm_body:t('Check your choice'),yes:t('Accept'),no:t('Return'),saved_lang:t('Saved choice')},
        rcats:[{title:t(l==='en'?'Stone sample':'Stone samples'),key:'stone'}],
        names:{top:t('Glass bead'),bottom:t('Glass bead'),side:t('Copper wire'),edge:t('Gold wire'),end:t('Silver wire')}}));
    const manifest=(type,n)=>JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Workshop',description:type,uuid:'50300000-0000-4000-8000-00000000000'+n}});
    const source=[
        'import {ActionFormData, MessageFormData} from "@minecraft/server-ui";',
        'import {getLang, setLang} from "../lore/lang.js";',
        'import {ACK} from "./ack_data.js"; import {GUIDE} from "./guide_data.js";',
        'const A=player=>ACK[getLang(player)], G=player=>GUIDE[getLang(player)];',
        'function readPages(player){',
        ' const pages=A(player).cats[0].entries[0].pages, flags="¦B0¦L1¦R1¦", left=pages[0];',
        ' return new ActionFormData().title("enigpQ"+flags+left).body(pages[1]).button(G(player).names.top);',
        '}',
        'function listScreen(player,name,intro,rows){',
        ' const left=name+"|"+intro, form=new ActionFormData().title("enigpK"+left).body(" ");',
        ' for(const row of rows)form.button(row.t,row.icon);',
        ' if(player.trace)player.sendMessage(rows[0].t);',
        ' return form;',
        '}',
        'function main(player){',
        ' const a=A(player), g=G(player);',
        ' return listScreen(player,a.ui.menu_title,a.ui.menu_body,[',
        '  {t:a.cats[0].title,icon:"textures/stone"},{t:a.cats[1].title},{t:g.rcats[0].title},{t:g.names.bottom}]);',
        '}',
        'function chooseLanguage(player,sel,save){',
        ' const codes=["pt","en","es"], rows=codes.map(t=>({t}));',
        ' const ask=listScreen(player,"Start",GUIDE.pt.ui.lang_body,rows);',
        ' const u=GUIDE[codes[sel]].ui;',
        ' const f=new MessageFormData().title(u.confirm_title).body(u.confirm_body).button1(u.no).button2(u.yes);',
        ' if(save && setLang(player,codes[sel]))player.sendMessage(u.saved_lang);',
        ' return {ask,f};',
        '}'
    ].join('\n');
    class Form {
        buttons=[];
        title(v){this.head=v;return this;}
        body(v){this.text=v;return this;}
        button(v,icon){this.buttons.push([v,icon]);return this;}
        button1(v){return this.button(v);}
        button2(v){return this.button(v);}
    }
    function who(code,locale) {
        const p={code,writes:[],messages:[],sendMessage(v){this.messages.push(v);}};
        if(locale==='error')Object.defineProperty(p,'clientSystemInfo',{get(){throw Error('unavailable');}});
        else if(locale)p.clientSystemInfo={locale};
        return p;
    }
    async function run(history=[],options={},body=source) {
        const fs=new MemFS([
            ['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/lore/lang.js','export function getLang(p){return p.code;} export function setLang(p,l){return true;}'],
            [pages,'export const ACK='+JSON.stringify(book)+';'],[recipes,'export const GUIDE='+JSON.stringify(recipe)+';'],
            [reader,body],...history
        ]);
        await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,targetLangs:clients,...options});
        const ctx=vm.createContext({ActionFormData:Form,MessageFormData:Form,getLang:p=>p.code,
            setLang(p,l){p.writes.push(l);p.code=l;return true;}});
        for(const [path,names]of [[pages,'ACK'],[recipes,'GUIDE'],[reader,'A,G,main,readPages,chooseLanguage']]){
            const js=await fs.readText(path);
            acorn.parse(js,{ecmaVersion:'latest',sourceType:'module'});
            const local=js.replace(/^import .*$/gm,'').replace(/export const /g,'const ');
            const api=vm.runInContext('(()=>{'+local+'\nreturn {'+names+'}})()',ctx,{timeout:2000});
            Object.assign(ctx,api);
        }
        const langs=await Promise.all(clients.map(async l=>[file(l),await fs.readText(file(l))]));
        return {api:ctx,fs,langs,script:await fs.readText(reader),en:NS.parseLang(langs[0][1])};
    }
    const test=(label,ok)=>check('#503 '+label,!!ok);
    const first=await run(), again=await run([first.langs[0],first.langs.at(-1)]), zh=await run(first.langs.slice(-1));
    function reads(api,code,client) {
        const p=who(code,client), a=book[code],g=recipe[code],f=api.main(p),pages=api.readPages(p);
        return api.A(p)===api.ACK[code]&&api.G(p)===api.GUIDE[code]&&
            f.head==='enigpK'+a.ui.menu_title+'|'+a.ui.menu_body&&f.buttons[0][1]==='textures/stone'&&
            f.buttons[0][0]===a.cats[0].title&&f.buttons[1][0]===a.cats[1].title&&f.buttons[2][0]===g.rcats[0].title&&
            f.buttons[3][0]===g.names.bottom&&pages.head==='enigpQ¦B0¦L1¦R1¦'+a.cats[0].entries[0].pages[0]&&
            pages.text===a.cats[0].entries[0].pages[1]&&pages.buttons[0][0]===g.names.top;
    }
    for(const [label,r]of [['首次',first],['双语',again],['仅中文',zh]]) {
        test(label+'转换后客户端默认词典不改三种书内语言',codes.every(l=>clients.every(c=>reads(r.api,l,c))));
        test(label+'无客户端语言或读取失败时沿用原表',codes.every(l=>[null,'error','de_DE'].every(c=>reads(r.api,l,c))));
        test(label+'确认前按即将选择的语言显示，拒绝时不写入',codes.every((l,i)=>{
            const p=who('pt','en_US'),{ask,f}=r.api.chooseLanguage(p,i,false),u=recipe[l].ui;
            return ask.head==='enigpKStart|'+prompt&&ask.buttons.map(v=>v[0]).join()===codes.join()&&
                f.head===u.confirm_title&&f.text===u.confirm_body&&f.buttons[0][0]===u.no&&f.buttons[1][0]===u.yes&&
                p.code==='pt'&&!p.writes.length&&!p.messages.length;
        }));
        test(label+'保存消息及下一页沿用选择，只写一次',codes.every((l,i)=>{
            const p=who('en','error');
            r.api.chooseLanguage(p,i,true);
            return p.writes.join()===l&&p.messages.length===1&&p.messages[0]===recipe[l].ui.saved_lang&&
                r.api.main(p).buttons[1][0]===book[l].cats[1].title;
        }));
    }
    const get=(s,index=0)=>[...first.en].filter(([k,v])=>k.startsWith('script.')&&v===s+' en')[index]?.[0];
    const labels=[get('Stone samples'),get('Stone sample'),get('Glass bead'),get('Glass bead',1),
        get('Save these settings'),get('Check your choice'),get('Return',1),get('Accept'),get('Saved choice')];
    const edit=(raw,replacements)=>raw.split(/\r?\n/).map(line=>{
        const k=line.split('=')[0];
        return replacements.has(k)?k+'='+replacements.get(k):line;
    }).join('\n');
    test('同名配方、确认和返回按钮分别有自己的位置',new Set(labels).size===9&&!labels.includes(undefined));
    const marker=(l,i)=>'〔'+l+'·'+i+'〕',changes=l=>new Map(labels.map((k,i)=>[k,marker(l,i)]));
    const history=first.langs.map(([p,raw],i)=>[p,edit(raw,changes(clients[i]))]);
    const mixed=await run(history);
    function custom(api,loc,lang=loc) {
        const value=i=>marker(lang,i);
        return codes.every((l,i)=>{
            const p=who('en',loc),f=api.chooseLanguage(p,i,true).f,main=api.main(p);
            return f.head===value(4)&&f.text===value(5)&&f.buttons[0][0]===value(6)&&f.buttons[1][0]===value(7)&&
                p.messages[0]===value(8)&&p.code===l&&main.buttons[0][0]===value(0)&&main.buttons[1][0]===book[l].cats[1].title&&
                main.buttons[2][0]===value(1)&&main.buttons[3][0]===value(3)&&api.readPages(p).buttons[0][0]===value(2);
        });
    }
    for(const client of clients)test('四份无注释手译独立使用 '+client,custom(mixed.api,client));
    // 各语言都翻译了配方标题和其中一种材料，已没有一份稿子保留这些位置的英文。
    const subset=first.langs.map(([path,raw],i)=>[path,edit(raw,new Map([1,2].map(j=>[labels[j],marker(clients[i],j)])))]);
    const both=await run(subset);
    test('所有语言都改写同一材料时，标题不占用同名材料的键',clients.every((l,i)=>{
        const p=who('pt',l),draft=NS.parseLang(both.langs[i][1]);
        return draft.get(labels[1])===marker(l,1)&&draft.get(labels[2])===marker(l,2)&&
            both.api.G(p).names.top===marker(l,2)&&both.api.G(p).names.bottom===recipe.pt.names.bottom&&
            both.api.main(p).buttons[2][0]===marker(l,1);
    }));
    const partial=await run(history.map((x,i)=>i===1?x:first.langs[i]));
    test('只有西语手译时，连字符地区代码可读且不覆盖其他地方',custom(partial.api,'es-ES','es_ES')&&
        codes.every(l=>['es_MX','pt_BR','en_US',null].every(c=>reads(partial.api,l,c))));
    const fixed=await run(history,{bakeZh:true});
    test('固定写入时使用中文，并保留原书的选择和缺译',clients.concat([null,'error']).every(l=>custom(fixed.api,l,'zh_CN')));
    const literal=await run([],{bakeZh:true,bakeLang:Object.fromEntries(changes('upload'))});
    test('另传固定写入稿时按字段读取，提示和保存消息都可译',custom(literal.api,'es_ES','upload'));
    const reimport=await run(mixed.langs,{splitNewlines:true});
    test('重导后逐键保留标记且没有额外的同名条目',clients.every((l,i)=>{
        const map=NS.parseLang(reimport.langs[i][1]);
        return [...changes(l)].every(([k,v])=>map.get(k)===v)&&custom(reimport.api,l);
    }));
    test('交替访问不修改原始数据和代码标志',JSON.stringify(mixed.api.ACK)===JSON.stringify(book)&&
        JSON.stringify(mixed.api.GUIDE)===JSON.stringify(recipe)&&codes.every(l=>reads(mixed.api,l,'it_IT')));
    const entry=m=>[...m].filter(([k])=>/^script\.(ack|guide)_data\.str(?:_\d+)?$/.test(k));
    for(const splitNewlines of [false,true]){
        const seed=splitNewlines?await run([],{splitNewlines}):first,rows=entry(seed.en);
        const original=splitNewlines?prompt.split('\n')[0]:prompt.replace(/\n/g,'\\n');
        const key=rows.find(([,s])=>s===original)?.[0], title='§e选择语言';
        const ink=new Map([[key,title],[labels[2],'玻璃珠']]);
        let draft=edit(seed.langs.at(-1)[1],ink);
        const expected=splitNewlines?prompt.replace(prompt.split('\n')[0],title):title;
        for(let i=0;i<2;i++){
            const out=await run([[file('zh_CN'),draft]],{splitNewlines:i?splitNewlines:!splitNewlines});
            const p=who('es','zh-CN'),asked=out.api.chooseLanguage(p,1,false).ask;
            draft=out.langs.at(-1)[1];
            test((splitNewlines?'拆行':'整段')+'选项切换后，首屏和同名材料各自保留第'+(i+1)+'轮',
                key&&asked.head==='enigpKStart|'+expected&&out.api.G(p).names.top==='玻璃珠'&&
                rows.length===entry(out.en).length&&rows.every(([k,s])=>out.en.get(k)===s)&&
                [...ink].every(([k,v])=>NS.parseLang(draft).get(k)===v));
        }
    }
    const bad=await run([[file('es_ES'),edit(first.langs[1][1],new Map([[labels[0],'enigpQinvalid'],[labels[5],'¦B1¦bad']]))]]);
    const user=who('pt','es_ES');
    test('手译带页面协议标记时回退原字段',bad.api.main(user).buttons[0][0]===book.pt.cats[0].title&&
        bad.api.chooseLanguage(user,1,false).f.text===recipe.en.ui.confirm_body);
    const traced=who('es','en_US');traced.trace=true;first.api.main(traced);
    test('列表里另发的聊天仍由通常的运行时处理',traced.messages[0]?.rawtext?.length>0);
    const other=await run(history,{},source.replace('./ack_data.js','./archive.js'));
    test('未核实的同名脚本不改语言选择器',!other.script.includes('__lfmcBook')&&other.api.G(who('pt','es_ES'))===other.api.GUIDE.pt);
    await NS.runPipeline(mixed.fs,{processScripts:true,injectRuntime:true,targetLangs:clients});
    test('已注入的书再次转换时没有重复绑定',await mixed.fs.readText(reader)===mixed.script);
};
