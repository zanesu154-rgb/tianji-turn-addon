const assert = require('node:assert/strict');
const vm = require('node:vm');

module.exports = async function policeButton(NS, MemFS, check) {
    const path = 'BP/scripts/bta/', texts = 'RP/texts/';
    const manifest = (type, n, version = [2,7,0]) => JSON.stringify({
        format_version: 2, header: { name: type, description: type, uuid: '16889311-1111-4222-b333-00000000000' + n, version },
        modules: [{ type, uuid: '16889311-2222-4222-b333-00000000000' + n, version: [1,0,0] }],
    });
    const dict = `
const EN = { "job.police": "Police officer", "job.hired": "Hired in {0}", "job.salary": "Salary {0}$ per task" };
const ES = { "job.police": "Policía", "fac.police": "Policía", "job.hired": "Nuevo empleo: {0}", "job.salary": "Salario {0}$ por tarea" };
export function getLang(p) { return p.lang; }
export function t(p, k, ...args) { return (p.lang === "es" ? ES : EN)[k].replace("{0}", args[0]); }`;
    const jobs = `
import { pset, send, valid } from "./core.js";
import { t } from "./i18n.js";
export async function jobsMenu(p) {
  const ids = ["police", "patrol"], SALARY = { police: 80, patrol: 32 };
  const f = new ActionFormData();
  const acts = [];
  for (const id of ids) { f.button(\`\${t(p, "job." + id)}\\n§7\${t(p, "job.salary", SALARY[id])}\`); acts.push(id); }
  const r = await showForm(p, f);
  if (r.canceled) return;
  const a = acts[r.selection];
  pset(p, "job", a);
  send(p, t(p, "job.hired", t(p, "job." + a)));
}`;
    const core = `export const PREFIX = "Job: ";
export function valid(p) { return p.valid; }
export function pset(p, key, value) { p[key] = value; }
export function send(p, text) { p.sendMessage(PREFIX + text); }`;
    const city = 'export const stations = ["North gate", "South gate", "Policía"];';
    async function convert({version, citySource=city, source=dict, menu=jobs, splitNewlines=false, history}={}) {
        const files = [[path+'city2.js',citySource],[path+'i18n.js',source],[path+'jobs.js',menu],[path+'core.js',core],
            ['BP/manifest.json',manifest('data',1,version)],['RP/manifest.json',manifest('resources',2)]];
        if (history) files.push([texts+'en_US.lang',history.en],[texts+'zh_CN.lang',history.zh]);
        const fs = new MemFS(files);
        await NS.runPipeline(fs,{sourceLang:'en_US',targetLangs:['zh_CN'],injectRuntime:true,splitNewlines});
        return {jobs:fs.files.get(path+'jobs.js'),city:fs.files.get(path+'city2.js'),dict:fs.files.get(path+'i18n.js'),
            en:fs.files.get(texts+'en_US.lang'),zh:fs.files.get(texts+'zh_CN.lang')};
    }
    async function show(out, value) {
        const buttons = [], calls = [];
        class ActionFormData { button(label) { buttons.push(JSON.parse(JSON.stringify(label))); return this; } }
        const t = (p, field, amount) => {
            calls.push(field);
            return field==='job.salary' ? 'Salario '+amount+'$ por tarea' : value;
        };
        const ctx = vm.createContext({t,ActionFormData,showForm:async()=>({canceled:true})});
        const run = (source,expr='') => {
            const code = source.replace(/^import .*$/gm,'').replace(/^export /gm,'');
            return vm.runInContext('"use strict"; {\n'+code+'\n'+expr+'\n}',ctx,{timeout:1000});
        };
        run(out.city);
        run(out.dict);
        const fn = run(out.jobs,'jobsMenu;');
        await fn({lang:'es'});
        assert.deepEqual(calls,['job.police','job.salary','job.patrol','job.salary']);
        return buttons.map(button=>button.rawtext);
    }
    const fresh = await convert(), station = 'script.city2.str_2';
    const pair = JSON.stringify(['Policía',station]);
    assert.ok(fresh.city.includes(pair) && fresh.dict.includes(pair));
    let history = {en:fresh.en, zh:fresh.zh.replace(station+'=Policía',station+'=警察局')};
    let passes=0;
    for (const splitNewlines of [false,false,true]) {
        const out = await convert({history,splitNewlines});
        const [officer,other] = await show(out,'Policía');
        assert.deepEqual(officer[0],{text:'Policía'});
        assert.deepEqual(other[0],{rawtext:[{translate:station}]});
        assert.equal(officer.slice(1,-1).map(v=>v.text).join(''),'\n§7');
        for (const [row,amount] of [[officer,'80'],[other,'32']]) {
            const salary=row.at(-1).rawtext[0];
            assert.equal(NS.parseLang(out.en).get(salary.translate),'Salario %1$s$ por tarea');
            assert.deepEqual(salary.with.rawtext,[{text:amount}]);
        }
        assert.equal(NS.parseLang(out.zh).get(station),'警察局');
        assert.ok(out.city.includes(pair) && out.dict.includes(pair));
        assert.deepEqual((await show(out,'Policía local'))[0][0],{text:'Policía local'});
        history=out;
        passes++;
    }
    check('#393 police button preserves the role without changing the station, salary or a second ID',passes===3);
    const moved=await convert({citySource:city.replace('"Policía"','"Third gate", "Policía"')});
    const [job,place]=await show(moved,'Policía');
    assert.deepEqual(place[0],{rawtext:[{translate:'script.city2.str_3'}]});
    check('#393 a shifted city registration still cannot own the police job',job[0].text==='Policía');
    for (const opts of [{version:[2,8,0]},{citySource:city.replace('Policía','Another place')},
        {source:dict.replace('"job.police": "Policía"','"job.police": "Agente"')},
        {menu:jobs.replace('acts.push(id)','acts.push("other")')}]) {
        const out=await convert(opts);
        const [role,other]=await show(out,'Policía');
        assert.deepEqual(role[0],other[0]);
    }
    check('#393 only adapts the verified BTA6 menu and bilingual police collision',
        (await show(await convert({version:[2,8,0]}),'Policía'))[0][0].rawtext[0].translate===station);
};
