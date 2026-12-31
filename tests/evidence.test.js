// The per-turn log and the Jagged evidence file: what they show, what they refuse, and what can never get into the file.
import test from 'node:test';import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { client,testEnv,mockJev,roundedJev } from './helpers.js';
import { turnList,turnDetail,presentedOrder,uncommittedCalls,sourceOf } from '../public/lib/turn-log.js';
import { cleanReason,buildEvidence } from '../server/evidence.js';
import { sha256 } from '../public/lib/audit.js';
const GUILD='812345678901234567',CHANNEL='898765432109876543',DISCORD='712345678901234567';
async function game(t,{difficulty='normal',reply=mockJev,FETCH}={}){
  const e=await testEnv({TYPESAFE_API_KEY:'provider-key-canary',FETCH:FETCH||(async(_u,i)=>Response.json(reply(JSON.parse(i.body))))}),c=await client(e);t.after(()=>e.DB.close());await c.request('/api/me');const at=Date.now();
  e.DB.db.prepare('INSERT INTO users(id,discord_id,display_name,created_at,last_seen) VALUES (?,?,?,?,?)').run('user-canary',DISCORD,'Zanzibar Quill',at,at);e.DB.db.prepare('UPDATE sessions SET user_id=?').run('user-canary');
  const id=(await c.request('/api/matches',{method:'POST',body:{gameId:'typecheckers',opponent:'jev',mode:'ranked',difficulty,requestId:crypto.randomUUID()}})).data.id;
  e.DB.db.prepare('UPDATE matches SET guild_id=?,channel_id=? WHERE id=?').run(GUILD,CHANNEL,id);
  const act=async extra=>{const s=(await c.request(`/api/matches/${id}`)).data;const r=await c.request(`/api/matches/${id}/actions`,{method:'POST',body:{expectedRevision:s.revision,requestId:crypto.randomUUID(),...(extra||{actionId:s.legalActions[0].id})}});await e.drain();return r;};
  await act();const log=async(q='')=>c.request(`/api/matches/${id}/decisions${q}`),evidence=body=>c.request(`/api/matches/${id}/evidence`,{method:'POST',body});
  return {e,c,id,act,log,evidence};
}
const other=detail=>detail.legalActions.map(a=>a.actionId).find(a=>a!==detail.choice.actualActionId);
const keys=(v,path='')=>Array.isArray(v)?[...new Set(v.flatMap(x=>keys(x,`${path}[]`)))]:v&&typeof v==='object'?Object.entries(v).flatMap(([k,x])=>[`${path}.${k}`,...keys(x,`${path}.${k}`)]):[];

test('one Jev turn shows the position, the moves in the order Jev saw them, every question and answer, and who decided what',async t=>{
  const g=await game(t,{reply:roundedJev}),list=(await g.log()).data,d=(await g.log('?seq=2')).data.turn;
  assert.deepEqual(list.turns.map(r=>[r.seq,r.source]),[[1,'human'],[2,'jev']]);const row=list.turns[1];assert.deepEqual(row.missing,[]);assert(Math.abs(row.confidence-.11)<1e-9);assert.equal(row.legalCount,7);assert.equal(row.attempts,1);
  assert.deepEqual(d.missing,[]);assert.equal(d.questionsRecorded,true);assert.equal(d.presentedOrderFrom,'recorded_request');assert.equal(d.position.toMove,'white');assert.equal(d.position.board[8],0,'the position is the one Jev faced, after my move and before its own');assert.equal(d.position.board[12],1);
  assert.deepEqual([...d.presentedOrder].sort(),d.legalActions.map(a=>a.actionId).sort());assert.deepEqual(d.notCompared,[]);
  assert.deepEqual(d.candidates.map(c=>c.shown).sort(),[1,2,3,4,5,6,7]);
  for(const c of d.candidates){assert.equal(d.presentedOrder[c.shown-1],c.actionId);assert.deepEqual(c.answers.map(a=>a.factor),['promotion','mobility','support']);
    for(const a of c.answers){assert.match(a.question.instructions,new RegExp(`candidates\\[${c.shown-1}\\]`),'the wording belongs to this move');assert.equal(Object.keys(a.probabilities).length,5);assert.equal(a.confidence,.11);assert(a.entropyBits>1);}}
  assert.equal(d.choice.actualActionId,d.choice.jevProposalActionId);assert.equal(d.model.reported,'jev-1.13.0');assert.equal(d.attempts[0].status,'ok');assert.equal(d.attempts[0].inputTokens,5753);assert.match(d.attribution,/search shares responsibility/);
  assert.equal((await g.log('?seq=99')).status,404);assert.equal((await g.log('?seq=x')).status,400);
});
test('a derived order matches the recorded one, and is refused when the answers do not fit it',async t=>{
  const varied=request=>{const r=mockJev(request);for(const [k,a] of Object.entries(r.answers))if(a.type==='score'){const s=(Number(/\d+/.exec(k)[0])*2+k.length)%5;a.score=s;a.probabilities=Object.fromEntries(Object.keys(a.probabilities).map(p=>[p,Number(p)===s?1:0]));}return r;};
  const g=await game(t,{reply:varied}),replay=(await g.c.request(`/api/matches/${g.id}/replay`)).data,shown=(await g.log('?seq=2')).data.turn,evidence=replay.events[1].evidence;
  const derived=presentedOrder(evidence);assert.equal(derived.from,'rebuilt_from_search_scores');assert.deepEqual(derived.ids,shown.presentedOrder);
  const bent=structuredClone(evidence);bent.candidates[0].tacticalScore=-9999;assert.equal(presentedOrder(bent).ids,null);
  assert.notDeepEqual(shown.candidates.map(c=>c.shown),[1,2,3,4,5,6,7],'the fixture really reorders the moves');
  assert.equal(shown.choice.changedFromBaseline,shown.choice.actualActionId!==shown.choice.searchBaselineActionId);
  const top=Math.max(...shown.candidates.map(c=>c.adjustment));assert.deepEqual(shown.choice.modelOnlyActionIds,shown.candidates.filter(c=>c.adjustment===top).map(c=>c.actionId));
});
test('older records stay readable: absent fields are named as missing, never filled in',async()=>{
  const replay=JSON.parse(await readFile(new URL('../reports/example-replay.json',import.meta.url),'utf8')),rows=turnList(replay);assert.equal(rows[1].source,'local');assert.equal(rows[1].confidence,null);assert.equal(rows[1].changedFromBaseline,null);
  const old=structuredClone(replay);old.events[1].evidence={source:'jev'};const [,row]=turnList(old),d=turnDetail(old,2);
  for(const m of ['decision time','move comparison','model version','Jev answers','provider attempts','token usage'])assert(row.missing.includes(m),m);assert(d.missing.includes('question wording'));
  assert.equal(d.model.reported,null);assert.equal(d.choice.jevProposalActionId,null);assert.equal(d.notCompared,null);assert.deepEqual(d.candidates,[]);assert.equal(d.timing.totalMs,null);
  delete old.events[1].evidence;assert.equal(sourceOf(old.events[1]),'unknown');assert.match(turnDetail(old,2).attribution,/not attributed to Jev/);
});
test('pre-rename server rows open in the log',async t=>{
  const fixture=JSON.parse(await readFile(new URL('./fixtures/pre-rename-matches.json',import.meta.url),'utf8')),e=await testEnv();t.after(()=>e.DB.close());
  for(const [table,rows] of Object.entries(fixture.tables))for(const r of rows){const k=Object.keys(r);e.DB.db.prepare(`INSERT INTO ${table}(${k.join(',')}) VALUES (${k.map(()=>'?').join(',')})`).run(...k.map(x=>r[x]));}
  e.DB.db.prepare('UPDATE sessions SET expires_at=?').run(Date.now()+86400000);const c=await client(e),headers={cookie:fixture.cookies.expire},id=fixture.matches.expire;
  const log=await c.request(`/api/matches/${id}/decisions`,{headers});assert.equal(log.status,200);assert.equal(log.data.turns[1].source,'jev');
  const d=(await c.request(`/api/matches/${id}/decisions?seq=2`,{headers})).data.turn;assert.equal(d.questionsRecorded,true);assert.deepEqual(d.missing,[]);
  assert.equal((await c.request('/api/reports/summary?range=all',{headers})).data.totals.matches,1);assert.equal((await c.request('/api/reports/decisions?range=all',{headers})).data.jev.decisions,1);
});
test('retries, failures and answers nobody used are visible and are not counted as moves',async t=>{
  let calls=0;const g=await game(t,{FETCH:async(_u,i)=>++calls===1?new Response('{}',{status:503}):Response.json(mockJev(JSON.parse(i.body)))}),row=(await g.log()).data.turns[1];
  assert.equal(row.attempts,2);assert.equal(row.failedAttempts,1);assert.deepEqual((await g.log('?seq=2')).data.turn.attempts.map(a=>[a.status,a.httpStatus]),[['provider_http_503',503],['ok',200]]);
  const down=await game(t,{FETCH:async()=>new Response('{}',{status:401})}),last=(await down.log()).data.turns.at(-1);assert.equal(last.kind,'service_failure');assert.equal(last.source,'system');assert.equal(last.failureCode,'provider_http_401');assert.equal(last.actionId,null);
  assert.equal((await down.evidence({seq:2,expectedActionId:'m:21-17',reason:'better'})).status,422);
  const unused=uncommittedCalls({events:[{evidence:{decisionId:'a'}}]},[{decisionId:'a',kind:'jev_response_validated',at:1,attempt:{attempt:1,status:'ok'}},{decisionId:'b',kind:'jev_response_validated',at:2,attempt:{attempt:1,status:'ok',secret:'x'}},{decisionId:'b',kind:'stale_decision_discarded',at:3,attempt:null}]);
  assert.equal(unused.length,1);assert.equal(unused[0].discarded,true);assert.equal(unused[0].attempts[0].secret,undefined);
});
test('evidence is only for a Jev decision, names a different legal move and needs a reason',async t=>{
  const g=await game(t),d=(await g.log('?seq=2')).data.turn,good={seq:2,expectedActionId:other(d),reason:'It keeps the back row closed.'};
  const mine=await g.evidence({...good,seq:1});assert.equal(mine.status,422);assert.match(mine.data.error,/your own move/);
  assert.equal((await g.evidence({...good,expectedActionId:'m:01-05'})).status,422);assert.equal((await g.evidence({...good,expectedActionId:d.choice.actualActionId})).status,422);
  for(const reason of ['',' ','x'.repeat(1001),5])assert.equal((await g.evidence({...good,reason})).status,400);assert.equal((await g.evidence({...good,note:'x'})).status,400);
  assert.equal((await g.c.request(`/api/matches/${g.id}/evidence`,{method:'POST',body:good,headers:{'x-csrf-token':'wrong'}})).status,403);
  const before=g.e.DB.db.prepare('SELECT COUNT(*) n FROM operations').get().n,ok=await g.evidence(good);assert.equal(ok.status,200);assert.equal(ok.data.label,'Jagged');assert.equal(ok.data.report.reason,good.reason);assert.equal(ok.data.report.expectedMoveWasCompared,true);assert.equal(ok.data.game_result.finished,false);
  assert.equal(g.e.DB.db.prepare('SELECT COUNT(*) n FROM operations').get().n,before,'nothing about the flag is stored');
  await g.act({resign:true});assert.deepEqual((await g.evidence(good)).data.game_result,{finished:true,winner:'jev',reason:'resign',officiallyScored:true});
  for(const source of ['forced','local','unknown'])await assert.rejects(buildEvidence({detail:{...d,source},match:{id:g.id},expectedActionId:good.expectedActionId,reason:good.reason}),/not|Local|does not/);
});
test('nothing private reaches the file, even when it sits in every record the file is built from',async t=>{
  const g=await game(t,{difficulty:'jev'}),d=(await g.log('?seq=2')).data.turn,db=g.e.DB.db;
  // Unknown fields in stored provider operations. The sealed request keeps its hash, so its wording is still used.
  db.prepare("UPDATE operations SET payload_json=json_set(payload_json,'$.playerEmail','op-canary@example.com','$.apiKey','op-key-canary')").run();
  const session=db.prepare('SELECT * FROM sessions').get(),match=db.prepare('SELECT * FROM matches').get(),operation=db.prepare("SELECT request_id FROM operations WHERE kind='jev_request_prepared'").get();
  const reason=`Zanzibar Quill here (zanzibar quill, <@${DISCORD}>, ${DISCORD}, me@example.com, @zanz, +1 513 555 0100, 513-555-0100, 10.1.2.3, https://discord.gg/abc, token=hunter2, sk-live-abcdefgh1234, ${match.id}): 21-17 keeps the 09-13 trade.`;
  const r=await g.evidence({seq:2,expectedActionId:other(d),reason}),text=JSON.stringify(r.data);assert.equal(r.status,200);
  for(const secret of ['Zanzibar','zanzibar','zanz',DISCORD,GUILD,CHANNEL,'user-canary','example.com','555','10.1.2.3','discord.gg','hunter2','sk-live','canary',g.id,session.id,session.token_hash,session.csrf,match.start_key,match.owner_session,match.chain_head,operation.request_id,g.c.cookie.split('=')[1]])
    assert(!text.includes(secret),`leaked ${secret}`);
  assert.match(r.data.report.reason,/21-17 keeps the 09-13 trade\.$/,'move numbers survive the clean-up');assert(r.data.report.reasonPartsRemoved>=11);
  assert.equal(r.data.decision.candidates[0].answers[0].question.instructions.startsWith('Evaluate state.candidates['),true);
  // The exact shape. A new field in the file has to be added here, on purpose.
  assert.deepEqual(keys(r.data).filter(k=>!/\.(probabilities|criteria)\./.test(k)).sort(),SHAPE);
});
test('a field added to any input, at any depth, stays out of the file',async t=>{
  const g=await game(t,{difficulty:'jev'}),detail=(await g.log('?seq=2')).data.turn;let n=0;
  const poison=v=>{if(Array.isArray(v))v.forEach(poison);else if(v&&typeof v==='object'){Object.values(v).forEach(poison);v[`extra${n}`]=`poison-canary-${n++}`;}};
  poison(detail);assert(n>100);detail.model.reported='poison-canary user@example.com';detail.position.phase='poison canary!';detail.attempts[0].status='<poison-canary>';detail.candidates[0].principalVariation.push('poison-canary');detail.missing.push('poison-canary@x');
  const file=await buildEvidence({detail,match:{id:g.id,outcome:{winner:null,reason:'poison canary'},extra:'poison-canary'},expectedActionId:other(detail),reason:'fine'}),text=JSON.stringify(file,(k,v)=>k==='question'?undefined:v);
  assert(!text.includes('canary'),text.match(/.{40}canary.{20}/)?.[0]);assert.equal(file.decision.model.reported,null);
});
test('question wording that no longer matches the sealed hash is dropped, and a broken record is refused',async t=>{
  const g=await game(t),d=(await g.log('?seq=2')).data.turn,db=g.e.DB.db,body={seq:2,expectedActionId:other(d),reason:'better'};
  db.prepare("UPDATE operations SET payload_json=json_set(payload_json,'$.request.questions.c0_mobility.instructions','tampered-canary') WHERE kind='jev_request_prepared'").run();
  const r=await g.evidence(body),text=JSON.stringify(r.data);assert.equal(r.status,200);assert(!text.includes('tampered-canary'));assert(r.data.missing.includes('question wording'));assert.equal(r.data.decision.candidates[0].answers[0].question,null);assert.equal(r.data.decision.shownOrderFrom,'rebuilt_from_search_scores');
  db.prepare("UPDATE events SET body_json=json_set(body_json,'$.evidence.totalMs',1) WHERE seq=2").run();const broken=await g.evidence(body);assert.equal(broken.status,409);assert.equal(broken.data.code,'record_not_intact');
});
test('the reason keeps ordinary checkers talk and strips control characters',()=>{
  const plain='After 11-15 22-18 15x22 25x18, Jev should hold 1, 2 and 3 (score 0.75, 40 points better). See j:09x18x27.';assert.deepEqual(cleanReason(plain),{text:plain,removed:0});
  assert.equal(cleanReason('a\u202e\u0000b\n\nc').text,'a b c');assert.equal(cleanReason('Ask Bo',['Bo']).removed,0,'a two-letter name would blank out ordinary words');assert.equal(cleanReason('A.B says',['A.B']).text,'[removed] says');
});
const SHAPE=JSON.parse(await readFile(new URL('./fixtures/jagged-evidence-shape.json',import.meta.url),'utf8'));
