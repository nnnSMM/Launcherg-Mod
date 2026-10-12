import type { DesignPack } from "./designPack";
import sessionCss from "./sessionExtension.css?raw";
import { sessionTitlebar } from "./sessionTitlebar";
import listCss from "./sessionDesignList.css?raw";

// Port of codex/session-all-screens@7812784. Public native parts preserve the
// existing metadata, memo, screenshot, settings and game-management behavior.
export const exampleExtensionPack: DesignPack = {
  format:"launcherg-extension", version:1, name:"Session · 完全再現サンプル",
  titlebar: sessionTitlebar,
  palettes:{
    dark:{background:"#121F23",surface:"#192B2F",raised:"#24393D",text:"#ECF6F3",muted:"#CBDFDA",accent:"#97E0C9",actionText:"#112C26",border:"#38514D"},
    light:{background:"#F7FAF7",surface:"#E8F2EB",raised:"#DBE9DF",text:"#16332C",muted:"#314F46",accent:"#18634F",actionText:"#FFFFFF",border:"#BFCFC3"},
  },
  extension:{
    id:"session",view:"workspace",permissions:["library.read","route.open","native.ui","work.open","state.write"],
    nativeRoutes:["/settings/shortcut"],
    html:"<p>Sessionを準備しています…</p>",
    css:sessionCss + listCss + '\n:host{height:100%;display:block}.session-sample{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr)}.session-navigation{display:flex;justify-content:space-between;gap:12px;padding:4px 24px;border-block:1px solid var(--color-border-primary);flex-wrap:wrap}.library-navigation,.library-tools{display:flex;gap:6px;align-items:center}.session-navigation button{font:12px/1.6 system-ui;color:inherit;background:transparent;border:0;border-radius:5px;padding:8px 14px;min-height:40px;display:flex;align-items:center;gap:8px}.session-navigation .nav-current{background:rgb(var(--color-bg-tertiary));color:rgb(var(--color-accent-accent))}.session-native{min-height:0;height:100%;display:block}.session-navigation svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7}@media(max-width:650px){.session-navigation{padding:4px 12px;gap:4px}.session-navigation button{padding:6px 8px;font-size:10px}.library-navigation,.library-tools{gap:2px}.library-tools{margin-left:auto}}',
    javascript:`
const esc=app.escape;
let saved=app.state&&typeof app.state==='object'&&!Array.isArray(app.state)?app.state:{};
let saving=false,notice='',query='',listPage=0,pickerOpen=false;
const works=()=>Array.isArray(app.data.library)?app.data.library:[];
const ids=()=>[...new Set((Array.isArray(saved.queue)?saved.queue:[]).filter(id=>Number.isSafeInteger(id)&&id>0))];
const title=work=>esc(String(work.title||'').slice(0,160));
const action=(name,label,id='',disabled=false,cls='')=>'<button data-event="'+name+'" data-id="'+esc(id)+'" class="'+cls+'"'+(disabled?' disabled':'')+'>'+label+'</button>';
function list(){
 const library=works(),visible=ids().map(id=>library.find(work=>work.id===id)).filter(Boolean),pages=Math.max(1,Math.ceil(visible.length/12));
 listPage=Math.min(listPage,pages-1);
 const candidates=library.filter(work=>!ids().includes(work.id)&&(String(work.title)+' '+String(work.brand)).toLowerCase().includes(query.toLowerCase())).slice(0,8);
 return '<aside class="session-design-list" aria-label="次に遊ぶ"><h2>次に遊ぶ<span>'+visible.length+'</span></h2>'+(notice?'<p class="session-list-notice" role="alert">'+esc(notice)+'</p>':'')+'<ol>'+visible.slice(listPage*12,listPage*12+12).map((work,index)=>'<li>'+action('list-open','<img data-work-id="'+work.id+'" alt=""><strong>'+title(work)+'</strong>',work.id,false,'session-list-title')+'<div class="session-list-controls">'+action('list-up','↑',work.id,saving||listPage*12+index===0)+action('list-down','↓',work.id,saving||listPage*12+index===visible.length-1)+action('list-remove','外す',work.id,saving)+'</div></li>').join('')+'</ol>'+(!visible.length?'<p class="session-list-empty">遊びたい作品を追加して、順番を決められます。</p>':'')+(pages>1?'<div class="session-list-pages">'+action('list-previous','前へ','',listPage===0)+'<span>'+(listPage+1)+' / '+pages+'</span>'+action('list-next','次へ','',listPage+1>=pages)+'</div>':'')+'<details class="session-list-picker"'+(pickerOpen?' open':'')+'><summary data-event="list-picker-toggle">作品を追加</summary><input data-event="list-search" data-live aria-label="次に遊ぶ作品を検索" placeholder="作品名・ブランドで検索" value="'+esc(query)+'">'+candidates.map(work=>action('list-add',title(work),work.id,saving)).join('')+(candidates.length?'':'<p class="session-list-empty">追加できる作品が見つかりません。</p>')+'</details></aside>';
}
async function updateList(event){
 if(saving)throw new Error('保存中です。完了後にもう一度操作してください。');
 const id=Number(event.id),library=works();
 if(!library.some(work=>work.id===id))throw new Error('登録済みの作品を選んでください。');
 const next=ids(),index=next.indexOf(id);
 if(event.name==='list-add'){if(index>=0)return;next.push(id);}
 else if(event.name==='list-remove'){if(index<0)return;next.splice(index,1);}
 else{const visible=next.filter(id=>library.some(work=>work.id===id)),from=visible.indexOf(id),to=from+(event.name==='list-up'?-1:1);if(from<0||to<0||to>=visible.length)return;const other=next.indexOf(visible[to]);[next[index],next[other]]=[next[other],next[index]];}
 saving=true;draw();
 try{const state={...saved,queue:next};await app.call('state.save',state,event.token);saved=state;}finally{saving=false;}
}
const icons={home:'<path d="m3 10 9-7 9 7v10H3z M9 20v-8h6v8"/>',stats:'<path d="M5 20V10m7 10V4m7 16V8"/>',status:'<path d="m3 6 2 2 4-4m3 3h9M3 15l2 2 4-4m3 3h9"/>',keys:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 9h1m3 0h1m3 0h1m3 0h1M5 13h1m3 0h1m3 0h1m3 0h1M7 16h10"/>',help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 2v2"/>'};
const button=(label,route,icon,active)=>'<button data-event="route" data-id="'+route+'" '+(active?'class="nav-current" aria-current="page"':'')+'><svg viewBox="0 0 24 24" aria-hidden="true">'+icons[icon]+'</svg>'+label+'</button>';
function draw(){
 const route=app.data.route;
 const view=route.startsWith('/works/')?'work':route==='/stats'?'stats':route==='/settings/play-status'?'play-status':route==='/settings/shortcut'?'shortcuts':route==='/settings/design'?'design':'library';
 const nativeView=view==='design'?'library':view;
 const navigation='<header class="session-navigation"><nav class="library-navigation" aria-label="メインナビゲーション">'+button('ホーム','/','home',view==='library')+button('プレイ記録','/stats','stats',view==='stats')+button('状態編集','/settings/play-status','status',view==='play-status')+'</nav><nav class="library-tools" aria-label="ツール">'+button('キー設定','/settings/shortcut','keys',view==='shortcuts')+'<button data-event="help"><svg viewBox="0 0 24 24" aria-hidden="true">'+icons.help+'</svg>使い方</button></nav></header>';
 const showList=view==='library';
 const detail=works().find(work=>work.id===Number(route.split('/works/')[1]?.split('?')[0]));
 const detailAction=detail?'<nav class="session-list-detail" aria-label="次に遊ぶの操作">'+action(ids().includes(detail.id)?'list-remove':'list-add',ids().includes(detail.id)?'次に遊ぶから外す':'次に遊ぶに追加',detail.id,saving)+(notice?'<p class="session-list-notice" role="alert">'+esc(notice)+'</p>':'')+'</nav>':'';
 app.render('<div class="session-sample">'+navigation+'<div class="session-design-content">'+(showList?'<div class="session-design-browser">'+list():'')+'<main class="session-native" data-native-view="'+nativeView+'"></main>'+(showList?'</div>':'')+detailAction+'</div></div>');
}
app.onData(draw);
app.onEvent(async e=>{
 try{
  notice='';
  if(e.type==='click'){
   if(e.name==='route')await app.call('route.open',{route:e.id},e.token);
   else if(e.name==='help')await app.call('help.open',{},e.token);
   else if(e.name==='list-open')await app.call('work.open',{id:Number(e.id)},e.token);
   else if(e.name==='list-picker-toggle')pickerOpen=!pickerOpen;
   else if(e.name==='list-previous')listPage=Math.max(0,listPage-1);
   else if(e.name==='list-next')listPage++;
   else if(['list-add','list-remove','list-up','list-down'].includes(e.name)){pickerOpen=false;await updateList(e);}
  }else if((e.type==='input'||e.type==='change')&&e.name==='list-search'){query=String(e.value||'').slice(0,200);pickerOpen=true;}
 }catch(error){notice=error.message;}
 draw();
});
draw();`,
  },
};
