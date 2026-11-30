// The packager replaces the manifest and shell hash for each published revision.
const manifest=[{"path":"index.html","sha":"83c0a8d5453fa8431c0c3e56b3c70deb17d242fe6dd2a196cde426edec2e4eac","size":1956464,"type":"text/html; charset=utf-8"},{"path":"pdf-font.ttf","sha":"cd1c5b9c6740c570ab7289402d1af2f39437c5e095e83baf81c74d80e56a75ba","size":8173832,"type":"font/ttf"},{"path":"pdf-main.txt","sha":"2221020ea508479dcc1221f36f2731656339230097c69ba1f78802832c0ad685","size":430304,"type":"text/plain"},{"path":"pdf-worker.txt","sha":"51a2fd1ea47f1a9b0814e65e0c336c739c54957795ee774e8f93cb81e8028dd1","size":1244253,"type":"text/plain"},{"path":"report-font-common.ttf","sha":"fcfe7363559d5d545db39ac88a83c50d6bde126f9c6a7c7f7f06dc8233a03cc9","size":1804800,"type":"font/ttf"},{"path":"runtime-1.js","sha":"cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41","size":951904,"type":"text/javascript"},{"path":"runtime-2.js","sha":"d8df561b9fba98e24f2e5130e40948809281bbbc55a20c412359f1a0a5eb35a6","size":758440,"type":"text/javascript"},{"path":"runtime-3.js","sha":"acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e","size":97630,"type":"text/javascript"},{"path":"runtime-4.js","sha":"ecef72931c98461fc327aa6e95867820aced5db4c3d971ac5ad38ccda21dd360","size":857630,"type":"text/javascript"},{"path":"runtime-5.js","sha":"0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f","size":525099,"type":"text/javascript"},{"path":"runtime-6.js","sha":"4fb9eac5cfefb213e2d8743c2b7151025f31bfb3f834c73c12062916daa0f3f8","size":460889,"type":"text/javascript"},{"path":"runtime-7.js","sha":"41baf2336df3e9ef8cfe89211624b63e4789599713c15143b60ee0f1fd861ff5","size":2591185,"type":"text/javascript"}], shellCache='daily-report-shell-'+self.registration.scope+'-'+manifest[0].sha;
const programCache='daily-report-program-v1-'+self.registration.scope;
const absolute=path=>new URL(path,self.registration.scope).href;
const scopePath=new URL(self.registration.scope).pathname;
const hashed=e=>absolute(e.path)+'?content='+e.sha;
const byPath=new Map(manifest.slice(1).map(e=>[new URL(absolute(e.path)).pathname,e]));
async function announce(message){for(const client of await self.clients.matchAll({includeUncontrolled:true}))client.postMessage(message);}
async function download(e){
  const url=new URL(absolute(e.path));url.searchParams.set('v',e.sha.slice(0,12));
  async function get(range){
    const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),30000);
    try{
      const part=new URL(url);
      if(range)part.searchParams.set('piece',range.join('-'));
      const res=await fetch(part,{cache:'no-store',signal:ctrl.signal,headers:range?{Range:'bytes='+range.join('-')}:{}});
      if(!res.ok)throw Error('HTTP '+res.status);
      return new Uint8Array(await res.arrayBuffer());
    }finally{clearTimeout(t);}
  }
  let bytes;
  try{bytes=await get();}catch{}
  if(!bytes||bytes.length!==e.size){
    bytes=new Uint8Array(e.size);
    for(let start=0;start<e.size;start+=262144){
      const end=Math.min(start+262144,e.size)-1,data=await get([start,end]);
      if(data.length===e.size){bytes=data;break;}
      if(data.length!==end-start+1)throw Error('组件传输中断');
      bytes.set(data,start);
    }
  }
  const sum=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if(Array.from(sum,b=>b.toString(16).padStart(2,'0')).join('')!==e.sha)throw Error('组件版本已更新，请重试');
  return new Response(bytes,{headers:{'Content-Type':e.type}});
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const programs=await caches.open(programCache),shell=await caches.open(shellCache);
  try{
    let next=0,done=0;
    async function prepare(){
      while(next<manifest.length){
        const e=manifest[next++],main=e===manifest[0],cache=main?shell:programs,key=main?absolute('index.html'):hashed(e);
        if(!await cache.match(key))await cache.put(key,await download(e));
        await announce({type:'offline-progress',done:++done,total:manifest.length});
      }
    }
    await Promise.all([prepare(),prepare(),prepare()]);
    await self.skipWaiting();
  }catch(e){await announce({type:'offline-error'});throw e;}
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith('daily-report-shell-'+self.registration.scope+'-')&&key!==shellCache)await caches.delete(key);
  await self.clients.claim();await announce({type:'offline-ready'});
})()));
self.addEventListener('message',e=>{if(e.data==='offline-version')e.source?.postMessage({type:'offline-version',version:manifest[0].sha});});
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET'||url.origin!==location.origin)return;
  if(e.request.mode==='navigate'&&[scopePath,scopePath+'index.html'].includes(url.pathname)){
    e.respondWith((async()=>{
      const cache=await caches.open(shellCache),saved=await cache.match(absolute('index.html'));
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),7000);
      try{
        const online=await fetch(e.request,{cache:'no-cache',signal:controller.signal});
        if(!saved)return online;
        if(online.ok){
          // A successful status can still be followed by an interrupted body.
          await online.clone().arrayBuffer();
          return online;
        }
      }catch(error){if(!saved)throw error;}
      finally{clearTimeout(timer);}
      return saved;
    })());return;
  }
  const entry=byPath.get(url.pathname);
  if(entry&&!e.request.headers.has('range'))e.respondWith((async()=>{
    const cached=await(await caches.open(programCache)).match(hashed(entry));return cached||fetch(e.request);
  })());
});
