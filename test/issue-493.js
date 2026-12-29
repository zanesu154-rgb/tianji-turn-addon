'use strict';

const vm = require('node:vm');
const stats = 'BP/scripts/casino/stats.js';
const manifest = (type,minor) => JSON.stringify({format_version:2,header:{name:'Example',
    description:'Demo',version:[2,7,minor],uuid:'12005a51-d374-4e81-9c04-d74b8372910'+type.length},modules:[{type}]});
const runtime = '// ---- i18n runtime (auto-generated) ----\nconst bridge = { M:lookup, reg(){} };\n// ---- end i18n runtime ----\n';
const template = [
    "import { ActionFormData } from '@minecraft/server-ui';",
    "import { t, fmt, show } from './core.js';",
    'export function record(p, game, bet, ret) {',
    '  const g = gload();',
    '  g.top.push({ n: p.name, v: ret - bet, g: game });',
    '}',
    'export async function showTop(p) {',
    '  const g = gload();',
    "  const lines = [t(p, 'top.body')];",
    "  (g.top ?? []).forEach((e, i) => lines.push(`§e${i + 1}. §f${e.n} §a+${fmt(e.v)} §7(${t(p, 'game.' + e.g)})`));",
    "  if (!(g.top ?? []).length) lines.push(t(p, 'top.empty'));",
    "  await show(p, new ActionFormData().title(bridge.M(t(p, 'top.title'))).body(bridge.M(lines.join('\\n'))).button(bridge.M(t(p, 'back')), ICON.exit));",
    '}'
].join('\n');
const source = runtime+template;
const convert = async (NS,MemFS,text=source,opts={},minor=0,extra=[]) => {
    const dict = runtime+'export const L={en:{},es:{}};';
    const fs = new MemFS([
        ['BP/manifest.json',manifest('data',minor)],['RP/manifest.json',manifest('resources',0)],
        [stats,text],['BP/scripts/casino/lang.js',dict],
        ['RP/texts/en_US.lang','board=High scores\n'],['RP/texts/zh_CN.lang','board=成绩榜\n'],...extra
    ]);
    await NS.runPipeline(fs,{targetLangs:['en_US','zh_CN'],injectRuntime:true,...opts});
    return fs;
};
module.exports = async (NS,MemFS,check) => {
    const first = await convert(NS,MemFS);
    const code = first.files.get(stats);
    check('#493 mapper identified',code.includes('__lfmcRankNames('),code.slice(-120));
    const repeat = await convert(NS,MemFS,code);
    check('#493 once',repeat.files.get(stats)===code);
    check('#493 dictionary unchanged',first.files.get('BP/scripts/casino/lang.js')===runtime+'export const L={en:{},es:{}};');

    const display = {
        header:'昨日排行',top:'本周赢家',empty:'暂无成绩',back:'上一步',red:'绯红',black:'乌黑',weekly:'本周赢家',game:'投币',
    };
    const read = block => {
        if (typeof block === 'string') return block;
        if (block.rawtext) return block.rawtext.map(read).join('');
        if (block.translate) return display[block.translate];
        return block.text;
    };
    // Use both the fragmented and combined text runs produced by the
    // runtime. A translated prefix of a longer name must also stay literal.
    const localize = text => {
        const key = {Scores:'header',Winners:'top',Empty:'empty',Back:'back'}[text];
        if (key) return {rawtext:[{translate:key}]};
        if (!text.startsWith('Scores\n')) return text;
        const rawtext = [{translate:'header'}];
        for (const [i,line] of text.split('\n').slice(1).entries()) {
            rawtext.push({text:'\n'});
            if (line==='Empty') {
                rawtext.push({translate:'empty'});
                continue;
            }
            const who = /^§e\d+\. §f(Red|Black|Winners|Coin)(.*?) §a\+/.exec(line);
            if (!who) {
                rawtext.push({text:line});
                continue;
            }
            const key = {Red:'red',Black:'black',Winners:'weekly',Coin:'game'}[who[1]];
            const prefix = '§e'+(i+1)+'. §f';
            if (i%2) rawtext.push({text:prefix});
            else rawtext.push({text:'§e'},{text:(i+1)+'. '},{text:'§f'});
            rawtext.push({translate:key});
            const tail = line.slice(prefix.length+who[1].length,-5);
            if (i%2) rawtext.push({text:tail});
            else rawtext.push({text:who[2]+' '},{text:'§a'},{text:tail.slice(who[2].length+3)});
            rawtext.push({translate:'game'},{text:')'});
        }
        return {rawtext};
    };
    const run = async (script,names,lookup=localize) => {
        const saved = {top:[]}, forms = [];
        class Form {
            title(v){this.heading=v;return this;}
            body(v){this.message=v;return this;}
            button(v,icon){this.back=[v,icon];return this;}
        }
        const t = (p,k) => ({'top.body':'Scores','top.title':'Winners','top.empty':'Empty','game.coin':'Coin',back:'Back'}[k]);
        const context = {lookup,ActionFormData:Form,t,fmt:v=>'$'+v,gload:()=>saved,
            show:async(p,f)=>forms.push(f),ICON:{exit:'close'}};
        const init=script.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\n;({ record, showTop })';
        const api=vm.runInNewContext(init,context,{timeout:1000});
        names.forEach((name,i)=>api.record({name},'coin',7,290-i));
        const old=JSON.stringify(saved);
        await api.showTop({});
        check('#493 single display '+names.length,forms.length===1&&JSON.stringify(saved)===old);
        const {heading,message,back}=forms[0];
        check('#493 unrelated '+names.length,read(heading)==='本周赢家'&&read(back[0])==='上一步'&&back[1]==='close');
        return message;
    };
    for (const [id,names] of Object.entries({
        empty:[],solo:['Red'],same:['Coin','Coin','Winners'],prefix:['Black2','Red Fox','Coin Flip','Ruby'],
        all:['Red','Black','Winners','Coin','Red123','Red Green','Black Tie','Coin %1$s','Red 名字','Winners 2']
    })) {
        const msg=await run(code,names);
        const lines=read(msg).split('\n');
        check('#493 header '+id,lines[0]===display.header&&lines.length===Math.max(names.length,1)+1);
        if (!names.length) check('#493 empty board',lines[1]===display.empty);
        for (const [i,name] of names.entries()) {
            const game=name==='Ruby'?'Coin':display.game;
            const wanted='§e'+(i+1)+'. §f'+name+' §a+$'+(283-i)+' §7('+game+')';
            check('#493 preserve '+id+' '+name,lines[i+1]===wanted,lines[i+1]);
        }
        const translated=msg.rawtext.filter(r=>r.translate).map(r=>r.translate);
        check('#493 keep just heading, game and empty translations '+id,
            translated.join()===['header',...(!names.length?['empty']:names.filter(n=>n!=='Ruby').map(()=>'game'))].join());
    }
    const simple = t => t==='Winners'||t==='Back'?localize(t):t;
    check('#493 plain body',await run(code,['Red'],simple)==='Scores\n§e1. §fRed §a+$283 §7(Coin)');

    for (const [name,text,options,version] of [
        ['disabled',source,{processScripts:false}],['runtime off',source,{injectRuntime:false}],
        ['version',source,{},1],['different source',source.replace('n: p.name','n: p.alias')],
        ['other module',source.replace('./core.js','./alternate.js')],
        ['other layout',source.replace('§a+','§a-')],['non-player',source.replace('e.n}','e.title}')],
        ['another view',source.replace('showTop','preview')],['other order',source.replace('i + 1','i + 2')],
        ['no match',source.replace("lines.join('\\n')","lines.join(' / ')")],
        ['custom',source.replace('const g = gload();\n  const lines','const g = gload();\n  g.top.reverse();\n  const lines')],
        ['other receiver',source.replace('await show(p','await show(q')]
    ]) {
        const result=await convert(NS,MemFS,text,options,version);
        check('#493 guard '+name,result.files.get(stats)===text);
    }
    const other='BP/scripts/other/stats.js';
    const alone=await convert(NS,MemFS,source,{},0,[[other,source]]);
    check('#493 path',alone.files.get(other)===source);
    check('#493 action',alone.files.get(stats)===code);
    const alt=source.replace(/bridge/g,'bridge2').replace(/\n/g,'\r\n');
    const changed=(await convert(NS,MemFS,alt)).files.get(stats);
    check('#493 alternate binding',changed.includes('__lfmcRankNames(bridge2.M('));
    check('#493 alternate works',read(await run(changed,['Red'])).includes('§fRed §a+'));
};
