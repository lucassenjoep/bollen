// Bollen service worker: spel werkt offline (single player); html/js altijd eerst van het netwerk zodat updates direct binnenkomen.
const V='bollen-v5';
const SHELL=['/','/assets/t3.js','/assets/logo.jpg','/assets/wood.jpg','/assets/back.jpg','/manifest.webmanifest',
  ...[0,1,2,3,4,5,6,7,8].map(i=>'/assets/av'+i+'.jpg')];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>Promise.all(SHELL.map(u=>c.add(u).catch(()=>{})))).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('push',e=>{
  let d={};try{d=e.data.json();}catch(x){}
  e.waitUntil(self.registration.showNotification(d.title||'Bollen',{body:d.body||'Er start een spel',icon:'/assets/icon-192.png',badge:'/assets/icon-192.png',tag:d.tag||'bollen',renotify:true,data:{url:d.url||'/'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=new URL((e.notification.data&&e.notification.data.url)||'/',self.location.origin).href;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    for(const c of cs){if('focus' in c){c.navigate(url).catch(()=>{});return c.focus();}}
    return clients.openWindow(url);
  }));
});
self.addEventListener('fetch',e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/')||u.pathname.startsWith('/auth/')||u.pathname==='/ws'||u.pathname==='/healthz')return;
  const net=r.mode==='navigate'||/\.(js|html)$/.test(u.pathname)||u.pathname==='/';
  if(net){
    e.respondWith(fetch(r).then(x=>{if(x.ok){const c=x.clone();caches.open(V).then(ch=>ch.put(r.mode==='navigate'?'/':r,c));}return x;})
      .catch(()=>caches.match(r.mode==='navigate'?'/':r).then(x=>x||caches.match('/'))));
  }else{
    e.respondWith(caches.match(r).then(x=>x||fetch(r).then(y=>{if(y.ok){const c=y.clone();caches.open(V).then(ch=>ch.put(r,c));}return y;})));
  }
});
