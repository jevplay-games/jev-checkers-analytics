// Google Analytics events, sent through the container site-tags.js loads. Where that did not run there is no dataLayer and
// nothing is sent. Names and values are shared by every jevplay.games site; see docs/ANALYTICS.md.
const KEYS=['game_name','opponent','difficulty','ranked','result','method','content_type','content_id','export_format','results_count'];
/** Every push sets every key: the data layer would otherwise keep a value from the event before. */
export function track(event,params={}){
  const all={game_name:'checkers',...params};
  globalThis.dataLayer?.push({event,...Object.fromEntries(KEYS.map(key=>[key,all[key]]))});
}
let current=null,started=false,ended=false;
/** Call on every render with confirmed state. A match first seen after the player's first move sends no start, and one first
    seen finished sends nothing, so a reload never repeats an event. The id is only compared here, never sent. */
export function trackMatch(id,{moved,result,...params}){
  if(id!==current){current=id;started=moved;ended=!!result;}
  if(moved&&!started){started=true;track('game_start',params);}
  if(result&&!ended){ended=true;if(started)track('game_finish',{...params,result});}
}
const LOGIN_KEY='jev-login-started';
export function loginStarted(){try{sessionStorage.setItem(LOGIN_KEY,'1');}catch{}}
/** Call once the server has said who the visitor is: a login counts only on the return from the sign-in this tab began. */
export function loginSettled(signedIn){
  try{if(!sessionStorage.getItem(LOGIN_KEY))return;sessionStorage.removeItem(LOGIN_KEY);}catch{return;}
  if(signedIn)track('login',{method:'Discord'});
}
