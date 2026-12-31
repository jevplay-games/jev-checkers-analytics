// Reports: read-only totals for one player, the world, or the Discord server/channel the session has just proved.
// Two populations, never mixed: "me" is every server match the session owns; the others are the leaderboard's own
// population (verified, eligible ranked games of enabled accounts). Other players appear as names and results only:
// no match id, move, position, prompt or timing of theirs leaves through this file.
import { all,one,now,assert,json,keysOnly,rate,sha256 } from './util.js';
import { communityWhere,balancedScore } from './leaderboards.js';
import { getReplay } from './matches.js';
import { distribution } from '../public/lib/analytics.js';
import { verifyReplay } from '../public/lib/audit.js';
import { turnList,turnDetail,uncommittedCalls,TURN_LOG_VERSION } from '../public/lib/turn-log.js';
import { buildEvidence,REASON_LIMIT } from './evidence.js';
export const DECISION_SAMPLE=100,GROUP_MATCHES=5,GROUP_PLAYERS=3;
const DAY=86400000,RANGES={7:'day',30:'day',90:'week',365:'week',all:'month'};
const pick=(url,name,allowed,fallback='any')=>{const v=url.searchParams.get(name)||fallback;assert(allowed.includes(v),400,`Unknown ${name}`);return v;};
function filters(url,session,{own=false}={}){
  const scope=own?'me':pick(url,'scope',['me','world','server','channel'],'me'),mine=scope==='me',range=pick(url,'range',Object.keys(RANGES),'30');
  const f={scope,range,difficulty:pick(url,'difficulty',['any','easy','normal','hard','jev']),side:pick(url,'side',['any','red','white']),
    result:pick(url,'result',mine?['any','win','draw','loss','void','active']:['any','win','draw','loss']),
    opponent:mine?pick(url,'opponent',['any','jev','local']):'jev',mode:mine?pick(url,'mode',['any','casual','ranked']):'ranked'};
  const time=mine?'m.created_at':'m.finished_at',sql=[],args=[],add=(text,...values)=>{sql.push(text);args.push(...values);};
  if(mine)add(session.user_id?'m.user_id=?':'m.owner_session=?',session.user_id||session.id);
  else{add("m.eligible=1 AND m.verification='verified' AND u.disabled=0");const community=communityWhere(scope,session);if(community.sql)add(community.sql.replace(/^ AND /,''),...community.args);}
  if(range!=='all')add(`${time}>=?`,now()-Number(range)*DAY);
  if(f.difficulty!=='any')add('m.difficulty=?',f.difficulty);if(f.side!=='any')add('m.human_side=?',f.side);
  if(mine&&f.opponent!=='any')add('m.opponent=?',f.opponent);if(mine&&f.mode!=='any')add('m.mode=?',f.mode);
  // A result needs a finished, verified match. Everything else is counted, but never as a win, draw or loss.
  if(f.result==='active')add("m.status IN ('human_turn','jev_pending','verifying')");else if(f.result==='void')add("m.status='void'");
  else if(f.result!=='any')add("m.status='complete' AND m.result_units=?",{win:2,draw:1,loss:0}[f.result]);
  return {...f,mine,time,args,where:sql.join(' AND '),from:mine?'matches m':'matches m JOIN users u ON u.id=m.user_id'};
}
const describe=f=>({scope:f.scope,range:f.range,difficulty:f.difficulty,side:f.side,result:f.result,opponent:f.opponent,mode:f.mode});
const population=f=>f.mine?'Every server match you own. Practice kept on this device is not included.':'Verified ranked games against Jev, the same games the leaderboard counts.';
const period=(time,unit)=>unit==='day'?`date(${time}/1000,'unixepoch')`:unit==='week'?`date(${time}/1000,'unixepoch','-6 days','weekday 1')`:`strftime('%Y-%m-01',${time}/1000,'unixepoch')`;
const blank=()=>({matches:0,wins:0,draws:0,losses:0,voided:0,active:0,scored:0,turns:0,durationMs:0,timed:0});
function count(into,row){
  into.matches+=row.n;if(row.status==='complete'&&row.result_units!==null){into[['losses','draws','wins'][row.result_units]]+=row.n;into.scored+=row.n;into.turns+=row.turns;into.durationMs+=row.duration||0;into.timed+=row.n;}
  else if(row.status==='void')into.voided+=row.n;else into.active+=row.n;
}
const finish=(g,mine)=>({matches:g.matches,wins:g.wins,draws:g.draws,losses:g.losses,voided:g.voided,active:g.active,scored:g.scored,
  winRate:g.scored?g.wins/g.scored:null,scoreRate:g.scored?(g.wins+g.draws/2)/g.scored:null,averageTurns:g.scored?g.turns/g.scored:null,...(mine?{averageDurationMs:g.timed?g.durationMs/g.timed:null}:{})});
function groups(rows,key,mine){
  const found=new Map();for(const r of rows){const k=key(r);if(k===null)continue;if(!found.has(k))found.set(k,blank());count(found.get(k),r);}
  return [...found].map(([k,g])=>({key:k,...finish(g,mine)})).sort((a,b)=>b.matches-a.matches||(a.key<b.key?-1:1));
}
async function tally(f,env,extra='',extraArgs=[],unit=RANGES[f.range]){
  return all(env,`SELECT m.difficulty,m.opponent,m.mode,m.human_side,m.status,m.result_units,json_extract(m.outcome_json,'$.reason') AS reason,${period(f.time,unit)} AS period,
    COUNT(*) AS n,SUM(m.revision) AS turns,SUM(m.finished_at-m.created_at) AS duration FROM ${f.from} WHERE ${f.where}${extra} GROUP BY 1,2,3,4,5,6,7,8`,...f.args,...extraArgs);
}
function results(rows,f,unit=RANGES[f.range]){
  const total=blank();for(const r of rows)count(total,r);
  return {totals:finish(total,f.mine),bySide:groups(rows,r=>r.human_side,f.mine),byDifficulty:groups(rows,r=>r.difficulty,f.mine),
    ...(f.mine?{byKind:groups(rows,r=>`${r.opponent}/${r.mode}`,true)}:{}),byReason:groups(rows,r=>r.reason,f.mine),
    trend:{unit,timeZone:'UTC',points:groups(rows,r=>r.period,f.mine).sort((a,b)=>a.key<b.key?-1:1)}};
}
export async function reportSummary(url,session,env){
  const f=filters(url,session),rows=await tally(f,env),out={filters:describe(f),population:population(f),asOf:now(),...results(rows,f)};
  if(f.mine){
    // Only the owner sees where they played, and only the end of each Discord id: the app stores no server names.
    const where=await all(env,`SELECT m.guild_id,m.channel_id,m.status,m.result_units,COUNT(*) AS n,SUM(m.revision) AS turns,SUM(m.finished_at-m.created_at) AS duration FROM matches m WHERE ${f.where} GROUP BY 1,2,3,4`,...f.args);
    const tail=v=>`…${String(v).slice(-4)}`;
    out.byCommunity=groups(where,r=>r.guild_id?`Server ${tail(r.guild_id)} · channel ${tail(r.channel_id)}`:'Not started from Discord',true);
    const openings=await all(env,`SELECT json_extract(e.body_json,'$.action.id') AS action,m.status,m.result_units,COUNT(*) AS n,SUM(m.revision) AS turns,SUM(m.finished_at-m.created_at) AS duration
      FROM matches m JOIN events e ON e.match_id=m.id AND e.seq=1 AND e.kind='move' WHERE ${f.where} AND m.human_side='red' GROUP BY 1,2,3`,...f.args);
    out.byOpening=groups(openings,r=>r.action,true);
  }else{
    const c=await one(env,`SELECT COUNT(DISTINCT m.user_id) AS players,SUM(m.guild_id IS NOT NULL) AS fromServers,COUNT(DISTINCT m.guild_id) AS servers FROM ${f.from} WHERE ${f.where}`,...f.args);
    out.players=c.players;if(f.scope==='world')out.discord={gamesFromServers:c.fromServers||0,servers:c.servers};
    if(f.scope==='server'){const channel=JSON.parse(session.context_json).channelId,r=await one(env,`SELECT SUM(m.channel_id=?) AS n FROM ${f.from} WHERE ${f.where}`,channel,...f.args);out.discord={gamesInThisChannel:r.n||0};}
  }
  return json(out);
}
const average=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null,known=(rows,key)=>rows.map(r=>r[key]).filter(Number.isFinite);
function decisionGroup(key,rows){
  const time=distribution(rows.map(r=>r.totalMs)),given=known(rows,'givenUp'),changed=rows.filter(r=>r.changed!==null);
  return {key,decisions:rows.length,confidence:average(known(rows,'confidence')),confidenceKnown:known(rows,'confidence').length,changed:changed.filter(r=>r.changed===1).length,changedKnown:changed.length,
    searchPointsGivenUp:average(given),givenUpKnown:given.length,p50Ms:time.p50,p95Ms:time.p95,timed:time.count};
}
const split=(rows,key,order)=>{const m=new Map();for(const r of rows){const k=key(r);if(k===null)continue;m.set(k,[...(m.get(k)||[]),r]);}
  const list=[...m].map(([k,v])=>decisionGroup(k,v));return order?list.sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key)):list.sort((a,b)=>b.decisions-a.decisions);};
export const BANDS=['Under 25%','25–50%','50–75%','75% and over','Not recorded'];
const band=c=>Number.isFinite(c)?BANDS[Math.min(3,Math.floor(c*4))]:BANDS[4];
/** Folds slim per-event rows (ordered by match and turn) into play, decision, latency and error figures. */
export function foldDecisions(rows,{mine=false}={}){
  const side=()=>({moves:0,captures:0,captureTurns:0,multiJumps:0,promotions:0}),play={player:side(),jev:side(),forced:side(),local:side()},sources={human:0,jev:0,forced:0,local:0,unknown:0};
  const jev=[],attempts=[],statuses={},humanMs=[],failures=[];let match=null,pieces=24,inputTokens=0,outputTokens=0,knownUsage=0,retries=0;
  for(const r of rows){
    if(r.match_id!==match){match=r.match_id;pieces=24;}
    const tries=JSON.parse(r.attempts||'[]');retries+=Math.max(0,tries.length-1);
    for(const a of tries){attempts.push(a);statuses[a.status]=(statuses[a.status]||0)+1;if(Number.isFinite(a.usage?.input_tokens)&&Number.isFinite(a.usage?.output_tokens)){knownUsage++;inputTokens+=a.usage.input_tokens;outputTokens+=a.usage.output_tokens;}}
    if(r.kind==='service_failure')failures.push(r);if(r.kind!=='move')continue;
    const source=r.actor==='human'?'human':['jev','forced','local'].includes(r.source)?r.source:'unknown';sources[source]++;
    r.phase=pieces>18?'opening':pieces>8?'middlegame':'endgame';const taken=r.captured||0;pieces-=taken;
    const p=play[source==='human'?'player':source];if(p){p.moves++;p.captures+=taken;p.captureTurns+=Number(taken>0);p.multiJumps+=Number(taken>1);p.promotions+=Number(r.promotes===1);}
    if(source==='human')humanMs.push(r.turnMs);if(source==='jev')jev.push(r);
  }
  const all=decisionGroup('all',jev);
  return {turns:rows.filter(r=>r.kind==='move').length,sources,play,jev:{...all,confidenceSpread:distribution(known(jev,'confidence')),searchPointsGivenUpSpread:distribution(known(jev,'givenUp')),totalMarginSpread:distribution(known(jev,'margin')),
      searchDepth:distribution(jev.map(r=>r.depth)),searchBudgetUsedUp:jev.filter(r=>r.exhausted===1).length,movesCompared:distribution(jev.map(r=>r.evaluated)),legalMoves:distribution(jev.map(r=>r.legal)),
      byConfidence:split(jev,r=>band(r.confidence),BANDS),byPhase:split(jev,r=>r.phase,['opening','middlegame','endgame']),byDifficulty:split(jev,r=>r.difficulty),byModel:split(jev,r=>r.model||'Not recorded'),
      byResult:split(jev,r=>r.status!=='complete'||r.result_units===null?null:['Player lost','Draw','Player won'][r.result_units])},
    latency:{total:distribution(jev.map(r=>r.totalMs)),provider:distribution(jev.map(r=>r.providerMs)),search:distribution(jev.map(r=>r.searchMs))},
    errors:{providerAttempts:attempts.length,failedAttempts:attempts.filter(a=>a.status!=='ok').length,retries,byStatus:Object.entries(statuses).map(([status,n])=>({status,count:n})).sort((a,b)=>b.count-a.count),matchesEndedByFailure:failures.length},
    tokens:{inputTokens,outputTokens,attemptsWithUsage:knownUsage,attemptsWithoutUsage:attempts.length-knownUsage},...(mine?{playerTurnMs:distribution(humanMs)}:{})};
}
export async function reportDecisions(url,session,env){
  const f=filters(url,session),newest=`FROM ${f.from} WHERE ${f.where} ORDER BY ${f.time} DESC,m.id LIMIT ${DECISION_SAMPLE}`,size=await one(env,`SELECT COUNT(*) AS n FROM ${f.from} WHERE ${f.where}`,...f.args);
  const sample=await one(env,`SELECT COUNT(DISTINCT user_id) AS players FROM (SELECT m.user_id ${newest})`,...f.args);
  const base={filters:describe(f),population:population(f),matchesInFilter:size.n,sampledMatches:Math.min(size.n,DECISION_SAMPLE),sampleLimit:DECISION_SAMPLE,sampleRule:'The newest matches in the filter'};
  // Group figures over one or two people would describe those people, so they are held back rather than shown. The
  // sample itself is what counts: one keen player could fill it even when many people are in the filter.
  if(!f.mine&&(size.n<GROUP_MATCHES||sample.players<GROUP_PLAYERS))return json({...base,sampledMatches:0,withheld:`Shown once at least ${GROUP_MATCHES} games by ${GROUP_PLAYERS} different players match, so no one's play can be read from the totals.`});
  const e=path=>`json_extract(e.body_json,'$.evidence.${path}')`;
  const rows=await all(env,`WITH s AS (SELECT m.id,m.difficulty,m.result_units,m.status ${newest})
    SELECT e.match_id,e.kind,s.difficulty,s.result_units,s.status,json_extract(e.body_json,'$.actor') AS actor,json_extract(e.body_json,'$.turnMs') AS turnMs,
    json_array_length(e.body_json,'$.action.captured') AS captured,json_extract(e.body_json,'$.action.promotes') AS promotes,${e('source')} AS source,${e('model')} AS model,
    ${e('totalMs')} AS totalMs,${e('providerMs')} AS providerMs,${e('searchMs')} AS searchMs,${e('attempts')} AS attempts,${e('changedFromBaseline')} AS changed,${e('completedDepth')} AS depth,
    ${e('budgetExhausted')} AS exhausted,${e('legalCount')} AS legal,${e('evaluatedCount')} AS evaluated,${e('candidates[0].utility')}-${e('candidates[1].utility')} AS margin,
    CASE WHEN ${e('source')}='jev' THEN (SELECT AVG(json_extract(a.value,'$.confidence')) FROM json_each(e.body_json,'$.evidence.answers') a) END AS confidence,
    CASE WHEN ${e('source')}='jev' THEN (SELECT MAX(json_extract(c.value,'$.tacticalScore'))-MAX(CASE WHEN json_extract(c.value,'$.actionId')=json_extract(e.body_json,'$.action.id') THEN json_extract(c.value,'$.tacticalScore') END) FROM json_each(e.body_json,'$.evidence.candidates') c) END AS givenUp
    FROM events e JOIN s ON s.id=e.match_id ORDER BY e.match_id,e.seq`,...f.args);
  return json({...base,...foldDecisions(rows,{mine:f.mine})});
}
const playerRow=(r,session)=>({id:r.id,name:r.name,you:r.id===session.user_id,games:r.games,wins:r.wins,draws:r.draws,losses:r.losses,redGames:r.redGames,whiteGames:r.whiteGames,
  winRate:r.wins/r.games,balancedScore:balancedScore(r.redUnits,r.redGames,r.whiteUnits,r.whiteGames),averageTurns:r.turns/r.games});
const PLAYER_COLUMNS=`u.id,u.display_name AS name,COUNT(*) AS games,SUM(m.result_units=2) AS wins,SUM(m.result_units=1) AS draws,SUM(m.result_units=0) AS losses,SUM(m.human_side='red') AS redGames,SUM(m.human_side='white') AS whiteGames,
  SUM(CASE WHEN m.human_side='red' THEN m.result_units ELSE 0 END) AS redUnits,SUM(CASE WHEN m.human_side='white' THEN m.result_units ELSE 0 END) AS whiteUnits,SUM(m.revision) AS turns`;
export async function reportPlayers(url,session,env){
  const f=filters(url,session);assert(!f.mine,400,'Choose world, server or channel');
  const id=url.searchParams.get('player');
  if(id){
    // One player: results only, by week at the finest. Opening moves, timings and match ids stay with their owner.
    assert(/^[\w-]{1,64}$/.test(id),400,'Unknown player');const extra=' AND m.user_id=?',unit=f.range==='all'?'month':'week';
    const row=await one(env,`SELECT ${PLAYER_COLUMNS} FROM ${f.from} WHERE ${f.where}${extra} GROUP BY u.id`,...f.args,id);assert(row,404,'No verified games for this player in this view');
    return json({filters:describe(f),population:population(f),player:playerRow(row,session),...results(await tally(f,env,extra,[id],unit),f,unit)});
  }
  const sort=pick(url,'sort',['games','wins','score','name'],'games'),offset=Number(url.searchParams.get('offset')||0),q=(url.searchParams.get('q')||'').trim();
  assert(Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,400,'Invalid offset');assert(q.length<=80,400,'Name filter is too long');
  // instr, not LIKE: D1 refuses LIKE patterns over 50 bytes, and a typed % or _ should match itself.
  const extra=q?' AND instr(lower(u.display_name),lower(?))>0':'',args=q?[q]:[];
  const order={games:'games DESC,wins DESC',wins:'wins DESC,games DESC',score:'(SUM(m.result_units)*1.0/COUNT(*)) DESC,games DESC',name:'name COLLATE NOCASE'}[sort];
  const rows=await all(env,`SELECT ${PLAYER_COLUMNS} FROM ${f.from} WHERE ${f.where}${extra} GROUP BY u.id ORDER BY ${order},u.id LIMIT 51 OFFSET ?`,...f.args,...args,offset);
  return json({filters:describe(f),population:population(f),sort,entries:rows.slice(0,50).map(r=>playerRow(r,session)),nextOffset:rows.length>50?offset+50:null});
}
export async function reportMatches(url,session,env){
  const f=filters(url,session,{own:true}),sort=pick(url,'sort',['newest','oldest','longest','shortest'],'newest'),offset=Number(url.searchParams.get('offset')||0);
  assert(Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,400,'Invalid offset');
  const order={newest:'m.created_at DESC',oldest:'m.created_at',longest:'m.revision DESC,m.created_at DESC',shortest:'m.revision,m.created_at DESC'}[sort],total=await one(env,`SELECT COUNT(*) AS n FROM matches m WHERE ${f.where}`,...f.args);
  const rows=await all(env,`SELECT m.id,m.created_at,m.finished_at,m.difficulty,m.opponent,m.mode,m.human_side,m.status,json_extract(m.outcome_json,'$.reason') AS reason,m.result_units,m.revision,m.eligible,m.verification,m.guild_id IS NOT NULL AS discord,
    (SELECT COUNT(*) FROM events e WHERE e.match_id=m.id AND e.kind='move' AND json_extract(e.body_json,'$.evidence.source')='jev') AS jevDecisions,
    (SELECT COUNT(*) FROM operations o WHERE o.match_id=m.id AND o.kind='jev_attempt_failed') AS failedAttempts FROM matches m WHERE ${f.where} ORDER BY ${order},m.id LIMIT 26 OFFSET ?`,...f.args,offset);
  return json({filters:describe(f),population:population(f),sort,total:total.n,entries:rows.slice(0,25).map(r=>({id:r.id,createdAt:r.created_at,finishedAt:r.finished_at,difficulty:r.difficulty,opponent:r.opponent,mode:r.mode,humanSide:r.human_side,status:r.status,
    result:r.status==='complete'&&r.result_units!==null?['loss','draw','win'][r.result_units]:null,reason:r.reason,events:r.revision,eligible:!!r.eligible,verification:r.verification,startedFromDiscord:!!r.discord,jevDecisions:r.jevDecisions,failedAttempts:r.failedAttempts})),nextOffset:rows.length>25?offset+25:null});
}
/** The request Jev was sent, but only if it still matches the hash sealed into the match record. */
async function sealedRequest(m,event,env){
  const id=event?.evidence?.decisionId,hash=event?.evidence?.requestHash;if(!id||!hash)return null;
  const row=await one(env,"SELECT json_extract(payload_json,'$.request') AS request FROM operations WHERE match_id=? AND request_id=? AND kind='jev_request_prepared' ORDER BY created_at DESC LIMIT 1",m.id,id);
  if(!row?.request)return null;const request=JSON.parse(row.request);return await sha256(request)===hash?request:null;
}
async function turn(m,seq,env){
  const replay=await getReplay(m,env),event=replay.events.find(e=>e.seq===seq);assert(event,404,'No such turn in this match');
  return {replay,detail:turnDetail(replay,seq,await sealedRequest(m,event,env))};
}
export async function decisionLog(m,url,env){
  if(url.searchParams.has('seq')){const seq=Number(url.searchParams.get('seq'));assert(Number.isSafeInteger(seq)&&seq>0,400,'Invalid turn');return json({version:TURN_LOG_VERSION,matchId:m.id,turn:(await turn(m,seq,env)).detail});}
  const replay=await getReplay(m,env),ops=await all(env,`SELECT kind,created_at AS at,json_extract(payload_json,'$.decisionId') AS decisionId,json_extract(payload_json,'$.attempt') AS attempt FROM operations
    WHERE match_id=? AND kind IN ('jev_attempt_failed','jev_response_validated','stale_decision_discarded') ORDER BY created_at,id`,m.id);
  return json({version:TURN_LOG_VERSION,matchId:m.id,revision:m.revision,status:m.status,outcome:replay.outcome,turns:turnList(replay),
    unusedCalls:uncommittedCalls(replay,ops.map(o=>({...o,attempt:o.attempt?JSON.parse(o.attempt):null})))});
}
export async function jaggedEvidence(m,body,session,env){
  keysOnly(body,['seq','expectedActionId','reason']);assert(Number.isSafeInteger(body.seq)&&body.seq>0,400,'Invalid turn');
  assert(typeof body.expectedActionId==='string'&&body.expectedActionId.length<=60,400,'Pick a better move');
  assert(typeof body.reason==='string'&&body.reason.length<=REASON_LIMIT,400,`Keep the reason under ${REASON_LIMIT} characters`);
  await rate(env,`evidence:${session.id}`,60,3600);
  const {replay,detail}=await turn(m,body.seq,env);
  try{await verifyReplay(replay);}catch{assert(false,409,'This match record does not pass its integrity check, so it cannot be used as evidence.','record_not_intact');}
  return json(await buildEvidence({detail,match:{id:m.id,outcome:replay.outcome,eligible:!!m.eligible},expectedActionId:body.expectedActionId,reason:body.reason,names:[session.display_name]}));
}
