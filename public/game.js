import { createInitialState,getLegalActions,getOutcome,applyAction,coords,squareAt,owner,isKing,otherSide,serialize } from './games/checkers/rules.js';
import { profileFor,features } from './games/checkers/strategy.js';
import { hashState,sha256,sealEvent,verifyReplay,GAME_ID,REPLAY_FORMAT } from './lib/audit.js';
import { analyzeReplay,toCSV,flatEvents,materialSeries,mobilitySeries,opponentName,sideName } from './lib/analytics.js';
import { makeZip } from './lib/zip.js';
import { chart,number,plural } from './lib/chart.js';
import { createReports } from './reports.js';
import { track,trackMatch,loginStarted,loginSettled } from './track.js';
import { ACTIVE_KEY,HISTORY_KEY,LAUNCH_KEY,FLAGS_KEY,migrateStorage } from './lib/storage.js';
const $=id=>document.getElementById(id);
const ms=n=>Number.isFinite(n)?n>=1000?`${(n/1000).toFixed(2)} s`:`${Math.round(n)} ms`:'—';
const moveName=id=>id?.replace(/^[mj]:/,'').replaceAll('x',' × ').replaceAll('-',' – ')||'—';
// Display labels for stored ids (history rows print these, never the raw ids).
const LABELS={opponent:{jev:'Jev',local:'Local search'},mode:{casual:'Casual',ranked:'Ranked'},difficulty:{easy:'Easy',normal:'Normal',hard:'Hard',jev:'Jev profile'},
  status:{human_turn:'Your turn',jev_pending:'Jev to move',verifying:'Verifying',complete:'Complete',void:'No contest',abandoned:'Abandoned'},
  reason:{'no-pieces':'No pieces left',blocked:'Blocked',repetition:'Draw · repetition','no-progress':'Draw · no progress',resign:'Resigned',abandoned:'Abandoned',service_failure:'No contest'}};
const label=(kind,id)=>LABELS[kind][id]??id;
function element(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
function stored(key,fallback=null){try{const data=localStorage.getItem(key);return data?JSON.parse(data):fallback;}catch{return fallback;}}
function store(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}}
try{migrateStorage(localStorage,sessionStorage);}catch{} // the storage getters throw when storage is blocked
function notice(message){$('notice').textContent=message||'';$('notice').hidden=!message;}
let account=null,capabilities={jev:false,discord:false},csrfToken=null,serverOnline=false,active=null;
let opponentChosen=false; // set once the player picks an opponent, so the Jev default never overrides them
let state=createInitialState(),record=null,imported=null,busy=false,path=[],flip=true,activeTab='record',analytics=null;
let viewing=null; // the past or imported match open in Reports; null means the current game
let localTurnStarted=performance.now(),localWorker=null,workerSequence=0,pollTimer=null,pollCount=0,leaderboardCursor=null,leaderboardRows=[];
const pendingWorker=new Map();
let bearer=null; // set only inside a Discord Activity, where cookies are not sent
async function api(url,body){
  const start=performance.now();
  const auth=bearer?{authorization:`Bearer ${bearer}`}:{};
  const response=await fetch(url,{credentials:'same-origin',...(body!==undefined?{method:'POST',headers:{...auth,'content-type':'application/json','x-csrf-token':csrfToken||''},body:JSON.stringify(body)}:bearer?{headers:auth}:{}),signal:AbortSignal.timeout(15000)});
  const data=await response.json();if(!response.ok){const error=new Error(data.error||'Request failed');error.status=response.status;error.code=data.code;throw error;}
  if(body&&url.endsWith('/actions'))telemetry('action_ack',performance.now()-start);return data;
}
function telemetry(kind,elapsedMs){
  if(!$('telemetry-consent').checked||active?.kind!=='remote'||!csrfToken)return;
  fetch('/api/telemetry',{method:'POST',credentials:'same-origin',headers:{...(bearer?{authorization:`Bearer ${bearer}`}:{}),'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({matchId:active.id,consent:true,events:[{kind,elapsedMs:Math.max(0,Math.round(elapsedMs)),visible:!document.hidden}]})}).catch(()=>{});
}
function localDecision(s,difficulty){
  if(!localWorker){localWorker=new Worker('/games/checkers/local-worker.js',{type:'module'});
    localWorker.onmessage=({data})=>{const promise=pendingWorker.get(data.id);if(!promise)return;pendingWorker.delete(data.id);data.error?promise.reject(new Error(data.error)):promise.resolve(data.decision);};
    localWorker.onerror=()=>{for(const promise of pendingWorker.values())promise.reject(new Error('Local search worker failed'));pendingWorker.clear();localWorker.terminate();localWorker=null;};}
  const id=++workerSequence;return new Promise((resolve,reject)=>{pendingWorker.set(id,{resolve,reject});localWorker.postMessage({id,state:s,difficulty});});
}
// Piece elements are rebuilt on every render, so a move is remembered by square: a piece that has just
// arrived keeps its pop animation running from where it was (negative delay) instead of restarting or vanishing.
const seen=new Map();
function drawBoard(target,board,interactive=false){
  const track=target.id==='board',now=performance.now(),first=track&&seen.size===0&&!target.firstChild;
  const focus=target.contains(document.activeElement)?document.activeElement.dataset.square:null;
  target.replaceChildren();const fragment=document.createDocumentFragment(),legal=interactive&&canMove()?getLegalActions(state):[];
  const compatible=path.length?legal.filter(a=>path.every((sq,i)=>a.path[i]===sq)):legal;
  const nextSquares=new Set(path.length?compatible.map(a=>a.path[path.length]).filter(Boolean):[]);
  const latest=record?.events.filter(e=>e.kind==='move').at(-1)?.action;
  for(let vr=0;vr<8;vr++){
    const row=element('div');row.setAttribute('role','row');
    for(let vc=0;vc<8;vc++){
      const r=flip?7-vr:vr,c=flip?7-vc:vc,sq=squareAt(r,c);
      if(!sq){const light=element('span',undefined,'square light');light.setAttribute('role','gridcell');light.setAttribute('aria-disabled','true');row.append(light);continue;}
      const p=board[sq-1],button=element(interactive?'button':'div',undefined,'square dark');
      button.dataset.square=sq;button.setAttribute('role','gridcell');
      button.setAttribute('aria-label',`Square ${sq}, ${p?`${sideName(owner(p)).toLowerCase()} ${isKing(p)?'king':'man'}`:'empty'}${path.includes(sq)&&interactive?', selected':''}${nextSquares.has(sq)?', available destination':''}`);
      if(interactive){button.tabIndex=Number(focus)===sq||(!focus&&sq===1)?0:-1;button.addEventListener('click',()=>selectSquare(sq));}
      if(interactive&&path.includes(sq))button.classList.add('selected');if(interactive&&nextSquares.has(sq))button.classList.add('next');
      if(interactive&&latest?.path.includes(sq))button.classList.add('last');
      button.append(element('span',String(sq),'number'));
      if(p){const piece=element('span',undefined,`piece ${owner(p)}${isKing(p)?' king':''}`);piece.setAttribute('aria-hidden','true');
        if(track){const val=`${owner(p)}${isKing(p)}`,prev=seen.get(sq),born=prev&&prev.val===val?prev.born:first?-1e9:now;seen.set(sq,{val,born});if(now-born<360){piece.classList.add('is-new');piece.style.animationDelay=`${born-now}ms`;}}
        button.append(piece);}else if(track)seen.delete(sq);
      row.append(button);
    }fragment.append(row);
  }target.append(fragment);
  if(focus)target.querySelector(`[data-square="${focus}"]`)?.focus({preventScroll:true});
}
function currentOutcome(){return active?.outcome||getOutcome(state);}
function canMove(){return !!active&&!busy&&!currentOutcome()&&state.toMove===active.humanSide&&active.status!=='void';}
function renderGame(){
  const start=performance.now();drawBoard($('board'),state.board,true);const f=features(state),human=active?.humanSide||'red',opponent=otherSide(human);
  $('human-name').textContent=`${account?.displayName||'You'} · ${sideName(human)}`;
  $('human-material').textContent=`${plural(f[human].men+f[human].kings,'piece')} · ${plural(f[human].kings,'king')}`;
  $('opponent-material').textContent=`${plural(f[opponent].men+f[opponent].kings,'piece')} · ${plural(f[opponent].kings,'king')}`;
  const remote=active?.opponent==='jev';$('opponent-name').textContent=remote?'Jev + tactical search':'Local search opponent';
  // Each avatar wears its player's piece colour; the opponent's initial is J only when the opponent is Jev.
  const humanAvatar=document.querySelector('.human-avatar'),opponentAvatar=document.querySelector('.opponent-avatar');
  humanAvatar.dataset.side=human;opponentAvatar.dataset.side=opponent;opponentAvatar.textContent=remote?'J':'L';
  $('opponent-detail').textContent=remote?`${active.difficulty} · pinned structured opponent`:'Unranked practice · no model calls';
  $('mode-badge').textContent=active?.mode==='ranked'?'RANKED':'PRACTICE';
  const outcome=currentOutcome(),legal=getOutcome(state)?[]:getLegalActions(state);
  let status=!active?'Start a game to play.':outcome?outcome.reason==='service_failure'?'Provider unavailable · no contest':outcome.winner===null?`Draw · ${outcome.reason}`:`${outcome.winner===human?'You win':'Opponent wins'} · ${outcome.reason}`:
    busy||state.toMove!==human?remote?'Jev is evaluating…':'Local opponent is searching…':path.length>1?'Complete the capture sequence.':legal[0]?.captured.length?'Your turn · a capture is mandatory.':'Your turn · select a piece.';
  $('turn-status').textContent=status;
  // The status line turns into the result plaque in place; the side to move is lit.
  const verdict=outcome&&outcome.reason!=='service_failure'?outcome.winner===null?'is-draw':outcome.winner===human?'is-win':'is-loss':'';
  $('turn-status').className=verdict?`jv-plaque ${verdict}`:'';
  const mover=active&&!outcome?(state.toMove===human?'human':'opponent'):null;
  document.querySelector('.player-strip.bottom').classList.toggle('is-turn',mover==='human');document.querySelector('.player-strip:not(.bottom)').classList.toggle('is-turn',mover==='opponent');$('resign').disabled=!canMove();$('thinking-dot').classList.toggle('busy',busy);
  $('continue-local').hidden=active?.status!=='void'||!!getOutcome(state);
  $('legal-count').textContent=String(legal.length);$('move-count').textContent=`(${legal.length})`;
  $('legal-moves').replaceChildren(...legal.map(a=>{const b=element('button',moveName(a.id));b.disabled=!canMove();b.addEventListener('click',()=>play(a.id));return b;}));
  const decision=record?.events.filter(e=>e.actor==='opponent'&&e.kind==='move').at(-1);
  $('decision-status').textContent=busy?'Evaluating legal candidates':decision?`${decision.evidence.source==='jev'?'Jev evaluation':decision.evidence.source==='forced'?'Rules-determined action':'Local search'} · completed`:'Awaiting first decision';
  if(decision){const e=decision.evidence;$('selected-action').textContent=moveName(decision.action.id);$('search-depth').textContent=number(e.completedDepth);$('decision-time').textContent=ms(e.totalMs);$('search-nodes').textContent=number(e.searchedNodes);$('legal-count').textContent=number(e.legalCount);
    const candidate=e.candidates?.find(c=>c.actionId===decision.action.id);$('factor-list').replaceChildren();
    for(const [name,value] of Object.entries(candidate?.factors||{})){const row=element('div',undefined,'factor-row');const meter=element('meter');meter.min=0;meter.max=name==='trap'?1:4;meter.value=value;meter.setAttribute('aria-label',`${name}: ${value}`);row.append(element('span',name),meter,element('span',Number(value).toFixed(2)));$('factor-list').append(row);}
    $('factor-list').append(element('p',e.source==='jev'?`Model: ${e.model}. Certainty values are not win probabilities.`:'No model call was used for this decision.','small muted'));
  }else{$('selected-action').textContent='—';$('search-depth').textContent='—';$('decision-time').textContent='—';$('search-nodes').textContent='—';}
  $('play-turn').hidden=!canMove();
  telemetry('board_render',performance.now()-start);trackGame();
}
/** The result for analytics, once it is final: a server match is still being checked while it is verifying. */
function finalResult(){
  const outcome=currentOutcome();if(!outcome||active.status==='verifying')return undefined;
  if(active.status==='void'||outcome.reason==='service_failure')return 'no_contest';
  if(outcome.reason==='abandoned')return 'expired';if(outcome.reason==='resign')return 'resigned';
  return outcome.winner===null?'draw':outcome.winner===active.humanSide?'win':'loss';
}
// Red moves first, so a player with the white pieces has moved once two moves are on the board.
function trackGame(){
  if(active)trackMatch(active.id,{moved:state.ply>=(active.humanSide==='red'?1:2),result:finalResult(),opponent:active.opponent,difficulty:active.difficulty,ranked:active.mode==='ranked'});
}
function selectSquare(sq){
  if(!canMove())return;const legal=getLegalActions(state);
  if(!path.length){if(legal.some(a=>a.path[0]===sq))path=[sq];else notice('Select one of your pieces with a legal move.');renderGame();return;}
  const proposed=[...path,sq],compatible=legal.filter(a=>proposed.every((n,i)=>a.path[i]===n));
  if(compatible.length){path=proposed;const complete=compatible.find(a=>a.path.length===path.length);if(complete){play(complete.id);return;}}
  else path=legal.some(a=>a.path[0]===sq)?[sq]:[];
  notice(null);renderGame();
}
async function appendLocal(kind,action=null,evidence={},actor='human'){
  const pre=state,next=kind==='move'?applyAction(state,action.id):state,previous=record.events.at(-1)?.eventHash||await sha256(record.manifest);
  const event=await sealEvent({matchId:active.id,seq:record.events.length+1,at:new Date().toISOString(),kind,actor,action,
    evidence,turnMs:performance.now()-localTurnStarted,preHash:await hashState(pre),postHash:await hashState(next)},previous);
  record.events.push(event);state=next;record.finalState=next;record.finalHash=event.eventHash;
  record.outcome=kind==='resign'?{winner:otherSide(active.humanSide),reason:'resign'}:getOutcome(next);
  active.outcome=record.outcome;active.status=record.outcome?'complete':'playing';localTurnStarted=performance.now();persistLocal();
}
function persistLocal(){
  if(active?.kind!=='local')return;
  store(ACTIVE_KEY,{active,record});
  if(record.outcome){const history=stored(HISTORY_KEY,[]).filter(r=>r.manifest.matchId!==record.manifest.matchId);history.unshift(record);store(HISTORY_KEY,history.slice(0,5));}
}
async function runLocalOpponent(){
  if(!active||active.kind!=='local'||state.toMove===active.humanSide||currentOutcome())return;
  busy=true;renderGame();const id=active.id;
  try{const decision=await localDecision(state,active.difficulty);if(active?.id!==id)return;
    const action=getLegalActions(state).find(a=>a.id===decision.actionId);if(!action)throw new Error('Local opponent returned an illegal action');
    await appendLocal('move',action,{...decision.evidence,source:'local',model:null,profileHash:record.manifest.profileHash,stateHash:await hashState(state)},'opponent');
  }catch(error){notice(error.message);}finally{if(active?.id===id){busy=false;renderGame();renderAnalytics();}}
}
async function startLocal(initial=createInitialState(),humanSide='red'){
  clearTimeout(pollTimer);clearViewing();path=[];state=structuredClone(initial);flip=humanSide==='red';busy=false;
  active={id:crypto.randomUUID(),kind:'local',opponent:'local',mode:'casual',difficulty:$('difficulty').value,humanSide,status:'playing',outcome:null};
  const profile=profileFor(active.difficulty),manifest={formatVersion:1,matchId:active.id,gameId:GAME_ID,rulesVersion:state.rulesVersion,engineVersion:state.engineVersion,
    buildId:'browser-practice-1.0.0',initialState:structuredClone(initial),officialStart:serialize(initial)===serialize(createInitialState()),humanSide,opponent:'local',
    profile,profileHash:await sha256(profile),trust:'untrusted_client',startedAt:new Date().toISOString()};
  record={format:REPLAY_FORMAT,version:1,manifest,events:[],finalState:state,finalHash:await sha256(manifest),outcome:null,verification:'local-only',eligible:false};
  localTurnStarted=performance.now();persistLocal();renderGame();renderAnalytics();await runLocalOpponent();
}
async function startGame({auto=false}={}){
  if(!auto)notice(null);
  if(active&&!currentOutcome()){
    if(active.kind==='remote'){notice('Finish or resign the active server match before starting another.');return;}
    if(!confirm('Start another local game? Your current practice record will be replaced.'))return;
  }
  try{
    if($('opponent').value==='local'){await startLocal();return;}
    busy=true;renderGame();
    const result=await api('/api/matches',{gameId:GAME_ID,opponent:'jev',mode:$('mode').value,difficulty:$('difficulty').value,requestId:crypto.randomUUID()});
    // The local game this one replaces is let go, so the next reload rejoins the server match and later starts afresh.
    clearViewing();await acceptRemote(result);store(ACTIVE_KEY,null);await refreshRemoteReplay();schedulePoll();
  }catch(error){busy=false;notice(error.message);renderGame();return error;}
}
async function acceptRemote(snapshot){
  active={...snapshot,kind:'remote'};state=snapshot.state;path=[];flip=active.humanSide==='red';
  busy=['jev_pending','verifying'].includes(active.status);renderGame();
}
async function refreshRemoteReplay(){record=await api(`/api/matches/${active.id}/replay`);renderGame();renderAnalytics();}
function schedulePoll(){
  clearTimeout(pollTimer);if(active?.kind!=='remote'||!['jev_pending','verifying'].includes(active.status))return;
  const id=active.id;pollTimer=setTimeout(async()=>{
    try{const snap=await api(`/api/matches/${id}`);if(active?.id!==id)return;const changed=snap.revision!==active.revision||snap.status!==active.status;
      await acceptRemote(snap);if(changed)await refreshRemoteReplay();
      if(snap.status==='jev_pending'&&++pollCount%10===0)await api(`/api/matches/${id}/advance`,{});
    }catch(error){notice(`Connection interrupted: ${error.message}. The server match remains resumable.`);telemetry('network_retry',1000);}
    schedulePoll();
  },1000);
}
function offerResume(id){$('resume').hidden=false;$('resume').onclick=()=>resumeRemote(id);}
async function resumeRemote(id,{keepNotice=false}={}){try{await acceptRemote(await api(`/api/matches/${id}`));await refreshRemoteReplay();if(active.status==='jev_pending')await api(`/api/matches/${id}/advance`,{});schedulePoll();if(!keepNotice)notice(null);}catch(error){notice(error.message);}}
async function play(actionId){
  if(!canMove())return;notice(null);path=[];
  if(active.kind==='remote'){
    busy=true;renderGame();
    try{const snapshot=await api(`/api/matches/${active.id}/actions`,{expectedRevision:active.revision,requestId:crypto.randomUUID(),actionId});await acceptRemote(snapshot);await refreshRemoteReplay();schedulePoll();}
    catch(error){notice(error.message);await resumeRemote(active.id);}return;
  }
  const action=getLegalActions(state).find(a=>a.id===actionId);if(!action)return;
  busy=true;
  try{await appendLocal('move',action,{features:features(state)},'human');busy=false;renderGame();renderAnalytics();await runLocalOpponent();}
  catch(error){notice(error.message);busy=false;renderGame();}
}
async function resign(){
  if(!canMove()||!confirm('Resign this game? Ranked resignation counts as a loss.'))return;
  try{if(active.kind==='remote'){await acceptRemote(await api(`/api/matches/${active.id}/actions`,{expectedRevision:active.revision,requestId:crypto.randomUUID(),resign:true}));await refreshRemoteReplay();}
    else{await appendLocal('resign',null,{},'human');renderGame();renderAnalytics();}}
  catch(error){notice(error.message);}
}
/** Opens a past match in Reports. The live game, its board and its selection are not touched. */
function viewMatch(replay,kind,id=null){imported=replay;viewing={kind,id};renderAnalytics();}
function clearViewing(){imported=null;viewing=null;}
const VIEW_NAMES={server:'Past server match',device:'Past practice game',file:'Imported file'};
function table(target,headers,rows){
  target.replaceChildren();if(!rows.length){target.append(element('p','No records yet.','small muted'));return;}
  const t=element('table'),head=element('thead'),hr=element('tr');headers.forEach(h=>hr.append(element('th',h)));head.append(hr);t.append(head);
  const body=element('tbody');for(const row of rows){const tr=element('tr');if(row.selected)tr.className='selected';for(const cell of row.cells||row){const td=element('td');if(cell instanceof Node)td.append(cell);else td.textContent=cell??'—';tr.append(td);}body.append(tr);}t.append(body);target.append(t);
}
function renderAnalytics(){
  const r=imported||record;
  if(!r){$('audit-status').textContent='No match recorded yet. Local records are untrusted; official scores require server verification.';return;}
  analytics=analyzeReplay(r);const a=analytics;
  $('match-name').textContent=viewing?VIEW_NAMES[viewing.kind]:'Current game';$('view-current').hidden=!viewing;
  $('audit-status').textContent=`${viewing?.kind==='file'?'Imported record':r.manifest.trust==='trusted_server'?'Server-recorded match':'Local practice · untrusted client'} · ${plural(r.events.length,'event')} · ${r.verification||'not verified'} · profile ${r.manifest.profileHash.slice(0,12)}…`;
  $('metric-turns').textContent=number(a.turns);$('metric-captures').textContent=`${plural(a.bySide.red.captures+a.bySide.white.captures,'capture')} · ${plural(a.bySide.red.promotions+a.bySide.white.promotions,'promotion')}`;
  $('metric-latency').textContent=ms(a.timing.opponent.p50);$('metric-p95').textContent=`p95 ${ms(a.timing.opponent.p95)}`;
  $('metric-calls').textContent=number(a.jev.decisions);$('metric-tokens').textContent=a.jev.calls?`${number(a.jev.inputTokens)} input tokens · ${a.jev.calls} attempts`:'No provider usage';
  $('metric-changed').textContent=a.jev.changedRate===null?'—':`${(100*a.jev.changedRate).toFixed(1)}%`;
  chart($('material-chart'),materialSeries(a.points,r.manifest.humanSide,r.manifest.opponent),'Your material minus your opponent\'s over all recorded positions');
  chart($('latency-chart'),[{name:`${opponentName(r.manifest.opponent)} latency (ms)`,opponent:true,values:a.moves.filter(m=>m.actor==='opponent').map(m=>m.totalMs).filter(Number.isFinite)}],'Opponent decision latency in milliseconds',true);
  chart($('mobility-chart'),mobilitySeries(a.points,r.manifest.humanSide,r.manifest.opponent),'Your and your opponent\'s legal moves over all recorded positions');
  const heat=$('heatmap'),max=Math.max(1,...a.heatmaps.landings);heat.replaceChildren();
  for(let row=0;row<8;row++)for(let col=0;col<8;col++){const sq=squareAt(row,col),count=sq?a.heatmaps.landings[sq-1]:0,cell=element('div',sq?String(count):'',`heat-cell ${sq?`heat-${count?Math.max(1,Math.ceil(count/max*5)):0}`:'blank'}`);if(sq){cell.title=`Square ${sq}: ${count} landings`;cell.setAttribute('aria-label',cell.title);}heat.append(cell);}
  const metricRows=[];
  function flatten(obj,prefix=''){for(const [key,value]of Object.entries(obj)){if(Array.isArray(value))continue;const path=prefix?`${prefix}.${key}`:key;if(value&&typeof value==='object')flatten(value,path);else metricRows.push([path,typeof value==='number'?number(value):value===null?'Unknown / not applicable':String(value)]);}}
  flatten({bySide:a.bySide,byPhase:a.byPhase,sources:a.sourceCounts,timing:a.timing,search:a.search,jev:a.jev});table($('metrics-table'),['Metric','Value'],metricRows);
  reports.matchChanged();$('replay-slider').max=r.events.length;renderReplay();renderEvents();
}
function renderReplay(){
  const r=imported||record;if(!r)return;const index=Math.min(Number($('replay-slider').value),r.events.length);let s=structuredClone(r.manifest.initialState||createInitialState());
  for(const e of r.events.slice(0,index))if(e.kind==='move')s=applyAction(s,e.action.id);
  drawBoard($('replay-board'),s.board);$('replay-label').textContent=`Event ${index} / ${r.events.length}`;
  const e=r.events[index-1];$('replay-description').textContent=e?`${e.actor}: ${e.action?moveName(e.action.id):e.kind}`:'Initial position';
  $('replay-state').textContent=JSON.stringify({toMove:s.toMove,ply:s.ply,noProgressPly:s.noProgressPly,board:s.board},null,2);
}
function renderEvents(){
  const r=imported||record;if(!r)return;const filter=$('event-filter').value.toLowerCase();
  const rows=r.events.filter(e=>`${e.seq} ${e.actor} ${e.kind} ${e.action?.id||''}`.toLowerCase().includes(filter)).map(e=>[e.seq,e.kind,e.actor,e.action?.id||'—',e.evidence?.source||'—',`${e.eventHash.slice(0,16)}…`,e.at]);
  table($('events-table'),['#','Event','Actor','Action','Source','Event hash','Timestamp'],rows);
}
async function verify(){try{const r=imported||record;if(!r)throw new Error('Start or import a game first.');const checked=await verifyReplay(r);$('audit-status').textContent=`Integrity verified · ${checked.eventCount} events · ${checked.finalHash.slice(0,20)}… · ${checked.trust}`;notice(null);}catch(error){notice(`Verification failed: ${error.message}`);}}
async function collectOperations(){
  const id=viewing?viewing.kind==='server'?viewing.id:null:active?.kind==='remote'?active.id:null;if(!id)return [];
  let cursor=null,entries=[];
  do{const q=cursor?`?after=${cursor.after}&afterId=${encodeURIComponent(cursor.afterId)}`:'';const page=await api(`/api/matches/${id}/operations${q}`);entries.push(...page.entries);cursor=page.next;}while(cursor);return entries;
}
async function exportAnalytics(){
  const r=imported||record;if(!r){notice('Start or import a game before exporting analytics.');return;}
  $('export').disabled=true;
  try{
    const verified=await verifyReplay(r),a=analyzeReplay(r),operations=await collectOperations(),summary={...a};delete summary.points;delete summary.moves;delete summary.candidates;
    const exportManifest={exportVersion:1,generatedAt:new Date().toISOString(),matchId:r.manifest.matchId,profileHash:r.manifest.profileHash,
      trust:r.manifest.trust,integrityCheck:{valid:verified.valid,eventCount:verified.eventCount,finalHash:verified.finalHash},
      operationCount:operations.length,notes:a.notes};
    const files={'replay.json':JSON.stringify(r,null,2),'summary.json':JSON.stringify(summary,null,2),'manifest.json':JSON.stringify(exportManifest,null,2),
      'moves.csv':toCSV(a.moves),'candidates.csv':toCSV(a.candidates),'positions.csv':toCSV(a.points),'events.csv':toCSV(flatEvents(r)),
      'events.ndjson':r.events.map(e=>JSON.stringify(e)).join('\n')+'\n','operations.ndjson':operations.map(e=>JSON.stringify(e)).join('\n')+'\n',
      'heatmaps.json':JSON.stringify(a.heatmaps,null,2),
      'README.txt':'Typecheckers analytics export (jevplay.games)\nAll recorded turns, with no sampling.\nVerify replay.json using the source package: npm run verify -- replay.json\nCSV string fields are escaped against spreadsheet formula injection.\nTrust: hash integrity is not a signature or proof of official score provenance.\nHuman elapsed time may include network delay and time away.\nProvider certainty and heuristic values are not win probabilities.\nMissing usage/cost stays unknown. Operations are available only for owned server records.\n'};
    const blob=makeZip(files),url=URL.createObjectURL(blob),link=element('a');link.href=url;link.download=`typecheckers-analytics-${r.manifest.matchId}.zip`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notice(null);track('export_data',{export_format:'zip'});
  }catch(error){notice(`Export failed: ${error.message}`);}finally{$('export').disabled=false;}
}
async function importReplay(file){
  if(!file)return;
  try{if(file.size>25*1024*1024)throw new Error('Replay file exceeds 25 MB.');const r=JSON.parse(await file.text());await verifyReplay(r);viewMatch(r,'file');showTab('replay');notice('Imported record is read-only and unofficial. Your live game was not changed.');}
  catch(error){notice(`Replay rejected: ${error.message}`);}finally{$('import-replay').value='';}
}
let rankingTurn=0; // an answer for a place or difficulty no longer chosen is dropped
function clearRanking(){rankingTurn++;leaderboardRows=[];leaderboardCursor=null;$('leaderboard-table').replaceChildren();$('leaderboard-more').hidden=true;}
async function loadLeaderboard(more=false){
  if(!more)clearRanking();const mine=++rankingTurn;
  if(!serverOnline){table($('leaderboard-table'),[],[]);return;}
  try{const scope=$('leaderboard-scope').value,difficulty=$('leaderboard-difficulty').value;const result=await api(`/api/leaderboard?scope=${scope}&difficulty=${difficulty}${more&&leaderboardCursor?`&cursor=${encodeURIComponent(leaderboardCursor)}`:''}`);if(mine!==rankingTurn)return;
    leaderboardRows=more?[...leaderboardRows,...result.entries]:result.entries;leaderboardCursor=result.nextCursor;
    table($('leaderboard-table'),['Rank','Player','Balanced %','W','D','L','Games','Streak'],leaderboardRows.map(r=>[r.provisional?'Provisional':r.rank,r.name,number(r.balancedScore),r.wins,r.draws,r.losses,r.games,r.currentStreak]));$('leaderboard-more').hidden=!leaderboardCursor;
  }catch(error){if(mine!==rankingTurn)return;clearRanking();table($('leaderboard-table'),[],[]);if(error.status===403)reports.denyPlayers();} // the Players note above the tables gives the reason
}
const TABS=['record','leaderboard','history','overview','decisions','replay','events'],reportsOpen=()=>/^#reports(\/|$)/.test(location.hash);
function showTab(name){activeTab=name;for(const tab of document.querySelectorAll('[data-tab]')){const selected=tab.dataset.tab===name;tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;$(`${tab.dataset.tab}-panel`).hidden=!selected;}
  $('match-bar').hidden=TABS.indexOf(name)<3;if(!reportsOpen())return;
  if(location.hash!==`#reports/${name}`)try{history.replaceState(null,'',`#reports/${name}`);}catch{} // some embedded frames refuse it
  if(name==='leaderboard')loadLeaderboard();reports.open(name);}
/** A report the visitor opened. showTab also runs by itself, so it does not send this. */
const trackReport=name=>track('select_content',{content_type:'report',content_id:name});
function chooseTab(name){const changed=name!==activeTab;showTab(name);if(changed)trackReport(name);}
// Play and Reports are two views of one page. Switching only hides one of them: the game, its polling and a half-made
// move carry on. The address keeps the view, so Back, reload and a shared link all land in the right place.
const scrolled={play:0,reports:0};let view='play';
function applyView(){
  const next=reportsOpen()?'reports':'play',changed=next!==view;if(changed){scrolled[view]=globalThis.scrollY||0;view=next;}
  for(const part of document.querySelectorAll('[data-view]'))part.hidden=part.dataset.view!==view;
  for(const link of document.querySelectorAll('[data-goto]'))link.dataset.goto===view?link.setAttribute('aria-current','page'):link.removeAttribute('aria-current');
  $('skip').setAttribute('href',view==='play'?'#board':'#reports-title');$('skip').textContent=view==='play'?'Skip to game':'Skip to reports';
  document.title=view==='play'?'Typecheckers · jevplay.games':'Reports · Typecheckers · jevplay.games';
  if(view==='reports'){const wanted=location.hash.slice('#reports/'.length);showTab(TABS.includes(wanted)?wanted:activeTab);}
  if(changed)globalThis.scrollTo?.(0,scrolled[view]);
}
function applyCapabilities(){
  $('opponent').querySelector('[value=jev]').disabled=!capabilities.jev;$('opponent').querySelector('[value=jev]').textContent=capabilities.jev?'Jev · structured model + search':'Jev · connect API to enable';
  // Default to Jev once the server reports it available. The <option> order puts
  // local first, so without this the select stays on the local search opponent
  // even while the header reads "Jev connected" (shown uppercase by CSS). Applied once, and never over a
  // choice the player has already made.
  if(capabilities.jev&&!opponentChosen&&$('opponent').value!=='jev'){$('opponent').value='jev';opponentChosen=true;}
  $('mode').querySelector('[value=ranked]').disabled=!account||!capabilities.jev||$('opponent').value!=='jev';
  if($('mode').querySelector('[value=ranked]').disabled)$('mode').value='casual';
  $('login').hidden=!capabilities.discord||!!account;$('logout').hidden=!account;$('identity').textContent=account?.displayName||'Guest';
}
async function bootstrap(){
  const launch=new URL(location.href).searchParams.get('launch');
  if(launch&&/^[a-f0-9]{64}$/.test(launch)){sessionStorage.setItem(LAUNCH_KEY,launch);history.replaceState(null,'',location.pathname);}
  $('analysis-on').checked=stored('jev-analysis-on',true);$('decision-body').hidden=!$('analysis-on').checked;
  $('telemetry-consent').checked=stored('jev-telemetry-consent',false);$('difficulty').value=stored('jev-difficulty','jev');
  if(!['easy','normal','hard','jev'].includes($('difficulty').value))$('difficulty').value='jev';
  let serverActiveId=null;
  if(new URLSearchParams(location.search).has('frame_id')){
    try{bearer=(await (await import('/activity.js')).signInWithDiscord(api)).token;}
    catch(error){notice(`Could not sign in through Discord. ${error.message}`);}
  }
  try{
    const result=await api('/api/me');serverOnline=true;account=result.user;csrfToken=result.csrf;capabilities=result.capabilities;loginSettled(!!account);
    $('connection').textContent=capabilities.jev?'Jev connected':'LOCAL READY';
    if(result.activeMatchId){serverActiveId=result.activeMatchId;offerResume(serverActiveId);}
    const pending=sessionStorage.getItem(LAUNCH_KEY);
    if(pending&&account){try{await api('/api/launch/redeem',{token:pending});sessionStorage.removeItem(LAUNCH_KEY);notice('Discord channel context verified. Your next ranked match can count for Channel, Server and World.');}catch(error){sessionStorage.removeItem(LAUNCH_KEY);notice(error.message);}}
    else if(pending)notice('Sign in with the Discord account that invoked /play typecheckers to redeem this launch.');
  }catch{$('connection').textContent='LOCAL ONLY';}
  applyCapabilities();renderGame();if(reportsOpen())showTab(activeTab);
  // The server match comes first: its turn deadline keeps running, and an older local game used to hide it on every reload.
  // If it cannot be read, nothing is started over it; Resume active match tries again.
  if(serverActiveId){await resumeRemote(serverActiveId,{keepNotice:true});return;}
  const saved=stored(ACTIVE_KEY);
  if(saved?.record&&!saved.record.outcome&&saved.active?.kind==='local'){
    try{await verifyReplay(saved.record);active=saved.active;record=saved.record;state=record.finalState;localTurnStarted=performance.now();renderGame();renderAnalytics();await runLocalOpponent();}catch{store(ACTIVE_KEY,null);}
  }
  await autoStart();
}
/* Auto-start: the board is playable as soon as the page is, with no click.
   It runs last and only when no game is in progress: a live SERVER match or an
   unfinished local game has been rejoined above, so a reload can never open a
   second match alongside one the server still holds a lease on.
   It never starts a ranked match: ranked counts a resignation and a missed
   24-hour turn as losses, so the player must choose Ranked and press Start.
   When Jev is not configured the opponent select stays on 'local' and
   startGame() routes to startLocal(), so an auto-started game is never
   relabeled as Jev. */
async function autoStart(){
  if(active&&!currentOutcome())return;
  $('mode').value='casual';
  const failed=await startGame({auto:true});
  if(!failed||active)return;
  /* A refused start must not leave a board nobody can play. The server may hold a match all the same (the answer was lost,
     or another tab opened it), so it is asked first and the match rejoined. Practice starts only once it has said there is none. */
  if(failed.status!==429){
    let me;try{me=await api('/api/me');}catch{return;}
    csrfToken=me.csrf;if(me.activeMatchId){offerResume(me.activeMatchId);await resumeRemote(me.activeMatchId);return;}
  }
  if(active||busy)return;
  await startLocal();notice(`${failed.message} This board is local practice, not Jev. Start a game tries Jev again.`);
}
$('new-game').onclick=startGame;$('resign').onclick=resign;$('flip').onclick=()=>{flip=!flip;renderGame();renderReplay();};
$('cancel-selection').onclick=()=>{path=[];renderGame();};$('continue-local').onclick=()=>{
  // The voided game continues as practice, so the Setup panel must describe practice for the next game too.
  opponentChosen=true;$('opponent').value='local';$('mode').value='casual';applyCapabilities();startLocal(state,active.humanSide);};
$('analysis-on').onchange=()=>{$('decision-body').hidden=!$('analysis-on').checked;store('jev-analysis-on',$('analysis-on').checked);};
$('difficulty').onchange=()=>{store('jev-difficulty',$('difficulty').value);};
$('opponent').onchange=()=>{opponentChosen=true;applyCapabilities();};$('telemetry-consent').onchange=()=>store('jev-telemetry-consent',$('telemetry-consent').checked);
$('logout').onclick=async()=>{try{await api('/api/logout',{});location.reload();}catch(error){notice(error.message);}};
$('board').addEventListener('keydown',event=>{
  if(event.key==='Escape'){path=[];renderGame();return;}
  const directions={ArrowLeft:-1,ArrowRight:1,ArrowUp:-4,ArrowDown:4};if(!(event.key in directions))return;
  event.preventDefault();const buttons=[...$('board').querySelectorAll('button')],i=buttons.indexOf(document.activeElement),next=buttons[Math.max(0,Math.min(buttons.length-1,i+directions[event.key]))];
  buttons.forEach(b=>b.tabIndex=-1);next.tabIndex=0;next.focus();
});
for(const tab of document.querySelectorAll('[data-tab]')){tab.onclick=()=>chooseTab(tab.dataset.tab);tab.onkeydown=event=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=[...document.querySelectorAll('[data-tab]')],i=tabs.indexOf(tab),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowLeft'?-1:1)+tabs.length)%tabs.length;chooseTab(tabs[next].dataset.tab);tabs[next].focus();};}
$('replay-slider').oninput=renderReplay;$('event-filter').oninput=renderEvents;
$('verify').onclick=verify;$('export').onclick=exportAnalytics;$('import-replay').onchange=()=>importReplay($('import-replay').files[0]);
$('refresh-leaderboard').onclick=()=>loadLeaderboard();$('leaderboard-scope').onchange=$('leaderboard-difficulty').onchange=()=>loadLeaderboard();$('leaderboard-more').onclick=()=>loadLeaderboard(true);$('view-current').onclick=()=>{clearViewing();renderAnalytics();};
$('login').addEventListener('click',loginStarted);$('view-reports').addEventListener('click',()=>{if(view!=='reports')trackReport(activeTab);});
document.addEventListener('visibilitychange',()=>telemetry('visibility_change',performance.now()));
const reports=createReports({clearRanking,$,element,table,chart,api,ms,moveName,label,sideName,drawBoard,online:()=>serverOnline,
  deviceMatches:()=>stored(HISTORY_KEY,[]),readFlags:()=>stored(FLAGS_KEY,[]),writeFlags:flags=>store(FLAGS_KEY,flags),
  // The match the match-level reports describe, and the server id when this player's server copy can be asked about it.
  subject(){const replay=imported||record;if(!replay)return null;const id=viewing?viewing.kind==='server'?viewing.id:null:active?.kind==='remote'?active.id:null;return {replay,id,kind:viewing?.kind||(id?'server':'device')};},
  async openServerMatch(id){viewMatch(await api(`/api/matches/${id}/replay`),'server',id);showTab('overview');},
  openDeviceMatch(replay){viewMatch(replay,'device');showTab('overview');},
  showReplay(seq){$('replay-slider').value=seq;renderReplay();showTab('replay');}});
$('skip').onclick=event=>{if(view==='reports'){event.preventDefault();$('reports-title').focus();}};
addEventListener('hashchange',applyView);applyView();
bootstrap();
