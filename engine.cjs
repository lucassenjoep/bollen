/* ---------- simulatiemotor (puur, zonder G) voor nakaarten ---------- */
const E={};
E.SU=['s','h','c','d'];
E.cards=()=>{const d=[];for(const s of E.SU)for(let r=7;r<=14;r++)d.push({s,r});return d;};
E.val=(c,led,trump)=>c.s===trump?100+c.r:c.s===led?c.r:0;
E.legal=(hand,trick)=>{
  if(!trick.length)return hand.slice();
  const led=trick[0].c.s,f=hand.filter(c=>c.s===led);
  return f.length?f:hand.slice();
};
E.winner=(trick,trump)=>{
  const led=trick[0].c.s;let best=null;
  for(const t of trick){const v=E.val(t.c,led,trump);if(!best||v>best.v)best={p:t.p,v};}
  return best.p;
};
// zelfde keuzeregels als de computerspelers
E.choose=(L,trick,need,trump)=>{
  const led=trick.length?trick[0].c.s:null;
  const pw=c=>c.s===trump?100+c.r:(c.s===led?c.r:c.r-50);
  const asc=(a,b)=>pw(a)-pw(b);
  if(!trick.length){const s=[...L].sort(asc);return need>0?s[s.length-1]:s[0];}
  let cur=0;for(const t of trick)cur=Math.max(cur,E.val(t.c,led,trump));
  const win=L.filter(c=>E.val(c,led,trump)>cur).sort(asc);
  const lose=L.filter(c=>E.val(c,led,trump)<cur).sort(asc);
  if(need>0)return win.length?win[0]:lose[0];
  return lose.length?lose[lose.length-1]:win[0];
};
E.estimate=(hand,trump,n,np)=>{
  const sc=n<=2?0.6:n<=4?0.85:1;
  const cnt={s:0,h:0,c:0,d:0};
  hand.forEach(c=>cnt[c.s]++);
  let e=0;
  for(const c of hand){
    if(c.s===trump){e+=c.r===14?.95:c.r===13?.8:c.r===12?.6:c.r>=10?.4:.2;}
    else{
      const long=cnt[c.s];
      const v=c.r===14?.8:c.r===13?(long<=3?.45:.25):c.r===12?(long<=2?.2:.1):0;
      e+=v*sc;
    }
  }
  if(trump)e+=Math.max(0,cnt[trump]-(n/np+1))*0.5;
  return e*(trump?1:1.4)*(4/np);
};
// bod van een computerspeler; noise in [-.3,.3]; forb = verboden bod voor de laatste (of -1)
E.botBid=(hand,trump,n,np,noise,forb)=>{
  const e=E.estimate(hand,trump,n,np)+noise;
  let b=Math.max(0,Math.min(n,Math.round(e)));
  if(b===forb){b=e>=forb?forb+1:forb-1;if(b>n)b=forb-1;if(b<0)b=forb+1;}
  return b;
};
E.forbidden=(sum,n,isLast)=>{
  if(!isLast||n<=2)return -1;
  const f=n-sum;return(f>=0&&f<=n)?f:-1;
};
// speelt een ronde uit. st: {np,trump,hands,trick,turn,bids,tricks}. Geeft slagen per speler.
E.playout=(st)=>{
  const np=st.np,trump=st.trump;
  const hands=st.hands.map(h=>h.slice()),tricks=st.tricks.slice(),trick=st.trick.slice();
  let turn=st.turn;
  for(;;){
    while(trick.length<np){
      const h=hands[turn];
      const L=E.legal(h,trick);
      const c=E.choose(L,trick,st.bids[turn]-tricks[turn],trump);
      h.splice(h.indexOf(c),1);
      trick.push({p:turn,c});turn=(turn+1)%np;
    }
    const w=E.winner(trick,trump);tricks[w]++;trick.length=0;turn=w;
    if(hands[w].length===0)break;
  }
  return tricks;
};
E.shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
E.same=(a,b)=>a.s===b.s&&a.r===b.r;
E.pts=(p,b)=>p*b-5*(1-p);

/* Bod-analyse. ctx: {hand,trump,trumpCard,n,np,dealer,bidOrder,known(bod per speler of null)}
   Schat per bod b de kans dat je precies b slagen haalt, als jij zelf speelt volgens de standaardregels. */
E.mcBid=(ctx,N)=>{
  const{hand,trump,trumpCard,n,np,dealer,bidOrder,known}=ctx;
  const seen=[...hand];if(trumpCard)seen.push(trumpCard);
  const pool=E.cards().filter(c=>!seen.some(x=>E.same(x,c)));
  const hit=Array(n+1).fill(0);
  const youIdx=bidOrder.indexOf(0);
  const lead=(dealer+1)%np;
  for(let k=0;k<N;k++){
    E.shuffle(pool);
    const hands=[hand];
    for(let p=1;p<np;p++)hands.push(pool.slice((p-1)*n,p*n));
    const noise=bidOrder.map(()=>(Math.random()-.5)*.6);
    // gebieden voor jou staan vast; gebieden na jou hangen af van jouw bod
    for(let b=0;b<=n;b++){
      const bids=Array(np).fill(0);let sum=0,ok=true;
      for(let i=0;i<np;i++){
        const p=bidOrder[i],last=i===np-1;
        const forb=E.forbidden(sum,n,last);
        let v;
        if(p===0){v=b;if(v===forb){ok=false;break;}}
        else if(i<youIdx&&known[p]!==null&&known[p]!==undefined)v=known[p];
        else v=E.botBid(hands[p],trump,n,np,noise[i],forb);
        bids[p]=v;sum+=v;
      }
      if(!ok)continue;
      const t=E.playout({np,trump,hands,trick:[],turn:lead,bids,tricks:Array(np).fill(0)});
      if(t[0]===b)hit[b]++;
    }
  }
  const forb=ctx.forb===undefined?-1:ctx.forb;
  const p=hit.map(h=>h/N);
  const ev=p.map((x,b)=>b===forb?-99:E.pts(x,b));
  let best=-1;ev.forEach((e,b)=>{if(b!==forb&&(best<0||e>ev[best]))best=b;});
  return{p,ev,best,forb};
};

/* Zet-analyse. ctx: {hand,trick,tricks,bids,trump,trumpCard,np,n,hist}
   hist = eerdere slagen [{cards:[{p,c}],winner}]. Geeft per legale kaart de kans dat je op je bod uitkomt. */
E.mcPlay=(ctx,N)=>{
  const{hand,trick,tricks,bids,trump,trumpCard,np,n,hist}=ctx;
  const L=E.legal(hand,trick);
  // gespeelde kaarten en zichtbare leegtes
  const played=[];const voids=Array.from({length:np},()=>new Set());
  const cntPlayed=Array(np).fill(0);
  const scan=cards=>{
    if(!cards.length)return;
    const led=cards[0].c.s;
    for(const t of cards){played.push(t.c);cntPlayed[t.p]++;if(t.c.s!==led)voids[t.p].add(led);}
  };
  hist.forEach(h=>scan(h.cards));
  scan(trick);
  const seen=[...hand,...played];if(trumpCard)seen.push(trumpCard);
  const pool=E.cards().filter(c=>!seen.some(x=>E.same(x,c)));
  const need=Array.from({length:np},(_,p)=>n-cntPlayed[p]);
  const hit=Array(L.length).fill(0);
  const myTurn=0,next=(myTurn+1)%np;
  const order=[];for(let p=1;p<np;p++)order.push(p);
  let used=0;
  for(let k=0;k<N;k++){
    let hands=null;
    for(let attempt=0;attempt<12&&!hands;attempt++){
      const avail=E.shuffle(pool.slice());
      const hh=Array.from({length:np},()=>[]);
      hh[0]=hand;
      // spelers met de meeste leegtes eerst
      const ord=order.slice().sort((a,b)=>voids[b].size-voids[a].size);
      let fail=false;
      for(const p of ord){
        const want=need[p];
        for(let i=0;i<avail.length&&hh[p].length<want;i++){
          if(!voids[p].has(avail[i].s)){hh[p].push(avail[i]);avail.splice(i,1);i--;}
        }
        if(hh[p].length<want){fail=true;break;}
      }
      if(!fail)hands=hh;
    }
    if(!hands)continue;
    used++;
    for(let i=0;i<L.length;i++){
      const c=L[i];
      const hs=hands.map((h,p)=>p===0?h.filter(x=>!E.same(x,c)):h);
      const t=E.playout({np,trump,hands:hs,trick:[...trick,{p:0,c}],turn:(trick.length+1<np)?next:0,bids,tricks});
      if(t[0]===bids[0])hit[i]++;
    }
  }
  const pr=hit.map(h=>used?h/used:0);
  return{cards:L,p:pr,used};
};

/* ---------- expert-computerspeler: rationeel bieden en spelen (Monte Carlo) ---------- */
// st: {me,np,n,hand,trump,trumpCard,dealer,bidOrder,bids(null=nog niet geboden),forb}
E.expertBid=(st,N)=>{
  const{me,np}=st,rot=p=>(p-me+np)%np;
  const known=Array(np).fill(null);
  st.bids.forEach((b,p)=>{if(b!==null&&b!==undefined)known[rot(p)]=b;});
  const r=E.mcBid({hand:st.hand,trump:st.trump,trumpCard:st.trumpCard,n:st.n,np,dealer:rot(st.dealer),bidOrder:st.bidOrder.map(rot),known,forb:st.forb},N||120);
  return r.best<0?0:r.best;
};
// st: {me,np,n,hand,trick[{p,c}],tricks[],bids[],trump,trumpCard,hist[{cards,winner}],totals[]}
// Kiest de kaart met de beste verwachte score voor mij, plus een gewicht voor het verlies van de tegenstanders
// (de leider telt zwaarder). Zo gaat hij ook dwarsbomen: troeven trekken als er is overboden, slagen afsnoepen
// van spelers die er nog een nodig hebben, en een te hoog bod van een ander "uitputten".
E.expertPlay=(st,N)=>{
  const{me,np,n,hand,trick,tricks,bids,trump,trumpCard,hist,totals}=st;
  const L=E.legal(hand,trick);
  if(L.length===1)return L[0];
  const played=[],voids=Array.from({length:np},()=>new Set()),cnt=Array(np).fill(0);
  const scan=cards=>{if(!cards.length)return;const led=cards[0].c.s;for(const t of cards){played.push(t.c);cnt[t.p]++;if(t.c.s!==led)voids[t.p].add(led);}};
  hist.forEach(h=>scan(h.cards));scan(trick);
  const seen=[...hand,...played];if(trumpCard)seen.push(trumpCard);
  const pool=E.cards().filter(c=>!seen.some(x=>E.same(x,c)));
  const need=Array.from({length:np},(_,p)=>n-cnt[p]);
  const top=Math.max(...totals);
  const w=totals.map((t,p)=>p===me?0:(t===top?.5:.3));
  const sc=Array(L.length).fill(0);let used=0;
  const others=[];for(let p=0;p<np;p++)if(p!==me)others.push(p);
  for(let k=0;k<(N||70);k++){
    let hands=null;
    for(let at=0;at<12&&!hands;at++){
      const av=E.shuffle(pool.slice()),hh=Array.from({length:np},()=>[]);hh[me]=hand;
      const ord=others.slice().sort((a,b)=>voids[b].size-voids[a].size);let fail=false;
      for(const p of ord){
        for(let i=0;i<av.length&&hh[p].length<need[p];i++){if(!voids[p].has(av[i].s)){hh[p].push(av[i]);av.splice(i,1);i--;}}
        if(hh[p].length<need[p]){fail=true;break;}
      }
      if(!fail)hands=hh;
    }
    if(!hands)continue;used++;
    for(let i=0;i<L.length;i++){
      const c=L[i],hs=hands.map((h,p)=>p===me?h.filter(x=>!E.same(x,c)):h);
      const t=E.playout({np,trump,hands:hs,trick:[...trick,{p:me,c}],turn:(me+1)%np,bids,tricks});
      let u=0;
      for(let p=0;p<np;p++){const pts=t[p]===bids[p]?bids[p]:-5;u+=p===me?pts:-w[p]*pts;}
      sc[i]+=u;
    }
  }
  if(!used)return null;
  let bi=0;sc.forEach((x,i)=>{if(x>sc[bi])bi=i;});
  return L[bi];
};
if(typeof module!=='undefined')module.exports=E;
