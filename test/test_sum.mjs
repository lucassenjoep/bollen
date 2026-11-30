import WebSocket from 'ws';
const URL='ws://localhost:'+(process.env.PORT||8099)+'/ws';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const a={ws:new WebSocket(URL)};a.send=o=>a.ws.send(JSON.stringify(o));
const seen=new Set();let bad=0,rounds=0;
a.ws.on('message',d=>{const m=JSON.parse(d);if(m.t==='joined')a.code=m.code;
  if(m.t==='state'){
    if(m.phase==='summary'||m.phase==='end'){a.send({t:'next'});if(m.phase==='end')return;}
    if(m.phase==='play'&&m.players.every(p=>p.bid!==null)){const k=m.ri+':'+m.rid;if(!seen.has(k)){seen.add(k);rounds++;const sum=m.players.reduce((x,p)=>x+p.bid,0);if(m.n>2&&sum===m.n){bad++;console.log('BAD',m.ri,m.n,sum);}}}
    // speler 'a' doet niets: de klok biedt/speelt automatisch
  }});
await wait(300);a.send({t:'create',name:'Anna',av:2});await wait(300);
a.send({t:'seats',total:4});await wait(100);a.send({t:'start'});
await wait(+(process.env.WAIT||20000));
console.log('rounds',rounds,'bad',bad);process.exit(0);
