export const designWorkspaceHtml = "";

export function workspaceScript(includeNavigation: boolean): string {
  return `let notice='';
function draw(){
 const route=app.data.route;
 const view=route.startsWith('/works/')?'work':route==='/stats'?'stats':route==='/settings/play-status'?'play-status':route==='/settings/shortcut'?'shortcuts':'library';
 const links=[['ホーム','/'],['プレイ記録','/stats'],['状態編集','/settings/play-status'],['キー設定','/settings/shortcut']];
 const nav=links.map(([label,path])=>'<button data-event="navigate" data-id="'+path+'"'+(route===path?' aria-current="page"':'')+'>'+label+'</button>').join('');
 const alert=notice?'<p role="alert">'+app.escape(notice)+'</p>':'';
 const navigation=${includeNavigation}?'<nav class="ai-nav" aria-label="メインナビゲーション">'+nav+alert+'</nav>':'';
 app.render('<div class="ai-shell">'+navigation+'<main class="ai-content" data-native-view="'+view+'"></main></div>');
}
app.onData(draw);
app.onEvent(async e=>{
 if(e.type==='click'&&e.name==='navigate'){
  notice='';
  try{await app.call('route.open',{route:e.id},e.token);}
  catch(error){notice=String(error.message||error);draw();}
 }
});
draw();`;
}
