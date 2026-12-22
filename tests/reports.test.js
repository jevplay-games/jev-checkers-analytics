// Reports API: totals with their denominators, filters, community scope, and what one player may see of another.
// Every match here is played through the real Worker handler and database; the provider is a fixture.
import test from 'node:test';import assert from 'node:assert/strict';
import { client,testEnv,mockJev } from './helpers.js';
import { foldDecisions,BANDS,GROUP_MATCHES,DECISION_SAMPLE } from '../server/reports.js';
const GUILD='812345678901234567',CHANNEL='898765432109876543';
const jevEnv=extra=>testEnv({TYPESAFE_API_KEY:'provider-secret-canary',FETCH:async(_u,i)=>Response.json(mockJev(JSON.parse(i.body))),GLOBAL_DAILY_MATCH_LIMIT:'500',...extra});
async function player(t,id,name){
  const c=await client(t);await c.request('/api/me');if(!id)return c;const at=Date.now();
  t.DB.db.prepare('INSERT INTO users(id,discord_id,display_name,created_at,last_seen) VALUES (?,?,?,?,?)').run(id,`7000000000${id.length}${id.charCodeAt(0)}`,name,at,at);
  t.DB.db.prepare('UPDATE sessions SET user_id=? WHERE user_id IS NULL').run(id);return c;
}
async function play(t,c,{opponent='jev',mode='ranked',difficulty='easy',finish='resign'}={}){
  const start=await c.request('/api/matches',{method:'POST',body:{gameId:'typecheckers',opponent,mode,difficulty,requestId:crypto.randomUUID()}});assert.equal(start.status,201,JSON.stringify(start.data));await t.drain();
  const id=start.data.id,act=async body=>{const s=(await c.request(`/api/matches/${id}`)).data,r=await c.request(`/api/matches/${id}/actions`,{method:'POST',body:{expectedRevision:s.revision,requestId:crypto.randomUUID(),...(body||{actionId:s.legalActions[0].id})}});assert.equal(r.status,200);await t.drain();};
  await act();if(finish==='resign')await act({resign:true});return id;
}
const attribute=(t,id,guild=GUILD,channel=CHANNEL)=>t.DB.db.prepare('UPDATE matches SET guild_id=?,channel_id=? WHERE id=?').run(guild,channel,id);
const grant=(t,user,guild=GUILD,channel=CHANNEL,expiresAt=Date.now()+600000)=>t.DB.db.prepare('UPDATE sessions SET context_json=? WHERE user_id=?').run(JSON.stringify({guildId:guild,channelId:channel,expiresAt,used:true}),user);
const get=async(c,path)=>{const r=await c.request(path);assert.equal(r.status,200,`${path} ${JSON.stringify(r.data)}`);return r.data;};

test('a new guest gets honest zeros and nulls, not invented rates',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const c=await player(e),s=await get(c,'/api/reports/summary'),d=await get(c,'/api/reports/decisions');
  assert.equal(s.totals.matches,0);assert.equal(s.totals.winRate,null);assert.equal(s.totals.averageTurns,null);assert.deepEqual(s.trend.points,[]);
  assert.equal(d.matchesInFilter,0);assert.equal(d.jev.decisions,0);assert.equal(d.jev.confidence,null);assert.equal(d.latency.total.p50,null);
  assert.equal((await client(e).then(x=>x.request('/api/reports/summary'))).status,401);
});
test('my record counts every match I own once, and scores only finished ones',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const c=await player(e,'ada','Ada');
  await play(e,c);await play(e,c,{opponent:'local',mode:'casual'});await play(e,c,{mode:'casual',difficulty:'normal',finish:'open'});
  const s=await get(c,'/api/reports/summary?range=7');
  assert.equal(s.totals.matches,3);assert.equal(s.totals.scored,2);assert.equal(s.totals.active,1);assert.equal(s.totals.losses,2);assert.equal(s.totals.winRate,0);
  for(const list of [s.bySide,s.byDifficulty,s.byKind,s.byCommunity,s.trend.points])assert.equal(list.reduce((n,g)=>n+g.matches,0),3);
  assert.deepEqual(s.byKind.map(g=>g.key).sort(),['jev/casual','jev/ranked','local/casual']);assert.equal(s.byReason.find(g=>g.key==='resign').losses,2);
  assert.equal(s.byOpening[0].key,'m:09-13');assert.equal(s.byOpening[0].matches,s.bySide.find(g=>g.key==='red').matches,'openings cover only games where I moved first');
  assert.equal((await get(c,'/api/reports/summary?opponent=local')).totals.matches,1);assert.equal((await get(c,'/api/reports/summary?result=active')).totals.matches,1);assert.equal((await get(c,'/api/reports/summary?result=win')).totals.matches,0);
  const d=await get(c,'/api/reports/decisions?opponent=jev');assert.equal(d.sampledMatches,2);assert.equal(d.sources.jev,2);assert.equal(d.sources.local,0);assert.equal(d.jev.confidence,1);assert.equal(d.errors.failedAttempts,0);
  assert.equal(d.tokens.inputTokens,200);assert.equal(d.playerTurnMs.count,2);assert.equal(d.jev.byModel[0].key,'jev-1.13.0');
  assert.equal(d.jev.byConfidence.reduce((n,g)=>n+g.decisions,0),2);
});
test('trend periods start on the first day of the day, week or month they cover',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const c=await player(e,'ada','Ada');await play(e,c);
  const at=Date.now()-3*86400000;e.DB.db.prepare('UPDATE matches SET created_at=?').run(at);const day=new Date(at),iso=d=>d.toISOString().slice(0,10),monday=new Date(at-((day.getUTCDay()+6)%7)*86400000);
  assert.equal((await get(c,'/api/reports/summary?range=30')).trend.points[0].key,iso(day));
  assert.equal((await get(c,'/api/reports/summary?range=90')).trend.points[0].key,iso(monday));
  assert.equal((await get(c,'/api/reports/summary?range=all')).trend.points[0].key,`${iso(day).slice(0,8)}01`);
  assert.equal((await get(c,'/api/reports/summary?range=7')).totals.matches,1);e.DB.db.prepare('UPDATE matches SET created_at=?').run(Date.now()-8*86400000);assert.equal((await get(c,'/api/reports/summary?range=7')).totals.matches,0);
});
test('unknown filters are refused, and the match explorer pages, sorts and filters my matches only',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const c=await player(e,'ada','Ada'),other=await player(e,'bob','Bob');
  for(const q of ['scope=galaxy','range=5','side=blue','result=cheat','difficulty=x'])assert.equal((await c.request(`/api/reports/summary?${q}`)).status,400,q);
  assert.equal((await c.request('/api/reports/players?scope=me')).status,400);assert.equal((await c.request('/api/reports/matches?offset=-1')).status,400);
  await play(e,other);for(let i=0;i<27;i++)await play(e,c,{opponent:'local',mode:'casual'});
  const first=await get(c,'/api/reports/matches?scope=world'),second=await get(c,`/api/reports/matches?offset=${first.nextOffset}`);
  assert.equal(first.total,27);assert.equal(first.entries.length,25);assert.equal(second.entries.length,2);assert.equal(second.nextOffset,null);
  assert.equal(new Set([...first.entries,...second.entries].map(m=>m.id)).size,27);assert.equal(first.entries[0].result,'loss');assert.equal(first.entries[0].reason,'resign');assert.equal(first.entries[0].jevDecisions,0);
  assert.equal((await get(c,'/api/reports/matches?opponent=jev')).total,0);
});
test('community totals need fresh Discord proof and count only that server or channel',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const ada=await player(e,'ada','Ada'),bob=await player(e,'bob','Bob');
  attribute(e,await play(e,ada));attribute(e,await play(e,bob),GUILD,'811111111111111111');await play(e,bob);
  for(const scope of ['server','channel'])for(const report of ['summary','decisions','players'])assert.equal((await ada.request(`/api/reports/${report}?scope=${scope}`)).status,403);
  grant(e,'ada',GUILD,CHANNEL,Date.now()-1);assert.equal((await ada.request('/api/reports/summary?scope=server')).status,403,'an expired launch proves nothing');
  grant(e,'ada');
  const world=await get(ada,'/api/reports/summary?scope=world'),server=await get(ada,'/api/reports/summary?scope=server'),channel=await get(ada,'/api/reports/summary?scope=channel');
  assert.deepEqual([world,server,channel].map(s=>s.totals.matches),[3,2,1]);assert.deepEqual([world,server,channel].map(s=>s.players),[2,2,1]);
  assert.deepEqual(world.discord,{gamesFromServers:2,servers:1});assert.deepEqual(server.discord,{gamesInThisChannel:1});
  assert.deepEqual((await get(ada,'/api/reports/players?scope=channel')).entries.map(p=>p.name),['Ada']);
  assert.equal((await ada.request('/api/reports/players?scope=channel&player=bob')).status,404);
  grant(e,'ada','899999999999999999');assert.equal((await get(ada,'/api/reports/summary?scope=server&guild_id='+GUILD)).totals.matches,0,'a server id in the address is ignored');
});
test('other players are names and results: no ids of matches, moves, timings, Discord ids or places leave the server',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const ada=await player(e,'ada','Ada'),bob=await player(e,'bob','Bob'),id=await play(e,bob);attribute(e,id);
  const texts=[];for(const path of ['summary?scope=world','decisions?scope=world','players?scope=world','players?scope=world&player=bob'])texts.push(JSON.stringify(await get(ada,`/api/reports/${path}`)));
  const discord=e.DB.db.prepare("SELECT discord_id FROM users WHERE id='bob'").get().discord_id;
  for(const secret of [id,GUILD,CHANNEL,discord,'m:09-13','playerTurnMs','durationMs','byOpening','byCommunity','provider-secret-canary'])for(const text of texts)assert(!text.includes(secret),secret);
  const p=JSON.parse(texts[3]);assert.equal(p.player.name,'Bob');assert.equal(p.player.games,1);assert.equal(p.trend.unit,'week');
  for(const path of [`/api/matches/${id}/decisions`,`/api/matches/${id}/decisions?seq=2`])assert.equal((await ada.request(path)).status,404);
  assert.equal((await ada.request(`/api/matches/${id}/evidence`,{method:'POST',body:{seq:2,expectedActionId:'m:21-17',reason:'better'}})).status,404);
  e.DB.db.prepare("UPDATE users SET disabled=1 WHERE id='bob'").run();assert.equal((await get(ada,'/api/reports/players?scope=world')).entries.length,0);
});
test('group decision figures wait for enough games by enough different players',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const people=[];for(const n of ['ada','bob','cyd'])people.push(await player(e,n,n));
  for(let i=0;i<GROUP_MATCHES;i++)await play(e,people[i%2]);
  const held=await get(people[0],'/api/reports/decisions?scope=world');assert(held.withheld);assert.equal(held.jev,undefined);assert.equal(held.matchesInFilter,GROUP_MATCHES);
  await play(e,people[2]);const shown=await get(people[0],'/api/reports/decisions?scope=world');assert.equal(shown.withheld,undefined);assert(shown.jev.decisions>=GROUP_MATCHES);assert.equal(shown.playerTurnMs,undefined);
  // One player filling the whole sample must not be shown as "the world", however many others are in the filter.
  const copy=e.DB.db.prepare("SELECT * FROM matches WHERE user_id='ada' LIMIT 1").get(),columns=Object.keys(copy),insert=e.DB.db.prepare(`INSERT INTO matches(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
  for(let i=0;i<DECISION_SAMPLE;i++)insert.run(...Object.values({...copy,id:`copy-${i}`,start_key:`copy-${i}`,finished_at:Date.now()}));
  await new Promise(r=>setTimeout(r,2));const flooded=await get(people[0],'/api/reports/decisions?scope=world');assert(flooded.withheld);assert(flooded.matchesInFilter>DECISION_SAMPLE);
});
test('player table sorts, filters by name literally and marks me',async t=>{
  const e=await jevEnv();t.after(()=>e.DB.close());const ada=await player(e,'ada','Ada_1'),bob=await player(e,'bob','AdaX1');await play(e,ada);await play(e,bob);await play(e,bob);
  const all=await get(ada,'/api/reports/players?scope=world');assert.deepEqual(all.entries.map(p=>[p.name,p.games,p.you]),[['AdaX1',2,false],['Ada_1',1,true]]);
  assert.deepEqual((await get(ada,'/api/reports/players?scope=world&q=a_1')).entries.map(p=>p.name),['Ada_1'],'an underscore is a character, not a wildcard');
  assert.deepEqual((await get(ada,'/api/reports/players?scope=world&sort=name')).entries.map(p=>p.name),['Ada_1','AdaX1']);
});
test('decision totals never blame Jev for forced or local moves, and say how many values were recorded',()=>{
  const row=(o)=>({match_id:'m1',kind:'move',difficulty:'easy',result_units:2,status:'complete',actor:'opponent',turnMs:5,captured:0,promotes:0,source:'jev',model:'jev-1.13.0',totalMs:100,providerMs:80,searchMs:9,attempts:'[{"attempt":1,"status":"ok","usage":{"input_tokens":5,"output_tokens":1}}]',changed:1,depth:3,exhausted:0,legal:7,evaluated:7,margin:4,confidence:.6,givenUp:12,...o});
  const d=foldDecisions([row({actor:'human',source:null,attempts:null,changed:null,captured:2}),row({}),row({source:'forced',attempts:'[]',captured:5}),row({source:'local',attempts:'[]'}),row({source:null,attempts:null}),
    row({model:null,confidence:null,givenUp:null,totalMs:null,changed:null,attempts:null}),{...row({}),kind:'service_failure',source:'system',attempts:'[{"attempt":1,"status":"provider_timeout","usage":null},{"attempt":2,"status":"provider_http_503","usage":null}]'}]);
  assert.deepEqual(d.sources,{human:1,jev:2,forced:1,local:1,unknown:1});assert.equal(d.jev.decisions,2);assert.equal(d.jev.confidenceKnown,1);assert.equal(d.jev.confidence,.6);assert.equal(d.jev.changedKnown,1);assert.equal(d.jev.givenUpKnown,1);assert.equal(d.jev.timed,1);
  assert.deepEqual(d.jev.byConfidence.map(b=>[b.key,b.decisions]),[[BANDS[2],1],[BANDS[4],1]]);assert.deepEqual(d.jev.byPhase.map(b=>[b.key,b.decisions]),[['opening',1],['middlegame',1]]);
  assert.equal(d.errors.providerAttempts,3);assert.equal(d.errors.failedAttempts,2);assert.equal(d.errors.retries,1);assert.equal(d.errors.matchesEndedByFailure,1);assert.equal(d.tokens.attemptsWithoutUsage,2);assert.equal(d.play.forced.captures,5);assert.equal(d.play.player.captures,2);
});
