const vm = require('node:vm');

module.exports = async function warHistory(NS, MemFS, check) {
    const game = 'BP/scripts/casino/games/cards.js', dict = 'BP/scripts/casino/lang.js', rp = 'RP/texts/';
    const manifest = type => JSON.stringify({format_version:2,header:{
        name:type,description:type,version:[2,7,0],
        uuid:(type==='data'?'2155':'2156')+'ace0-dddd-4222-bbbb-0123456789ab'
    },modules:[{type}]});
    const script = `import {t,fmt,ICON} from '../core.js';
import {menu} from '../ui.js';
export function warRound(p, bet, canWar) {
    const btn = canWar ? [[t(p, 'war.go', fmt(bet)), ICON.cards], [t(p, 'war.surrender'), ICON.exit]] : [[t(p, 'war.surrender'), ICON.exit]];
    return menu(p, t(p, 'war.tie'), btn);
}`;
    const key = i => 'script.lang.str_' + (274 + i%6 + 448*Math.floor(i/6));
    const names = ['war.ready','war.cards','war.tie','war.go','war.surrender','war.war_cards'];
    const en = ['Higher card wins!', 'You: {0}   Dealer: {1}', '§eTie! Go to war or surrender half your bet.',
        'Go to WAR (+{0})', 'Surrender (get half back)', 'WAR - You: {0}   Dealer: {1}',
        '¡La carta más alta gana!', 'Tú: {0}   Dealer: {1}', '§e¡Empate! Ve a la guerra o ríndete y recupera la mitad.',
        'Ir a la GUERRA (+{0})', 'Rendirse (recuperas la mitad)', 'GUERRA - Tú: {0}   Dealer: {1}'];
    const zh = ['闲家胜','你：{0}   庄家：{1}','点数大者胜！','开战 (+{0})','§e平局！请决定是否开战。','开战 - 你：{0}   庄家：{1}',
        '闲家胜','你：{0}   庄家：{1}','点数大者胜！','挑战 (+{0})','§e平局！请决定是否开战。','开战 - 你：{0}   庄家：{1}'];
    // The real English and Spanish labels share a long, continuous series.
    const filler = Array.from({length:3},(_,i)=>['spacer'+i,'§bBonus '+i]);
    const table = start => JSON.stringify(Object.fromEntries(names.map((f,i)=>[f,en[start+i]]).concat(start?[]:filler)));
    const dictionary = 'const en='+table(0)+'; const es='+table(6)+'; export const L={en,es};';
    const lang = rows => '## ==== addon-i18n ====\n' + rows.map((v,i)=>v ? key(i)+'='+v+'\n' : '').join('') +
        filler.map(([,s],i)=>'script.lang.str_'+(380+i*120)+'='+(rows===en?s:'§b奖励 '+i)+'\n').join('');
    async function run({src=script,fields=dictionary,cn=lang(zh),english}={}) {
        const mem = new MemFS([['BP/manifest.json',manifest('data')],['RP/manifest.json',manifest('resources')],
            [dict,fields],[game,src],[rp+'zh_CN.lang',cn]]);
        if (english) mem.writeText(rp+'en_US.lang',english);
        const {ctx} = await NS.runPipeline(mem,{targetLangs:['en_US','zh_CN']});
        const box = vm.createContext({
            ICON:{cards:'cards',exit:'exit'},fmt:n=>'$'+n,menu:(_,body,rows)=>rows,
            t:(p,k,n)=>box.L[p.lang][k].replace('{0}',n)
        });
        for (const [file,id] of [[dict,'L'],[game,'warRound']]) {
            const js = await mem.readText(file), ast = acorn.parse(js,{sourceType:'module',ecmaVersion:'latest'});
            const body = ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>js.slice(n.declaration?.start??n.start,n.end)).join('\n');
            vm.runInContext('{\n'+body+'\nglobalThis.'+id+'='+id+';\n}',box,{timeout:1000});
        }
        const out = await mem.readText(rp+'zh_CN.lang');
        return {cn:out,english:await mem.readText(rp+'en_US.lang'),values:NS.parseLang(out),
            recovered:ctx.numberedScriptKeys.has(key(3)) && ctx.dedupe.get('script\u0000'+en[3])!==key(3),
            pin:ctx.btaPinnedScriptKeys?.has(key(3)),buttons:(lang,locale='zh_CN',can=true)=>
                box.warRound({lang,clientSystemInfo:{locale}},25,can)};
    }
    for (const [mode,rounds] of [
        ['仅中文',[false,false,false,false]], ['双语',[true,true,true,true]],
        ['仅中文转双语',[false,true,true,true]], ['双语转仅中文',[true,false,false,false]],
        ['交替回填',[false,true,false,true]],
    ]) {
        let last={cn:lang(zh),english:lang(en)}, ok=true;
        for (const both of rounds) {
            last = await run({cn:last.cn,english:both?last.english:undefined});
            for (const [author,i] of [['en',3],['es',9]]) {
                const [[label,icon],surrender] = last.buttons(author);
                ok &&= label.translate===key(i) && label.with.join()==='$25' && icon==='cards' &&
                    last.values.get(key(i))===zh[i].replace('{0}','%1$s') && surrender[0]===en[i+1] &&
                    last.buttons(author,'en_US')[0][0]===en[i].replace('{0}','$25') &&
                    last.buttons(author,'zh_CN',false).length===1;
            }
        }
        check('#205 开战按钮保留两套金额与原有投降分支，连续回填 '+mode,ok);
    }
    const control = await run({cn:lang(zh).replaceAll('(+{0})','[+{0}]')});
    const recovered = await run();
    const keyFor = (result,text) => [...NS.parseLang(result.english)].find(([,v])=>v===text)?.[0];
    const ordinary = keyFor(recovered,en[3])+'='+en[3];
    const numbered = key(3)+'='+en[3].replace('{0}','%1$s');
    check('#205 开战按钮恢复旧键不改变后续投降按钮的序号', !control.recovered && recovered.recovered &&
        [4,10].every(i=>keyFor(control,en[i]) && keyFor(control,en[i])===keyFor(recovered,en[i])));
    for (const [author,i,other,j] of [['en',3,'es',9],['es',9,'en',3]]) {
        const gap = await run({cn:lang(zh.map((v,n)=>i===n?null:v))});
        check('#205 开战按钮缺行只回退本语言 '+author,gap.pin &&
            gap.buttons(author)[0][0]===en[i].replace('{0}','$25') && gap.buttons(other)[0][0].translate===key(j));
        const malformed = await run({cn:lang(zh.map((v,n)=>i===n?v.replace('{0}','{1}'):v))});
        check('#205 开战按钮错误金额只回退本语言 '+author,malformed.pin &&
            malformed.buttons(author)[0][0]===en[i].replace('{0}','$25') &&
            malformed.buttons(other)[0][0].translate===key(j) && malformed.values.get(key(j))===zh[j].replace('{0}','%1$s'));
    }
    for (const [name,opts] of [
        ['其他表项',{fields:dictionary.replace('war.go','war.other')}],
        ['非原菜单',{src:script.replace('../ui.js','../other.js')}],
        ['无金额前缀',{cn:lang(zh).replace('开战 (+','开战 (')}],
        ['重复历史行',{cn:lang(zh)+key(3)+'='+zh[3]+'\n'}],
        ['已有双语原文',{english:lang(en)}],
        ['移位原文',{english:lang(en.map((v,i)=>i===3?null:i===2?en[3]:v))}],
        ['双语回填时普通原文移位',{cn:recovered.cn,english:recovered.english.replace(ordinary,'script.lang.str_909='+en[3])}],
        ['双语回填时另有同文',{cn:recovered.cn,english:recovered.english+'script.lang.str_909='+en[3]+'\n'}],
        ['双语回填时编号行重复',{cn:recovered.cn,english:recovered.english+numbered+'\n'}],
        ['双语回填时普通键已有其他译文',{cn:recovered.cn.replace(ordinary,ordinary.replace(en[3],'另有译文 (+{0})')),english:recovered.english}],
        ['作者键',{cn:key(3)+'='+zh[3]+'\n'+lang(zh)}],
    ]) check('#205 开战按钮不恢复'+name,!(await run(opts)).recovered);
};
