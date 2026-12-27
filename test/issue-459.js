// Reimport the same editor with independently translated saved/dirty bodies.
const vm = require('node:vm');
module.exports = async function cameraHistory(NS, MemFS, check) {
    const root='BP/scripts/', studio='cinematic_camera/studio.js', forms='smartphone/forms.js';
    const en='RP/texts/en_US.lang', zh='RP/texts/zh_CN.lang';
    const manifest=(type,i)=>JSON.stringify({format_version:2,
        header:{name:'Studio',description:'Tests',uuid:'45900000-0000-4000-8000-00000000000'+i},modules:[{type}]});
    const adapter=[
        'import {ActionFormData as Native} from "@minecraft/server-ui";',
        'const phoneSkin={enabled:false};',
        'export class ActionFormData extends Native {',
        ' title(v){this.phoneTitle=v;return super.title(v)}',
        ' body(v){this.phoneBody=v;return super.body(v)}',
        ' show(p){if(phoneSkin.enabled)super.body("skin:"+this.phoneBody);return super.show(p)}',
        '}'
    ].join('\n');
    const edit=[
        'import {ActionFormData} from "../smartphone/forms.js";',
        'function editorForm(draft){',
        ' const frame=draft.frames[0];',
        ' const form=new ActionFormData().title("Studio").body(`${draft.name}${draft.dirty?" *":""}\\n${draft.frames.length} takes / ${draft.clock()}${frame?`\\n${frame.name}`:"\\nAdd a frame."}`);',
        ' if(frame)form.body(`${draft.name}${draft.dirty?" *":""}\\n${draft.frames.length} takes | ${draft.clock()}\\nFrame ${1}: ${frame.name}\\nLength ${frame.time}s${frame.flags}\\nTeam: ${draft.actorGroup||"No team"}`);',
        ' form.button("No team");return form;',
        '}',
        'function elsewhere(x){x.body(`${x.name}${x.dirty?" *":""}\\n${x.count} other entries`)}'
    ].join('\n');
    class Native {
        title(v){this.heading=v;return this}
        body(v){this.message=v;return this}
        button(v){this.label=v;return this}
        show(){return this.message}
    }
    async function run(history=[],opts={},wrapper=adapter,source=edit,path=studio) {
        const fs=new MemFS([['BP/manifest.json',manifest('data',1)],['RP/manifest.json',manifest('resources',2)],
            [root+forms,wrapper],[root+path,source],...history]);
        await NS.runPipeline(fs,{sourceLang:'auto',targetLangs:['en_US','zh_CN'],...opts});
        const context=vm.createContext({Native});
        for(const f of [forms,path]){
            const s=await fs.readText(root+f);
            acorn.parse(s,{sourceType:'module',ecmaVersion:'latest'});
            vm.runInContext(s.replace(/^import .*$/gm,'').replace(/^export /gm,''),context);
        }
        const fire=(dirty,hasFrame,team='No team')=>{
            let reads='';
            const f=context.editorForm({
                get name(){reads+='n';return 'No team'},get dirty(){reads+='d';return dirty},
                clock(){reads+='c';return '00:49'},actorGroup:team,
                frames:hasFrame?[{name:'Studio',time:9,flags:' + CUT',actorTime:2,holdSeconds:3,cutAfter:true}]:[]
            });
            return {v:f.show(),label:f.label,reads};
        };
        return {fire,langs:[await fs.readText(en),await fs.readText(zh)],code:await fs.readText(root+path),en:NS.parseLang(await fs.readText(en)),zh:NS.parseLang(await fs.readText(zh))};
    }
    const display=(msg,m)=>{
        if(typeof msg==='string')return msg;
        if(msg.rawtext)return msg.rawtext.map(x=>display(x,m)).join('');
        if(msg.translate)return (m.get(msg.translate)||'?').replace(/\\n/g,'\n')
            .replace(/%(\d+)\$s/g,(_,i)=>display(msg.with.rawtext[i-1],m));
        return msg.text;
    };
    const first=await run();
    const bodies=[...first.en].filter(([k,t])=>k.startsWith('script.studio.fmt')&&t.includes('takes')&&t.includes('\\n'));
    check('#459 四句有各自的模板',bodies.length===4);
    const translated=t=>t.replace('takes','镜头').replace('Frame','帧').replace('Length','时长')
        .replace('Team:','组别:').replace('Add a frame.','添加一帧。').replace('No team','没有小组');
    const history=([a,b],both=true)=>[...(both?[[en,a]]:[]),[zh,b.split('\n').map(l=>{
        const i=l.indexOf('=');return i<0?l:l.slice(0,i+1)+translated(l.slice(i+1));
    }).join('\n')]];
    const retained=(out,skip)=>bodies.every(([k,t])=>k===skip||out.en.get(k)===t&&out.zh.get(k)===translated(t));
    for(const both of [true,false]){
        const h=history(first.langs,both),back=await run(h);
        check('#459 旧译逐条保留 '+both,retained(back));
        const again=await run([[en,back.langs[0]],[zh,back.langs[1]]]);
        check('#459 连续回填不漂移 '+both,retained(again));
        for(const selected of [false,true])for(const dirty of [true,false]){
            const {v,label,reads}=back.fire(dirty,selected);
            const expected='No team'+(dirty?' *':'')+(selected?
                '\n1 镜头 | 00:49\n帧 1: Studio\n时长 9s + CUT\n组别: No team':'\n0 镜头 / 00:49\n添加一帧。');
            check('#459 最后一次 body 的模板、原名、时间和求值顺序 '+[both,selected,dirty],
                display(v,back.zh)===expected&&reads===(selected?'ndcndc':'ndc')&&display(label,back.zh)==='没有小组');
        }
        for(const [key,t] of bodies){
            const partial=await run(h.map(([p,s])=>[p,s.split('\n').filter(l=>!l.startsWith(key+'=')).join('\n')]));
            const selected=t.includes('Team:'),dirty=t.includes(' *');
            check('#459 缺一条不借另一条的译文 '+both+' '+key,retained(partial,key)&&
                display(partial.fire(dirty,selected).v,partial.zh).includes(' takes '));
        }
    }
    const off=await run(history(first.langs),{injectRuntime:false});
    check('#459 关闭注入仍保留旧译，正文为原字符串',retained(off)&&typeof off.fire(true,true).v==='string');
    const split=await run([],{splitNewlines:true});
    const rows=await run(history(split.langs),{splitNewlines:true});
    check('#459 拆分模式保留各行、未保存标记及缺省组名',
        display(rows.fire(true,true,'').v,rows.zh)==='No team *\n1 镜头 | 00:49\n帧 1: Studio\n时长 9s + CUT\n组别: 没有小组'&&
        display(rows.fire(false,false).v,rows.zh)==='No team\n0 镜头 / 00:49\n添加一帧。');
    for(const both of [true,false]){
        const toRows=await run(history(first.langs,both),{splitNewlines:true});
        check('#459 整句转拆行保留原稿且使用单行键 '+both,retained(toRows)&&
            toRows.fire(true,true).v.rawtext?.filter(x=>x.translate).length===4&&
            display(toRows.fire(false,false).v,toRows.zh)==='No team\n0 镜头 / 00:49\n添加一帧。');
        const back=await run([[en,toRows.langs[0]],[zh,toRows.langs[1]]]);
        check('#459 恢复整句后仍使用原稿 '+both,retained(back)&&
            display(back.fire(true,true,'').v,back.zh).endsWith('组别: 没有小组'));
        const toWhole=await run(history(split.langs,both));
        check('#459 整句未翻译时沿用已有的拆行译稿 '+both,
            display(toWhole.fire(true,true,'').v,toWhole.zh)==='No team *\n1 镜头 | 00:49\n帧 1: Studio\n时长 9s + CUT\n组别: 没有小组'&&
            display(toWhole.fire(false,false).v,toWhole.zh)==='No team\n0 镜头 / 00:49\n添加一帧。');
    }
    // A prior broken export dropped the two unsaved rows, then added
    // untranslated duplicates of their saved counterparts under new keys.
    const saved=bodies.filter(([,t])=>!t.includes(' *'));
    const damaged=history(first.langs).map(([p,s])=>[p,s.split('\n').filter(l=>
        !bodies.some(([k,t])=>t.includes(' *')&&l.startsWith(k+'='))).join('\n')+
        saved.map(([,t],i)=>'\nscript.studio.fmt_'+(40+i)+'='+t).join('')+'\n']);
    for(const both of [true,false]){
        const out=await run(both?damaged:damaged.slice(1));
        const others=[...first.en].filter(([key,t])=>key.startsWith('script.studio.fmt')&&
            !t.includes('\\n')&&translated(t)!==t);
        check('#459 已损坏稿保住其余行译文 '+both,others.length>2&&others.every(([key,t])=>out.zh.get(key)===translated(t)));
        check('#459 已损坏稿只沿用真正留存的译文 '+both,saved.every(([k,t])=>out.zh.get(k)===translated(t))&&
            [false,true].every(hasFrame=>{
                const dirty=out.fire(true,hasFrame).v,clean=out.fire(false,hasFrame).v;
                return display(dirty,out.zh).startsWith('No team *\n')&&display(dirty,out.en).startsWith('No team *\n')&&
                    display(clean,out.zh).includes(' 镜头 ')&&!display(clean,out.zh).includes(' *\n');
            }));
    }
    const badges=edit.replace(' if(frame)',[
        ' const stamp=x=>x.toFixed(2);',
        ' const badge=f=>`${f.actorTime!==null?` | Performer ${stamp(f.actorTime)}`:""}${f.holdSeconds?` | Pause ${f.holdSeconds}s`:""}${f.cutAfter?" | Jump ahead":""}`;',
        ' if(frame)'
    ].join('\n')).replace('frame.flags','badge(frame)');
    for(const splitNewlines of [true,false]){
        const {fire,en:table}=await run([],{splitNewlines},adapter,badges);
        const labels=new Map([...table].map(([k,v])=>[k,v.replace('Performer %1$s','表演 %1$s（终）')
            .replace('Pause','暂停').replace('Jump ahead','跳转')]));
        check('#459 每段状态独立翻译，时间与结束标点不吞下一项 '+splitNewlines,
            display(fire(false,true).v,labels).includes('9s | 表演 2.00（终） | 暂停 3s | 跳转\n'));
    }
    check('#459 同文件其他对象不变',first.code.includes('x.body(`${x.name}'));
    for(const [name,wrapper,source,path] of [
        ['皮肤',adapter.replace('enabled:false','enabled:true')],
        ['可变配置',adapter+'\nphoneSkin.enabled=true;'],
        ['包装器',adapter.replace('super.body(v)','super.body(String(v))')],
        ['构造器覆写',adapter.replace(' title(v)',' constructor(){super();this.body=v=>{this.message=String(v);return this}}\n title(v)')],
        ['原型覆写',adapter+'\nActionFormData.prototype.body=function(v){this.message=String(v);return this};'],
        ['实例覆写',adapter,edit.replace(' if(frame)',' form.body=v=>{form.message=String(v);return form}; if(frame)')],
        ['二次读正文',adapter,edit.replace('return form;','form.message=String(form.phoneBody);return form;')],
        ['其他脚本',adapter,edit,'other/studio.js'],
        ['其他构造器',adapter,edit.replace('function editorForm(draft)','function editorForm(draft, ActionFormData=Native)')]
    ]){
        const value=(await run([],{},wrapper,source,path)).fire(true,true).v;
        check('#459 保守处理'+name,typeof value==='string'&&value.includes('No team *\n1 takes'));
    }
};
