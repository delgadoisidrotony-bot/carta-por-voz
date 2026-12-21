// Guarda la app para que abra rápido y funcione sin señal.
const C='carta-v4';
const FILES=['./','index.html','parser.js','config.js','dueno.js','manifest.json','icon-192.png','icon-512.png','img/foto1.jpg','img/foto2.jpg','img/foto3.jpg'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.hostname==='api.anthropic.com')return;
  // Red primero (siempre la versión nueva); si no hay señal, lo guardado.
  e.respondWith(fetch(e.request).then(r=>{if(r.ok&&(u.origin===location.origin||/fonts|cdnjs/.test(u.hostname))){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request)));
});
