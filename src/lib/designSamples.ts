import type { DesignPack, NativeLayout } from "./designPack";
import { exampleExtensionPack } from "./extensionExample";
import { sessionTitlebar } from "./sessionTitlebar";
import glass from "./designSamples/glass.css?raw";
import gallery from "./designSamples/gallery.css?raw";
import atelier from "./designSamples/atelier.css?raw";
import orbit from "./designSamples/orbit.css?raw";
import index from "./designSamples/index.css?raw";
import folio from "./designSamples/folio.css?raw";
import folioPalette from "./designSamples/folio-palette.css?raw";
import glassTitlebar from "./designSamples/glass-titlebar.css?raw";
import galleryTitlebar from "./designSamples/gallery-titlebar.css?raw";
import atelierTitlebar from "./designSamples/atelier-titlebar.css?raw";
import orbitTitlebar from "./designSamples/orbit-titlebar.css?raw";
import indexTitlebar from "./designSamples/index-titlebar.css?raw";

// Final snapshots of the six desktop designs at 7812784. These are ordinary,
// editable packs; they use the same import, validation and storage as user JSON.
const titlebarBase = ':host{height:48px;font:13px/1.5 system-ui;color:rgb(var(--color-text-secondary));background:rgb(var(--color-bg-primary))}.desktop-titlebar{display:flex;align-items:center;height:100%;border-bottom:1px solid var(--color-border-primary)}nav{display:flex;align-items:center;gap:4px;padding:0 8px}.titlebar-brand-area{flex:1;min-width:20px;height:100%;display:flex;align-items:center;justify-content:center}.desktop-brand{display:flex;align-items:center;gap:8px;font-weight:600}.desktop-brand img{width:20px;height:20px}button{display:flex;align-items:center;justify-content:center;gap:6px;min-width:32px;height:32px;padding:0 7px;border:1px solid transparent;border-radius:5px;background:transparent;color:inherit}button:hover{background:rgb(var(--color-bg-tertiary));color:rgb(var(--color-text-primary))}svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.6}[data-titlebar-action=add]{padding:0 12px;background:rgba(var(--color-accent-primary),.12);border-color:rgba(var(--color-accent-primary),.4);font-size:12px}.divider{width:1px;height:20px;background:var(--color-border-primary);margin:0 4px}.window-controls{display:flex;height:100%;border-left:1px solid var(--color-border-primary)}.window-controls button{width:44px;height:100%;border:0;border-radius:0}.window-controls [data-titlebar-action=close]:hover{background:#B3261E;color:#FFFFFF}@media(max-width:700px){nav{gap:0;padding:0 2px}.titlebar-brand-area{display:none}[data-titlebar-action=add] span{display:none}.window-controls button{width:32px}button{min-width:28px;padding:0 3px}}';
const extraHistory = '<button data-titlebar-action="sidebar" aria-label="目録の表示を切り替える" title="目録の表示を切り替える"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg></button>';
const homeButton = '<button data-titlebar-action="home" aria-label="ホーム" title="ホーム"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10H3zM9 20v-8h6v8"/></svg></button>';
const narrowTitlebar = '@media(max-width:700px){:host{height:96px}.desktop-titlebar{height:96px;position:relative;flex-wrap:wrap}.desktop-titlebar .titlebar-brand-area{display:none}.desktop-titlebar .titlebar-history{flex:0 0 calc(100% - 132px);height:48px}.desktop-titlebar .titlebar-preferences{flex:0 0 100%;height:48px;justify-content:flex-end;padding-right:12px}.window-controls{position:absolute;right:0;top:0;height:48px}.window-controls button{width:44px;height:48px}}';
const titlebarHtml = sessionTitlebar.html.replace('<nav class="titlebar-history" aria-label="履歴">', '<nav class="titlebar-history" aria-label="履歴">' + extraHistory).replace('<span class="divider">', homeButton + '<span class="divider">');
function snapshot(layout: NativeLayout, css: string, titlebarCss: string): DesignPack {
  return {
    format:"launcherg-extension", version:1, name:layout[0].toUpperCase() + layout.slice(1) + " · 完全再現サンプル",
    titlebar:{html:titlebarHtml, css:titlebarBase + titlebarCss + (layout === "atelier" || layout === "folio" ? ':host{height:56px}' : '') + narrowTitlebar},
    extension:{id:layout, view:"workspace", permissions:["library.read","native.ui"], nativeLayout:layout, nativeRoutes:["/settings/shortcut"],
      html:'<p>デザインを準備しています…</p>',
      css:css + '.sample-native{display:block;height:100%;min-height:0}',
      javascript:`function draw(){const r=app.data.route;const view=r.startsWith('/works/')?'work':r==='/stats'?'stats':r==='/settings/play-status'?'play-status':r==='/settings/shortcut'?'shortcuts':'library';app.render('<main class="sample-native" data-native-view="'+view+'"></main>');}app.onData(draw);draw();`,
    },
  };
}
export const designSamples: readonly DesignPack[] = [
  snapshot("glass",glass,glassTitlebar), snapshot("gallery",gallery,galleryTitlebar),
  snapshot("atelier",atelier,atelierTitlebar), snapshot("orbit",orbit,orbitTitlebar),
  snapshot("index",index,indexTitlebar), exampleExtensionPack,
  {...snapshot("folio",folio,atelierTitlebar + folioPalette),name:"Folio · AtelierとSession"},
];
