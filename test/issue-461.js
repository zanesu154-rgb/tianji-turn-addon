// A frame can have the same name as a navigation button.
const vm = require('node:vm');
module.exports = async function cameraList(NS, MemFS, check) {
    const bp='BP/scripts/', path='cinematic_camera/studio.js', forms='smartphone/forms.js';
    const manifest=(type,i)=>JSON.stringify({format_version:2,
        header:{name:'Timeline',description:'Test',uuid:'46100000-0000-4000-8000-00000000000'+i},modules:[{type}]});
    const adapter=[
        'import {ActionFormData as Native} from "@minecraft/server-ui";',
        'const phoneSkin={enabled:false};',
        'export class ActionFormData extends Native {',
        ' title(v){this.phoneTitle=v;return super.title(v)}',
        ' body(v){this.phoneBody=v;return super.body(v)}',
        '}'
    ].join('\n');
    const source=[
        'import {ActionFormData} from "../smartphone/forms.js";',
        'function editorForm(draft,screen="frames"){',
        ' const frame=draft.frames[0], times=draft.times;',
        ' const stamp=x=>x.toFixed(2);',
        ' const form=new ActionFormData().title("Timeline").body(`${draft.name}${draft.dirty?" *":""}\\n${draft.frames.length} shots / ${draft.clock}${frame?frame.name:"Add a shot."}`);',
        ' const badge=f=>`${f.actorTime!==null?` | Talent ${stamp(f.actorTime)}`:""}${f.holdSeconds?` | Rest ${f.holdSeconds}s`:""}${f.cutAfter?" | Switch now":""}`;',
        ' if(frame)form.body(`${draft.name}${draft.dirty?" *":""}\\n${draft.frames.length} shots / ${draft.clock}\\nShot ${1}: ${frame.name}\\nLength ${frame.duration}s${badge(frame)}\\nTeam: ${draft.actorGroup||"No team"}`);',
        ' const choices=[];',
        ' const add=(id,title,enabled=true)=>{if(enabled){choices.push(id);form.button(title)}};',
        ' if(screen==="frames"){',
        '  for(let i=0;i<draft.frames.length;i++)add(100+i,`${i+1}. ${draft.frames[i].name}\\n${stamp(times[i].start)} | ${draft.frames[i].duration}s${badge(draft.frames[i])}`);',
        '  add(1,"Save");add(2,"Back");add(3,"Hidden",false);',
        ' }',
        ' return {form,choices};',
        '}'
    ].join('\n');
    class Native {
        constructor(){this.labels=[]}
        title(){return this}
        body(v){this.message=v;return this}
        button(v){this.labels.push(v);return this}
    }
    async function run(opts={},wrapper=adapter,code=source,entry=path){
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [bp+forms,wrapper],[bp+entry,code]]);
        await NS.runPipeline(fs,{sourceLang:'auto',targetLangs:['en_US','zh_CN'],...opts});
        const realm=vm.createContext({Native});
        for(const f of [forms,entry]){
            const s=await fs.readText(bp+f);
            acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
            vm.runInContext(s.replace(/^import .*$/gm,'').replace(/^export /gm,''),realm);
        }
        const en=NS.parseLang(await fs.readText('RP/texts/en_US.lang'));
        const zh=new Map([...en].map(([k,s])=>[k,s.replace(/\\n/g,'\n').replace('Save','保存')
            .replace('Back','返回').replace('Talent %1$s','演员 %1$s（终）')
            .replace('Rest','停留').replace('Switch now','切镜')]));
        const render=(v,m=zh)=>{
            if(typeof v==='string')return v;
            if(v.rawtext)return v.rawtext.map(x=>render(x,m)).join('');
            if(v.translate)return (m.get(v.translate)||'?').replace(/%(\d+)\$s/g,(_,i)=>render(v.with.rawtext[i-1],m));
            return v.text;
        };
        const frames=[{name:'Save',duration:3,actorTime:0,holdSeconds:2,cutAfter:true},
            {name:'Back',duration:1,actorTime:null,holdSeconds:0,cutAfter:false}];
        const {form,choices}=realm.editorForm({name:'Shots',clock:'0:04',frames,times:[{start:0},{start:3}]});
        return {labels:form.labels.map(v=>render(v)),choices:choices.join(','),message:render(form.message),en};
    }
    const expected='1. Save\n0.00 | 3s | 演员 0.00（终） | 停留 2s | 切镜';
    for(const splitNewlines of [false,true]){
        const {labels,choices,message}=await run({splitNewlines});
        check('#461 帧名不套用菜单，三个状态依次翻译 '+splitNewlines,labels[0]===expected,labels[0]);
        check('#461 第二帧不追加状态和空格 '+splitNewlines,labels[1]==='2. Back\n3.00 | 1s',labels[1]);
        check('#461 真实按钮和索引不变 '+splitNewlines,labels.slice(2).join('/')==='保存/返回'&&choices==='100,101,1,2');
        check('#461 正文仍单独翻译状态 '+splitNewlines,message.includes('3s | 演员 0.00（终） | 停留 2s | 切镜'));
    }
    const off=await run({injectRuntime:false});
    check('#461 不注入时所有按钮仍是字符串原文',off.labels[0]==='1. Save\n0.00 | 3s | Talent 0.00 | Rest 2s | Switch now'&&off.labels[2]==='Save');
    for(const [name,adapterCode,edit,entry] of [
        ['皮肤',adapter.replace('enabled:false','enabled:true')],
        ['自定义按钮',adapter.replace(' title(v)',' button(v){return super.button(String(v))} title(v)')],
        ['改写按钮',adapter+'\nActionFormData.prototype.button=function(v){this.labels.push(v);return this}'],
        ['覆盖实例',adapter,source.replace(' const choices',' form.button=v=>form.labels.push(v);const choices')],
        ['二次读取',adapter,source.replace('choices.push(id);','choices.push(id);String(title);')],
        ['按钮转字符串',adapter,source.replace('button(title)','button(String(title))')],
        ['改用另一字段',adapter,source.replace('draft.frames[i].name','frame.name')],
        ['其他路径',adapter,source,'other/studio.js']
    ]){
        const out=await run({},adapterCode,edit,entry);
        check('#461 保持原有列表处理 '+name,out.labels[0].endsWith('\n0.00 | 3s | Talent 0.00 | Rest 2s | Switch now')&&out.choices==='100,101,1,2');
    }
};
