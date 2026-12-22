// The real page script against the real Worker handler and database, with the provider stubbed: what a visitor meets on
// opening the page. Layout and native input still need the Playwright specs in tests/browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { until } from './page-dom.js';
import { visitor,legal,playable,turns,movesOne } from './visitor.js';
const saved=v=>JSON.parse(v.localStorage.getItem('jev-typecheckers-active')??'null');

test('a new guest can move at once: one casual match, no provider call until they move, and a reload rejoins it',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);
  assert.equal(v.starts().length,1);assert.equal(v.starts()[0].body.mode,'casual');assert.equal(v.provider,0,'opening the page never calls Jev');
  assert.equal(page.$('notice').hidden,true);assert.equal(page.text('opponent-name'),'Jev + tactical search');
  await movesOne(page);
  const again=await v.open();await playable(again);await until(()=>turns(again)===2,'the recorded moves');assert.equal((await v.matches()).length,1);
});
test('a signed-in player is never entered into a ranked match by opening the page',async t=>{
  const v=await visitor(t,{DISCORD_APPLICATION_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.signIn();
  const page=await v.open();await playable(page);
  assert.equal(page.$('mode').querySelector('[value=ranked]').disabled,false,'ranked stays available');
  assert.deepEqual(await v.matches(),[{mode:'casual',opponent:'jev',status:'human_turn'}]);assert.equal(v.provider,0);
});
test('once the daily match limit is used up a new guest gets labeled local practice, not a dead board',async t=>{
  const v=await visitor(t,{GLOBAL_DAILY_MATCH_LIMIT:'1'});await playable(await v.open());v.cookie='';
  const page=await v.open();await playable(page);
  assert.equal(page.text('opponent-name'),'Local search opponent');assert.equal(page.text('mode-badge'),'PRACTICE');assert.match(page.text('notice'),/Usage limit reached.*local practice, not Jev/);
  await movesOne(page);assert.equal(v.provider,0);
  const again=await v.open();await playable(again);await until(()=>turns(again)===2,'the practice game');
});
test('a start whose answer was lost rejoins the match it created',async t=>{
  const v=await visitor(t);v.intercept=async(path,init)=>{if(path!=='/api/matches')return null;v.intercept=null;await v.serve(path,init);throw new TypeError('Failed to fetch');};
  const page=await v.open();await playable(page);assert.equal(page.text('opponent-name'),'Jev + tactical search');assert.equal((await v.matches()).length,1);await movesOne(page);
});
test('a start with an unknown outcome that cannot be checked is left alone',async t=>{
  const v=await visitor(t);let down=0;v.intercept=async path=>{if(path==='/api/matches'||down){down++;throw new TypeError('Failed to fetch');}};
  const page=await v.open();await until(()=>down===2&&!page.$('notice').hidden,'the failure to be shown');await new Promise(r=>setTimeout(r,50));
  assert.equal(page.text('turn-status'),'Start a game to play.');assert.equal(saved(v),null);
});
test('a saved server match that cannot be read is not replaced, and Resume picks it up',async t=>{
  const v=await visitor(t);await playable(await v.open());
  v.intercept=path=>/^\/api\/matches\/[^/]+$/.test(path)?Response.json({error:'Internal server error'},{status:500}):null;
  const page=await v.open();await until(()=>!page.$('notice').hidden,'the failure to be shown');
  assert.equal(v.starts().length,1);assert.equal(saved(v),null);assert.equal(page.$('resume').hidden,false);
  v.intercept=null;page.$('resume').click();await playable(page);await movesOne(page);
});
test('a server match in progress is rejoined ahead of an older local game',async t=>{
  const v=await visitor(t);v.intercept=()=>Response.json({error:'x'},{status:503});
  let page=await v.open();await playable(page);await movesOne(page);assert.equal(page.text('opponent-name'),'Local search opponent');const local=v.localStorage.getItem('jev-typecheckers-active');
  v.intercept=null;page=await v.open();await playable(page);await until(()=>turns(page)===2,'the local game, with no server match to rejoin');assert.equal(v.starts().length,0);
  page.$('new-game').click();await until(()=>page.text('opponent-name')==='Jev + tactical search'&&legal(page).length,'the Jev match');
  await until(()=>saved(v)===null,'the replaced local game to be let go');
  v.localStorage.setItem('jev-typecheckers-active',local);
  page=await v.open();await playable(page);assert.equal(page.text('opponent-name'),'Jev + tactical search');assert.equal((await v.matches()).length,1);
});
test('opened outside Discord with a frame id, sign-in gives up instead of waiting for ever, and a late answer does nothing',async()=>{
  let late,authorized=0;globalThis.sdkReady=new Promise(r=>{late=r;});globalThis.sdkAuthorize=()=>{authorized++;};
  const stub='data:text/javascript,export class DiscordSDK{ready(){return globalThis.sdkReady}commands={authorize:globalThis.sdkAuthorize}}';
  const source=(await readFile(new URL('../public/activity.js',import.meta.url),'utf8')).replace('/vendor/discord-embedded-app-sdk.js',stub);
  const {signInWithDiscord}=await import('data:text/javascript,'+encodeURIComponent(source));
  await assert.rejects(signInWithDiscord(async()=>({clientId:'1'}),20),/did not answer/);
  late();await new Promise(r=>setTimeout(r,20));assert.equal(authorized,0);
});
