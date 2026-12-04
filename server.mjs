// Bollen online: autoritatieve server met dezelfde regels als de single-player versie.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {WebSocketServer} from 'ws';
import E from './engine.cjs';
import * as ACC from './accounts.mjs';

const __dir=path.dirname(fileURLToPath(import.meta.url));
const PUB=path.join(__dir,'public');
const PORT=process.env.PORT||8080;
const TURN_MS=+process.env.TURN_MS||30000;
const TEST=!!process.env.BOLLEN_FAST;          // snelle timers voor tests
const D=ms=>TEST?Math.max(5,Math.round(ms/50)):ms;

const POOL=['Gaston','Robert','Remko','Rudolf','Jurre','Bas','Alex','Rick','Joep'];
const AVPREF={Gaston:0,Robert:1,Rudolf:2,Jurre:3,Bas:4,Alex:5,Rick:6,Joep:7,Remko:8};
/* ---------- niveau en speelstijlen van de computerspelers ---------- */
let LEVEL='gevorderd';
const LEVELS={
  amateur:{nm:2.2,em:1,ea:.14,bias:-.1},   // wisselvallig: ruime schattingsfout en af en toe een slechte kaart
  gevorderd:{nm:1,em:1,ea:0,bias:0},
  expert:{nm:.45,em:0,ea:0,bias:0}         // nauwkeurige biedingen, geen foute kaarten
};
// loose = kans op een willekeurig bod, wild = kans op een willekeurige kaart, zero = bied 0 onder deze schatting,
// tilt = speelt slechter naarmate hij achter staat, spoil = probeert anderen te dwarsbomen
const PERS={
  Robert:{bias:0,noise:.3,err:0,pace:1},
  Remko:{bias:-.1,noise:.4,err:.01,zero:.85,pace:1},
  Alex:{bias:0,noise:1.2,err:.05,loose:.35,wild:.25,pace:.8},
  Bas:{bias:.6,noise:1,err:.05,loose:.1,pace:1},
  Gaston:{bias:0,noise:.6,err:.03,tilt:1,pace:1},
  Jurre:{bias:0,noise:.8,err:.07,pace:1.15},
  Joep:{bias:-.15,noise:1.1,err:.09,zero:.8,pace:1},
  Rick:{bias:.2,noise:.45,err:.01,spoil:1,pace:1},
  Rudolf:{bias:0,noise:.6,err:.03,pace:1}
};
function persOf(n){
  const P=PERS[n]||{bias:0,noise:.6,err:.03,pace:1},L=LEVELS[LEVEL]||LEVELS.gevorderd;
  if(LEVEL==='expert')return{bias:0,noise:0,err:0,pace:P.pace};   // expert: geen kuren, puur rationeel
  return Object.assign({},P,{noise:P.noise*L.nm,err:Math.max(0,P.err*L.em+L.ea),bias:P.bias+L.bias});
}
function persBid(name,e0,n,f,behind){
  const P=persOf(name);
  let nz=P.noise;if(P.tilt)nz*=1+Math.min(1.5,Math.max(0,behind)/25);
  let x=e0+P.bias+(Math.random()-.5)*nz;
  let b;
  if(P.loose&&Math.random()<P.loose)b=Math.floor(Math.random()*(Math.min(n,Math.ceil(n*.7))+1));
  else if(P.zero&&x<P.zero)b=0;
  else b=Math.round(x);
  b=Math.max(0,Math.min(n,b));
  if(b===f){b=x>=f?f+1:f-1;if(b>n)b=f-1;if(b<0)b=f+1;}
  return b;
}
function persErr(name,behind){const P=persOf(name);return P.err+(P.tilt?Math.min(.4,Math.max(0,behind)/35):0);}
// Rick: kan hij zijn eigen bod niet meer halen, dan ontregelt hij de rest:
// hij pakt slagen af van spelers die ze nog nodig hebben en laat spelers die al raak zijn een slag te veel pakken.
function spoilMove(L,ctx){
  const me=ctx.players[ctx.me],need=me.bid-me.tricks;
  if(!(need<0||need>ctx.left))return null;
  const srt=a=>[...a].sort((x,y)=>ctx.pw(x)-ctx.pw(y));
  if(!ctx.trick.length){const s=srt(L);return s[s.length-1];}
  const led=ctx.trick[0].c.s;let cur=-1,w=-1;
  for(const t of ctx.trick){const v=ctx.val(t.c,led);if(v>cur){cur=v;w=t.p;}}
  const vic=ctx.players[w],needs=vic.tricks<vic.bid;
  const win=srt(L.filter(c=>ctx.val(c,led)>cur)),low=srt(L);
  if(needs&&win.length)return win[0];
  return low[0];
}
function persMove(name,behind,L,choice,ctx){
  const P=persOf(name);
  if(P.spoil&&ctx){const r=spoilMove(L,ctx);if(r)return r;}
  if(L.length>1&&P.wild&&Math.random()<P.wild)return L[Math.floor(Math.random()*L.length)];
  if(L.length>1&&Math.random()<persErr(name,behind)){
    const o=L.filter(c=>!(c.s===choice.s&&c.r===choice.r));
    if(o.length)return o[Math.floor(Math.random()*o.length)];
  }
  return choice;
}

const SUITS=['s','h','c','d'];
const shuffle=E.shuffle;
const rnd=a=>a[Math.floor(Math.random()*a.length)];

function plan(np){
  const max=Math.min(7,Math.floor(31/np));
  const rounds=[];
  for(let i=1;i<=max;i++)rounds.push(i);
  rounds.push(max);
  for(let i=max;i>=1;i--)rounds.push(i);
  return{rounds,max};
}
const deck=()=>shuffle(E.cards());
function seededDeck(seed,k,mk){
  let a=(seed*2654435761+k*40503+12345)>>>0;
  const rnd=()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
  const d=mk();for(let i=d.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[d[i],d[j]]=[d[j],d[i]];}return d;
}
const sdeck=(R,k)=>seededDeck(R.seed,k,()=>E.cards());
const sortHand=h=>h.sort((a,b)=>SUITS.indexOf(a.s)-SUITS.indexOf(b.s)||b.r-a.r);

/* ---------- rooms ---------- */
const TAUNTS=new Set(['lach_bol','lach_pom','lach_ooh','lach_bonk','scheld_konijn','scheld_genaaid','scheld_flikker','scheld_dag','juich_gefeliciteerd','juich_goed','juich_succes','juich_slag']);
const rooms=new Map();
const invTimes=new Map();
const CODE_CH='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode(){
  for(;;){
    let c='';for(let i=0;i<4;i++)c+=CODE_CH[Math.floor(Math.random()*CODE_CH.length)];
    if(!rooms.has(c))return c;
  }
}
const send=(ws,o)=>{if(ws&&ws.readyState===1)ws.send(JSON.stringify(o));};
const online=p=>p.human&&p.ws&&p.ws.readyState===1;

function makeRoom(){
  const code=newCode();
  const R={code,phase:'lobby',total:4,players:[],hostTok:null,t:null,dl:null,touched:Date.now(),
    rid:0,nudgeAt:{},chat:[]};
  rooms.set(code,R);
  return R;
}
function cleanName(raw,R,self){
  let n=String(raw||'').replace(/[<>&"]/g,'').trim().slice(0,14)||'Speler';
  if(n.toLowerCase()==='jij')n='Jij2';
  const taken=x=>R.players.some(p=>p!==self&&p.human&&p.name.toLowerCase()===x.toLowerCase());
  let c=n,k=2;
  while(taken(c))c=n.slice(0,12)+' '+k++;
  return c;
}
function freeAv(R,want,self){
  const used=new Set(R.players.filter(p=>p!==self&&p.human).map(p=>p.av));
  let a=Number.isInteger(want)&&want>=0&&want<9?want:0;
  if(used.has(a))a=[0,1,2,3,4,5,6,7,8].find(x=>!used.has(x));
  return a;
}
const humans=R=>R.players.filter(p=>p.human);

/* ---------- snapshots ---------- */
function snapshot(R,p){
  const me=R.players.indexOf(p);
  if(R.phase==='lobby'){
    const hs=humans(R);
    return{t:'lobby',code:R.code,me:hs.indexOf(p),host:p.tok===R.hostTok,total:R.total,minTotal:Math.max(3,hs.length),
      players:hs.map(q=>({name:q.name,av:q.av,on:online(q),host:q.tok===R.hostTok,acc:!!q.uid}))};
  }
  const np=R.players.length;
  return{t:'state',code:R.code,rid:R.rid,phase:R.phase,np,me,host:p.tok===R.hostTok,
    players:R.players.map((q,i)=>({name:q.name,av:q.av,human:q.human,acc:!!(q.human&&q.uid),on:q.human?(online(q)&&!q.away):true,bid:q.bid,tricks:q.tricks,cnt:q.hand.length})),
    hand:p.hand,rounds:R.rounds,max:R.max,mid:R.mid,ri:R.ri,n:R.n,dealer:R.dealer,dealer0:R.dealer0,
    turn:R.turn,trick:R.trick,winner:R.winner,trump:R.trump,trumpCard:R.trumpCard,bidOrder:R.bidOrder,bidIdx:R.bidIdx,
    totals:R.totals,carry:R.carry||null,log:R.log,lastRows:R.lastRows,replay:R.replay,lastWon:R.lastWon,intro:R.intro,hist:R.hist,
    left:R.dl?Math.max(0,R.dl-Date.now()):null,span:TURN_MS,
    ready:R.players.map(q=>!!q.ready)};
}
function broadcast(R){
  R.touched=Date.now();
  for(const p of R.players)if(online(p))send(p.ws,snapshot(R,p));
}

/* ---------- spelverloop ---------- */
function clearT(R){clearTimeout(R.t);R.t=null;R.dl=null;}
function after(R,ms,fn){clearTimeout(R.t);R.t=setTimeout(()=>{R.t=null;fn();},ms);}

function startGame(R){
  const hs=humans(R);
  const np=Math.max(R.total,hs.length,3);
  const names=hs.map(p=>p.name);
  const avs=new Set(hs.map(p=>p.av));
  const bots=shuffle(POOL.filter(n=>!names.some(x=>x.toLowerCase()===n.toLowerCase())).slice()).slice(0,np-hs.length);
  const ps=[...hs];
  for(const n of bots){
    let a=AVPREF[n];if(avs.has(a))a=[0,1,2,3,4,5,6,7,8].find(x=>!avs.has(x));
    avs.add(a);
    ps.push({tok:null,name:n,av:a,human:false,ws:null});
  }
  R.players=shuffle(ps);
  R.players.forEach(p=>{Object.assign(p,{hand:[],bid:null,tricks:0,ready:false,away:false,to:0});});
  const{rounds,max}=plan(np);
  Object.assign(R,{seed:Math.floor(Math.random()*2147483647),rounds,max,mid:max,ri:-1,dealer:-1,dealer0:0,n:0,totals:Array(np).fill(0),carry:null,log:[],trump:null,trumpCard:null,
    turn:0,trick:[],winner:null,bidOrder:[],bidIdx:0,replay:false,lastWon:-1,lastRows:null,hist:[],intro:null});
  startIntro(R);
}

function startIntro(R){
  const dk=R.seed!=null?sdeck(R,999):deck();
  let cands=[...Array(R.players.length).keys()];
  const rounds=[],ties=[];let dealer0=0;
  for(;;){
    const d={};cands.forEach(p=>{d[p]=dk.pop();});
    rounds.push(d);
    const mx=Math.max(...cands.map(p=>d[p].r));
    const top=cands.filter(p=>d[p].r===mx);
    ties.push(top);
    if(top.length===1){dealer0=top[0];break;}
    cands=top;
  }
  R.dealer0=dealer0;
  R.intro={rounds,ties,k:0};
  R.dealer=rounds.length===1?dealer0:-1;
  R.phase='intro';
  broadcast(R);
  introStep(R);
}
function introStep(R){
  after(R,D(2400),()=>{
    const I=R.intro;
    if(I.k<I.rounds.length-1){
      I.k++;
      if(I.k===I.rounds.length-1)R.dealer=R.dealer0;
      broadcast(R);introStep(R);
    }else startRound(R,false);
  });
}

function startRound(R,replay){
  if(!replay)R.ri++;
  R.rid++;
  R.replay=false;R.lastWon=-1;R.hist=[];
  const np=R.players.length;
  const n=R.rounds[R.ri];R.n=n;
  R.dealer=(R.dealer0+R.ri)%np;
  const dk=(R.seed!=null&&!replay)?sdeck(R,R.ri):deck();
  R.players.forEach(p=>{p.hand=dk.splice(0,n);sortHand(p.hand);p.bid=null;p.tricks=0;p.ready=false;});
  const middle=R.ri===R.mid;
  R.trumpCard=(dk.length&&!middle)?dk[0]:null;
  R.trump=R.trumpCard?R.trumpCard.s:null;
  R.phase='bid';
  R.bidOrder=[...Array(np).keys()].map(k=>(R.dealer+1+k)%np);
  R.bidIdx=0;R.turn=R.bidOrder[0];
  R.trick=[];R.winner=null;
  broadcast(R);schedule(R);
}

function forb(R){
  const np=R.players.length;
  if(R.bidIdx!==np-1)return -1;
  const sum=R.bidOrder.slice(0,np-1).reduce((a,i)=>a+R.players[i].bid,0);
  return E.forbidden(sum,R.n,true);
}
function legalFor(R,p){return E.legal(p.hand,R.trick);}

function schedule(R){
  clearT(R);
  if(R.phase!=='bid'&&R.phase!=='play')return;
  const p=R.players[R.turn];
  if(p.human&&online(p)&&!p.away){
    R.dl=Date.now()+TURN_MS;
    R.t=setTimeout(()=>{R.t=null;p.to++;if(p.to>=2)p.away=true;auto(R);},TURN_MS+(TEST?0:400));
    R.t.unref?.();
    // dl wordt in de volgende broadcast meegestuurd; stuur direct opnieuw
    broadcast(R);
  }else{
    const ms=!p.human?D((700+Math.random()*500)*persOf(p.name).pace):online(p)?D(1100):D(5000); // offline: korte respijt
    R.t=setTimeout(()=>{R.t=null;auto(R);},ms);
  }
}

function auto(R){
  const p=R.players[R.turn];
  if(R.phase==='bid'){
    const f=forb(R);
    const e=E.estimate(p.hand,R.trump,R.n,R.players.length);
    const bh=Math.max(...R.totals)-R.totals[R.turn];
    let b;
    if(!p.human&&LEVEL==='expert')b=E.expertBid({me:R.turn,np:R.players.length,n:R.n,hand:p.hand,trump:R.trump,trumpCard:R.trumpCard,dealer:R.dealer,bidOrder:R.bidOrder,bids:R.players.map(q=>q.bid),forb:f},120);
    else b=p.human?Math.max(0,Math.min(R.n,Math.round(e+(Math.random()-.5)*.6))):persBid(p.name,e,R.n,f,bh);
    if(b===f)b=b+1<=R.n?b+1:b-1;
    doBid(R,R.turn,b);
  }else if(R.phase==='play'){
    const L=legalFor(R,p);
    let ch=E.choose(L,R.trick,p.bid-p.tricks,R.trump);
    if(!p.human&&LEVEL==='expert'){
      const c=E.expertPlay({me:R.turn,np:R.players.length,n:R.n,hand:p.hand,trick:R.trick,tricks:R.players.map(q=>q.tricks),bids:R.players.map(q=>q.bid),trump:R.trump,trumpCard:R.trumpCard,hist:R.hist,totals:R.totals},70);
      if(c)ch=c;
    }else if(!p.human){
      const led=R.trick.length?R.trick[0].c.s:null;
      const pw=c=>c.s===R.trump?100+c.r:(c.s===led?c.r:c.r-50);
      const ctx={me:R.turn,trick:R.trick,left:p.hand.length,players:R.players.map(q=>({bid:q.bid,tricks:q.tricks})),pw,val:(c,l)=>E.val(c,l,R.trump)};
      ch=persMove(p.name,Math.max(...R.totals)-R.totals[R.turn],L,ch,ctx);
    }
    doPlay(R,R.turn,ch);
  }
}

function doBid(R,i,v){
  const p=R.players[i];
  {const f=forb(R);if(v===f){v=v+1<=R.n?v+1:v-1;}}   // vangnet: som mag niet gelijk zijn aan het aantal slagen (n>2)
  p.bid=v;R.bidIdx++;
  if(R.bidIdx>=R.players.length){R.phase='play';R.turn=(R.dealer+1)%R.players.length;}
  else R.turn=R.bidOrder[R.bidIdx];
  broadcast(R);schedule(R);
}
function doPlay(R,i,c){
  const p=R.players[i];
  const k=p.hand.findIndex(x=>E.same(x,c));
  if(k<0)return;
  p.hand.splice(k,1);
  R.trick.push({p:i,c:{s:c.s,r:c.r}});
  const np=R.players.length;
  if(R.trick.length===np){
    R.phase='resolve';R.winner=E.winner(R.trick,R.trump);
    clearT(R);broadcast(R);
    after(R,D(1700),()=>resolveTrick(R));
    return;
  }
  R.turn=(i+1)%np;
  broadcast(R);schedule(R);
}
function resolveTrick(R){
  const w=R.winner;
  R.hist.push({cards:R.trick.map(t=>({p:t.p,c:t.c})),winner:w});
  R.players[w].tricks++;R.lastWon=w;
  R.trick=[];R.winner=null;
  if(R.players[0].hand.length===0){endRound(R);return;}
  R.phase='play';R.turn=w;
  broadcast(R);schedule(R);
}
function endRound(R){
  const rows=R.players.map(p=>{const hit=p.bid===p.tricks;return{bid:p.bid,tricks:p.tricks,pts:hit?p.bid:-5,bol:!hit};});
  R.lastRows=rows;
  if(rows.every(r=>r.bol)){R.replay=true;R.phase='summary';}
  else{
    R.replay=false;
    rows.forEach((r,i)=>{R.totals[i]+=r.pts;});
    R.log.push({n:R.n,rows,idx:R.ri});
    R.phase=R.ri>=R.rounds.length-1?'end':'summary';
    if(R.phase==='end'&&!R.recorded){
      R.recorded=true;
      try{
        ACC.recordGame({code:R.code,np:R.players.length,rounds:R.rounds.length,
          players:R.players.map((p,i)=>({uid:p.human?p.uid:null,name:p.name,human:p.human,total:R.totals[i]-(R.carry?R.carry[i]:0),bols:R.log.filter(l=>l.rows[i].bol).length}))});
      }catch(e){console.error('recordGame mislukt',e);}
    }
  }
  R.players.forEach(p=>{p.ready=!p.human;});
  clearT(R);
  if(R.phase==='summary')R.dl=Date.now()+TURN_MS;
  broadcast(R);
  if(R.phase==='summary'){
    after(R,TURN_MS,()=>nextRound(R));
    checkReady(R);
  }
}
function checkReady(R){
  if(R.phase!=='summary')return;
  if(R.players.every(p=>p.ready||!online(p)||p.away))nextRound(R);
}
function nextRound(R){
  if(R.phase!=='summary')return;
  clearT(R);
  startRound(R,R.replay);
}
function restart(R,carry,same){
  clearT(R);R.recorded=false;
  if(!same)R.seed=Math.floor(Math.random()*2147483647);
  const prev=(R.totals||[]).slice();
  const np=R.players.length;
  R.players.forEach(p=>{Object.assign(p,{hand:[],bid:null,tricks:0,ready:false,to:0});});
  const{rounds,max}=plan(np);
  Object.assign(R,{rounds,max,mid:max,ri:-1,dealer:-1,dealer0:0,n:0,totals:carry?prev:Array(np).fill(0),carry:carry?prev:null,log:[],trump:null,trumpCard:null,
    turn:0,trick:[],winner:null,bidOrder:[],bidIdx:0,replay:false,lastWon:-1,lastRows:null,hist:[],intro:null});
  chatSys(R,carry?'Er wordt doorgespeeld: de punten tellen door.':same?'Zelfde spel nog eens: dezelfde kaarten.':'Rematch: nieuw spel met dezelfde spelers.');
  startIntro(R);
}
function toLobby(R){
  clearT(R);R.recorded=false;R.carry=null;
  R.phase='lobby';
  R.players=humans(R);
  R.players.forEach(p=>{p.hand=[];p.ready=false;});
  broadcast(R);
}

/* ---------- berichten ---------- */
function onMsg(ws,raw){
  let m;try{m=JSON.parse(raw);}catch{return;}
  if(!m||typeof m.t!=='string')return;
  if(m.t==='ping'){send(ws,{t:'pong'});return;}
  if(m.t==='create'||m.t==='join'){
    let R,p;
    if(m.t==='create'){R=makeRoom();}
    else{
      R=rooms.get(String(m.code||'').toUpperCase().trim());
      if(!R){send(ws,{t:'err',code:'noroom',msg:'Die room bestaat niet (meer).'});return;}
    }
    p=m.tok?R.players.find(q=>q.human&&q.tok===m.tok):null;
    if(!p){
      if(R.phase!=='lobby'){
        // later instappen: neem de plek van een computerspeler over (met kaarten, bod en punten)
        const allBots=R.players.map((q,i)=>({q,i})).filter(x=>!x.q.human);
        if(!allBots.length){send(ws,{t:'err',code:'started',msg:'Dit spel is al begonnen en er is geen computerspeler om over te nemen.'});return;}
        // alleen de computerspeler die laatst staat mag worden overgenomen (bij gelijke stand: die spelers)
        const lowest=Math.min(...allBots.map(x=>R.totals[x.i]||0));
        const bots=allBots.filter(x=>(R.totals[x.i]||0)===lowest);
        const pick=bots.find(x=>x.i===m.take);
        if(!pick){
          send(ws,{t:'pick',code:R.code,round:R.ri+1,rounds:R.rounds.length,n:R.n,phase:R.phase,
            standings:R.players.map((q,i)=>({name:q.name,av:q.av,human:q.human,pts:R.totals[i]||0})).sort((a,b)=>b.pts-a.pts),
            seats:bots.map(x=>({i:x.i,name:x.q.name,av:x.q.av,pts:R.totals[x.i]}))});
          return;
        }
        p=pick.q;p.oldName=p.name;
        const used=new Set(R.players.filter(q=>q!==p).map(q=>q.av));
        let a=Number.isInteger(m.av)&&m.av>=0&&m.av<9?m.av:0;
        if(used.has(a))a=[0,1,2,3,4,5,6,7,8].find(x=>!used.has(x));
        Object.assign(p,{tok:crypto.randomBytes(12).toString('hex'),human:true,name:cleanName(m.name,R,p),av:a,ws:null,away:false,to:0,ready:false});
        if(!R.hostTok)R.hostTok=p.tok;
        chatSys(R,p.name+' neemt de plek van '+pick.q.oldName+' over');
      }else{
      if(humans(R).length>=6){send(ws,{t:'err',code:'full',msg:'Deze room zit vol (6 spelers).'});return;}
      p={tok:crypto.randomBytes(12).toString('hex'),human:true,hand:[],bid:null,tricks:0,ready:false,away:false,to:0};
      R.players.push(p);
      if(!R.hostTok)R.hostTok=p.tok;
      }
    }
    if(p.ws&&p.ws!==ws){try{p.ws.close();}catch{}}
    p.ws=ws;ws.R=R;ws.p=p;p.away=false;
    {const u=ACC.userBySession(m.sess);p.uid=u?u.id:null;}
    if(R.phase==='lobby'||!p.name){p.name=cleanName(m.name,R,p);p.av=freeAv(R,m.av,p);}
    send(ws,{t:'joined',code:R.code,tok:p.tok});
    send(ws,{t:'chathist',msgs:R.chat});
    if(R.phase==='lobby')R.total=Math.max(R.total,Math.max(3,humans(R).length));
    broadcast(R);
    if(R.phase==='bid'||R.phase==='play'){ // terug aan tafel: klok opnieuw laten lopen als jij aan de beurt bent
      if(R.players[R.turn]===p)schedule(R);
    }
    return;
  }
  const R=ws.R,p=ws.p;
  if(!R||!p)return;
  const i=R.players.indexOf(p);
  p.away=false;
  switch(m.t){
    case 'profile':
      if(R.phase==='lobby'){p.name=cleanName(m.name,R,p);p.av=freeAv(R,m.av,p);broadcast(R);}
      break;
    case 'seats':
      if(R.phase==='lobby'&&p.tok===R.hostTok){
        R.total=Math.min(6,Math.max(3,Math.max(humans(R).length,+m.total||4)));broadcast(R);
      }
      break;
    case 'start':
      if(R.phase==='lobby'&&p.tok===R.hostTok)startGame(R);
      break;
    case 'bid':
      if(R.phase==='bid'&&R.turn===i&&Number.isInteger(m.v)&&m.v>=0&&m.v<=R.n&&m.v!==forb(R)){p.to=0;doBid(R,i,m.v);}
      break;
    case 'play':{
      if(R.phase!=='play'||R.turn!==i||!m.c)break;
      const c=legalFor(R,p).find(x=>x.s===m.c.s&&x.r===m.c.r);
      if(c){p.to=0;doPlay(R,i,c);}
      break;}
    case 'next':
      if(R.phase==='summary'){p.ready=true;nextRound(R);} // één klik is genoeg
      break;
    case 'again':
      if(R.phase==='end'&&p.tok===R.hostTok){if(m.mode==='rematch')restart(R,false);else if(m.mode==='same')restart(R,false,true);else if(m.mode==='continue')restart(R,true);else toLobby(R);}
      break;
    case 'taunt':{
      const i=R.players.indexOf(p);if(i<0||R.phase==='lobby')break;
      const now=Date.now();if(p.lastTaunt&&now-p.lastTaunt<10000){send(ws,{t:'tauntwait',ms:10000-(now-p.lastTaunt)});break;}
      const id=String(m.id||'');if(!TAUNTS.has(id))break;
      const to=m.to===-1?-1:Number.isInteger(m.to)&&m.to>=0&&m.to<R.players.length&&m.to!==i?m.to:null;if(to==null)break;
      if(id==='lach_bol'&&(to<0||!R.log.some(l=>l.rows[to]&&l.rows[to].bol)))break;
      p.lastTaunt=now;
      for(const q of R.players)if(q.human&&online(q))send(q.ws,{t:'taunt',from:i,to,id});
      break;}
    case 'nudge':{
      if(R.phase!=='bid'&&R.phase!=='play')break;
      const tgt=R.players[R.turn];
      if(!tgt||tgt===p||!online(tgt))break;
      const now=Date.now();
      if(now-(R.nudgeAt[p.tok]||0)<(TEST?50:8000))break;
      R.nudgeAt[p.tok]=now;
      send(tgt.ws,{t:'nudge',from:p.name});
      send(ws,{t:'nudged',to:tgt.name});
      break;}
    case 'chat':{
      const txt=String(m.m||'').replace(/\s+/g,' ').trim().slice(0,200);
      if(!txt)break;
      const now=Date.now();
      if(now-(p.chatAt||0)<(TEST?5:700))break;
      p.chatAt=now;
      const msg={id:(R.chatId=(R.chatId||0)+1),from:p.name,av:p.av,m:txt,ts:now};
      R.chat.push(msg);if(R.chat.length>60)R.chat.shift();
      R.touched=now;
      for(const q of R.players)if(online(q))send(q.ws,{t:'chat',msg});
      break;}
    case 'leave':
      leave(R,p,ws);
      break;
  }
}
function chatSys(R,text){
  const msg={id:(R.chatId=(R.chatId||0)+1),sys:true,m:text,ts:Date.now()};
  R.chat.push(msg);if(R.chat.length>60)R.chat.shift();
  for(const q of R.players)if(online(q))send(q.ws,{t:'chat',msg});
}
function leave(R,p,ws){
  ws.R=null;ws.p=null;
  if(R.phase==='lobby'){
    R.players=R.players.filter(q=>q!==p);
    if(R.hostTok===p.tok)R.hostTok=humans(R)[0]?.tok||null;
    if(!R.players.length){rooms.delete(R.code);return;}
    broadcast(R);
  }else{
    p.ws=null;p.away=true;
    broadcast(R);
    if(R.phase==='summary')checkReady(R);
  }
}
function onClose(ws){
  const R=ws.R,p=ws.p;
  if(!R||!p||p.ws!==ws)return;
  p.ws=null;
  if(R.phase==='lobby'){
    // korte respijt zodat een telefoon die even sluit niet direct uit de lobby valt
    setTimeout(()=>{if(R.phase==='lobby'&&!online(p)){R.players=R.players.filter(q=>q!==p);
      if(R.hostTok===p.tok)R.hostTok=humans(R)[0]?.tok||null;
      if(!R.players.length)rooms.delete(R.code);else broadcast(R);}},D(30000));
  }else{
    broadcast(R);
    if(R.phase==='summary')checkReady(R);
    if((R.phase==='bid'||R.phase==='play')&&R.players[R.turn]===p)schedule(R);
  }
}

/* ---------- http ---------- */
const MIME={'.html':'text/html; charset=utf-8','.jpg':'image/jpeg','.png':'image/png','.js':'text/javascript','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'};
async function googleReturn(req,res){
  let b='';
  req.on('data',d=>{b+=d;if(b.length>8000)req.destroy();});
  req.on('end',async()=>{
    try{
      const f=new URLSearchParams(b);
      const ck=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('g_csrf_token='));
      const okCsrf=ck&&ck.slice(13)&&ck.slice(13)===f.get('g_csrf_token');
      const r=okCsrf?await ACC.loginGoogle(f.get('credential')):null;
      res.statusCode=303;
      res.setHeader('Location',r?'/#login='+r.sess:'/#loginfout=1');
      res.setHeader('Cache-Control','no-store');
      res.end();
    }catch(e){console.error('google',e);res.statusCode=303;res.setHeader('Location','/#loginfout=1');res.end();}
  });
}
function readJson(req){
  return new Promise(res=>{let b='';req.on('data',d=>{b+=d;if(b.length>5000)req.destroy();});req.on('end',()=>{try{res(JSON.parse(b||'{}'));}catch{res({});}});req.on('error',()=>res({}));});
}
const jsonOut=(res,status,obj)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(obj));};
const bearer=req=>String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
async function api(req,res,u){
  const ip=String(req.headers['fly-client-ip']||req.socket.remoteAddress||'');
  try{
    if(u==='/api/login/request'&&req.method==='POST'){const b=await readJson(req);const r=await ACC.requestLogin(b.email,ip);return jsonOut(res,r.status,r.body);}
    if(u==='/api/login/verify'&&req.method==='POST'){const b=await readJson(req);const r=ACC.verifyLogin(b.token);return r?jsonOut(res,200,r):jsonOut(res,400,{err:'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.'});}
    if(u==='/api/hit'&&req.method==='POST'){const b=await readJson(req);ACC.hit(b.kind,b.dev);return jsonOut(res,200,{ok:1});}
    if(u==='/api/stats'&&req.method==='GET')return jsonOut(res,200,ACC.stats());
    if(u==='/api/config'&&req.method==='GET')return jsonOut(res,200,{google:ACC.GOOGLE_ID||null,mail:ACC.MAIL_ON()||process.env.DEV_LOGIN==='1'});
    if(u==='/api/leaderboard'&&req.method==='GET')return jsonOut(res,200,ACC.leaderboard());
    const me=ACC.userBySession(bearer(req));
    if(u==='/api/sp/board'&&req.method==='GET'){const lv=new URL(req.url,'http://x').searchParams.get('level');return jsonOut(res,200,ACC.spBoard(lv,me?me.id:null));}
    if(u==='/api/sp/record'&&req.method==='POST'){if(!me)return jsonOut(res,401,{err:'Niet ingelogd.'});const b=await readJson(req);const r=ACC.spRecord(me.id,b.level,b.np,b.total,!!b.win,b.done!==false);return r?jsonOut(res,200,r):jsonOut(res,400,{err:'Ongeldig spel.'});}
    if(u==='/api/me'&&req.method==='GET')return me?jsonOut(res,200,{user:me,stats:ACC.myStats(me.id)}):jsonOut(res,401,{err:'Niet ingelogd.'});
    if(u==='/api/me'&&req.method==='POST'){if(!me)return jsonOut(res,401,{err:'Niet ingelogd.'});const b=await readJson(req);return jsonOut(res,200,{user:ACC.updateProfile(me.id,b)});}
    if(u==='/api/logout'&&req.method==='POST'){ACC.logout(bearer(req));return jsonOut(res,200,{ok:true});}
    if(u==='/api/games'&&req.method==='GET'){
      const list=[];
      for(const [code,R] of rooms){
        const hs=R.players.filter(q=>q.human);
        if(!hs.some(q=>q.uid))continue; // alleen spellen met minstens één ingelogde speler
        const lobby=R.phase==='lobby',end=R.phase==='end';
        if(end)continue;
        const bots=R.players.filter(q=>!q.human).length;
        const mine=!!me&&hs.some(q=>q.uid===me.id);
        list.push({code,lobby,round:lobby?0:R.ri+1,rounds:R.rounds?R.rounds.length:0,total:R.players.length,
          players:hs.map(q=>({name:q.name,acc:!!q.uid,on:online(q)})),mine,
          open:mine||(lobby?hs.length<6:bots>0)});
      }
      list.sort((a,b)=>(b.mine-a.mine)||a.code.localeCompare(b.code));
      return jsonOut(res,200,me?{count:list.length,games:list}:{count:list.length,games:null});
    }
    if(u==='/api/push/key'&&req.method==='GET')return jsonOut(res,200,{key:ACC.pushKey()});
    if(u==='/api/push/sub'&&req.method==='POST'){if(!me)return jsonOut(res,401,{err:'Niet ingelogd.'});const b=await readJson(req);return ACC.pushSave(me.id,b.sub)?jsonOut(res,200,{ok:true}):jsonOut(res,400,{err:'Ongeldige aanmelding.'});}
    if(u==='/api/push/sub'&&req.method==='DELETE'){if(!me)return jsonOut(res,401,{err:'Niet ingelogd.'});const b=await readJson(req);ACC.pushRemove(me.id,b.endpoint);return jsonOut(res,200,{ok:true});}
    if(u==='/api/push/users'&&req.method==='GET'){if(!me)return jsonOut(res,401,{err:'Niet ingelogd.'});return jsonOut(res,200,{users:ACC.pushUsers(me.id)});}
    if(u==='/api/invite'&&req.method==='POST'){
      if(!me)return jsonOut(res,401,{err:'Log eerst in om uit te nodigen.'});
      const b=await readJson(req);const R=rooms.get(String(b.code||'').toUpperCase().trim());
      if(!R||!R.players.some(p=>p.human&&p.uid===me.id))return jsonOut(res,403,{err:'Je zit niet in deze room.'});
      if(R.phase!=='lobby')return jsonOut(res,400,{err:'Het spel is al gestart.'});
      const now=Date.now();if(invTimes.get(me.id)&&now-invTimes.get(me.id)<15000)return jsonOut(res,429,{err:'Even wachten voor je opnieuw uitnodigt.'});
      const all=ACC.pushUsers(me.id).map(x=>x.id);
      let ids=b.all?all:(Array.isArray(b.uids)?b.uids.map(Number).filter(x=>all.includes(x)):[]);
      R.invited=R.invited||new Set();
      ids=ids.filter(x=>!R.invited.has(x)&&!R.players.some(p=>p.human&&p.uid===x)).slice(0,30);
      if(!ids.length)return jsonOut(res,200,{sent:0,users:0});
      ids.forEach(x=>R.invited.add(x));invTimes.set(me.id,now);
      const sent=await ACC.pushSend(ids,{title:'Bollen',body:me.name+' nodigt je uit voor een spel Bollen',url:'/?room='+R.code,tag:'room-'+R.code});
      return jsonOut(res,200,{sent,users:ids.length});
    }
    return jsonOut(res,404,{err:'onbekend'});
  }catch(e){console.error('api',e);return jsonOut(res,500,{err:'Er ging iets mis op de server.'});}
}
const server=http.createServer((req,res)=>{
  let u=decodeURIComponent((req.url||'/').split('?')[0]);
  if(u.startsWith('/api/')){api(req,res,u);return;}
  if(u==='/auth/google'&&req.method==='POST'){googleReturn(req,res);return;}
  if(u==='/stats'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bollen · tellers</title><style>body{font:16px system-ui;background:#1b140d;color:#fff7e4;max-width:520px;margin:0 auto;padding:20px}h1{color:#e3b65f}table{width:100%;border-collapse:collapse;margin:8px 0 22px}td,th{padding:8px 6px;text-align:right;border-bottom:1px solid #ffffff22}td:first-child,th:first-child{text-align:left}th{color:#cdb58a;font-size:13px}</style><h1>Bollen · tellers</h1><div id=o>Laden…</div><script>fetch('/api/stats').then(r=>r.json()).then(s=>{const row=(n,x)=>'<tr><td>'+n+'</td><td>'+x.today+'</td><td>'+x.week+'</td><td>'+x.total+'</td></tr>';o.innerHTML='<table><tr><th></th><th>24 uur</th><th>7 dagen</th><th>totaal</th></tr>'+row('App geopend',s.open)+row('Unieke apparaten',s.devices)+row('Single player gestart',s.sp_start)+row('Single player uitgespeeld',s.sp_end)+row('Multiplayer uitgespeeld',s.mp_games)+'</table><table><tr><td>Accounts</td><td>'+s.accounts.total+'</td></tr><tr><td>Waarvan ingelogd</td><td>'+s.accounts.loggedin+'</td></tr></table>'})</script></html>`);return;}
  if(u==='/healthz'){res.end('ok');return;}
  if(u==='/privacy'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bollen – privacy</title><body style="font:16px/1.5 system-ui;max-width:640px;margin:2em auto;padding:0 1em"><h1>Privacy</h1><p>Bollen is een hobbyproject van Joep Lucassen. Als je inlogt met Google bewaren we alleen je e-mailadres en naam, om je account, je naam in spellen en het leaderboard te tonen. Daarnaast bewaren we de uitslagen van spellen met meerdere spelers.</p><p>We gebruiken geen advertenties of tracking en delen je gegevens met niemand. Wil je je account en gegevens laten verwijderen? Mail joep.lucassen@gmail.com.</p><p><a href="/">Terug naar het spel</a></p></body></html>');return;}
  if(u==='/'||u==='')u='/index.html';
  const f=path.normalize(path.join(PUB,u));
  if(!f.startsWith(PUB)){res.statusCode=403;res.end();return;}
  fs.readFile(f,(err,buf)=>{
    if(err){res.statusCode=404;res.end('niet gevonden');return;}
    const ext=path.extname(f);
    res.setHeader('Content-Type',MIME[ext]||'application/octet-stream');
    if(ext==='.html'){
      res.setHeader('Cache-Control','no-cache');
      res.end(buf.toString().replace('<!--MP-->','<script>window.BOLLEN_MP=1</script>'));
    }else{
      res.setHeader('Cache-Control',(ext==='.js'||ext==='.webmanifest')?'no-cache':'public, max-age=86400');
      res.end(buf);
    }
  });
});
const wss=new WebSocketServer({server,path:'/ws',maxPayload:4096});
wss.on('connection',ws=>{
  ws.isAlive=true;
  ws.on('pong',()=>{ws.isAlive=true;});
  ws.on('message',d=>onMsg(ws,d.toString()));
  ws.on('close',()=>onClose(ws));
  ws.on('error',()=>{});
});
setInterval(()=>{
  wss.clients.forEach(ws=>{if(!ws.isAlive){ws.terminate();return;}ws.isAlive=false;try{ws.ping();}catch{}});
  const now=Date.now();
  for(const [c,R] of rooms){
    if(!humans(R).some(online)&&now-R.touched>3*3600*1000){clearT(R);rooms.delete(c);}
  }
},25000);
server.listen(PORT,()=>console.log('Bollen luistert op poort '+PORT));
