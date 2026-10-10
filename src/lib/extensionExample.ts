import type { DesignPack } from "./designPack";
import sessionCss from "./sessionExtension.css?raw";
import { sessionTitlebar } from "./sessionTitlebar";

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
    id:"session",view:"workspace",permissions:["library.read","route.open","native.ui"],
    nativeRoutes:["/settings/shortcut"],
    html:"<p>Sessionを準備しています…</p>",
    css:sessionCss + '\n:host{height:100%;display:block}.session-sample{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr)}.session-navigation{display:flex;justify-content:space-between;gap:12px;padding:4px 24px;border-block:1px solid var(--color-border-primary);flex-wrap:wrap}.library-navigation,.library-tools{display:flex;gap:6px;align-items:center}.session-navigation button{font:12px/1.6 system-ui;color:inherit;background:transparent;border:0;border-radius:5px;padding:8px 14px;min-height:40px;display:flex;align-items:center;gap:8px}.session-navigation .nav-current{background:rgb(var(--color-bg-tertiary));color:rgb(var(--color-accent-accent))}.session-native{min-height:0;height:100%;display:block}.session-navigation svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7}@media(max-width:650px){.session-navigation{padding:4px 12px;gap:4px}.session-navigation button{padding:6px 8px;font-size:10px}.library-navigation,.library-tools{gap:2px}.library-tools{margin-left:auto}}',
    javascript:`
const esc=app.escape;
const icons={home:'<path d="m3 10 9-7 9 7v10H3z M9 20v-8h6v8"/>',stats:'<path d="M5 20V10m7 10V4m7 16V8"/>',status:'<path d="m3 6 2 2 4-4m3 3h9M3 15l2 2 4-4m3 3h9"/>',keys:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 9h1m3 0h1m3 0h1m3 0h1M5 13h1m3 0h1m3 0h1m3 0h1M7 16h10"/>',help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 2v2"/>'};
const button=(label,route,icon,active)=>'<button data-event="route" data-id="'+route+'" '+(active?'class="nav-current" aria-current="page"':'')+'><svg viewBox="0 0 24 24" aria-hidden="true">'+icons[icon]+'</svg>'+label+'</button>';
function draw(){
 const route=app.data.route;
 const view=route.startsWith('/works/')?'work':route==='/stats'?'stats':route==='/settings/play-status'?'play-status':route==='/settings/shortcut'?'shortcuts':route==='/settings/design'?'design':'library';
 const nativeView=view==='design'?'library':view;
 const navigation='<header class="session-navigation"><nav class="library-navigation" aria-label="メインナビゲーション">'+button('ホーム','/','home',view==='library')+button('プレイ記録','/stats','stats',view==='stats')+button('状態編集','/settings/play-status','status',view==='play-status')+'</nav><nav class="library-tools" aria-label="ツール">'+button('キー設定','/settings/shortcut','keys',view==='shortcuts')+'<button data-event="help"><svg viewBox="0 0 24 24" aria-hidden="true">'+icons.help+'</svg>使い方</button></nav></header>';
 app.render('<div class="session-sample">'+navigation+'<main class="session-native" data-native-view="'+nativeView+'"></main></div>');
}
app.onData(draw);
app.onEvent(async e=>{if(e.type==='click'&&e.name==='route'){try{await app.call('route.open',{route:e.id},e.token);}catch(error){app.render('<p role="alert">'+esc(error.message)+'</p>');}}else if(e.type==='click'&&e.name==='help'){await app.call('help.open',{},e.token);}});
draw();`,
  },
};
