// Builds the "Jagged" evidence file a player can download about one Jev decision. Nothing is stored or sent.
// The file is assembled field by field from the allowlist below. It never copies a record, an operation or a provider
// response, so a field added to those later stays out until someone adds it here on purpose.
import { sha256 } from '../public/lib/audit.js';
import { FACTORS } from '../public/lib/turn-log.js';
import { assert } from './util.js';
export const EVIDENCE_SCHEMA='jevplay.jagged-evidence',EVIDENCE_VERSION=1,REASON_LIMIT=1000;
const ACTION=/^[mj]:\d\d(?:[-x]\d\d){1,12}$/,CODE=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;
const num=v=>Number.isFinite(v)?v:null,flag=v=>typeof v==='boolean'?v:null,code=v=>typeof v==='string'&&CODE.test(v)?v:null;
const action=v=>typeof v==='string'&&ACTION.test(v)?v:null,actions=v=>Array.isArray(v)?v.map(action).filter(Boolean):null;
const squares=v=>Array.isArray(v)?v.filter(n=>Number.isSafeInteger(n)&&n>=1&&n<=32):null;
const board=v=>Array.isArray(v)&&v.length===32&&v.every(p=>Number.isInteger(p)&&p>=0&&p<=4)?[...v]:null;
const SIDE_FEATURES=['men','kings','material','advancement','mobility','center','support','edge','backRank','nearPromotion','captureActions','maxCapture'];
const sideFeatures=f=>Object.fromEntries(SIDE_FEATURES.map(k=>[k,num(f?.[k])]));
// Free text is the one place a player could paste something private, so likely identifiers are cut before review.
const PRIVATE=[/\bhttps?:\/\/\S+/gi,/\bwww\.\S+/gi,/\bdiscord(?:app)?\.(?:gg|com)\S*/gi,/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g,/<[@#&!:][^>]*>/g,/(?:^|(?<=\s))@[\w.]{2,40}/g,
  /\b(?:bearer|bot)\s+[\w.~+/=-]{8,}/gi,/\b(?:api[_ -]?key|token|secret|password|passwd|cookie)\b\s*[:=]\s*\S+/gi,/\b(?:sk|pk|ghp|gho|xox[a-z])[-_][\w-]{8,}/gi,
  /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi,/\b(?=[\w-]*[A-Za-z])(?=[\w-]*\d)[\w-]{24,}(?:\.[\w-]{6,})*\b/g,/\b\d{9,}\b/g,/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\+\d[\d\s().-]{7,}\d/g,/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g];
export function cleanReason(raw,names=[]){
  let text=raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]+/gu,' ').replace(/\s+/g,' ').trim(),removed=0;
  const cut=pattern=>{text=text.replace(pattern,()=>{removed++;return '[removed]';});};
  PRIVATE.forEach(cut);
  for(const name of names)if(typeof name==='string'&&name.trim().length>=3)cut(new RegExp(name.normalize('NFKC').trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'));
  return {text,removed};
}
function answer(a){
  const q=a.question,levels=a.probabilities&&Object.fromEntries(Object.entries(a.probabilities).filter(([k,v])=>/^[0-4]$/.test(k)&&Number.isFinite(v)));
  return {factor:FACTORS.includes(a.factor)?a.factor:null,type:['score','noul'].includes(a.type)?a.type:null,
    // Wording comes only from a request whose hash matches the one sealed in the match record: exactly what the app sent.
    question:q?{instructions:q.instructions,criteria:q.criteria}:null,
    score:num(a.score),noul:num(a.noul),confidence:num(a.confidence),probabilities:levels||null,entropyBits:num(a.entropyBits)};
}
/** `detail` comes from turnDetail() on the authoritative record. Everything else is named here. */
export async function buildEvidence({detail,match,expectedActionId,reason,names=[],generatedAt=new Date()}){
  const why={human:'That was your own move.',forced:'Jev was not asked about this move: the rules or an immediate win decided it.',local:'Local search chose this move, not Jev.',system:'No move was made here, so there is no Jev decision to report.',unknown:'The record does not show that Jev made this decision.'};
  assert(detail&&detail.kind==='move'&&detail.source==='jev',422,why[detail?.source]||'There is no Jev decision to report here.','not_a_jev_decision');
  const legal=detail.legalActions.map(a=>a.actionId);
  assert(legal.includes(expectedActionId),422,'Pick a better move from the legal moves in this position.');
  assert(expectedActionId!==detail.choice.actualActionId,422,'Pick a different move from the one that was played.');
  const cleaned=cleanReason(reason,names);assert(cleaned.text.replaceAll('[removed]','').trim().length>=3,400,'Say in a few words why that move is better.');
  const p=detail.position,ranked=detail.candidates.find(c=>c.actionId===expectedActionId),winner=match.outcome?.winner;
  return {schema:EVIDENCE_SCHEMA,schemaVersion:EVIDENCE_VERSION,label:'Jagged',game:'typecheckers',ruleset:'American checkers, 8x8',
    generatedAt:generatedAt.toISOString(),reference:(await sha256(`${match.id}:${detail.seq}`)).slice(0,16),
    note:'Written by a player about one recorded Jev decision. The better move is the player\'s opinion, not a solved result.',
    report:{playedActionId:action(detail.choice.actualActionId),expectedActionId:action(expectedActionId),expectedMoveWasCompared:!!ranked,expectedMoveRank:num(ranked?.rank),
      reason:cleaned.text,reasonPartsRemoved:cleaned.removed},
    attribution:detail.attribution,
    decision:{decidedAt:typeof detail.at==='string'&&Number.isFinite(Date.parse(detail.at))?`${new Date(detail.at).toISOString().slice(0,16)}Z`:null,
      model:{requested:code(detail.model.requested),reported:code(detail.model.reported)},
      profile:{version:code(detail.profile.version),difficulty:code(detail.profile.difficulty),rubricVersion:code(detail.profile.rubricVersion),factors:detail.profile.factors.filter(f=>FACTORS.includes(f)),
        weights:Object.fromEntries(FACTORS.map(f=>[f,num(detail.profile.weights[f])])),depth:num(detail.profile.depth),nodes:num(detail.profile.nodes),candidates:num(detail.profile.candidates)},
      rulesVersion:code(detail.rulesVersion),engineVersion:code(detail.engineVersion),
      position:{numbering:'Squares 1-32, row by row. 0 empty, 1 red man, 2 red king, 3 white man, 4 white king.',board:board(p.board),jevSide:['red','white'].includes(p.toMove)?p.toMove:null,
        ply:num(p.ply),noProgressPly:num(p.noProgressPly),timesSeen:num(p.timesSeen),phase:code(p.phase)},
      legalActionIds:actions(legal),shownOrder:actions(detail.presentedOrder),shownOrderFrom:code(detail.presentedOrderFrom),notComparedActionIds:actions(detail.notCompared),
      candidates:detail.candidates.map(c=>({rank:num(c.rank),shown:num(c.shown),actionId:action(c.actionId),path:squares(c.path),captured:squares(c.captured),promotes:flag(c.promotes),selected:flag(c.selected),searchBaseline:flag(c.searchBaseline),
        searchScore:num(c.tacticalScore),jevAdjustment:num(c.adjustment),total:num(c.utility),searchLine:actions(c.principalVariation),boardAfter:board(c.afterBoard),searchFrontierBoard:board(c.frontierBoard),
        features:c.features?{red:sideFeatures(c.features.red),white:sideFeatures(c.features.white),pieceCount:num(c.features.pieceCount),phase:code(c.features.phase)}:null,answers:c.answers.map(answer)})),
      choice:{playedActionId:action(detail.choice.actualActionId),jevProposalActionId:action(detail.choice.jevProposalActionId),highestJevRatingActionIds:actions(detail.choice.modelOnlyActionIds),
        searchBaselineActionId:action(detail.choice.searchBaselineActionId),jevChangedTheSearchChoice:flag(detail.choice.changedFromBaseline),searchPointsGivenUp:num(detail.choice.searchPointsGivenUp),totalMargin:num(detail.choice.utilityMargin)},
      search:{completedDepth:num(detail.search?.completedDepth),searchedNodes:num(detail.search?.searchedNodes),budgetExhausted:flag(detail.search?.budgetExhausted),legalCount:num(detail.search?.legalCount),comparedCount:num(detail.search?.evaluatedCount)},
      timing:{totalMs:num(detail.timing.totalMs),providerMs:num(detail.timing.providerMs),searchMs:num(detail.timing.searchMs)},
      attempts:detail.attempts.map(a=>({attempt:num(a.attempt),status:code(a.status),httpStatus:num(a.httpStatus),latencyMs:num(a.latencyMs),inputTokens:num(a.inputTokens),outputTokens:num(a.outputTokens)})),
      questionCount:num(detail.questionCount),requestSha256:/^[a-f0-9]{64}$/.test(detail.hashes.request??'')?detail.hashes.request:null},
    game_result:{finished:!!match.outcome,winner:!match.outcome?null:winner===null?'none':winner===p.toMove?'jev':'player',reason:code(match.outcome?.reason),officiallyScored:!!match.eligible},
    missing:detail.missing.filter(m=>typeof m==='string'&&/^[A-Za-z ]{3,60}$/.test(m)),
    limits:['Search scores are heuristic and stop at the search depth. They are not proven results.','Jev confidence is not a chance of winning.','Jev gave ratings only. It recorded no reasoning, so none is shown.']};
}
