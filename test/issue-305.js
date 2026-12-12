const vm = require('node:vm');

module.exports = async function linkedLore(NS, MemFS, check) {
    const provider = [
        'export function stamp(it,id){it.setLore([`§5Parcel code: ${id}`]);}',
        'export function local(it){const rows=it?.getLore?.();return rows[0].replace("§5Parcel code: ","");}',
    ].join('\n');
    const consumer = [
        'import {stamp,local} from "./cards.js";',
        'export function read(it){',
        ' if(it.getLore()[0]===undefined || it.getLore()[0].includes("§5Parcel code:")!=true)return null;',
        ' return it.getLore()[0].replace("§5Parcel code: ","");',
        '}',
        'export function match(it,source){',
        ' let rows; try{rows=it.getLore()}catch(e){rows=[]}',
        ' const parcelId=source.getDynamicProperty("parcelId");',
        ' if(rows[0]!=undefined && rows[0].includes(parcelId))return true;',
        ' return false;',
        '}',
        'export function display(it){return it.getLore()[0]}',
    ].join('\n');
    const convert=async(version,writer=provider,reader=consumer)=>{
        const manifest=JSON.stringify({format_version:2,header:{name:'Post',description:'Post Office',
            uuid:'56130000-0000-0000-0000-000000000001',version:[1,0,0]},modules:[{type:'script'}],
            dependencies:[{module_name:'@minecraft/server',version}]});
        const fs=new MemFS([['manifest.json',manifest],['scripts/main.js',reader],['scripts/cards.js',writer]]);
        await NS.runPipeline(fs,{baseName:'post'});
        const script=async n=>fs.readText(fs.list().find(f=>f.endsWith('scripts/'+n+'.js')));
        return {writer:await script('cards'),reader:await script('main')};
    };
    const run=(generated,reverse)=>{
        const {reader,writer}=generated;
        const extract=(code,end)=>'{\n'+code.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\n'+end+'\n}';
        const parts=[extract(reader,'Object.assign(globalThis,{read,match,display})'),extract(writer,'Object.assign(globalThis,{stamp,local})')];
        if(reverse)parts.reverse();
        return JSON.parse(vm.runInNewContext(parts.join('\n')+'\n'+[
            'let raw, writes=0;',
            'const it={setLore(v){raw=v;writes++},getLore(){return ["中文视图"]},getRawLore(){return raw}};',
            'stamp(it,"052-ABC");',
            'JSON.stringify({writes,raw,found:read(it),original:local(it),ok:match(it,{getDynamicProperty:()=>"052-ABC"}),',
            ' display:display(it),legacy:read({getLore:()=>["§5Parcel code: 007"]}),',
            ' unknown:read({getRawLore:()=>[{translate:"other.label"}],getLore:()=>["§5Parcel code: 009"]}),',
            ' empty:read({getRawLore:()=>[],getLore:()=>[]})})',
        ].join('\n'),{}, {timeout:2000}));
    };
    const modern=await convert('2.5.0'),tuple=await convert([2,2,0]);
    const tests=[modern,tuple].flatMap(pair=>[run(pair,false),run(pair,true)]);
    check('#305 跨模块通过原始 Lore 读回编号，加载顺序及元组版本不影响',
        tests.every(r=>r.writes===1 && typeof r.raw[0]==='object' && r.found==='052-ABC' && r.original===r.found && r.ok));
    check('#305 普通展示仍读字符串，旧版物品与未知键按原路径回退',
        tests.every(r=>r.display==='中文视图' && r.legacy==='007' && r.unknown==='009' && r.empty===null));
    const unrelated=await Promise.all([
        convert('2.1.9'),convert('2.5.0',provider.replace('Parcel code:','Other label:')),
        convert('2.5.0',provider,consumer.replace('stamp,local','stamp')),
        convert('2.5.0',provider,consumer.replaceAll('Parcel code:','Other id:')),
        convert('2.5.0',provider.replace('return rows[0]','return captions[0]')),
    ]);
    check('#305 旧 API、无来源绑定或不同前缀的只读脚本不改写',
        unrelated.every(({reader})=>!reader.includes('__i18n.GL(') && reader.includes('it.getLore()[0]')));
};
