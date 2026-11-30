import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';

const host='https://xc-ribao-team-data.charles200209.chatgpt.site';
const source=host+'/ribao/';
const publicSite='https://zcbzhangjiang.github.io/gongcheng-ribao/view/';
const expectedKey=/^(?:issues|\d{4}-\d{2}-\d{2})$/;
const keyTag=/^[0-9a-f]{32}(?:-\d+)?$/i;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const [directory,archiveFile]=process.argv.slice(2);
if(!directory)throw Error('Provide the GitHub Pages output directory.');
const output=resolve(directory);
const cleanTag=value=>value?.replace(/^W\//i,'').replaceAll('"','')??'';

async function retry(fetchOne,path){
  for(let attempt=0;attempt<2;attempt++){
    try{return await fetchOne(path);}
    catch(error){if(attempt===1)throw error;}
  }
}
function verifyList(list){
  if(!Array.isArray(list)||!list.length||list.length>2000||
    list.some(record=>!expectedKey.test(record.key)||!keyTag.test(record.tag)||!Number.isFinite(Date.parse(record.updated)))||
    new Set(list.map(record=>record.key)).size!==list.length)throw Error('Invalid or empty source archive.');
  return list;
}
const signature=list=>digest(list.map(({key,tag,updated})=>[key,tag,updated]).sort());
function verifyBody(key,body){
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid source report: '+key);
  if(key!=='issues'&&(body.day!==key||!Array.isArray(body.files)||!Array.isArray(body.rows)||!Array.isArray(body.fieldNotes)))
    throw Error('Invalid source report: '+key);
}
async function fetchSnapshot(get){
  const list=verifyList((await retry(get,'index')).body.records);
  const records=[];
  for(let i=0;i<list.length;i+=4){
    records.push(...await Promise.all(list.slice(i,i+4).map(async meta=>{
      const item=await retry(get,'records/'+meta.key);
      if(item.tag!==meta.tag)throw Error('Reports changed while synchronizing.');
      verifyBody(meta.key,item.body);
      return {...meta,body:item.body};
    })));
  }
  if(signature(list)!==signature(verifyList((await retry(get,'index')).body.records)))
    throw Error('Reports changed while synchronizing.');
  return {records,publishedAt:new Date().toISOString()};
}
async function direct(path){
  const response=await fetch(source+'api/'+path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))
    throw Error('Team source response '+response.status+' for '+path);
  return {body:await response.json(),tag:cleanTag(response.headers.get('etag'))};
}
async function fromBrowser(){
  const packagePath=process.env.RIBAO_BROWSER_PACKAGE;
  if(!packagePath)throw Error('No browser fallback configured.');
  const {chromium}=createRequire(import.meta.url)(packagePath);
  const browser=await chromium.launch({executablePath:process.env.RIBAO_CHROME,headless:true,
    args:['--disable-dev-shm-usage'],timeout:20000});
  try{
    const page=await browser.newPage({serviceWorkers:'block'});
    const response=await page.goto(source,{waitUntil:'domcontentloaded',timeout:25000});
    if(!response?.ok()||new URL(page.url()).origin!==host)throw Error('Team website response '+response?.status());
    return await fetchSnapshot(async path=>{
      const received=await page.evaluate(async path=>{
        const r=await fetch('./api/'+path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
        if(!r.ok||!r.headers.get('content-type')?.includes('application/json'))
          throw Error('Team source response '+r.status+' for '+path);
        return {body:await r.json(),tag:r.headers.get('etag')};
      },path);
      return {body:received.body,tag:cleanTag(received.tag)};
    });
  }finally{await browser.close();}
}
function fromArchive(archive){
  if(archive?.version!==1)throw Error('Invalid verified archive format.');
  const records=archive.records.map(item=>{
    verifyBody(item.key,item.value);
    return {key:item.key,tag:digest(item.value).slice(0,32),updated:item.updated,body:item.value,
      hasData:item.key==='issues'||Boolean(item.value.files.length||item.value.rows.length||item.value.fieldNotes.length)};
  });
  verifyList(records);
  if(!Number.isFinite(Date.parse(archive.capturedAt)))throw Error('The verified archive has no timestamp.');
  return {records,publishedAt:archive.capturedAt};
}
async function currentRelease(){
  try{
    const r=await fetch(publicSite+'published/index.json?verify='+Date.now(),{signal:AbortSignal.timeout(6000)});
    return r.ok?await r.json():null;
  }catch{return null;}
}

let snapshot;
if(archiveFile)snapshot=fromArchive(JSON.parse(await readFile(archiveFile,'utf8')));
else{
  try{snapshot=await fetchSnapshot(direct);}
  catch(error){
    console.log('Direct HTTPS unavailable: '+error.message);
    snapshot=await fromBrowser();
  }
}
const records=snapshot.records.map(({key,tag,updated,hasData})=>({key,tag,updated,hasData}));
const revision=signature(records),sourceCommit=process.env.GITHUB_SHA??'';
const already=sourceCommit&&process.env.GITHUB_EVENT_NAME==='schedule'?await currentRelease():null;
const changed=already?.revision!==revision||already?.sourceCommit!==sourceCommit;
await mkdir(output,{recursive:true});
for(const record of snapshot.records){
  const body=record.key==='issues'?record.body:{...record.body,files:record.body.files.map(({attachment,...file})=>file)};
  await writeFile(resolve(output,record.key+'.json'),JSON.stringify({tag:record.tag,body}));
}
await writeFile(resolve(output,'index.json'),JSON.stringify({records,revision,sourceCommit,publishedAt:snapshot.publishedAt}));
if(process.env.GITHUB_OUTPUT)await import('node:fs/promises').then(({appendFile})=>
  appendFile(process.env.GITHUB_OUTPUT,'changed='+changed+'\n'));
console.log('Verified '+records.length+' published records; revision '+revision.slice(0,12)+'; changed='+changed);
