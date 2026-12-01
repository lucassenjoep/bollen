import WebSocket from 'ws';
const B='http://localhost:'+(process.env.PORT||8099),WSU='ws://localhost:'+(process.env.PORT||8099)+'/ws';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const post=async(p,b,h={})=>{const r=await fetch(B+p,{method:'POST',headers:{'Content-Type':'application/json',...h},body:JSON.stringify(b)});return{s:r.status,j:await r.json()};};
async function login(email){
  const r=await post('/api/login/request',{email});
  const tok=new URL(r.j.dev).searchParams.get('login');
  const v=await post('/api/login/verify',{token:tok});
  const again=await post('/api/login/verify',{token:tok});
  return{sess:v.j.sess,user:v.j.user,reuse:again.s};
}
const a=await login('anna@example.com'),b=await login('bram@example.com');
console.log('users',a.user.name,b.user.name,'hergebruik link ->',a.reuse);
console.log('slecht adres',(await post('/api/login/request',{email:'nope'})).s);
const me=await fetch(B+'/api/me',{headers:{Authorization:'Bearer '+a.sess}}).then(r=>r.json());console.log('me',me.user.email,me.stats.games);
console.log('naam wijzigen',(await post('/api/me',{name:'Anneke'},{Authorization:'Bearer '+a.sess})).j.user.name);
const mk=()=>{const c={ws:new WebSocket(WSU)};c.send=o=>c.ws.send(JSON.stringify(o));c.ws.on('message',d=>{const m=JSON.parse(d);if(m.t==='joined')c.code=m.code;if(m.t==='state'){c.st=m;if(m.phase==='end'){c.end=true;}if(m.phase==='summary')c.send({t:'next'});}});return c;};
const c1=mk(),c2=mk();await wait(300);
c1.send({t:'create',name:'Anneke',av:2,sess:a.sess});await wait(300);
c2.send({t:'join',code:c1.code,name:'Bram',av:0,sess:b.sess});await wait(300);
c1.send({t:'seats',total:4});await wait(100);c1.send({t:'start'});
for(let i=0;i<150&&!c1.end;i++)await wait(500);
console.log('spel klaar',!!c1.end);
await wait(300);
const lb=await fetch(B+'/api/leaderboard').then(r=>r.json());console.log('leaderboard',JSON.stringify(lb));
const me2=await fetch(B+'/api/me',{headers:{Authorization:'Bearer '+a.sess}}).then(r=>r.json());console.log('mijn stats',JSON.stringify(me2.stats));
console.log('uitloggen',(await post('/api/logout',{},{Authorization:'Bearer '+a.sess})).s,(await fetch(B+'/api/me',{headers:{Authorization:'Bearer '+a.sess}})).status);
process.exit(0);
