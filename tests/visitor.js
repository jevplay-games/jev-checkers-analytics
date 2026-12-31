// Opens the real page against the real Worker handler and database, with the provider stubbed.
import { readFile } from 'node:fs/promises';
import { testEnv,mockJev } from './helpers.js';
import { openPage,closePage,memoryStorage,until } from './page-dom.js';
import worker from '../server/worker.js';
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8'),script=new URL('../public/game.js',import.meta.url).href;
export async function visitor(t,extra={}){
  const v={log:[],provider:0,cookie:'',intercept:null,localStorage:memoryStorage()};
  const e=await testEnv({TYPESAFE_API_KEY:'test-only',FETCH:async(_url,init)=>{v.provider++;return Response.json(mockJev(JSON.parse(init.body)));},...extra});
  Object.assign(v,{env:e.env,DB:e.DB});t.after(async()=>{closePage();await e.drain();e.DB.close();});
  v.serve=async(path,init)=>{
    const forced=await v.intercept?.(path,init);if(forced)return forced;
    const {signal,credentials,...rest}=init,response=await worker.fetch(new Request(e.env.APP_ORIGIN+path,{...rest,headers:{...init.headers,cookie:v.cookie,...(init.method==='POST'?{origin:e.env.APP_ORIGIN}:{})}}),e.env,e.ctx);
    const set=response.headers.get('set-cookie');if(set)v.cookie=set.split(';')[0];
    v.log.push({path,method:init.method??'GET',status:response.status,body:init.body?JSON.parse(init.body):null});return response;
  };
  v.open=(options={})=>openPage({html,script,origin:e.env.APP_ORIGIN,fetch:v.serve,localStorage:v.localStorage,workers:url=>new URL('../public'+url,import.meta.url).href,...options});
  v.starts=()=>v.log.filter(x=>x.path==='/api/matches');
  v.matches=async()=>(await v.env.DB.prepare('SELECT mode,opponent,status FROM matches ORDER BY created_at').all()).results.map(m=>({...m}));
  v.signIn=async()=>{await v.serve('/api/me',{});await v.env.DB.prepare("INSERT INTO users(id,discord_id,display_name,created_at,last_seen) VALUES('u1','123456789012345678','Player',1,1)").bind().run();await v.env.DB.prepare("UPDATE sessions SET user_id='u1'").bind().run();v.log.length=0;};
  return v;
}
export const legal=page=>page.$('legal-moves').children.filter(b=>!b.disabled);
export const playable=page=>until(()=>/^Your turn/.test(page.text('turn-status'))&&legal(page).length,'a started, playable board');
export const turns=page=>Number(page.text('metric-turns'));
/** Moves the way a player does: press a piece, then its destination. */
export async function movesOne(page){
  const before=turns(page),[from,to]=legal(page)[0].textContent.split(/ [–×] /).map(Number);
  for(const sq of [from,to])page.$('board').querySelector(`[data-square="${sq}"]`).click();
  await until(()=>turns(page)===before+2&&legal(page).length,'a reply to the move');
}
