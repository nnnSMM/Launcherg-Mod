import { exampleDesignPack, type DesignPack } from "./designPack";

// This sample uses exactly the public extension contract, with no private UI
// components. Lists, goals and personal notes are implemented entirely here.
export const labExtensionPack: DesignPack = {
  ...exampleDesignPack, name: "Session Lab · AI拡張",
  extension: {
    id: "session-lab", view: "workspace",
    permissions: ["library.read", "history.read", "library.write", "work.open", "route.open", "game.launch", "state.write"],
    html: "<p>Session Labを準備しています…</p>",
    css: `
:host{--ground:rgb(var(--color-bg-primary));--surface:rgb(var(--color-bg-secondary));--line:var(--color-border-primary);--muted:rgb(var(--color-text-secondary));--accent:rgb(var(--color-accent-primary));--action:rgb(var(--session-action-text));}
button,input,select,textarea{color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:9px 12px}button:hover{filter:brightness(1.15)}h1,h2,p{margin:0}h1{font-size:28px;line-height:1.5}h2{font-size:17px}small,.muted{color:var(--muted)}.shell{display:grid;grid-template-columns:160px minmax(0,1fr);min-height:100%}.nav{padding:24px 12px;border-right:1px solid var(--line);display:flex;flex-direction:column;gap:12px}.nav strong{font-size:20px;margin-bottom:20px}.nav button{text-align:left}.nav .active,.primary{background:var(--accent);color:var(--action)}.content{padding:28px;min-width:0}.heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px}.heading p{margin-top:8px}.browse{display:grid;grid-template-columns:minmax(0,1fr) 230px;gap:24px}.tools,.actions{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}.tools input{min-width:0;flex:1}.posters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}.poster{min-width:0}.art{display:block;width:100%;height:330px;padding:0;overflow:hidden;background:var(--surface)}.art img{width:100%;height:100%;object-fit:contain}.poster h2{font-size:14px;line-height:1.7;margin:10px 0 4px}.poster small{display:block}.poster .actions{margin:8px 0}.poster button{font-size:11px}.queue{padding:18px;background:var(--surface);border:1px solid var(--line);border-radius:12px;align-self:start}.queue h2{margin-bottom:12px}.queue-item{display:flex;flex-wrap:wrap;gap:4px;margin:12px 0}.queue-item .name{width:100%;text-align:left}.queue-item button{font-size:11px;padding:5px 8px}.player{display:flex;align-items:center;gap:16px;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:24px}.player img{width:60px;height:76px;object-fit:contain}.player .copy{flex:1;min-width:0}.hero{display:grid;grid-template-columns:minmax(200px,0.8fr) minmax(0,1.2fr);gap:32px}.hero-art{width:100%;height:500px;object-fit:contain;background:var(--surface);border-radius:16px}.hero h1{margin-top:20px}.hero textarea{width:100%;min-height:100px}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-bottom:24px}.metric{padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--surface)}.metric strong{display:block;font-size:28px}.progress{height:8px;background:var(--ground);border-radius:8px;overflow:hidden;margin:12px 0}.bar{height:100%;background:var(--accent)}.days{display:flex;gap:12px;align-items:flex-end;height:190px;overflow-x:auto;padding:20px 0}.day{min-width:45px;display:flex;flex-direction:column;justify-content:flex-end;height:100%;gap:8px;font-size:10px}.day .bar{min-height:2px;border-radius:4px}.rows{display:grid;gap:8px}.row{display:flex;align-items:center;gap:12px;padding:12px;background:var(--surface);border-radius:8px}.row img{width:42px;height:56px;object-fit:contain}.row span{flex:1}.notice{margin-bottom:16px;padding:12px;border:1px solid var(--line)}.goal{margin-top:24px}.goal input{width:100%;margin-top:8px}.pagination{display:flex;justify-content:center;gap:12px;margin:24px 0}
@media(max-width:1000px){.posters{grid-template-columns:repeat(2,minmax(0,1fr))}.browse{grid-template-columns:minmax(0,1fr)}.queue{order:-1}.art{height:280px}}
@media(max-width:650px){.shell{grid-template-columns:minmax(0,1fr)}.nav{flex-direction:row;flex-wrap:wrap;border-right:0;border-bottom:1px solid var(--line);padding:12px}.nav strong{width:100%;margin:0}.content{padding:16px}.hero{grid-template-columns:minmax(0,1fr)}.hero-art{height:360px}.metrics{grid-template-columns:minmax(0,1fr)}.player{flex-wrap:wrap}.heading{flex-wrap:wrap}.art{height:240px}}`,
    javascript: `
let selected = null, search = '', page = 0, queuePage = 0, checked = new Set(), targetStatus = 1, days = [], notice = '';
let saved = app.state && typeof app.state === 'object' && !Array.isArray(app.state) ? app.state : {goalHours:100, notes:{}};
let saving = false;
const queueIds = () => [...new Set((Array.isArray(saved.queue) ? saved.queue : []).filter(id=>Number.isSafeInteger(id)&&id>0))];
async function save(next, token){
 if(saving)throw new Error('保存中です。完了してから操作してください。');
 saving=true;draw();
 try{await app.call('state.save',next,token);saved=next;}finally{saving=false;}
}
const esc = app.escape;
const hours = seconds => (Math.max(0, Number(seconds) || 0)/3600).toFixed(1)+'時間';
const statusName = n => ['未プレイ','プレイ中','クリア','中断','中断'][n] || '未プレイ';
const button = (event,label,id='',extra='') => '<button data-event="'+event+'" data-id="'+esc(id)+'" '+extra+(saving&&['queue','up','down'].includes(event)?' disabled':'')+'>'+label+'</button>';
const img = (work,cls='') => '<img data-work-id="'+work.id+'" class="'+cls+'" alt="'+esc(work.title)+'">';
const choose = () => app.data.library.find(w=>w.id===selected) || app.data.library.find(w=>w.id===queueIds()[0]) || app.data.library[0];
function draw(){
 const works = app.data.library, queued = queueIds().map(id=>works.find(w=>w.id===id)).filter(Boolean);
 const route = app.data.route, detailId = Number(route.split('/works/')[1]?.split('?')[0]);
 const detail = works.find(w=>w.id===detailId), current = choose();
 const total = works.reduce((sum,w)=>sum+w.playSeconds,0), goal = Math.max(1,Number(saved.goalHours)||100), progress = Math.min(100,total/3600/goal*100);
 const nav = '<aside class="nav"><strong>Session Lab</strong>'+button('route','ライブラリ','/',route==='/'||route==='/demo'?'class="active"':'')+button('route','プレイ記録','/stats',route==='/stats'?'class="active"':'')+button('route','状態を編集','/settings/play-status',route==='/settings/play-status'?'class="active"':'')+'<small>AIが作るワークスペース</small></aside>';
 let content = '', dynamicCss = '.goal-progress{width:'+progress+'%}';
 if(app.data.loading) content='<p>作品を読み込んでいます…</p>';
 else if(app.data.error) content='<p>'+esc(app.data.error)+'</p>';
 else if(detail){
  content='<div class="hero">'+img(detail,'hero-art')+'<div><small>'+esc(detail.brand)+'</small><h1>'+esc(detail.title)+'</h1><p class="muted">'+hours(detail.playSeconds)+' · '+statusName(detail.status)+'</p><div class="actions">'+button('launch','プレイする',detail.id,'class="primary" '+(!detail.launchable?'disabled':''))+button('queue',queued.some(w=>w.id===detail.id)?'次に遊ぶから外す':'次に遊ぶに追加',detail.id)+button('like',detail.liked?'お気に入りを解除':'お気に入り',detail.id)+'</div><label>プレイ状態 <select data-event="status" data-id="'+detail.id+'">'+[0,1,2,3].map(n=>'<option value="'+n+'" '+(n===Math.min(detail.status,3)?'selected':'')+'>'+statusName(n)+'</option>').join('')+'</select></label><div class="goal"><h2>この作品で楽しみたいこと</h2><p class="muted">この拡張だけのメモ。既存のメモは変更しません。</p><textarea aria-label="この作品で楽しみたいこと" data-event="note" data-id="'+detail.id+'">'+esc(saved.notes?.[detail.id]||'')+'</textarea></div></div></div>';
 }else if(route==='/stats'){
  const summary = new Map(); days.forEach(d=>summary.set(d.date,(summary.get(d.date)||0)+d.seconds)); const recent = [...summary].sort((a,b)=>a[0].localeCompare(b[0])).slice(-14), peak = Math.max(1,...recent.map(d=>d[1]));
  dynamicCss += recent.map((d,index)=>'.bar-'+index+'{height:'+Math.max(2,d[1]/peak*100)+'%}').join('');
  content='<div class="heading"><div><h1>物語の記録</h1><p class="muted">保存された日別のプレイ時間から作成</p></div>'+button('refresh','記録を更新')+'</div><div class="metrics"><div class="metric"><small>累計</small><strong>'+hours(total)+'</strong></div><div class="metric"><small>クリア</small><strong>'+works.filter(w=>w.status===2).length+'作品</strong></div><div class="metric"><small>記録のある日</small><strong>'+summary.size+'日</strong></div></div><h2>直近14記録日</h2><div class="days">'+recent.map((d,index)=>'<div class="day"><small>'+hours(d[1])+'</small><div class="bar bar-'+index+'"></div><span>'+esc(d[0].slice(5))+'</span></div>').join('')+'</div>'+(recent.length?'':'<p class="muted">日別の記録はまだありません。</p>')+'<div class="metric goal"><h2>プレイ時間の目標</h2><p>'+hours(total)+' / '+goal+'時間</p><div class="progress"><div class="bar goal-progress"></div></div><label>目標時間<input type="number" min="1" max="10000" data-event="goal" value="'+goal+'"></label><small>AI拡張が追加した、端末に保存する独自機能です。</small></div>';
 }else if(route==='/settings/play-status'){
  const pages=Math.max(1,Math.ceil(works.length/12)); page=Math.min(page,pages-1);
  content='<div class="heading"><div><h1>次の状態へ</h1><p class="muted">選択した作品の状態を一括更新</p></div></div><div class="tools"><select data-event="target">'+[0,1,2,3].map(n=>'<option value="'+n+'" '+(n===targetStatus?'selected':'')+'>'+statusName(n)+'</option>').join('')+'</select>'+button('apply',checked.size+'作品に適用','','class="primary" '+(!checked.size||checked.size>100?'disabled':''))+'</div>'+(checked.size>100?'<p class="notice">一度に適用できるのは100作品までです。選択を減らしてください。</p>':'')+'<div class="rows">'+works.slice(page*12,page*12+12).map(w=>'<label class="row"><input type="checkbox" data-event="check" data-id="'+w.id+'" '+(checked.has(w.id)?'checked':'')+'>'+img(w)+'<span>'+esc(w.title)+'</span><small>'+statusName(w.status)+'</small></label>').join('')+'</div><div class="pagination">'+button('previous','前へ','',!page?'disabled':'')+'<span>'+(page+1)+' / '+pages+'</span>'+button('next','次へ','',page+1>=pages?'disabled':'')+'</div>';
 }else{
  const filtered=works.filter(w=>(w.title+' '+w.brand).toLowerCase().includes(search.toLowerCase())); const pages=Math.max(1,Math.ceil(filtered.length/12)); page=Math.min(page,pages-1);
  const queuePages=Math.max(1,Math.ceil(queued.length/12)); queuePage=Math.min(queuePage,queuePages-1);
  const player=current?'<div class="player">'+img(current)+'<div class="copy"><h2>'+esc(current.title)+'</h2><small>'+hours(current.playSeconds)+'</small></div>'+button('detail','詳細',current.id)+button('launch','プレイする',current.id,'class="primary" '+(!current.launchable?'disabled':''))+'</div>':'';
  content='<div class="heading"><div><h1>今日の物語を選ぶ。</h1><p class="muted">'+works.length+'作品 · '+hours(total)+'</p></div></div>'+player+'<div class="browse"><div><div class="tools"><input data-event="search" data-live aria-label="作品を検索" value="'+esc(search)+'" placeholder="タイトル・ブランドで検索"></div><div class="posters">'+filtered.slice(page*12,page*12+12).map(w=>'<article class="poster">'+button('select',img(w),w.id,'class="art"')+'<h2>'+esc(w.title)+'</h2><small>'+esc(w.brand)+' · '+hours(w.playSeconds)+'</small><div class="actions">'+button('detail','詳細',w.id)+button('queue',queued.some(q=>q.id===w.id)?'追加済み':'次に遊ぶ',w.id)+'</div></article>').join('')+'</div>'+(filtered.length?'':'<p>条件に合う作品がありません。</p>')+'<div class="pagination">'+button('previous','前へ','',''+(!page?'disabled':''))+'<span>'+(page+1)+' / '+pages+'</span>'+button('next','次へ','',''+(page+1>=pages?'disabled':''))+'</div></div><aside class="queue"><h2>次に遊ぶ · '+queued.length+'</h2>'+queued.slice(queuePage*12,queuePage*12+12).map((w,index)=>'<div class="queue-item">'+button('select',(queuePage*12+index+1)+'. '+esc(w.title),w.id,'class="name"')+button('up','↑',w.id,queuePage*12+index===0?'disabled':'')+button('down','↓',w.id,queuePage*12+index===queued.length-1?'disabled':'')+button('queue','外す',w.id)+'</div>').join('')+(queuePages>1?'<div class="pagination">'+button('queue-previous','前へ','',!queuePage?'disabled':'')+'<span>'+(queuePage+1)+' / '+queuePages+'</span>'+button('queue-next','次へ','',queuePage+1>=queuePages?'disabled':'')+'</div>':'')+(!queued.length?'<p class="muted">作品から追加できます。</p>':'')+'</aside></div>';
 }
 app.render('<div class="shell">'+nav+'<main class="content">'+(notice?'<p class="notice">'+esc(notice)+'</p>':'')+content+'</main></div>',dynamicCss);
}
app.onData(draw);
app.onEvent(async e=>{
 try{
  notice=''; const id=Number(e.id);
  if(e.type==='click'){
   if(e.name==='select')selected=id;
   if(e.name==='previous')page=Math.max(0,page-1);
   if(e.name==='next')page++;
   if(e.name==='queue-previous')queuePage=Math.max(0,queuePage-1);
   if(e.name==='queue-next')queuePage++;
   if(e.name==='route'){page=0;await app.call('route.open',{route:e.id},e.token);}
   if(e.name==='detail')await app.call('work.open',{id},e.token);
   if(e.name==='launch')await app.call('game.launch',{id},e.token);
   if(['queue','up','down'].includes(e.name)){
    if(!app.data.library.some(work=>work.id===id))throw new Error('登録済みの作品を選んでください。');
    const list=queueIds(), index=list.indexOf(id);
    if(e.name==='queue'){if(index<0)list.push(id);else list.splice(index,1);}
    else{
     const visible=list.filter(id=>app.data.library.some(work=>work.id===id));
     const from=visible.indexOf(id), to=from+(e.name==='up'?-1:1);
     if(from<0||to<0||to>=visible.length)return;
     const other=list.indexOf(visible[to]);[list[index],list[other]]=[list[other],list[index]];
    }
    await save({...saved,queue:list},e.token);
   }
   if(e.name==='like'){const work=app.data.library.find(w=>w.id===id);await app.call('library.update',{ids:[id],liked:!work.liked},e.token);}
   if(e.name==='apply'){await app.call('library.update',{ids:[...checked],status:targetStatus},e.token);checked.clear();notice='状態を更新しました。';}
   if(e.name==='refresh')days=await app.call('history.read');
  }else if(e.type==='change'||e.type==='input'){
   if(e.name==='search'){search=e.value;page=0;}
   if(e.name==='target')targetStatus=Number(e.value);
   if(e.name==='check')e.checked?checked.add(id):checked.delete(id);
   if(e.name==='status')await app.call('library.update',{ids:[id],status:Number(e.value)},e.token);
   if(e.name==='goal'||e.name==='note'){
    const next={...saved,notes:{...saved.notes}};
    if(e.name==='goal')next.goalHours=Math.max(1,Math.min(10000,Number(e.value)||100));
    else next.notes[id]=e.value.slice(0,2000);
    await save(next,e.token);notice='拡張のデータを保存しました。';
   }
  }
 }catch(error){notice=error.message;}
 draw();
});
draw(); app.call('history.read').then(value=>{days=value;draw();}).catch(error=>{notice=error.message;draw();});`,
  },
};
