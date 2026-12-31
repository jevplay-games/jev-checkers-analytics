// The Google Tag Manager loader in a stand-in window, and the events of the real page script against the real Worker handler.
// No Google code runs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { until } from './page-dom.js';
import { visitor,legal,playable,movesOne } from './visitor.js';
import { trackMatch } from '../public/track.js';
const read=path=>readFile(new URL(path,import.meta.url),'utf8'),loader=await read('../public/site-tags.js');
function load(href,referrer=''){
  const scripts=[],window={};
  vm.runInNewContext(loader,{window,URL,URLSearchParams,location:new URL(href),document:{referrer,createElement:()=>({}),head:{append:s=>scripts.push(s.src)}}});
  return {scripts,layer:window.dataLayer&&JSON.parse(JSON.stringify(window.dataLayer.map(x=>x.event||!('0' in x)?x:Array.from(x))))};
}
const KEYS=['content_id','content_type','difficulty','event','export_format','game_name','method','opponent','ranked','result','results_count'];
/** The events so far, without the undefined keys; each must have set every key. */
const sent=()=>globalThis.dataLayer.map(e=>{assert.deepEqual(Object.keys(e).sort(),KEYS);return Object.fromEntries(Object.entries(e).filter(([,v])=>v!==undefined));});
const jev={game_name:'checkers',opponent:'jev',difficulty:'jev',ranked:false};
function watch(t){globalThis.dataLayer=[];t.after(()=>{delete globalThis.dataLayer;});}

test('the loader runs only on the public host and never in a Discord Activity',()=>{
  for(const href of ['http://127.0.0.1:8787/','https://jevplay.games/','https://typecheckers.jevplay.games/','https://checkers.jevplay.games.evil.example/','https://1234567.discordsays.com/','https://checkers.jevplay.games/?frame_id=1'])
    assert.deepEqual(load(href),{scripts:[],layer:undefined},href);
  assert.deepEqual(load('https://checkers.jevplay.games/').scripts,['https://www.googletagmanager.com/gtm.js?id=GTM-PK3C7KPB']);
});
test('consent defaults come first, then the cleaned page, then the container',()=>{
  const {layer}=load('https://checkers.jevplay.games/?launch=secret&utm_source=x&code=1#reports','https://ref.example/a?b=1');
  assert.deepEqual(layer.slice(0,2).map(x=>x.slice(0,2)),[['consent','default'],['consent','default']]);
  for(const [,,c] of layer.slice(0,2))for(const key of ['ad_storage','ad_user_data','ad_personalization'])assert.equal(c[key],'denied');
  assert.equal(layer[0][2].analytics_storage,'granted');assert.equal(layer[0][2].region,undefined);
  assert.equal(layer[1][2].analytics_storage,'denied');assert.equal(new Set(layer[1][2].region).size,32);
  const page={page_location:'https://checkers.jevplay.games/?utm_source=x',page_referrer:'https://ref.example'};
  assert.deepEqual(layer.slice(2,4),[['set',page],page]);assert.equal(layer[4].event,'gtm.js');assert.equal(layer.length,5);
  assert.equal(load('https://checkers.jevplay.games/','https://checkers.jevplay.games/a?b=1#c').layer[3].page_referrer,'https://checkers.jevplay.games/a');
  assert.equal(load('https://checkers.jevplay.games/').layer[3].page_referrer,'');
});
test('the page loads it before the game, and only ordinary pages may reach Google',async t=>{
  const html=await read('../public/index.html');assert(html.indexOf('/site-tags.js')<html.indexOf('/game.js'));assert.equal(html.match(/site-tags\.js/g).length,1);
  const v=await visitor(t),csp=async path=>(await v.serve(path,{headers:{}})).headers.get('content-security-policy');
  v.env.ASSETS={fetch:async()=>new Response('page')};
  const page=await csp('/');assert.match(page,/script-src 'self' https:\/\/www\.googletagmanager\.com;/);
  for(const rule of ["img-src 'self' data:","connect-src 'self'"])assert(page.includes(`${rule} https://www.googletagmanager.com https://*.google-analytics.com;`),rule);
  assert.doesNotMatch(page,/unsafe/);assert.doesNotMatch(await csp('/?frame_id=1'),/google/);
});
test('a match sends one start at the first move and one finish, and a reload repeats neither',async t=>{
  const v=await visitor(t);watch(t);
  let page=await v.open();await playable(page);assert.deepEqual(sent(),[],'an automatic start is not a game');
  await movesOne(page);await movesOne(page);assert.deepEqual(sent(),[{event:'game_start',...jev}]);
  globalThis.dataLayer=[];page=await v.open();await playable(page);assert.deepEqual(sent(),[],'a resumed match has already started');
  page.$('resign').click();await until(()=>/resign/.test(page.text('turn-status')),'the resignation');
  page.$('flip').click();assert.deepEqual(sent(),[{event:'game_finish',...jev,result:'resigned'}]);
  globalThis.dataLayer=[];page=await v.open();await playable(page);assert.deepEqual(sent(),[]);
});
test('a finished practice game is not reported again after a reload',async t=>{
  const v=await visitor(t);v.intercept=()=>Response.json({error:'x'},{status:503});watch(t);
  let page=await v.open();await playable(page);await movesOne(page);page.$('resign').click();
  await until(()=>/resign/.test(page.text('turn-status')),'the resignation');
  const local={...jev,opponent:'local'};assert.deepEqual(sent(),[{event:'game_start',...local},{event:'game_finish',...local,result:'resigned'}]);
  globalThis.dataLayer=[];page=await v.open();await playable(page);assert.deepEqual(sent(),[]);
});
test('a provider failure is a no contest, and carrying on locally is not a second start',async t=>{
  const v=await visitor(t,{FETCH:async()=>new Response('down',{status:400})});watch(t);
  const page=await v.open();await playable(page);const [from,to]=legal(page)[0].textContent.split(/ [–×] /).map(Number);
  for(const sq of [from,to])page.$('board').querySelector(`[data-square="${sq}"]`).click();
  await until(()=>!page.$('continue-local').hidden,'the voided match');
  assert.deepEqual(sent(),[{event:'game_start',...jev},{event:'game_finish',...jev,result:'no_contest'}]);
  page.$('continue-local').click();await playable(page);await movesOne(page);assert.equal(sent().length,2);
});
test('a match first seen finished sends nothing, and one ending before a move is not a finish',t=>{
  watch(t);trackMatch('a',{moved:true,result:'win'});trackMatch('a',{moved:true,result:'win'});
  trackMatch('b',{moved:false});trackMatch('b',{moved:false,result:'resigned'});assert.deepEqual(sent(),[]);
});
test('reports, exports and sign-in are sent once, with nothing left from the event before',async t=>{
  const v=await visitor(t,{DISCORD_APPLICATION_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});watch(t);
  URL.revokeObjectURL??=()=>{};
  const page=await v.open();await playable(page);await movesOne(page);globalThis.dataLayer=[];
  page.$('view-reports').click();page.go('#reports');page.$('view-reports').click();page.$('replay-tab').click();page.$('replay-tab').click();
  page.$('export').click();await until(()=>globalThis.dataLayer.length===3,'the export');
  const report=id=>({event:'select_content',game_name:'checkers',content_type:'report',content_id:id});
  assert.deepEqual(sent(),[report('record'),report('replay'),{event:'export_data',game_name:'checkers',export_format:'zip'}]);
  globalThis.dataLayer=[];page.$('login').click();const {loginSettled}=await import('../public/track.js');
  loginSettled(true);loginSettled(true);assert.deepEqual(sent(),[{event:'login',game_name:'checkers',method:'Discord'}]);
  globalThis.dataLayer=[];page.$('login').click();loginSettled(false);loginSettled(true);assert.deepEqual(sent(),[],'a cancelled sign-in');
});
