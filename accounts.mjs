// Accounts (inloggen met e-maillink, zonder wachtwoord) en ranglijst.
// Opslag: SQLite in /data (Fly volume). Zonder volume wordt ./data gebruikt en gaat alles bij een nieuwe deploy weg.
import {DatabaseSync} from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR=process.env.DATA_DIR||(fs.existsSync('/data')?'/data':path.resolve('./data'));
fs.mkdirSync(DIR,{recursive:true});
export const PERSISTENT=DIR==='/data'||!!process.env.DATA_DIR;
const db=new DatabaseSync(path.join(DIR,'bollen.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS sp_games(id INTEGER PRIMARY KEY AUTOINCREMENT,uid INTEGER NOT NULL,level TEXT NOT NULL,np INTEGER NOT NULL,total INTEGER NOT NULL,ended INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sp_lv ON sp_games(level,uid);
CREATE TABLE IF NOT EXISTS events(day TEXT NOT NULL,kind TEXT NOT NULL,n INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(day,kind));
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,first INTEGER NOT NULL,last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY,uid INTEGER NOT NULL,sub TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,av INTEGER DEFAULT 7,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS logins(hash TEXT PRIMARY KEY,email TEXT NOT NULL,exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid INTEGER NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY,code TEXT,ended INTEGER NOT NULL,np INTEGER NOT NULL,humans INTEGER NOT NULL,rounds INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS results(game_id INTEGER NOT NULL,uid INTEGER,name TEXT NOT NULL,seat INTEGER NOT NULL,total INTEGER NOT NULL,bols INTEGER NOT NULL,rank INTEGER NOT NULL,human INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS results_uid ON results(uid);
CREATE INDEX IF NOT EXISTS results_game ON results(game_id);
`);

const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const rnd=()=>crypto.randomBytes(32).toString('base64url');
const APP_URL=(process.env.APP_URL||'https://bollen.fly.dev').replace(/\/$/,'');
const DEV=process.env.DEV_LOGIN==='1';

/* ---------- mail ---------- */
async function sendMail(to,link){
  const key=process.env.RESEND_API_KEY,from=process.env.MAIL_FROM;
  if(!key||!from){
    console.log('[login] geen RESEND_API_KEY/MAIL_FROM ingesteld; link voor',to,':',link);
    return false;
  }
  const html=`<div style="font-family:Georgia,serif;font-size:16px;color:#2a1a10"><h2 style="margin:0 0 10px">Inloggen bij Bollen</h2><p>Klik op de knop om in te loggen. De link werkt 15 minuten en maar één keer.</p><p><a href="${link}" style="display:inline-block;background:#e3b65f;color:#2a1a10;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Inloggen</a></p><p style="font-size:13px;color:#7a6650">Werkt de knop niet? Plak dit in je browser:<br>${link}</p><p style="font-size:13px;color:#7a6650">Heb je dit niet aangevraagd? Dan kun je deze mail negeren.</p></div>`;
  const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({from,to:[to],subject:'Je inloglink voor Bollen',html,text:'Inloggen bij Bollen: '+link+' (15 minuten geldig)'})});
  if(!r.ok){console.log('[login] Resend fout',r.status,await r.text().catch(()=>''));return false;}
  return true;
}

/* ---------- inloggen ---------- */
const hits=new Map(); // eenvoudige rate limit in geheugen
function limited(key,max,ms){
  const now=Date.now(),a=(hits.get(key)||[]).filter(t=>now-t<ms);
  if(a.length>=max){hits.set(key,a);return true;}
  a.push(now);hits.set(key,a);return false;
}
setInterval(()=>{const now=Date.now();for(const[k,a]of hits){const f=a.filter(t=>now-t<3600000);if(f.length)hits.set(k,f);else hits.delete(k);}},600000).unref?.();

const validEmail=e=>typeof e==='string'&&e.length<=120&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(e);

export async function requestLogin(emailRaw,ip){
  const email=String(emailRaw||'').trim().toLowerCase();
  if(!validEmail(email))return{status:400,body:{err:'Vul een geldig e-mailadres in.'}};
  if(limited('ip:'+ip,10,3600000)||limited('em:'+email,3,600000))return{status:429,body:{err:'Even rustig: probeer het over een paar minuten opnieuw.'}};
  const tok=rnd();
  db.prepare('INSERT INTO logins(hash,email,exp) VALUES(?,?,?)').run(sha(tok),email,Date.now()+15*60000);
  db.prepare('DELETE FROM logins WHERE exp<?').run(Date.now());
  const link=`${APP_URL}/?login=${tok}`;
  const sent=await sendMail(email,link);
  if(!sent&&!DEV)return{status:503,body:{err:'Het versturen van e-mail staat nog niet aan op de server.'}};
  return{status:200,body:{ok:true,dev:DEV&&!sent?link:undefined}};
}

function userOut(u){return{id:u.id,email:u.email,name:u.name,av:u.av};}
export function verifyLogin(tok){
  const row=db.prepare('SELECT * FROM logins WHERE hash=?').get(sha(String(tok||'')));
  if(!row||row.exp<Date.now())return null;
  db.prepare('DELETE FROM logins WHERE hash=?').run(row.hash);
  let u=db.prepare('SELECT * FROM users WHERE email=?').get(row.email);
  if(!u){
    const base=row.email.split('@')[0].replace(/[^a-zA-Z0-9]+/g,' ').trim().split(' ')[0]||'Speler';
    const name=(base.charAt(0).toUpperCase()+base.slice(1)).slice(0,14);
    const r=db.prepare('INSERT INTO users(email,name,created) VALUES(?,?,?)').run(row.email,name,Date.now());
    u=db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  }
  const sess=rnd();
  db.prepare('INSERT INTO sessions(hash,uid,created) VALUES(?,?,?)').run(sha(sess),u.id,Date.now());
  return{sess,user:userOut(u)};
}
export function userBySession(sess){
  if(!sess||typeof sess!=='string'||sess.length>80)return null;
  const r=db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.hash=?').get(sha(sess));
  return r?userOut(r):null;
}
export function logout(sess){if(sess)db.prepare('DELETE FROM sessions WHERE hash=?').run(sha(String(sess)));}
export function updateProfile(uid,{name,av}){
  const n=String(name||'').replace(/[<>&"]/g,'').trim().slice(0,14);
  if(n)db.prepare('UPDATE users SET name=? WHERE id=?').run(n,uid);
  if(Number.isInteger(av)&&av>=0&&av<9)db.prepare('UPDATE users SET av=? WHERE id=?').run(av,uid);
  return userOut(db.prepare('SELECT * FROM users WHERE id=?').get(uid));
}

/* ---------- resultaten ---------- */
// players: [{uid,name,human,total,bols}] in zitvolgorde. Alleen potjes met minstens 2 mensen tellen voor de ranglijst.
export function recordGame({code,np,rounds,players}){
  const humans=players.filter(p=>p.human).length;
  const sorted=[...players].sort((a,b)=>b.total-a.total);
  const rankOf=t=>1+sorted.filter(p=>p.total>t).length;
  const g=db.prepare('INSERT INTO games(code,ended,np,humans,rounds) VALUES(?,?,?,?,?)').run(code,Date.now(),np,humans,rounds);
  const ins=db.prepare('INSERT INTO results(game_id,uid,name,seat,total,bols,rank,human) VALUES(?,?,?,?,?,?,?,?)');
  players.forEach((p,i)=>ins.run(g.lastInsertRowid,p.uid||null,p.name,i,p.total,p.bols,rankOf(p.total),p.human?1:0));
  return g.lastInsertRowid;
}

const MIN_GAMES=3;
export function leaderboard(){
  const rows=db.prepare(`
    SELECT u.id,u.name,COUNT(*) games,SUM(r.rank=1) wins,ROUND(AVG(r.total),1) avg,SUM(r.total) pts,SUM(r.bols) bols
    FROM results r JOIN users u ON u.id=r.uid JOIN games g ON g.id=r.game_id
    WHERE r.uid IS NOT NULL AND g.humans>=2 GROUP BY u.id`).all()
    .map(r=>({id:r.id,name:r.name,games:r.games,wins:r.wins,avg:r.avg,pts:r.pts,bols:r.bols,winPct:Math.round(100*r.wins/r.games)}));
  const ranked=rows.filter(r=>r.games>=MIN_GAMES).sort((a,b)=>b.winPct-a.winPct||b.avg-a.avg||b.games-a.games);
  const rest=rows.filter(r=>r.games<MIN_GAMES).sort((a,b)=>b.wins-a.wins||b.avg-a.avg);
  return{min:MIN_GAMES,ranked,rest,persistent:PERSISTENT};
}
export function myStats(uid){
  const s=db.prepare(`SELECT COUNT(*) games,COALESCE(SUM(r.rank=1),0) wins,ROUND(AVG(r.total),1) avg,MAX(r.total) best,COALESCE(SUM(r.bols),0) bols
    FROM results r JOIN games g ON g.id=r.game_id WHERE r.uid=? AND g.humans>=2`).get(uid);
  const recent=db.prepare(`SELECT g.ended,g.np,g.rounds,r.rank,r.total,r.bols,
      (SELECT group_concat(x.name,', ') FROM results x WHERE x.game_id=g.id AND x.human=1 AND x.seat!=r.seat) others
    FROM results r JOIN games g ON g.id=r.game_id WHERE r.uid=? AND g.humans>=2 ORDER BY g.ended DESC LIMIT 10`).all(uid);
  return{...s,recent};
}

/* ---------- Inloggen met Google ---------- */
export const GOOGLE_ID=process.env.GOOGLE_CLIENT_ID||'';
// verifieert een Google ID-token en geeft een sessie terug. GOOGLE_TEST=1: "test:naam@mail" is een nep-token voor tests.
export async function loginGoogle(credential){
  let email,name;
  if(process.env.GOOGLE_TEST==='1'&&String(credential).startsWith('test:')){
    email=String(credential).slice(5).toLowerCase();name=email.split('@')[0];
  }else{
    if(!GOOGLE_ID||typeof credential!=='string'||credential.length>4000)return null;
    const r=await fetch('https://oauth2.googleapis.com/tokeninfo?id_token='+encodeURIComponent(credential));
    if(!r.ok)return null;
    const j=await r.json();
    if(j.aud!==GOOGLE_ID||!(j.iss==='accounts.google.com'||j.iss==='https://accounts.google.com'))return null;
    if(+j.exp*1000<Date.now()||String(j.email_verified)!=='true')return null;
    email=String(j.email||'').toLowerCase();name=j.given_name||j.name||email.split('@')[0];
  }
  if(!validEmail(email))return null;
  let u=db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if(!u){
    const n=String(name).replace(/[<>&"]/g,'').trim().slice(0,14)||'Speler';
    const r=db.prepare('INSERT INTO users(email,name,created) VALUES(?,?,?)').run(email,n,Date.now());
    u=db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  }
  const sess=rnd();
  db.prepare('INSERT INTO sessions(hash,uid,created) VALUES(?,?,?)').run(sha(sess),u.id,Date.now());
  return{sess,user:userOut(u)};
}
export const MAIL_ON=()=>!!(process.env.RESEND_API_KEY&&process.env.MAIL_FROM);

/* ---------- Push-meldingen ---------- */
import * as webpush from 'web-push';
function vapid(){
  const g=k=>db.prepare('SELECT v FROM settings WHERE k=?').get(k);
  let pub=g('vapid_pub'),priv=g('vapid_priv');
  if(!pub||!priv){const k=webpush.generateVAPIDKeys();db.prepare('INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)').run('vapid_pub',k.publicKey);db.prepare('INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)').run('vapid_priv',k.privateKey);return k;}
  return{publicKey:pub.v,privateKey:priv.v};
}
const VAPID=vapid();
webpush.setVapidDetails('mailto:'+(process.env.MAIL_FROM_ADDR||'joep.lucassen@gmail.com'),VAPID.publicKey,VAPID.privateKey);
export const pushKey=()=>VAPID.publicKey;
export function pushSave(uid,sub){
  if(!sub||typeof sub.endpoint!=='string'||sub.endpoint.length>600||!sub.keys)return false;
  db.prepare('INSERT OR REPLACE INTO push_subs(endpoint,uid,sub,created) VALUES(?,?,?,?)').run(sub.endpoint,uid,JSON.stringify(sub),Date.now());return true;
}
export function pushRemove(uid,endpoint){db.prepare('DELETE FROM push_subs WHERE endpoint=? AND uid=?').run(String(endpoint||''),uid);}
export const pushOn=uid=>!!db.prepare('SELECT 1 FROM push_subs WHERE uid=? LIMIT 1').get(uid);
export function pushUsers(exceptUid){
  return db.prepare('SELECT u.id,u.name,u.av FROM users u WHERE u.id!=? AND EXISTS(SELECT 1 FROM push_subs p WHERE p.uid=u.id) ORDER BY u.name COLLATE NOCASE').all(exceptUid||0);
}
export async function pushSend(uids,payload){
  let sent=0;const body=JSON.stringify(payload);
  for(const uid of uids){
    for(const r of db.prepare('SELECT endpoint,sub FROM push_subs WHERE uid=?').all(uid)){
      try{await webpush.sendNotification(JSON.parse(r.sub),body,{TTL:600,urgency:'high'});sent++;}
      catch(e){if(e.statusCode===404||e.statusCode===410)db.prepare('DELETE FROM push_subs WHERE endpoint=?').run(r.endpoint);}
    }
  }
  return sent;
}

/* ---------- tellers (anoniem: alleen aantallen en een willekeurig apparaat-id) ---------- */
const KINDS=new Set(['open','sp_start','sp_end']);
export function hit(kind,dev){
  if(!KINDS.has(kind))return false;
  const day=new Date().toISOString().slice(0,10);
  db.prepare('INSERT INTO events(day,kind,n) VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE SET n=n+1').run(day,kind);
  dev=String(dev||'').replace(/[^a-z0-9]/gi,'').slice(0,32);
  if(dev.length>=8){const now=Date.now();db.prepare('INSERT INTO devices(id,first,last) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET last=excluded.last').run(dev,now,now);}
  return true;
}
export function stats(){
  const day=new Date().toISOString().slice(0,10),wk=new Date(Date.now()-6*864e5).toISOString().slice(0,10);
  const ev=k=>({today:db.prepare('SELECT COALESCE(SUM(n),0) c FROM events WHERE kind=? AND day=?').get(k,day).c,
    week:db.prepare('SELECT COALESCE(SUM(n),0) c FROM events WHERE kind=? AND day>=?').get(k,wk).c,
    total:db.prepare('SELECT COALESCE(SUM(n),0) c FROM events WHERE kind=?').get(k).c});
  const c=(q,...a)=>db.prepare(q).get(...a).c,now=Date.now();
  return{open:ev('open'),sp_start:ev('sp_start'),sp_end:ev('sp_end'),
    mp_games:{today:c('SELECT COUNT(*) c FROM games WHERE ended>=?',now-864e5),week:c('SELECT COUNT(*) c FROM games WHERE ended>=?',now-7*864e5),total:c('SELECT COUNT(*) c FROM games')},
    devices:{total:c('SELECT COUNT(*) c FROM devices'),week:c('SELECT COUNT(*) c FROM devices WHERE last>=?',now-7*864e5),today:c('SELECT COUNT(*) c FROM devices WHERE last>=?',now-864e5)},
    accounts:{total:c('SELECT COUNT(*) c FROM users'),loggedin:c('SELECT COUNT(DISTINCT uid) c FROM sessions')}};
}

/* ---------- single player ranglijst (alleen ingelogde spelers) ---------- */
const SP_LEVELS=new Set(['amateur','gevorderd','expert']);
export function spBoard(level,uid){
  if(!SP_LEVELS.has(level))level='gevorderd';
  const rows=db.prepare(`SELECT u.id,u.name,COUNT(*) games,SUM(s.win) wins,
      ROUND(COALESCE(AVG(CASE WHEN s.done=1 THEN s.total END),0),1) avg
    FROM sp_games s JOIN users u ON u.id=s.uid WHERE s.level=? GROUP BY u.id`).all(level);
  rows.forEach(r=>{r.winPct=Math.round(100*r.wins/r.games);});
  const ranked=rows.filter(r=>r.games>=MIN_GAMES).sort((x,y)=>y.winPct-x.winPct||y.avg-x.avg||y.games-x.games);
  ranked.forEach((r,i)=>r.rank=i+1);
  const mine=rows.find(r=>r.id===uid)||null;
  return{level,min:MIN_GAMES,ranked:ranked.slice(0,50),me:mine?{rank:mine.rank||null,games:mine.games,wins:mine.wins,winPct:mine.winPct,avg:mine.avg}:null};
}
export function spRecord(uid,level,np,total,win,done){
  if(!SP_LEVELS.has(level)||!Number.isInteger(np)||np<2||np>6||!Number.isInteger(total)||total<-200||total>400)return null;
  done=done===false?0:1;win=done&&win?1:0;   // afgebroken spel = verloren
  const before=spBoard(level,uid).me;
  db.prepare('INSERT INTO sp_games(uid,level,np,total,ended,win,done) VALUES(?,?,?,?,?,?,?)').run(uid,level,np,total,Date.now(),win,done);
  const after=spBoard(level,uid).me;
  return{level,total,win:!!win,done:!!done,before:before&&before.rank||null,after};
}
// migratie: kolommen voor winst/afgebroken + eenmalig alle oude single player resultaten wissen
try{db.exec('ALTER TABLE sp_games ADD COLUMN win INTEGER NOT NULL DEFAULT 0');}catch(e){}
try{db.exec('ALTER TABLE sp_games ADD COLUMN done INTEGER NOT NULL DEFAULT 1');}catch(e){}
if(!db.prepare("SELECT v FROM settings WHERE k='sp_reset_v2'").get()){
  db.exec('DELETE FROM sp_games');
  db.prepare("INSERT INTO settings(k,v) VALUES('sp_reset_v2','1')").run();
}
