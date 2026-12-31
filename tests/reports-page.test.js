// Play and Reports as a visitor uses them: the real page script and server, a stand-in document. Layout, scrolling and
// native focus still need a browser.
import test from 'node:test';import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { until } from './page-dom.js';
import { visitor,legal,playable,turns,movesOne } from './visitor.js';
const rows=(page,id)=>page.$(id).querySelectorAll('tbody tr').map(tr=>tr.children.map(td=>td.textContent));
const shownViews=page=>page.document.querySelectorAll('[data-view]').filter(e=>!e.hidden).map(e=>e.dataset.view);
const logged=(page,text)=>until(()=>!page.$('log-detail').hidden&&page.text('log-title').includes(text),`the log to show ${text}`);
const change=(page,id,value)=>{page.$(id).value=value;page.$(id).dispatch('change');};
const act=(page,id,type='click')=>page.$(id).dispatch(type);

test('Play and Reports are separate views, and leaving Play keeps the match and a half-made move',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await movesOne(page);
  assert.deepEqual([...new Set(shownViews(page))],['play']);assert.equal(page.$('reports-view').hidden,true);assert.equal(page.$('view-play').getAttribute('aria-current'),'page');
  const from=legal(page)[0].textContent.split(/ [–×] /)[0];page.$('board').querySelector(`[data-square="${Number(from)}"]`).click();
  const board=()=>page.$('board').querySelectorAll('button').map(b=>b.getAttribute('aria-label')).join(),before=board();assert.match(before,/selected/);
  page.go('#reports');assert.deepEqual([...new Set(shownViews(page))],['reports']);assert.equal(page.document.querySelectorAll('.arena')[0].hidden,true);assert.equal(page.$('view-reports').getAttribute('aria-current'),'page');assert.equal(page.$('view-play').getAttribute('aria-current'),null);
  assert.equal(page.$('play-turn').hidden,false,'the Play link says it is your turn');await until(()=>!page.$('report-body').hidden,'the summary');
  page.go('#play');assert.equal(board(),before);assert.equal(page.$('reports-view').hidden,true);await movesOne(page).catch(()=>{});assert.equal((await v.matches()).length,1);
});
test('a reply that arrives while Reports is open is on the board when you come back',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);const [from,to]=legal(page)[0].textContent.split(/ [–×] /).map(Number);
  for(const sq of [from,to])page.$('board').querySelector(`[data-square="${sq}"]`).click();page.go('#reports/decisions');
  await until(()=>turns(page)===2,'the reply');await logged(page,'Jev');page.go('#play');await playable(page);assert.equal(turns(page),2);
});
test('the address picks the report, and the skip link stays inside Reports',async t=>{
  const v=await visitor(t),page=await v.open({hash:'#reports/history'});await until(()=>/Showing 1 of 1/.test(page.text('history-state')),'my matches');
  assert.equal(page.$('history-panel').hidden,false);assert.equal(page.$('match-bar').hidden,true);assert.equal(page.$('history-tab').getAttribute('aria-selected'),'true');
  let stopped=false;page.$('skip').dispatch('click',{preventDefault(){stopped=true;}});assert(stopped);assert.equal(page.document.activeElement.id,'reports-title');
  page.$('history-tab').dispatch('keydown',{key:'ArrowRight'});assert.equal(page.document.activeElement.id,'overview-tab');assert.equal(globalThis.location.hash,'#reports/overview');assert.equal(page.$('match-bar').hidden,false);
});
test('summary, players and matches show counts beside every rate, and an empty view says so',async t=>{
  const v=await visitor(t,{DISCORD_APPLICATION_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.signIn();const page=await v.open();await playable(page);await movesOne(page);
  page.go('#reports');await until(()=>/1 of 1/.test(page.text('decision-sample')),'the summary');assert.match(page.text('report-cards'),/Games11 in progress/);assert.match(page.text('report-cards'),/Player wins—0 of 0 finished/);
  assert.match(page.text('decision-cards'),/Jev decisions1/);assert(rows(page,'quality-table').some(r=>r[1]==='jev-1.13.0'));assert(rows(page,'play-table').some(r=>r[0]==='Jev'));
  change(page,'report-scope','world');await until(()=>/No verified ranked games/.test(page.text('report-state')),'an empty world');assert.equal(page.$('report-body').hidden,true);assert.equal(page.$('report-mode').disabled,true);
  await until(()=>/Shown once at least 5 games/.test(page.text('decision-sample')),'the group threshold');
  change(page,'report-scope','server');await until(()=>/run \/play typecheckers/.test(page.text('report-state')),'how to open a server view');
  page.$('leaderboard-tab').click();await until(()=>/No verified ranked games/.test(page.text('players-state')),'no players');await until(()=>/No records yet/.test(page.text('leaderboard-table')),'an empty ranking');
  await v.env.DB.prepare("UPDATE matches SET mode='ranked',status='complete',eligible=1,verification='verified',result_units=2,finished_at=created_at+60000").bind().run();
  change(page,'leaderboard-scope','world');await until(()=>rows(page,'players-table').length===1,'one player');assert.deepEqual(rows(page,'players-table')[0].slice(0,5),['Player (you)','1','1 / 0 / 0','100% (1 of 1)','Needs both colours']);
  page.$('players-table').querySelector('button').click();await until(()=>!page.$('player-detail').hidden,'the player');assert(rows(page,'player-table').some(r=>r[1]==='Pink'));assert(!/My first move|Started from/.test(page.text('player-table')));
  page.$('history-tab').click();await until(()=>rows(page,'history-table').length===1,'my match');assert.equal(rows(page,'history-table')[0][4],'Won');
});
test('the Jev log explains a turn, and a flag becomes a file only after review, sent nowhere',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await movesOne(page);page.go('#reports/decisions');await logged(page,'Turn 2 · Jev');
  assert.equal(page.$('log-missing').hidden,true);assert.equal(rows(page,'candidate-table').length,7);assert.equal(rows(page,'candidate-table').filter(r=>/played/.test(r[3])).length,1);
  assert.match(rows(page,'answer-table')[0][1],/^Evaluate state\.candidates/);assert.match(rows(page,'answer-table').find(r=>r[0]==='trap')[3],/None given/);assert.equal(rows(page,'attempt-table')[0][1],'Answered');assert.equal(page.$('log-board').querySelectorAll('.traced').length,2);
  assert.equal(page.$('evidence-review').hidden,true);act(page,'flag-form','submit');assert.match(page.text('flag-state'),/Say in a few words/);
  page.$('flag-reason').value='It keeps the back row. Mail me at me@example.com';const calls=v.log.length;act(page,'flag-save');assert.equal(v.log.length,calls,'a flag stays on the device');
  assert.match(page.text('flag-state'),/this device only/);assert.match(page.$('decision-select').options.map(o=>o.textContent).join(),/flagged/);
  change(page,'log-filter','flagged');assert.equal(page.$('decision-select').options.length,1);change(page,'log-filter','all');
  act(page,'flag-form','submit');await until(()=>!page.$('evidence-review').hidden,'the file');const file=JSON.parse(page.text('evidence-json'));assert.equal(file.label,'Jagged');assert.equal(file.report.reason,'It keeps the back row. Mail me at [removed]');assert.match(page.text('flag-state'),/1 part of your reason/);
  let saved;const make=URL.createObjectURL;URL.createObjectURL=b=>{saved=b;return make(b);};t.after(()=>{URL.createObjectURL=make;});const before=v.log.length;act(page,'evidence-download');URL.createObjectURL=make;assert.deepEqual(JSON.parse(await saved.text()),file);assert.equal(v.log.length,before,'downloading contacts nobody');assert(v.log.every(c=>c.path.startsWith('/api/')));
  page.$('flag-reason').value='changed';act(page,'flag-reason','input');assert.equal(page.$('evidence-review').hidden,true,'an edited note needs a new review');assert.equal(page.text('evidence-json'),'');
  change(page,'decision-select','1');await logged(page,'Turn 1 · You');assert.equal(page.$('flag-form').hidden,true);assert.match(page.text('flag-why'),/Jev did not decide/);
  const again=await v.open({hash:'#reports/decisions'});await logged(again,'Turn 2 · Jev');assert.match(again.$('flag-reason').value,/keeps the back row/);act(again,'flag-remove');assert.match(again.text('flag-state'),/removed/);
});
test('practice and imported records open in the log but are never blamed on Jev or used as evidence',async t=>{
  const v=await visitor(t);v.intercept=()=>Response.json({error:'x'},{status:503});const page=await v.open();await playable(page);await movesOne(page);page.go('#reports/decisions');await logged(page,'Turn 2 · Local search');
  assert.match(page.text('log-attribution'),/not a Jev decision/);assert.equal(page.$('answers-block').hidden,true);assert.equal(page.$('flag-form').hidden,true);assert.equal(rows(page,'candidate-table')[0][7],'—');
  const text=await readFile(new URL('../reports/example-replay.json',import.meta.url),'utf8');page.$('import-replay').files=[{size:text.length,text:async()=>text}];act(page,'import-replay','change');await until(()=>page.text('match-name')==='Imported file','the import');
  page.$('decisions-tab').click();await logged(page,'Turn 2 · Local search');assert.equal(page.$('view-current').hidden,false);page.$('view-current').click();assert.equal(page.text('match-name'),'Current game');
  page.$('record-tab').click();assert.match(page.text('report-state'),/not connected/);page.go('#play');await movesOne(page);
});
test('a note being typed survives the next move, and another match opens without touching the game',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await movesOne(page);page.go('#reports/decisions');await logged(page,'Turn 2 · Jev');page.$('flag-reason').value='half a thought';act(page,'flag-reason','input');
  await movesOne(page);await until(()=>page.$('decision-select').options.length===4,'the new turns');assert.match(page.text('log-title'),/^Turn 2 /);assert.equal(page.$('flag-reason').value,'half a thought');
  page.$('history-tab').click();await until(()=>rows(page,'history-table').length===1,'my match');const id=(await v.env.DB.prepare('SELECT id FROM matches').bind().first()).id;
  page.$('history-table').querySelector('button').click();await until(()=>page.text('match-name')==='Past server match','the past match');assert(v.log.some(c=>c.path===`/api/matches/${id}/replay`));page.go('#play');await playable(page);assert.equal(legal(page).length>0,true);
});

/* Two players in one Discord server: "Player" (me) in my channel, "Elsewhere" in another one. My proof covers both views until it expires. */
async function community(t){
  const v=await visitor(t,{DISCORD_APPLICATION_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'}),run=(sql,...a)=>v.env.DB.prepare(sql).bind(...a).run();await v.signIn();const page=await v.open();await playable(page);await movesOne(page);
  await run("UPDATE matches SET mode='ranked',status='complete',eligible=1,verification='verified',result_units=2,finished_at=created_at,guild_id='g1',channel_id='c1'");
  await run("INSERT INTO users(id,discord_id,display_name,created_at,last_seen) VALUES('u2','223456789012345678','Elsewhere',1,1)");
  const row=await v.env.DB.prepare('SELECT * FROM matches').bind().first(),names=Object.keys(row);
  for(let i=0;i<4;i++)await run(`INSERT INTO matches(${names.join(',')}) VALUES (${names.map(()=>'?')})`,...Object.values({...row,id:`copy-${i}`,start_key:`copy-${i}`,user_id:'u2',channel_id:'c2'}));
  const prove=expiresAt=>run('UPDATE sessions SET context_json=?',JSON.stringify({guildId:'g1',channelId:'c1',expiresAt,used:true}));await prove(Date.now()+600000);
  return {v,page,expire:()=>prove(1)};
}
const PLAYER_PARTS=['players-table','leaderboard-table','player-name','player-cards','player-trend','player-table'],SUMMARY_PARTS=['report-cards','trend-note','trend-chart','score-chart','trend-table','breakdown-table','decision-cards','quality-table','spread-table','error-table','play-table'];
const nothing=(page,ids)=>{for(const id of ids)assert.equal(page.text(id).replace('No records yet.',''),'',id);};
/** Holds the answers to matching requests until released, in the order the server gave them. */
function hold(v,match){const waiting=[];v.intercept=async(path,init)=>{if(!match(path)||init.held)return null;const answer=await v.serve(path,{...init,held:true});await new Promise(go=>waiting.push(go));return answer;};return {waiting,async release(){v.intercept=null;for(const go of waiting.splice(0))go();await new Promise(r=>setTimeout(r,60));}};}
const openServerPlayers=async page=>{page.go('#reports/leaderboard');change(page,'leaderboard-scope','server');await until(()=>rows(page,'players-table').length===2&&/Elsewhere/.test(page.text('leaderboard-table')),'both players in the server');};

test('players: once the Discord proof expires, choosing Channel leaves no Server row, profile or ranking behind',async t=>{
  const {page,expire}=await community(t);await openServerPlayers(page);
  page.$('players-table').querySelectorAll('button')[0].click();await until(()=>page.text('player-name')==='Elsewhere','the profile');
  await expire();change(page,'leaderboard-scope','channel');nothing(page,PLAYER_PARTS); // gone at once, before the answer
  await until(()=>/run \/play typecheckers/.test(page.text('players-state')),'the refusal');await new Promise(r=>setTimeout(r,60));
  nothing(page,PLAYER_PARTS);assert.equal(page.$('player-detail').hidden,true);assert.equal(page.$('players-more').hidden,true);assert.equal(page.$('leaderboard-more').hidden,true);assert.equal(page.$('leaderboard-panel').querySelectorAll('tbody button').length,0);
});
test('players: opening a profile after the proof expires clears the list, and any failed load does too',async t=>{
  const {v,page,expire}=await community(t);await openServerPlayers(page);await expire();page.$('players-table').querySelectorAll('button')[0].click();
  await until(()=>/run \/play typecheckers/.test(page.text('players-state')),'the refusal');nothing(page,PLAYER_PARTS);assert.equal(page.$('player-detail').hidden,true);
  change(page,'leaderboard-scope','world');await until(()=>rows(page,'players-table').length===2,'the world');v.intercept=async()=>Response.json({error:'Internal server error'},{status:500});
  change(page,'players-sort','name');await until(()=>/Internal server error/.test(page.text('players-state')),'the failure');nothing(page,['players-table']);
});
test('players: a refused ranking refresh clears the list and the profile too',async t=>{
  const {page,expire}=await community(t);await openServerPlayers(page);await expire();change(page,'leaderboard-difficulty','easy');
  await until(()=>/run \/play typecheckers/.test(page.text('players-state')),'the refusal');nothing(page,PLAYER_PARTS);assert.equal(page.$('leaderboard-more').hidden,true);
});
test('players: late Server answers, a list, a profile or a ranking, never appear under Channel',async t=>{
  const {v,page}=await community(t);await openServerPlayers(page);
  const profile=hold(v,path=>/player=u2/.test(path));[...page.$('players-table').querySelectorAll('tr')].find(r=>/Elsewhere/.test(r.textContent)).querySelector('button').click();await until(()=>profile.waiting.length===1,'the profile request');
  const mine=()=>rows(page,'players-table').length===1&&/Player \(you\)/.test(page.text('players-table'))&&/Player/.test(page.text('leaderboard-table'));
  change(page,'leaderboard-scope','channel');await until(mine,'my channel');await profile.release();assert.equal(page.$('player-detail').hidden,true);assert.equal(page.text('player-name'),'');
  const late=hold(v,path=>/scope=server/.test(path));change(page,'leaderboard-scope','server');await until(()=>late.waiting.length===2,'the list and ranking requests');
  const answered=()=>v.log.filter(c=>/scope=channel/.test(c.path)).length,before=answered();change(page,'leaderboard-scope','channel');await until(()=>answered()===before+2,'the Channel answers');await new Promise(r=>setTimeout(r,60));await until(mine,'my channel again');await late.release();assert(mine());assert(!/Elsewhere/.test(page.text('leaderboard-panel')));
});
test('summary: a refusal, a changed filter or a late answer leaves no figures from the view before',async t=>{
  const {v,page,expire}=await community(t);page.go('#reports/record');const games=()=>/^Games(\d)/.exec(page.text('report-cards'))?.[1];
  change(page,'report-scope','server');await until(()=>games()==='5','the server');change(page,'report-scope','me');await until(()=>rows(page,'quality-table').length,'my decisions');
  const slow=hold(v,path=>/reports\/decisions/.test(path));change(page,'report-scope','server');nothing(page,SUMMARY_PARTS);await until(()=>games()==='5'&&slow.waiting.length===1,'the server totals');nothing(page,SUMMARY_PARTS.slice(6));assert.equal(page.$('decision-report').hidden,true,'my decisions are not shown as the server\'s');await slow.release();
  const late=hold(v,path=>/scope=server/.test(path));change(page,'report-range','7');await until(()=>late.waiting.length===2,'both server requests');await expire();change(page,'report-scope','channel');
  await until(()=>/run \/play typecheckers/.test(page.text('report-state')),'the refusal');await late.release();nothing(page,SUMMARY_PARTS);assert.equal(page.$('report-body').hidden,true);assert.match(page.text('report-state'),/run \/play typecheckers/);
});
test('summary: a refusal on the decision figures alone takes the totals away as well',async t=>{
  const {v,page}=await community(t);page.go('#reports/record');v.intercept=async path=>/reports\/decisions/.test(path)?Response.json({error:'Refresh your launch'},{status:403}):null;
  change(page,'report-scope','server');await until(()=>/run \/play typecheckers/.test(page.text('report-state')),'the refusal');await new Promise(r=>setTimeout(r,60));nothing(page,SUMMARY_PARTS);assert.equal(page.$('report-body').hidden,true);
});
