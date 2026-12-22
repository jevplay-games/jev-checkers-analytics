// The Reports view: totals, players, past matches and the per-turn Jev log. It shows what the server and the open match
// record hold. A missing value is "—" or named as not recorded, and every rate carries the count it is based on.
import { turnList,turnDetail,FACTORS } from './lib/turn-log.js';
const FORCED={'only-legal-action':'only legal move','immediate-terminal-win':'immediate win'};
const SOURCES={human:'You',jev:'Jev',forced:'Forced',local:'Local search',system:'Server',unknown:'Not recorded'};
const PHASES={opening:'Opening',middlegame:'Middlegame',endgame:'Endgame'};
const ATTEMPT={ok:'Answered',provider_timeout:'Timed out',invalid_provider_response:'Answer refused as malformed',jev_unavailable:'No answer'};
const num=(n,digits=1)=>Number.isFinite(n)?Intl.NumberFormat(undefined,{maximumFractionDigits:digits}).format(n):'—';
const share=n=>Number.isFinite(n)?`${num(100*n)}%`:'—';
export const rate=(part,whole)=>whole?`${share(part/whole)} (${num(part)} of ${num(whole)})`:'— (0)';
const attemptName=s=>ATTEMPT[s]??(/^provider_http_\d+$/.test(s??'')?`Provider error ${s.slice(14)}`:s??'—');
const DENIED='To see this server or channel, run /play typecheckers there and open the link it gives you. That proof lasts 15 minutes.';
export function createReports({clearRanking,$,element,table,chart,api,ms,moveName,label,sideName,drawBoard,online,deviceMatches,readFlags,writeFlags,subject,openServerMatch,openDeviceMatch,showReplay}){
  const day=t=>Number.isFinite(t)?new Date(t).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'—';
  const query=pairs=>`?${new URLSearchParams(pairs)}`,values=(prefix,names)=>names.map(n=>[n,$(`${prefix}-${n}`).value]);
  const button=(text,run,name)=>{const b=element('button',text);b.type='button';if(name)b.setAttribute('aria-label',name);b.onclick=run;return b;};
  function cards(target,list){target.replaceChildren(...list.map(([name,value,note])=>{const d=element('div',undefined,'jv-panel');d.append(element('span',name),element('strong',value),element('small',note??''));return d;}));}
  // Only the newest request may draw: an older answer that arrives late is dropped. `clear` empties what the last answer
  // drew. A refusal or a failure runs it, so figures never stay under a view they do not belong to.
  const turnOf={},drop=name=>{turnOf[name]=(turnOf[name]||0)+1;};
  async function load(name,state,url,draw,clear){
    drop(name);const mine=turnOf[name];
    if(!online()){$(state).textContent='The server is not connected, so only the match on this device can be shown.';return;}
    $(state).textContent='Loading…';
    try{const data=await api(url);if(turnOf[name]===mine){$(state).textContent='';draw(data);}}
    catch(error){if(turnOf[name]!==mine)return;clear?.(error);$(state).textContent=error.status===403?DENIED:error.message;}
  }
  const outcome=g=>[num(g.matches),`${g.wins} / ${g.draws} / ${g.losses}`,rate(g.wins,g.scored),share(g.scoreRate),num(g.averageTurns)];
  const HEAD=['Games','W / D / L','Win rate','Score','Average turns'];
  const reason=key=>label('reason',key),kind=key=>{const [o,m]=key.split('/');return `${label('opponent',o)} · ${label('mode',m)}`;};
  const breakdown=(target,d)=>table(target,['Group','',...HEAD],[['Colour',d.bySide,k=>sideName(k)],['Difficulty',d.byDifficulty,k=>label('difficulty',k)],['Opponent',d.byKind,kind],['Ending',d.byReason,reason],['Started from',d.byCommunity,k=>k],['My first move',d.byOpening,moveName]]
    .flatMap(([group,list,name])=>(list||[]).map((g,i)=>[i?'':group,name(g.key),...outcome(g)])));
  function trend(prefix,d){
    const points=d.trend.points,scored=points.filter(p=>p.scored);chart($(`${prefix}-chart`),[{name:`Games per ${d.trend.unit}`,values:points.map(p=>p.matches)}],`Games per ${d.trend.unit}`,true);
    return {points,scored,note:points.length?`Per ${d.trend.unit}, UTC · ${points[0].key} to ${points.at(-1).key} · empty ${d.trend.unit}s left out`:''};
  }
  /* ---- Summary ---- */
  const empty=ids=>{for(const id of ids)$(id).replaceChildren();};
  function clearDecisions(){drop('decisions');$('decision-report').hidden=true;$('decision-sample').textContent='';empty(['decision-cards','quality-table','spread-table','error-table','play-table']);}
  function clearSummary(){drop('summary');clearDecisions();$('report-body').hidden=true;$('trend-note').textContent='';empty(['report-cards','trend-chart','score-chart','trend-table','breakdown-table']);}
  function loadSummary(){
    const own=$('report-scope').value==='me';for(const id of ['report-opponent','report-mode'])$(id).disabled=!own;
    const q=query(values('report',['scope','range','difficulty','side','result',...(own?['opponent','mode']:[])]));clearSummary();
    load('summary','report-state',`/api/reports/summary${q}`,d=>{
      const t=d.totals;$('report-body').hidden=!t.matches;
      if(!t.matches){$('report-state').textContent=own?'No server games match yet. Play one, or widen the filters. Practice kept on this device is under Matches.':'No verified ranked games match yet.';return;}
      $('report-state').textContent=`${d.population} Read ${day(d.asOf)}.`;
      const place=d.discord?'servers' in d.discord?`${num(d.discord.gamesFromServers)} started from ${num(d.discord.servers)} Discord server${d.discord.servers===1?'':'s'}`:`${num(d.discord.gamesInThisChannel)} in this channel`:null;
      cards($('report-cards'),[['Games',num(t.matches),own?`${num(t.active)} in progress · ${num(t.voided)} no contest`:[`${num(d.players)} player${d.players===1?'':'s'}`,place].filter(Boolean).join(' · ')],['Player wins',share(t.winRate),`${num(t.wins)} of ${num(t.scored)} finished`],['Won / drawn / lost',`${t.wins} / ${t.draws} / ${t.losses}`,`Score ${share(t.scoreRate)}`],['Average length',`${num(t.averageTurns)} turns`,own?`${ms(t.averageDurationMs)} from start to finish`:'Finished games']]);
      const line=trend('trend',d);$('trend-note').textContent=line.note;chart($('score-chart'),[{name:`Score per ${d.trend.unit} with a finished game`,values:line.scored.map(p=>100*p.scoreRate)}],`Score percentage per ${d.trend.unit}`,true);
      table($('trend-table'),[`From (${d.trend.unit})`,...HEAD],line.points.map(p=>[p.key,...outcome(p)]));breakdown($('breakdown-table'),d);
    },clearSummary);
    // Both answers rest on the same proof, so losing it on either one takes both away.
    load('decisions','decision-sample',`/api/reports/decisions${q}`,drawDecisions,error=>{if(error.status!==403)return clearDecisions();clearSummary();$('report-state').textContent=DENIED;});
  }
  function drawDecisions(d){
    $('decision-report').hidden=!!d.withheld||!d.sampledMatches;
    if(d.withheld){$('decision-sample').textContent=d.withheld;return;}
    $('decision-sample').textContent=`From the newest ${num(d.sampledMatches)} of ${num(d.matchesInFilter)} matching games.`;if(!d.sampledMatches)return;
    const j=d.jev;
    cards($('decision-cards'),[['Jev decisions',num(j.decisions),`${num(d.sources.forced)} more moves were forced`],['Average certainty',share(j.confidence),`Recorded for ${num(j.confidenceKnown)} of ${num(j.decisions)}`],['Changed the search\'s choice',share(j.changedKnown?j.changed/j.changedKnown:null),`${num(j.changed)} of ${num(j.changedKnown)}`],['Decision time, median',ms(j.p50Ms),`95% within ${ms(j.p95Ms)} · ${num(j.timed)} timed`]]);
    const rows=[['Certainty',j.byConfidence,k=>k],['Phase',j.byPhase,k=>PHASES[k]],['Difficulty',j.byDifficulty,k=>label('difficulty',k)],['Model',j.byModel,k=>k],['Game result',j.byResult,k=>k]];
    table($('quality-table'),['Group','','Decisions','Average certainty','Changed the search\'s choice','Search points given up','Median time','95% within'],rows.flatMap(([group,list,name])=>list.map((g,i)=>[i?'':group,name(g.key),num(g.decisions),`${share(g.confidence)} (${num(g.confidenceKnown)})`,rate(g.changed,g.changedKnown),`${num(g.searchPointsGivenUp)} (${num(g.givenUpKnown)})`,ms(g.p50Ms),ms(g.p95Ms)])));
    const spread=(name,s,show)=>[name,num(s.count),show(s.p50),show(s.p90),show(s.max)];
    table($('spread-table'),['Measure','Count','Median','90% within','Highest'],[spread('Whole decision',d.latency.total,ms),spread('Waiting for Jev',d.latency.provider,ms),spread('Search',d.latency.search,ms),spread('Certainty',j.confidenceSpread,share),spread('Search points given up',j.searchPointsGivenUpSpread,num),spread('Lead over the second move',j.totalMarginSpread,num),spread('Search depth',j.searchDepth,num),spread('Legal moves',j.legalMoves,num),spread('Moves compared',j.movesCompared,num),...(d.playerTurnMs?[spread('My time per move, breaks included',d.playerTurnMs,ms)]:[])]);
    const e=d.errors;table($('error-table'),['Measure','Count'],[['Calls to Jev',num(e.providerAttempts)],['Calls that failed',rate(e.failedAttempts,e.providerAttempts)],['Retries',num(e.retries)],...e.byStatus.map(s=>[`· ${attemptName(s.status)}`,num(s.count)]),['Games ended by a failure, no contest',num(e.matchesEndedByFailure)],['Searches that used their whole budget',rate(j.searchBudgetUsedUp,j.decisions)],
      ['Input tokens reported',num(d.tokens.inputTokens)],['Output tokens reported',num(d.tokens.outputTokens)],['Calls with no token report',num(d.tokens.attemptsWithoutUsage)]]);
    table($('play-table'),['Chosen by','Moves','Pieces taken','Turns with a capture','Multiple jumps','Kings made'],[['Players',d.play.player],['Jev',d.play.jev],['Forced',d.play.forced],['Local search',d.play.local]].filter(([,p])=>p.moves).map(([n,p])=>[n,num(p.moves),num(p.captures),rate(p.captureTurns,p.moves),num(p.multiJumps),num(p.promotions)]));
  }
  /* ---- Players ---- */
  let players=[],playersNext=null;
  const playerFilters=()=>[['scope',$('leaderboard-scope').value],['range',$('players-range').value],['difficulty',$('players-difficulty').value]];
  function clearPlayer(){$('player-detail').hidden=true;$('player-name').textContent='';empty(['player-cards','player-trend','player-table']);}
  function clearPlayers(){drop('players');clearPlayer();players=[];playersNext=null;$('players-more').hidden=true;empty(['players-table']);}
  // The list, the profile and the ranking share one place and one proof: a refusal of any of them clears all three.
  function denyPlayers(){clearPlayers();clearRanking();$('players-state').textContent=DENIED;}
  function loadPlayers(more=false){
    if(!more)clearPlayers();
    load('players','players-state',`/api/reports/players${query([...playerFilters(),['sort',$('players-sort').value],['q',$('players-name').value.trim()],['offset',more?playersNext:0]])}`,d=>{
      players=more?[...players,...d.entries]:d.entries;playersNext=d.nextOffset;$('players-more').hidden=playersNext===null;if(!players.length)$('players-state').textContent='No verified ranked games match yet.';
      table($('players-table'),['Player','Games','W / D / L','Win rate','Balanced score','Pink / ink games','Average turns','Details'],players.map(p=>({selected:p.you,cells:[p.you?`${p.name} (you)`:p.name,num(p.games),`${p.wins} / ${p.draws} / ${p.losses}`,rate(p.wins,p.games),p.balancedScore===null?'Needs both colours':num(p.balancedScore),`${p.redGames} / ${p.whiteGames}`,num(p.averageTurns),button('Open',()=>openPlayer(p),`Open ${p.name}`)]})));
    },error=>error.status===403?denyPlayers():clearPlayers());
  }
  function openPlayer(p){clearPlayer();load('players','players-state',`/api/reports/players${query([...playerFilters(),['player',p.id]])}`,d=>{
    const t=d.totals;$('player-detail').hidden=false;$('player-name').textContent=d.player.you?`${d.player.name} (you)`:d.player.name;
    cards($('player-cards'),[['Verified games',num(t.matches),d.population],['Win rate',share(t.winRate),`${num(t.wins)} of ${num(t.scored)}`],['Won / drawn / lost',`${t.wins} / ${t.draws} / ${t.losses}`,`Score ${share(t.scoreRate)}`],['Average length',`${num(t.averageTurns)} turns`,'']]);
    const line=d.trend;chart($('player-trend'),[{name:`Games per ${line.unit}`,values:line.points.map(x=>x.matches)}],`Games per ${line.unit}`,true);breakdown($('player-table'),d);$('player-name').focus();
  },error=>error.status===403?denyPlayers():clearPlayer());}
  /* ---- Matches ---- */
  let matches=[],matchesNext=null;
  function loadMatches(more=false){
    drawDevice();if(!more){$('history-more').hidden=true;$('history-table').replaceChildren();}
    load('matches','history-state',`/api/reports/matches${query([...values('history',['range','difficulty','opponent','mode','side','result','sort']),['offset',more?matchesNext:0]])}`,d=>{
      matches=more?[...matches,...d.entries]:d.entries;matchesNext=d.nextOffset;$('history-more').hidden=matchesNext===null;$('history-state').textContent=d.total?`Showing ${num(matches.length)} of ${num(d.total)}.`:'No server matches fit these filters.';
      table($('history-table'),['Started','Opponent','Difficulty','You played','Result','Ending','Events','Jev decisions','Failed calls','Counts for ranking','Record'],matches.map(m=>[day(m.createdAt),kind(`${m.opponent}/${m.mode}`),label('difficulty',m.difficulty),sideName(m.humanSide),m.result?{win:'Won',draw:'Drawn',loss:'Lost'}[m.result]:label('status',m.status),m.reason?reason(m.reason):'—',num(m.events),num(m.jevDecisions),num(m.failedAttempts),m.eligible?'Yes':'No',
        button('Open',async()=>{try{await openServerMatch(m.id);$('overview-tab').focus();}catch(error){$('history-state').textContent=error.message;}},`Open match from ${day(m.createdAt)}`)]));
    });
  }
  function drawDevice(){table($('device-table'),['Started','Difficulty','Ending','Events','Record'],deviceMatches().map(r=>[day(Date.parse(r.manifest.startedAt)),label('difficulty',r.manifest.profile.difficulty),r.outcome?reason(r.outcome.reason):'Unfinished',num(r.events.length),button('Open',()=>{openDeviceMatch(r);$('overview-tab').focus();},'Open practice game')]));}
  /* ---- Jev log ---- */
  let rows=[],source=null,loadedKey=null,shown=null,detail=null,evidence=null,tabOpen=null,lastMatch=null,picked=false;const details=new Map();
  // picked: the player chose this turn or began a note, so a new turn must not replace it.
  const flagKey=(id,seq)=>`${id}:${seq}`,flags=()=>readFlags().filter(f=>f&&typeof f.key==='string'),flagged=r=>!!source?.id&&flags().some(f=>f.key===flagKey(source.id,r.seq));
  const FILTERS={all:()=>true,jev:r=>r.source==='jev',changed:r=>r.changedFromBaseline===true,unsure:r=>r.confidence!==null&&r.confidence<.5,errors:r=>r.failedAttempts>0||r.kind==='service_failure',forced:r=>r.source==='forced',local:r=>r.source==='local',human:r=>r.source==='human',missing:r=>r.missing.length>0,flagged};
  const visible=()=>rows.filter(FILTERS[$('log-filter').value]||FILTERS.all);
  const played=r=>r.actionId?moveName(r.actionId):{resign:'Resigned',abandoned:'Time ran out',service_failure:'Jev failed'}[r.kind]??r.kind;
  async function loadLog(){
    const now=subject();if(!now){source=null;rows=[];$('log-state').textContent='No match recorded yet.';$('log-detail').hidden=true;return;}
    const key=`${now.id||now.replay.manifest.matchId}:${now.replay.events.length}:${now.kind}`;if(key===loadedKey)return;
    const same=source&&(source.id||source.replay.manifest.matchId)===(now.id||now.replay.manifest.matchId);
    const use=data=>{source=now;loadedKey=key;rows=data.turns;if(!same){details.clear();shown=null;detail=null;picked=false;}
      $('unused-calls').hidden=!data.unusedCalls?.length;table($('unused-table'),['When','Calls','Outcome'],(data.unusedCalls||[]).map(c=>[day(c.at),c.attempts.map(a=>`${attemptName(a.status)}, ${ms(a.latencyMs)}`).join('; ')||'—',c.discarded?'Arrived too late, not used':'Not used']));drawLog();};
    if(!now.id){turnOf.log=(turnOf.log||0)+1;try{use({turns:turnList(now.replay)});}catch(error){$('log-state').textContent=error.message;}return;}
    await load('log','log-state',`/api/matches/${now.id}/decisions`,use);
  }
  function drawLog(){
    const list=visible(),select=$('decision-select');
    select.replaceChildren(...list.map(r=>{const o=element('option',`${r.seq} · ${SOURCES[r.source]} · ${played(r)}${flagged(r)?' · flagged':''}`);o.value=r.seq;return o;}));
    $('log-state').textContent=rows.length?`${num(list.length)} of ${num(rows.length)} turns · ${num(rows.filter(FILTERS.jev).length)} decided with Jev`:'No turns recorded yet.';
    table($('log-table'),['Turn','Chosen by','Move','Phase','Certainty','Changed search','Points given up','Board score change','Time','Calls','Missing','Details'],list.map(r=>({selected:r.seq===shown,cells:[r.seq,`${SOURCES[r.source]}${r.forcedReason?` · ${FORCED[r.forcedReason]??r.forcedReason}`:''}`,`${played(r)}${flagged(r)?' ⚑':''}`,PHASES[r.phase]??'—',share(r.confidence),r.changedFromBaseline===null?'—':r.changedFromBaseline?'Yes':'No',num(r.searchPointsGivenUp),num(r.positionSwing),ms(r.source==='human'?r.turnMs:r.totalMs),r.attempts===null?'—':r.failedAttempts?`${r.attempts} (${r.failedAttempts} failed)`:num(r.attempts),r.missing.length?r.missing.join(', '):'None',button('Open',()=>showTurn(r.seq,true),`Open turn ${r.seq}`)]})));
    const keep=picked&&list.some(r=>r.seq===shown)?shown:(list.filter(FILTERS.jev).at(-1)??list.filter(r=>r.source!=='human').at(-1)??list.at(-1))?.seq??null;
    if(keep===null){$('log-detail').hidden=true;shown=null;detail=null;}else{select.value=String(keep);showTurn(keep);}
    const at=list.findIndex(r=>r.seq===keep);$('log-prev').disabled=at<=0;$('log-next').disabled=at<0||at>=list.length-1;
  }
  async function showTurn(seq,focus=false){
    if(focus)picked=true;
    const from=source;$('decision-select').value=String(seq);
    // A turn never changes once recorded, so the one on screen is left alone: a note being typed survives the next move.
    if(seq===shown&&detail){if(focus)$('log-title').focus();return;}
    shown=seq;const list=visible(),at=list.findIndex(r=>r.seq===seq);$('log-prev').disabled=at<=0;$('log-next').disabled=at<0||at>=list.length-1;
    try{
      const key=`${from.id}:${seq}`,d=details.get(key)??(from.id?(await api(`/api/matches/${from.id}/decisions?seq=${seq}`)).turn:turnDetail(from.replay,seq));
      details.set(key,d);if(source!==from&&source?.id!==from.id||shown!==seq)return;detail=d;drawTurn(d);if(focus)$('log-title').focus();
    }catch(error){if(shown===seq){shown=null;detail=null;$('log-detail').hidden=true;$('log-state').textContent=error.message;}}
  }
  const yes=v=>v===null?'—':v?'Yes':'No',moves=list=>list===null?'—':list.length?list.map(moveName).join(', '):'None';
  function drawTurn(d){
    const jev=d.source==='jev',move=d.kind==='move';$('log-detail').hidden=false;
    $('log-title').textContent=`Turn ${d.seq} · ${SOURCES[d.source]} · ${played({...d,actionId:d.choice.actualActionId})}`;$('log-attribution').textContent=d.attribution+(d.forcedReason?` (${FORCED[d.forcedReason]??d.forcedReason})`:'');
    $('log-missing').hidden=!d.missing.length;$('log-missing').textContent=`Not recorded for this turn: ${d.missing.join(', ')}.`;
    drawBoard($('log-board'),d.position.board);const step=move?d.candidates.find(c=>c.selected)?.path??d.legalActions.find(a=>a.actionId===d.choice.actualActionId)?.path:[];for(const sq of step||[])$('log-board').querySelector(`[data-square="${sq}"]`)?.classList.add('traced');
    const c=d.choice,s=d.search,facts=[['To move',sideName(d.position.toMove)],['Phase',PHASES[d.position.phase]],['Turns without progress',num(d.position.noProgressPly)],['Times this position occurred',num(d.position.timesSeen)],
      ...(move?[['Move played',moveName(c.actualActionId)]]:[]),
      ...(jev?[['Jev\'s proposal, search score included',moveName(c.jevProposalActionId)],['Highest rated by Jev alone',moves(c.modelOnlyActionIds)],['Search\'s own choice',moveName(c.searchBaselineActionId)],['Jev changed the search\'s choice',yes(c.changedFromBaseline)],['Search points given up',num(c.searchPointsGivenUp)],['Lead over the second move',num(c.utilityMargin)],['Model asked for',d.model.requested??'—'],['Model that answered',d.model.reported??'—']]:[]),
      ...(s?[['Search depth',num(s.completedDepth)],['Positions searched',num(s.searchedNodes)],['Search budget used up',yes(s.budgetExhausted)],['Legal moves not compared',moves(d.notCompared)]]:[['Legal moves',move?num(d.legalActions.length):'—']]),
      ...(d.source==='human'?[['Time taken, breaks included',ms(d.timing.turnMs)]]:[['Whole decision',ms(d.timing.totalMs)],...(jev?[['Waiting for Jev',ms(d.timing.providerMs)]]:[]),['Search time',ms(d.timing.searchMs)]]),
      ...(d.after?[['Change in the board score, from this turn alone',num(d.after.positionSwing)]]:[]),...(d.failureCode?[['Failure',attemptName(d.failureCode)]]:[]),
      ['Game result',(o=>!o?'Not finished':o.winner===null?reason(o.reason):`${sideName(o.winner)} won · ${reason(o.reason)}`)(source.replay.outcome)],['Recorded',day(Date.parse(d.at))]];
    table($('log-facts'),['Fact','Value'],facts);
    const mean=list=>{const v=list.map(a=>a.confidence).filter(Number.isFinite);return v.length?v.reduce((a,b)=>a+b,0)/v.length:null;},top=new Set(c.modelOnlyActionIds||[]);
    table($('candidate-table'),['Rank','Shown','Move','Notes','Search','Jev Δ','Total','Certainty','Promotion','Mobility','Support','Trap','Expected line'],d.candidates.map(x=>({selected:x.selected,cells:[x.rank,num(x.shown),`${x.selected?'✓ ':''}${moveName(x.actionId)}`,[x.selected&&'played',x.searchBaseline&&'search\'s choice',top.has(x.actionId)&&'highest rated by Jev'].filter(Boolean).join(', ')||'—',num(x.tacticalScore),num(x.adjustment),num(x.utility),share(mean(x.answers)),...FACTORS.map(f=>{const a=x.answers.find(y=>y.factor===f);return num(a?.score??a?.noul,2);}),x.principalVariation.map(moveName).join(' → ')||'—']})));
    $('answers-block').hidden=!jev;$('attempts-block').hidden=!d.attempts.length;
    const pick=$('answer-move');pick.replaceChildren(...d.candidates.map(x=>{const o=element('option',`${moveName(x.actionId)}${x.selected?' · played':''}`);o.value=x.actionId;return o;}));if(d.candidates.length)pick.value=d.candidates.find(x=>x.selected)?.actionId??d.candidates[0].actionId;drawAnswers();
    table($('attempt-table'),['Try','Outcome','HTTP','Time','Input tokens','Output tokens'],d.attempts.map(a=>[num(a.attempt),attemptName(a.status),a.httpStatus===null?'—':String(a.httpStatus),ms(a.latencyMs),num(a.inputTokens),num(a.outputTokens)]));
    $('raw-decision').textContent=JSON.stringify(d,null,2);drawFlag();
  }
  function drawAnswers(){
    const x=detail?.candidates.find(c=>c.actionId===$('answer-move').value);
    $('answer-note').textContent=!detail||detail.source!=='jev'?'':`${detail.questionsRecorded?'Wording exactly as sent to Jev.':'The wording is not available for this turn. The answers are.'} Jev gives ratings, not reasons.`;
    table($('answer-table'),['Factor','Question','Rating','Certainty','Chance of each answer','Spread (bits)'],(x?.answers||[]).map(a=>[a.factor,a.question?.instructions??'Not recorded',a.type==='noul'?`${num(a.noul,2)} from 0 to 1`:`${num(a.score,2)} from 0 to 4`,a.type==='noul'?'None given for this kind':share(a.confidence),
      a.probabilities?Object.entries(a.probabilities).map(([k,p])=>`${a.legend?.[k]??a.question?.criteria?.[k]??k}: ${share(p)}`).join(' · '):a.type==='noul'&&a.question?.criteria?`1 means: ${a.question.criteria.true}. 0 means: ${a.question.criteria.false}.`:'Not recorded',num(a.entropyBits,2)]));
  }
  /* ---- Flag and evidence: started by the player, kept on this device, never sent ---- */
  function drawFlag(){
    const can=detail.source==='jev'&&source.kind==='server'&&!!source.id;$('flag-form').hidden=!can;hideEvidence();$('flag-state').textContent='';
    $('flag-why').textContent=can?'Say which move was better and why. You can check the file before you download it.':detail.source!=='jev'?'Jev did not decide this turn, so there is nothing to report about it.':source.kind==='file'?'An imported file cannot be checked against the server, so it cannot be used as evidence.':'Only games recorded by the server can be used as evidence.';
    if(!can)return;
    const saved=flags().find(f=>f.key===flagKey(source.id,detail.seq)),options=detail.legalActions.filter(a=>a.actionId!==detail.choice.actualActionId);
    $('flag-move').replaceChildren(...options.map(a=>{const o=element('option',moveName(a.actionId));o.value=a.actionId;return o;}));
    if(options.length)$('flag-move').value=options.some(a=>a.actionId===saved?.expectedActionId)?saved.expectedActionId:options[0].actionId;
    $('flag-reason').value=typeof saved?.reason==='string'?saved.reason:'';$('flag-remove').hidden=!saved;$('flag-save').textContent=saved?'Update flag':'Flag on this device';
  }
  function hideEvidence(){evidence=null;$('evidence-review').hidden=true;$('evidence-json').textContent='';}
  function keepFlag(remove=false){
    if(!detail||!source?.id)return;picked=true;const key=flagKey(source.id,detail.seq),rest=flags().filter(f=>f.key!==key);
    const ok=writeFlags(remove?rest:[{key,matchId:source.id,seq:detail.seq,expectedActionId:$('flag-move').value,reason:$('flag-reason').value.trim(),at:Date.now()},...rest].slice(0,200));
    drawLog();$('flag-remove').hidden=remove||!ok;$('flag-save').textContent=remove||!ok?'Flag on this device':'Update flag';$('flag-state').textContent=ok?remove?'Flag removed.':'Flagged on this device only.':'This browser blocks storage, so the flag was not kept. You can still review the file.';
  }
  async function review(){
    if(!detail||!source?.id)return;const from=detail,body={seq:detail.seq,expectedActionId:$('flag-move').value,reason:$('flag-reason').value};hideEvidence();
    if(!body.reason.trim()){$('flag-state').textContent='Say in a few words why that move is better.';$('flag-reason').focus();return;}
    $('flag-state').textContent='Preparing the file…';
    try{const file=await api(`/api/matches/${source.id}/evidence`,body);if(detail!==from)return;evidence=file;$('evidence-json').textContent=JSON.stringify(file,null,2);$('evidence-review').hidden=false;
      const n=file.report.reasonPartsRemoved;$('flag-state').textContent=n?`${n} part${n===1?'':'s'} of your reason looked private and ${n===1?'was':'were'} removed.`:'';$('evidence-title').focus();
    }catch(error){if(detail===from)$('flag-state').textContent=error.message;}
  }
  function download(){
    if(!evidence)return;const url=URL.createObjectURL(new Blob([JSON.stringify(evidence,null,2)],{type:'application/json'})),link=element('a');
    link.href=url;link.download=`jagged-typecheckers-${evidence.reference}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('flag-state').textContent='Downloaded. Nothing was sent.';
  }
  const moveBy=step=>{const list=visible(),next=list[list.findIndex(r=>r.seq===shown)+step];if(next){picked=true;showTurn(next.seq);}};
  const onChange=(ids,run)=>{for(const id of ids)$(id).onchange=run;};
  onChange(['scope','range','difficulty','side','result','opponent','mode'].map(n=>`report-${n}`),loadSummary);
  onChange(['players-range','players-difficulty','players-sort','players-name'],()=>loadPlayers());$('leaderboard-scope').addEventListener('change',()=>loadPlayers()); // game.js reloads the ranking on the same change
  onChange(['range','difficulty','opponent','mode','side','result','sort'].map(n=>`history-${n}`),()=>loadMatches());
  for(const id of ['report-filters','player-filters','history-filters'])$(id).onsubmit=event=>{event.preventDefault();if(id==='player-filters')loadPlayers();};
  $('players-more').onclick=()=>loadPlayers(true);$('player-close').onclick=()=>{$('player-detail').hidden=true;};$('history-more').onclick=()=>loadMatches(true);$('refresh-history').onclick=()=>loadMatches();
  $('log-filter').onchange=()=>{picked=false;drawLog();};$('decision-select').onchange=()=>{picked=true;showTurn(Number($('decision-select').value));};$('log-prev').onclick=()=>moveBy(-1);$('log-next').onclick=()=>moveBy(1);$('answer-move').onchange=drawAnswers;$('log-replay').onclick=()=>{if(shown){showReplay(shown);$('replay-tab').focus();}};
  $('flag-save').onclick=()=>keepFlag();$('flag-remove').onclick=()=>keepFlag(true);$('flag-form').onsubmit=event=>{event.preventDefault();review();};$('evidence-download').onclick=download;$('flag-move').onchange=$('flag-reason').oninput=()=>{picked=true;hideEvidence();$('flag-state').textContent='';};
  const openTab=tab=>{tabOpen=tab;({record:loadSummary,leaderboard:()=>loadPlayers(),history:()=>loadMatches(),decisions:loadLog})[tab]?.();};
  return {
    /** Called each time a report tab is shown. */
    open:openTab,denyPlayers,
    /** Called when the open match gains a turn or is swapped. Reads nothing while Reports is not on screen. */
    matchChanged(){
      const now=subject(),id=now?.replay.manifest.matchId??null,started=id!==lastMatch;lastMatch=id;if($('reports-view').hidden)return;
      if(tabOpen==='decisions')loadLog();else if(started&&now?.id&&['record','history'].includes(tabOpen))openTab(tabOpen);
    }
  };
}
