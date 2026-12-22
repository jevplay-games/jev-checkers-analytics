// The per-turn Jev log. One builder serves the browser (practice and imported records) and the Worker (owned server
// matches), so both describe a turn the same way. It only reads what the record holds: a value the record lacks is
// null and named in `missing`, never estimated. It copies named fields, so unknown evidence keys are dropped.
import { createInitialState,getLegalActions,applyAction,positionKey,isKing } from '../games/checkers/rules.js';
import { features,evaluate } from '../games/checkers/strategy.js';
export const TURN_LOG_VERSION='turn-log-1.0.0';
export const FACTORS=['promotion','mobility','support','trap'];
export const ATTRIBUTION={
  jev:'Jev rated these moves. The app added those ratings to its own search score and played the highest total, so the search shares responsibility for the move.',
  forced:'The rules or an immediate win decided this move. Jev was not asked.',
  local:'Local search chose this move. No model was called. This is not a Jev decision.',
  human:'The player chose this move.',
  system:'The server recorded this. No move was made.',
  unknown:'The record does not say who chose this move, so it is not attributed to Jev.'};
const finite=v=>Number.isFinite(v)?v:null,text=v=>typeof v==='string'?v:null,bool=v=>typeof v==='boolean'?v:null;
const squares=v=>Array.isArray(v)?v.filter(Number.isSafeInteger):null,list=v=>Array.isArray(v)?v:[];
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
export function sourceOf(event){
  if(event.actor==='human')return 'human';if(event.actor==='system')return 'system';
  return ['jev','forced','local'].includes(event.evidence?.source)?event.evidence.source:'unknown';
}
const pickAttempt=a=>({attempt:finite(a?.attempt),status:text(a?.status),httpStatus:finite(a?.httpStatus),latencyMs:finite(a?.latencyMs),
  inputTokens:finite(a?.usage?.input_tokens),outputTokens:finite(a?.usage?.output_tokens)});
const pickAction=a=>({actionId:a.id,path:a.path,captured:a.captured,promotes:a.promotes});
const FEATURE_KEYS=['men','kings','material','advancement','mobility','center','support','edge','backRank','nearPromotion','captureActions','maxCapture'];
function pickFeatures(f){if(!f)return null;const side=s=>Object.fromEntries(FEATURE_KEYS.map(k=>[k,finite(f[s]?.[k])]));return {red:side('red'),white:side('white'),pieceCount:finite(f.pieceCount),phase:text(f.phase)};}
const scoreAnswers=e=>Object.values(e.answers||{}).filter(a=>a?.type==='score'&&Number.isFinite(a.confidence));
export function entropyBits(probabilities){const p=Object.values(probabilities||{}).filter(Number.isFinite);return p.length?Math.abs(p.filter(x=>x>0).reduce((s,x)=>s-x*Math.log2(x),0)):null;}
/** The order Jev saw the moves in. Recorded with the request; older or exported records can rebuild it from the search scores. */
export function presentedOrder(evidence,request){
  const asked=list(request?.state?.candidates).map(c=>c?.actionId);
  if(asked.length&&asked.every(a=>typeof a==='string'))return {ids:asked,from:'recorded_request'};
  const c=list(evidence.candidates);
  if(!c.length||!c.every(x=>typeof x.actionId==='string'&&Number.isFinite(x.tacticalScore)))return {ids:null,from:null};
  const ids=[...c].sort((a,b)=>b.tacticalScore-a.tacticalScore||(a.actionId<b.actionId?-1:1)).map(x=>x.actionId);
  // Trust the rebuilt order only when every recorded answer lands on the move that carries the same rating.
  const byId=new Map(c.map(x=>[x.actionId,x]));
  for(const [key,a] of Object.entries(evidence.answers||{})){const m=/^c(\d+)_(\w+)$/.exec(key),value=a?.type==='noul'?a.noul:a?.score;if(!m||byId.get(ids[m[1]])?.factors?.[m[2]]!==value)return {ids:null,from:null};}
  return {ids,from:'rebuilt_from_search_scores'};
}
function candidateAnswers(evidence,request,index){
  if(index<0)return [];
  return FACTORS.flatMap(factor=>{
    const key=`c${index}_${factor}`,a=evidence.answers?.[key],q=request?.questions?.[key];if(!a&&!q)return [];
    return [{factor,type:text(a?.type??q?.type),
      question:q?{instructions:text(q.instructions),criteria:Array.isArray(q.criteria)?q.criteria.map(text):q.criteria?{true:text(q.criteria.true),false:text(q.criteria.false)}:null}:null,
      score:a?.type==='score'?finite(a.score):null,noul:a?.type==='noul'?finite(a.noul):null,confidence:a?.type==='score'?finite(a.confidence):null,
      probabilities:a?.probabilities?Object.fromEntries(Object.entries(a.probabilities).filter(([k,v])=>/^\d$/.test(k)&&Number.isFinite(v))):null,
      legend:a?.legend?Object.fromEntries(Object.entries(a.legend).filter(([k,v])=>/^\d$/.test(k)&&typeof v==='string')):null,
      entropyBits:a?.probabilities?entropyBits(a.probabilities):null}];
  });
}
function choiceOf(event,e,source){
  const c=list(e.candidates),actual=event.action?.id??null,scores=c.map(x=>x.tacticalScore).filter(Number.isFinite),chosen=c.find(x=>x.actionId===actual);
  const top=Math.max(...c.map(x=>Number.isFinite(x.adjustment)?x.adjustment:-Infinity)),asked=source==='jev';
  return {actualActionId:actual,
    // Jev never names a move here: it rates each one. Its proposal is the move those ratings put first once the search score is added.
    jevProposalActionId:asked?c[0]?.actionId??null:null,
    modelOnlyActionIds:asked&&Number.isFinite(top)?c.filter(x=>x.adjustment===top).map(x=>x.actionId):null,
    searchBaselineActionId:text(e.baselineActionId),changedFromBaseline:asked?bool(e.changedFromBaseline):null,
    searchPointsGivenUp:asked&&chosen&&scores.length===c.length&&Number.isFinite(chosen.tacticalScore)?Math.max(0,Math.max(...scores)-chosen.tacticalScore):null,
    utilityMargin:asked&&c.length>1&&Number.isFinite(c[0].utility)&&Number.isFinite(c[1].utility)?c[0].utility-c[1].utility:null};
}
function missingFrom(event,e,source,order,request){
  if(source==='human'||source==='system')return Number.isFinite(event.turnMs)?[]:['turn time'];
  const need=[['decision time',e.totalMs],['search time',e.searchMs],['search depth',e.completedDepth]].filter(([,v])=>!Number.isFinite(v)).map(([n])=>n);
  if(!list(e.candidates).length)need.push('move comparison');
  if(source==='jev'){
    if(!text(e.model))need.push('model version');if(!Object.keys(e.answers||{}).length)need.push('Jev answers');
    else if(!scoreAnswers(e).length)need.push('answer confidence');
    if(!list(e.attempts).length)need.push('provider attempts');if(!Number.isFinite(e.providerMs))need.push('provider time');
    if(!Number.isFinite(e.usage?.input_tokens))need.push('token usage');if(!order.ids)need.push('order the moves were shown in');
    if(request===null)need.push('question wording');
  }
  if(source==='unknown')need.push('who chose the move');
  return need;
}
/** Rebuilds the position before every event. Throws if the record does not follow the rules. */
export function* walk(replay){
  let state=replay.manifest.initialState||createInitialState();
  for(const event of replay.events){const before=state;if(event.kind==='move')state=applyAction(state,event.action.id);yield {event,before,after:state};}
}
/** One light row per recorded event. `request` detail is left out here: ask for a single turn to see it. */
export function turnList(replay){
  const rows=[];
  for(const {event,before,after} of walk(replay)){
    const e=event.evidence||{},source=sourceOf(event),choice=choiceOf(event,e,source),order=presentedOrder(e),attempts=list(e.attempts),conf=scoreAnswers(e).map(a=>a.confidence);
    const at=order.ids?order.ids.indexOf(event.action?.id):-1,own=at<0?[]:candidateAnswers(e,null,at).map(a=>a.confidence).filter(Number.isFinite);
    rows.push({seq:event.seq,at:text(event.at),kind:event.kind,actor:event.actor,source,side:before.toMove,ply:before.ply,phase:features(before).phase,
      actionId:event.action?.id??null,captures:list(event.action?.captured).length,promotes:!!event.action?.promotes,forcedReason:source==='forced'?text(e.reason):null,
      model:text(e.model),confidence:source==='jev'?mean(conf):null,lowestConfidence:source==='jev'&&conf.length?Math.min(...conf):null,chosenMoveConfidence:source==='jev'?mean(own):null,
      changedFromBaseline:choice.changedFromBaseline,searchPointsGivenUp:choice.searchPointsGivenUp,utilityMargin:choice.utilityMargin,
      legalCount:event.kind==='move'?getLegalActions(before).length:null,turnMs:finite(event.turnMs),totalMs:finite(e.totalMs),providerMs:finite(e.providerMs),
      attempts:source==='jev'||source==='system'?attempts.length:null,failedAttempts:source==='jev'||source==='system'?attempts.filter(a=>a?.status!=='ok').length:null,
      failureCode:text(e.failureCode)??(event.kind==='service_failure'?text(e.code):null),
      positionSwing:event.kind==='move'?evaluate(after,before.toMove)-evaluate(before,before.toMove):null,missing:missingFrom(event,e,source,order)});
  }
  return rows;
}
/** Everything recorded about one event. `request` is the provider request the caller has checked against the recorded hash, or null. */
export function turnDetail(replay,seq,request=null){
  for(const {event,before,after} of walk(replay)){
    if(event.seq!==seq)continue;
    const e=event.evidence||{},source=sourceOf(event),order=presentedOrder(e,request),choice=choiceOf(event,e,source),profile=replay.manifest.profile||{};
    const legal=event.kind==='move'?getLegalActions(before):[],shortlisted=new Set(list(e.candidates).map(c=>c.actionId));
    return {seq,at:text(event.at),kind:event.kind,actor:event.actor,source,attribution:ATTRIBUTION[source],
      forcedReason:source==='forced'?text(e.reason):null,failureCode:text(e.failureCode)??(event.kind==='service_failure'?text(e.code):null),
      position:{board:before.board,toMove:before.toMove,ply:before.ply,noProgressPly:before.noProgressPly,timesSeen:before.repetitions?.[positionKey(before)]??null,phase:features(before).phase},
      after:event.kind==='move'?{board:after.board,positionSwing:evaluate(after,before.toMove)-evaluate(before,before.toMove)}:null,
      movedKing:event.kind==='move'?isKing(before.board[event.action.path[0]-1]):null,
      legalActions:legal.map(pickAction),notCompared:list(e.candidates).length?legal.map(a=>a.id).filter(a=>!shortlisted.has(a)):null,
      presentedOrder:order.ids,presentedOrderFrom:order.from,
      candidates:list(e.candidates).map((c,i)=>{const shown=order.ids?order.ids.indexOf(c.actionId):-1;return {rank:i+1,shown:shown<0?null:shown+1,actionId:text(c.actionId),path:squares(c.path),captured:squares(c.captured),promotes:bool(c.promotes),
        selected:c.actionId===event.action?.id,searchBaseline:c.actionId===e.baselineActionId,tacticalScore:finite(c.tacticalScore),adjustment:source==='jev'?finite(c.adjustment):null,utility:finite(c.utility),
        principalVariation:list(c.principalVariation).filter(x=>typeof x==='string'),afterBoard:squares(c.afterBoard),frontierBoard:squares(c.frontierBoard),features:pickFeatures(c.features),
        answers:source==='jev'?candidateAnswers(e,request,shown):[]};}),
      choice,model:{requested:source==='jev'?text(request?.model)??text(profile.model):null,reported:source==='jev'?text(e.model):null},
      profile:{version:text(profile.version),difficulty:text(profile.difficulty),rubricVersion:text(profile.rubricVersion),factors:list(profile.factors).filter(f=>FACTORS.includes(f)),
        weights:Object.fromEntries(FACTORS.map(f=>[f,finite(profile.weights?.[f])])),depth:finite(profile.depth),nodes:finite(profile.nodes),candidates:finite(profile.candidates)},
      rulesVersion:text(before.rulesVersion),engineVersion:text(before.engineVersion),
      search:source==='human'||source==='system'?null:{completedDepth:finite(e.completedDepth),searchedNodes:finite(e.searchedNodes),cutoffs:finite(e.cutoffs),budgetExhausted:bool(e.budgetExhausted),
        legalCount:finite(e.legalCount),evaluatedCount:finite(e.evaluatedCount),prunedCount:finite(e.prunedCount),excludedImmediateLosses:finite(e.excludedImmediateLosses)},
      timing:{turnMs:finite(event.turnMs),totalMs:finite(e.totalMs),providerMs:source==='jev'||source==='system'?finite(e.providerMs):null,searchMs:finite(e.searchMs)},
      attempts:list(e.attempts).map(pickAttempt),questionCount:source==='jev'?finite(e.questionCount):null,requestBytes:source==='jev'?finite(e.requestBytes):null,
      questionsRecorded:!!request,hashes:{before:text(event.preHash),after:text(event.postHash),event:text(event.eventHash),request:text(e.requestHash)},
      missing:missingFrom(event,e,source,order,request)};
  }
  return null;
}
/** Provider work that no recorded turn used: a crash, an expired lease or a late answer. */
export function uncommittedCalls(replay,operations){
  const used=new Set(replay.events.map(e=>e.evidence?.decisionId).filter(Boolean)),groups=new Map();
  for(const op of operations){
    const id=op.decisionId;if(!id||used.has(id))continue;
    if(!groups.has(id))groups.set(id,{at:finite(op.at),attempts:[],discarded:false});
    const g=groups.get(id);if(op.kind==='stale_decision_discarded')g.discarded=true;else if(op.attempt)g.attempts.push(pickAttempt(op.attempt));
  }
  return [...groups.values()];
}
