// 已有的外语文本、指定源语言和真正的缺键要分别判断。
module.exports = async function fillSource(NS,MemFS,check) {
    const root='RP/texts/',file=l=>root+l+'.lang';
    const manifest=i=>JSON.stringify({format_version:2,header:{name:'Example '+i,description:'Language choices',
        uuid:'43800000-0000-4000-8000-00000000000'+i},modules:[{type:'resources'}]});
    const input={
        es_ES:'example.book=Cuaderno\nexample.solo=Puente\nexample.choice=Primero\nexample.weather=Sol',
        ja_JP:'example.book=手帳\nexample.choice=二番目',
        en_US:'example.book=Notebook\nexample.existing=Railway\nexample.weather=Sun\nexample.name=North\nexample.notes=North',
        zh_CN:'example.existing=Line A\nexample.name=北方'
    };
    const run=async(sourceLang='auto',edits={},options={},reverse=false)=>{
        const files=Object.entries({...input,...edits}).map(([l,v])=>[file(l),v]);
        const fs=new MemFS([['RP/manifest.json',manifest(1)],...(reverse?files.reverse():files),
            ['Other/manifest.json',manifest(2)],['Other/texts/en_US.lang','example.solo=Unrelated\nexample.extra=Elsewhere']]);
        const result=await NS.runPipeline(fs,{sourceLang,targetLangs:['en_US','zh_CN'],...options});
        return {zh:NS.parseLang(await fs.readText(file('zh_CN'))),get:l=>fs.readText(file(l)),csv:result.workbook['strings.csv']};
    };
    const first=await run(),back=await run('auto',{}, {},true);
    check('#438 默认源在同包有英文时优先英文，不受文件顺序影响',
        first.zh.get('example.book')==='Notebook'&&back.zh.get('example.book')==='Notebook');
    check('#438 只有西语原文时可回退，不从别包取同名英文',
        first.zh.get('example.solo')==='Puente'&&!first.zh.has('example.extra'));
    check('#438 原有非中文和手工译名保留，同文异键独立补齐',
        first.zh.get('example.existing')==='Line A'&&first.zh.get('example.name')==='北方'&&first.zh.get('example.notes')==='North');
    check('#438 无源语言和英文时按同包语言读入顺序回退',
        first.zh.get('example.choice')==='Primero'&&back.zh.get('example.choice')==='二番目');
    const ja=await run('ja_JP'),es=await run('es_ES'),absent=await run('ko_KR');
    check('#438 手动指定源优先，指定语言无对应键时再取英文',
        ja.zh.get('example.book')==='手帳'&&es.zh.get('example.book')==='Cuaderno'&&
        ja.zh.get('example.weather')==='Sun'&&absent.zh.get('example.book')==='Notebook');
    check('#438 指定源不覆盖原有外语译文和人工译名',
        [ja,es,absent].every(v=>v.zh.get('example.existing')==='Line A'&&v.zh.get('example.name')==='北方'));
    const off=await run('auto',{}, {fillMissing:false});
    check('#438 关闭补全不复制其他语言的现有键',
        !off.zh.has('example.book')&&!off.zh.has('example.solo')&&off.zh.get('example.name')==='北方');
    for(const both of [true,false]){
        let result=first,ok=true;
        for(let i=0;i<3;i++){
            const zh_CN=(await result.get('zh_CN')).split('\n').filter(s=>!s.startsWith('example.solo='))
                .map(s=>s.startsWith('example.book=')?'example.book=我的笔记':s).join('\n');
            result=await run('ja_JP',{zh_CN,...(both?{en_US:await result.get('en_US')}:{})});
            ok=ok&&result.zh.get('example.book')==='我的笔记'&&result.zh.get('example.solo')==='Puente'&&
                result.zh.get('example.name')==='北方'&&result.zh.get('example.notes')==='North'&&
                result.zh.get('example.existing')==='Line A';
        }
        check('#438 '+(both?'双语':'仅中文')+'回填三次只补缺失键，切换源语言仍保留已有内容',ok);
    }
};
