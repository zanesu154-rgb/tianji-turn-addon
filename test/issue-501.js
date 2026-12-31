'use strict';
const vm=require('node:vm');

module.exports=async function bookNames(NS, MemFS, check) {
    const path='BP/scripts/guide/', reader=path+'ack_book.js', data=path+'guide_data.js', pages=path+'ack_data.js';
    const zh='RP/texts/zh_CN.lang', en='RP/texts/en_US.lang', fr='RP/texts/fr_FR.lang';
    const colors=['blue','green','yellow','gold','red'];
    const locales=f=>Object.fromEntries(['pt','en','es'].map(l=>[l,f(t=>t+' '+l)]));
    const story=locales(t=>({ui:{menu_title:t('Mosaic handbook'),crafts:t('Supplies')},cats:[{
        title:t('Materials'),entries:colors.map(id=>({id,title:t('Section heading'),pages:[t('§aWorkshop note')]}))
    }]}));
    const parts=locales(t=>({ui:{crafts:t('Tile workshop')},rcats:[{key:'tools',title:t('Tools')}],
        names:{clay:t('Soft clay'),...Object.fromEntries(colors.map(c=>[c,t('Glazed tile')])),grout:t('Lime grout')}}));
    const manifest=(type,i)=>JSON.stringify({format_version:2,modules:[{type}],
        header:{name:'Workshop',description:type,uuid:'50100000-0000-4000-8000-00000000000'+i}});
    const code=[
        'import {ACK} from "./ack_data.js";', 'import {GUIDE} from "./guide_data.js";',
        'import {ActionFormData} from "@minecraft/server-ui";',
        'import {getLang} from "../lore/lang.js";',
        'const A=player=>ACK[getLang(player)], G=player=>GUIDE[getLang(player)];',
        'function readPages(player,i){',
        ' const row=A(player).cats[0].entries[i], flags="¦B0¦L1¦R0¦", left=row.title+"|"+row.pages[0];',
        ' return new ActionFormData().title("enigpQ"+flags+left).body(G(player).names[row.id]);',
        '}',
        'function listScreen(player){',
        ' const left=A(player).ui.menu_title, f=new ActionFormData().title("enigpK"+left);',
        ' for(const row of A(player).cats[0].entries) f.button(G(player).names[row.id],row.id);',
        ' return f;',
        '}'
    ].join('\n');
    class Form {
        buttons=[];
        title(x){this.heading=x;return this;}
        body(x){this.text=x;return this;}
        button(...a){this.buttons.push(a);return this;}
    }
    async function run(prior=[],opts={},[chapters,materials]=[story,parts]) {
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            ['BP/scripts/lore/lang.js','export function getLang(p){return p.lang;}'],
            [pages,'export const ACK='+JSON.stringify(chapters)+';'],[data,'export const GUIDE='+JSON.stringify(materials)+';'],
            [reader,code],...prior]);
        await NS.runPipeline(fs,{processScripts:true,injectRuntime:true,...opts});
        const ctx=vm.createContext({ActionFormData:Form,getLang:p=>p.lang});
        for (const [file,names] of [[pages,'ACK'],[data,'GUIDE'],[reader,'listScreen,readPages,G,A']]) {
            const src=await fs.readText(file);
            acorn.parse(src,{sourceType:'module',ecmaVersion:'latest'});
            const local=src.replace(/^import .*$/gm,'').replace(/export const /g,'const ');
            Object.assign(ctx,vm.runInContext('(()=>{'+local+'\nreturn {'+names+'}})()',ctx,{timeout:2000}));
        }
        const english=await fs.readText(en), chinese=await fs.readText(zh);
        return {fs,ctx,english,chinese,map:NS.parseLang(chinese),source:NS.parseLang(english)};
    }
    const fresh=await run(), keys=s=>[...fresh.source].filter(([k,v])=>k.startsWith('script.')&&v===s+' en').map(([k])=>k);
    const ids=keys('Glazed tile'), titles=keys('Section heading'), notes=keys('§aWorkshop note');
    const verify=(s,b)=>check('#501 '+s,!!b);
    verify('同名材料、章节、正文分别有独立的路径', [ids,titles,notes].every(list=>list.length===colors.length));
    const edit=(pairs,drop=[],text=fresh.chinese)=>text.split(/\r?\n/).map(row=>{
        const k=row.split('=')[0];
        return drop.includes(k)?null:pairs.has(k)?k+'='+pairs.get(k):row;
    }).filter(x=>x!==null).join('\n');
    const player=(lang,locale='zh_CN')=>({lang,clientSystemInfo:{locale}});
    const match=(r,words,locale='zh_CN')=>['en','es','pt'].every(lang=>{
        const who=player(lang,locale), f=r.ctx.listScreen(who);
        return f.buttons.length===colors.length&&colors.every((id,i)=>{
            const g=r.ctx.G(who), a=r.ctx.A(who).cats[0].entries[i], p=r.ctx.readPages(who,i);
            const name=words.get(ids[i])||parts[lang].names[id], title=words.get(titles[i])||story[lang].cats[0].entries[i].title;
            const note=words.get(notes[i])||story[lang].cats[0].entries[i].pages[0];
            return g.names[id]===name&&a.id===id&&a.title===title&&a.pages[0]===note&&f.buttons[i][0]===name&&
                f.buttons[i][1]===id&&p.text===name&&p.heading==='enigpQ¦B0¦L1¦R0¦'+title+'|'+note;
        });
    });
    const words=new Map([[ids[0],'蓝釉'],[ids[3],'金釉'],[titles[1],'青绿'],[notes[2],'金黄札记']]);
    const keep=(r,edits)=>[...edits].every(([k,v])=>r.map.get(k)===v)&&[...ids,...titles,...notes].every(k=>r.source.get(k)===fresh.source.get(k));
    for (const [kind,group] of [['材料',ids],['章节',titles],['正文',notes]]) for(const i of [0,2,4]) {
        const one=new Map([[group[i],kind+'手译']]), r=await run([[zh,edit(one)]]);
        verify('只改第'+(i+1)+'项'+kind+'时保留其键、列表及书页',keep(r,one)&&match(r,one));
    }
    for (const bi of [false,true]) {
        const label=bi?'双语':'仅中文';
        let raw=edit(words), source=fresh.english;
        for(let n=1;n<=3;n++) {
            const r=await run(bi?[[en,source],[zh,raw]]:[[zh,raw]],{splitNewlines:n===2});
            verify(label+'回填第'+n+'轮保持独立手译和书内语言',keep(r,words)&&match(r,words));
            raw=r.chinese;source=r.english;
        }
        const gap=edit(words,[ids[1],titles[0],notes[0]]);
        const r=await run(bi?[[en,fresh.english],[zh,gap]]:[[zh,gap]]);
        verify(label+'未翻译的同名行缺失时不挤占已译行',keep(r,words)&&match(r,words));
    }
    const french=new Map([[ids[1],'Vert'],[notes[4],'Rouge']]);
    const mixed=await run([[fr,edit(french)],[zh,edit(words)]],{targetLangs:['en_US','zh_CN','fr_FR']});
    verify('两份译稿保留各自的同名材料和正文',match(mixed,words)&&match(mixed,french,'fr_FR')&&match(mixed,words));
    // 未指定客户端译稿时不启用书籍代理。书内选择器应返回原表，表单仍走通常的消息处理。
    verify('未提供译文的客户端继续使用玩家选择的原表',['en','es','pt'].every(lang=>{
        const p=player(lang,'de_DE'), api=mixed.ctx;
        return api.A(p)===api.ACK[lang]&&api.G(p)===api.GUIDE[lang];
    }));
    const show=(v,source)=>JSON.stringify(v,(k,x)=>k==='translate'?(source.get(x)||x):x);
    verify('没有该语言译稿时保留首次转换的表单内容与格式',['en','es','pt'].every(lang=>{
        const p=player(lang,'de_DE'), forms=r=>show([r.ctx.listScreen(p),...colors.map((_,i)=>r.ctx.readPages(p,i))],r.source);
        return forms(fresh)===forms(mixed);
    }));
    verify('切换语言后作者表、配方顺序和原标识不变',JSON.stringify(mixed.ctx.ACK)===JSON.stringify(story)&&
        JSON.stringify(mixed.ctx.GUIDE)===JSON.stringify(parts));

    const table=m=>[...m].filter(([k])=>/^script\.(?:ack|guide)_data\.str(?:_\d+)?$/.test(k));
    const sameKeys=(r,ref=fresh)=>table(r.source).length===table(ref.source).length&&
        table(ref.source).every(([k,s])=>r.source.get(k)===s);
    verify('两份译稿都没有英文时从脚本补出原文',sameKeys(mixed));
    const sameName=new Map([[ids[0],'单色砖'],[ids[1],'单色砖']]);
    const common=await run([[zh,edit(sameName)]]);
    verify('两处手改相同仍在不同材料上生效',sameKeys(common)&&keep(common,sameName)&&match(common,sameName));
    let prior=[[fr,edit(french)],[zh,edit(words)]];
    for(let i=1;i<=3;i++){
        const r=await run(prior,{targetLangs:['en_US','zh_CN','fr_FR'],splitNewlines:i===2,fillMissing:i!==2});
        const f=NS.parseLang(await r.fs.readText(fr));
        verify('保留两份译稿和英文原文第'+i+'轮',sameKeys(r)&&keep(r,words)&&[...french].every(([k,v])=>f.get(k)===v)&&
            match(r,words)&&match(r,french,'fr_FR'));
        prior=[[fr,await r.fs.readText(fr)],[zh,r.chinese],[en,r.english]];
    }
    // 共享的原文字面量只在先处理的表里登记。另一份用相同键集、调过顺序的稿件不能改变归属。
    const both=JSON.parse(JSON.stringify([story,parts]));
    for(const lang of ['en','es','pt']){
        both[0][lang].cats[0].entries[1].title='Bridge tile';
        both[1][lang].names.grout='Bridge tile';
    }
    const basis=await run([],{},both), units=table(basis.source);
    const shared=units.find(([,v])=>v==='Bridge tile')?.[0];
    const reverse=s=>{
        const list=s.split(/\r?\n/), body=list.filter(x=>units.some(([k])=>x.startsWith(k+'=')));
        return list.map(x=>units.some(([k])=>x.startsWith(k+'='))?body.pop():x).join('\n');
    };
    const marked=v=>edit(new Map([[shared,v]]),[],basis.chinese);
    for(const [l,raw] of [[fr,reverse(marked('Pont'))],[zh,reverse(marked('桥砖'))]]){
        const other=l===fr?[zh,marked('桥砖')]:[fr,marked('Pont')];
        const r=await run([[l,raw],other],{targetLangs:['en_US','zh_CN','fr_FR']},both);
        verify('两张表同一组键时保留原稿中的共享条目，乱序稿为'+l,shared&&sameKeys(r,basis)&&
            [[fr,'fr_FR','Pont'],[zh,'zh_CN','桥砖']].every(([,loc,text])=>{
                const p=player('es',loc);
                return r.ctx.G(p).names.grout===text&&r.ctx.A(p).cats[0].entries[1].title===text;
            }));
    }
};
