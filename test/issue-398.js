const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function paidSalary(NS, MemFS, check) {
    const dir='BP/scripts/bta/', texts='RP/texts/';
    const manifest=(type,n,version=[2,7,0])=>JSON.stringify({format_version:2,
        header:{name:type,description:type,uuid:'85240000-1111-4111-8111-11111111111'+n,version},
        modules:[{type,uuid:'85240000-2222-4222-8222-22222222222'+n,version:[1,0,0]}]});
    const fields=[[566,'§aSalary: +${0}'],[1488,'§aSalario: +${0}']];
    const key=i=>'script.i18n.str_'+i;
    const dict=`const EN = {"job.salary_paid": "${fields[0][1]}"}, ES = {"job.salary_paid": "${fields[1][1]}"};
export function getLang(p) { return p.lang; }
export function t(p, k) { return (getLang(p) === "es" ? ES : EN)[k]; }`;
    const core=`export const PREFIX = "Jobs ";
export function valid(p) { return p.active; }
export function send(p, text) { try { if (valid(p)) p.sendMessage(PREFIX + text); } catch { } }`;
    const jobs=`import { valid, send, on, emit } from "./core.js";
import { t } from "./i18n.js";
import { earn, stat } from "./economy.js";
on("missionDone", (p, id, got, isJob) => {
  const j = job(p); if (!j || !JOBS[j].includes(id)) return;
  const pay = earn(p, SALARY[j], "salary:" + j);
  stat(p, "jobTasks", 1); emit("jobTask", p);
  if (pay) send(p, t(p, "job.salary_paid", pay));
  later(p);
});`;
    const marker='## ==== addon-i18n ==== 自动提取（源语言 en_US）\n';
    const table=(source=false)=>marker+fields.map(([i,v])=>key(i)+'='+(source?v:'§a到账'+i+' +${0}')+'\n').join('');
    async function compile({code=jobs,library=core,dictionary=dict,zh=table(),en=table(true),version,injectRuntime=true}={}) {
        const files=[[dir+'i18n.js',dictionary],[dir+'jobs.js',code],[dir+'core.js',library],
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)],[texts+'zh_CN.lang',zh]];
        if(en)files.push([texts+'en_US.lang',en]);
        const fs=new MemFS(files);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime});
        return {code:fs.files.get(dir+'jobs.js'),zh:fs.files.get(texts+'zh_CN.lang'),en:fs.files.get(texts+'en_US.lang')};
    }
    function play(out,lang,amount=17,locale='zh-CN',active=true,disconnect=false) {
        const log=[],sent=[],p={clientSystemInfo:locale?{locale}:undefined,lang,active,
            sendMessage(m){if(disconnect)throw Error('closed');sent.push(m);log.push('message');}};
        let done;
        const env={__lfmcSalaryLang:q=>q.lang,__lfmcSalaryPrefix:'Jobs ',valid:q=>q.active,
            on:(e,f)=>{assert.equal(e,'missionDone');done=f;},job:()=>'pilot',JOBS:{pilot:['airport']},SALARY:{pilot:80},
            earn:(q,value,why)=>{assert.equal(q,p);log.push([value,why]);return amount;},
            stat:(_,k,n)=>log.push([k,n]),emit:k=>log.push(k),later:()=>log.push('later'),
            send:(q,m)=>q.sendMessage(m),t:(_,k,n)=>[k,n]};
        vm.runInNewContext(out.code.replace(/^import .*$/gm,''),env,{timeout:1000});
        done(p,'unrelated',600,true);
        assert.equal(log.length,0);
        done(p,'airport',600,true);
        assert.deepEqual(log,[[80,'salary:pilot'],['jobTasks',1],'jobTask',
            ...(active&&amount&&!disconnect?['message']:[]),'later']);
        return JSON.parse(JSON.stringify(sent));
    }
    const expected=(i,n=17)=>[{rawtext:[{text:'Jobs '},{translate:key(i),with:{rawtext:[{text:String(n)}]}}]}];
    const fallback=[['job.salary_paid',17]];
    const first=await compile();
    for (const [l,i] of [['en',566],['es',1488]]) {
        for (const amount of [17,80])assert.deepEqual(play(first,l,amount),expected(i,amount));
        assert.deepEqual(play(first,l,0),[]);
        assert.deepEqual(play(first,l,17,null),expected(i));
        assert.deepEqual(play(first,l,17,'en_US'),fallback);
        assert.deepEqual(play(first,l,17,'zh_CN',false),[]);
        assert.deepEqual(play(first,l,17,'zh_CN',true,true),[]);
        assert.equal(NS.parseLang(first.zh).get(key(i)),'§a到账'+i+' +$%1$s');
    }
    check('#398 salary uses actual pay once and keeps events and fallback',first.code.includes('__lfmcSalaryLang'));
    let count=0;
    for (const [missing,l,i,other] of [[566,'en',1488,'es'],[1488,'es',566,'en']]) {
        let zh=first.zh.split('\n').filter(line=>!line.startsWith(key(missing)+'=')).join('\n')
            .replace('到账'+i,'用户自定');
        for(let n=0;n<2;n++) {
            const out=await compile({zh,en:null});
            assert.deepEqual(play(out,l),fallback);
            assert.deepEqual(play(out,other),expected(i));
            assert.equal(NS.parseLang(out.zh).get(key(i)),'§a用户自定 +$%1$s');
            zh=out.zh;count++;
        }
    }
    check('#398 missing en and es are independent across zh-only imports',count===4);
    const blocked=[{library:core.replace('PREFIX + text','text')},{code:jobs.replace('if (pay)','if (got)')},
        {code:jobs.replace('"./economy.js"','"./other.js"')},{code:jobs.replace('SALARY[j]','got')},
        {version:[2,8,0]},{injectRuntime:false}];
    for (const opts of blocked)assert.ok(!(await compile(opts)).code.includes('__lfmcSalaryLang'));
    for (const opts of [{zh:table().replace('{0}','%2$s')},{zh:table().replace('{0}','{0}{0}')},
        {zh:table().replace('{0}','fixed')},{zh:table()+key(566)+'=重复 {0}\n'},
        {dictionary:dict.replace('Salary:','Other:')},{en:table(true).replace('Salary:','Other:')}]) {
        const out=await compile(opts);
        assert.deepEqual(play(out,'en'),fallback);
        assert.deepEqual(play(out,'es'),expected(1488));
    }
    check('#398 malformed or conflicting pay fields cannot claim the other translation',blocked.length===6);
};
