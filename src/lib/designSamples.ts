import type { DesignPack, NativeLayout } from "./designPack";
import { titlebarToolOrder } from "./designTitlebar";
import { desktopTitlebarHtml, previousDesktopTitlebarHtml as titlebarHtml } from "./desktopTitlebar";
import orbit from "./designSamples/orbit.css?raw";
import previousOrbit from "./designSamples/orbit-before-unification.css?raw";
import folio from "./designSamples/folio.css?raw";
import previousFolio from "./designSamples/folio-before-clear-badge.css?raw";
import folioPalette from "./designSamples/folio-palette.css?raw";
import atelierTitlebar from "./designSamples/atelier-titlebar.css?raw";
import orbitTitlebar from "./designSamples/orbit-titlebar.css?raw";
import orbitBigPicture from "./designSamples/orbit-big-picture.css?raw";
import folioBigPicture from "./designSamples/folio-big-picture.css?raw";
import orbitTooltip from "./designSamples/orbit-tooltip.css?raw";
import folioTooltip from "./designSamples/folio-tooltip.css?raw";
import screenshotWindow from "./designSamples/screenshot-window.css?raw";
import previousScreenshotWindow from "./designSamples/screenshot-window-before-round-exit.css?raw";
import orbitScreenshot from "./designSamples/orbit-screenshot.css?raw";
import trayMenu from "./designSamples/tray-menu.css?raw";
import orbitTrayPalette from "./designSamples/orbit-tray-menu.css?raw";
import { nagiDesign } from "./nagiDesign";

// The included designs are ordinary,
// editable packs; they use the same import, validation and storage as user JSON.
const titlebarBase = ':host{height:48px;font:13px/1.5 system-ui;color:rgb(var(--color-text-secondary));background:rgb(var(--color-bg-primary))}.desktop-titlebar{display:flex;align-items:center;height:100%;border-bottom:1px solid var(--color-border-primary)}nav{display:flex;align-items:center;gap:4px;padding:0 8px}.titlebar-brand-area{flex:1;min-width:20px;height:100%;display:flex;align-items:center;justify-content:center}.desktop-brand{display:flex;align-items:center;gap:8px;font-weight:600}.desktop-brand img{width:20px;height:20px}button{display:flex;align-items:center;justify-content:center;gap:6px;min-width:32px;height:32px;padding:0 7px;border:1px solid transparent;border-radius:5px;background:transparent;color:inherit}button:hover{background:rgb(var(--color-bg-tertiary));color:rgb(var(--color-text-primary))}svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.6}[data-titlebar-action=add]{padding:0 12px;background:rgba(var(--color-accent-primary),.12);border-color:rgba(var(--color-accent-primary),.4);font-size:12px}.divider{width:1px;height:20px;background:var(--color-border-primary);margin:0 4px}.window-controls{display:flex;height:100%;border-left:1px solid var(--color-border-primary)}.window-controls button{width:44px;height:100%;border:0;border-radius:0}.window-controls [data-titlebar-action=close]:hover{background:#B3261E;color:#FFFFFF}@media(max-width:700px){nav{gap:0;padding:0 2px}.titlebar-brand-area{display:none}[data-titlebar-action=add] span{display:none}.window-controls button{width:32px}button{min-width:28px;padding:0 3px}}';
const narrowTitlebar = '@media(max-width:700px){:host{height:96px}.desktop-titlebar{height:96px;position:relative;flex-wrap:wrap}.desktop-titlebar .titlebar-brand-area{display:none}.desktop-titlebar .titlebar-history{flex:0 0 calc(100% - 132px);height:48px}.desktop-titlebar .titlebar-preferences{flex:0 0 100%;height:48px;justify-content:flex-end;padding-right:12px}.window-controls{position:absolute;right:0;top:0;height:48px}.window-controls button{width:44px;height:48px}}';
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
export const legacyDesignSamples: readonly DesignPack[] = [
  snapshot("orbit",orbit,orbitTitlebar),
  {...snapshot("folio",folio,atelierTitlebar + folioPalette),name:"Folio · AtelierとSession"},
];
export const previousDesignSamples: readonly DesignPack[] = legacyDesignSamples.map(sample => ({
  ...sample, surfaces:{bigPicture:sample.extension.id === "folio" ? folioBigPicture : orbitBigPicture},
}));
export const previousSurfaceDesignSamples: readonly DesignPack[] = previousDesignSamples.map(sample => ({
  ...sample, surfaces:{...sample.surfaces,tooltip:sample.extension.id === "folio" ? folioTooltip : orbitTooltip},
}));
export const previousTitlebarDesignSamples: readonly DesignPack[] = previousSurfaceDesignSamples.map(sample => ({
  ...sample, surfaces:{...sample.surfaces,screenshotWindow:(sample.extension.id === "folio"
    ? folioPalette.replaceAll(':host([data-theme=light])', ':root[data-theme=light] .screenshot-window').replaceAll(':host', '.screenshot-window') + '.screenshot-window{--screenshot-radius:4px}'
    : orbitScreenshot) + previousScreenshotWindow},
}));
export const previousScreenshotDesignSamples: readonly DesignPack[] = previousTitlebarDesignSamples.map(sample => ({
  ...sample, titlebar:{...sample.titlebar!, html:desktopTitlebarHtml},
}));
export const previousCompactDesignSamples: readonly DesignPack[] = previousScreenshotDesignSamples.map(sample => ({
  ...sample, surfaces:{...sample.surfaces, screenshotWindow:sample.surfaces!.screenshotWindow!.replace(previousScreenshotWindow, screenshotWindow)},
}));
export const previousRailDesignSamples: readonly DesignPack[] = previousCompactDesignSamples.map(sample => sample.extension.id === "orbit" ? {
  ...sample,
  extension:{...sample.extension, css:sample.extension.css + '@media(min-width:651px){:host .orbit-layout{grid-template-columns:64px min-content minmax(0,1fr)}:host .orbit-rail :is(.library-navigation,.library-tools){padding-left:4px;padding-right:4px}}@media(min-width:651px) and (max-width:1150px){:host .orbit-layout{grid-template-columns:64px minmax(0,1fr)}:host .orbit-layout .desktop-catalog{left:64px}}'},
} : {
  ...sample,
  titlebar:{...sample.titlebar!, css:sample.titlebar!.css + '@media(min-width:701px){:host{height:44px}:host .desktop-titlebar{min-height:44px}:host .desktop-titlebar>div:last-child,:host .desktop-titlebar>div:last-child>button{height:44px}}'},
});
export const previousRailIconDesignSamples: readonly DesignPack[] = previousRailDesignSamples.map(sample => sample.extension.id === "orbit" ? {
  ...sample,
  extension:{...sample.extension, css:sample.extension.css + ':host .orbit-rail :is(a,button){width:48px;height:48px;min-width:48px;min-height:48px;padding:2px;gap:2px;font-size:9px;line-height:1.2}:host .orbit-rail :is(a,button) span{width:18px;height:18px}@media(min-width:651px){:host .orbit-layout{grid-template-columns:56px min-content minmax(0,1fr)}:host .orbit-rail :is(.library-navigation,.library-tools){padding-left:3px;padding-right:3px;gap:4px}}@media(min-width:651px) and (max-width:1150px){:host .orbit-layout{grid-template-columns:56px minmax(0,1fr)}:host .orbit-layout .desktop-catalog{left:56px}}'},
} : sample);
export const previousRailSpacingDesignSamples: readonly DesignPack[] = previousRailIconDesignSamples.map(sample => sample.extension.id === "orbit" ? {
  ...sample,
  extension:{...sample.extension, css:sample.extension.css + ':host .orbit-rail :is(a,button){padding-left:0;padding-right:0;white-space:nowrap}:host .orbit-rail :is(a,button) span{width:22px;height:22px;flex-shrink:0}'},
} : sample);
export const previousFolioRailSamples: readonly DesignPack[] = previousRailSpacingDesignSamples.map(sample => sample.extension.id === "orbit" ? {
  ...sample,
  extension:{...sample.extension, css:sample.extension.css + ':host .orbit-rail :is(.library-navigation,.library-tools){gap:8px}'},
} : sample);
export const previousFolioChromeSamples: readonly DesignPack[] = previousFolioRailSamples.map(sample => sample.extension.id === "folio" ? {
  ...sample,
  titlebar:{...sample.titlebar!, css:titlebarBase + folioPalette + ':host{height:44px}.desktop-brand{display:none}.titlebar-preferences{gap:2px;padding:0 10px}.titlebar-preferences button{width:30px;min-width:30px;height:30px;padding:5px}.titlebar-preferences [data-titlebar-action=companion],.titlebar-preferences [data-titlebar-action=theme]{margin-left:8px}.titlebar-preferences svg{width:16px;height:16px}' + narrowTitlebar},
  extension:{...sample.extension, css:sample.extension.css + ':host .atelier-layout.folio-workspace{grid-template: minmax(0,1fr)/52px min-content minmax(0,1fr)}:host .atelier-layout.folio-home-workspace{grid-template-rows:auto minmax(0,1fr) auto}:host .atelier-layout.folio-workspace .desktop-catalog{grid-column:2;grid-row:1;border-left:0;border-right:1px solid var(--color-border-primary)}:host .atelier-layout.folio-home-workspace .desktop-catalog{grid-row:1 / 3}:host .atelier-layout.folio-workspace .desktop-content{grid-column:3;grid-row:1}@media(max-width:850px){:host .atelier-layout.folio-workspace .desktop-catalog{position:absolute;left:52px;right:auto;top:0;bottom:0;height:100%;z-index:40}}:host .folio-rail .library-navigation,:host .folio-rail .library-tools{display:grid;gap:8px;padding:0;border:0}:host .folio-rail :is(a,button){display:flex;flex-direction:column;justify-content:center;gap:2px;width:42px;min-height:42px;padding:4px 0;border-radius:8px;font-size:9px;line-height:1.15;white-space:nowrap}:host .folio-rail :is(a,button) span{width:20px;height:20px;flex-shrink:0}:host .folio-rail .nav-current{background:rgb(var(--color-bg-tertiary))}:host .folio-rail .nav-current span{color:rgb(var(--color-text-primary))}:host .folio-workspace .library-sidebar{border-radius:12px 0 0 0}'}
} : sample);
export const previousFolioUnifiedSamples: readonly DesignPack[] = previousFolioChromeSamples.map(sample => sample.extension.id === "folio" ? {
  ...sample,
  titlebar:{...sample.titlebar!,
    html:sample.titlebar!.html.replace(/(<button data-titlebar-action="companion"[\s\S]*?<\/button>)(<button data-titlebar-action="big-picture"[\s\S]*?<\/button>)(<button data-titlebar-action="theme"[\s\S]*?<\/button>)/, "$3$1$2").replace(/(<div class="titlebar-brand-area".*?<\/div>)(<nav class="titlebar-preferences".*?<\/nav>)/, "$2$1"),
    css:titlebarBase + folioPalette + ':host{height:44px;background:rgb(28,37,44)}:host([data-theme=light]){background:rgb(219,229,237)}.desktop-titlebar{border:0}.desktop-brand{display:none}.titlebar-history,.titlebar-preferences{gap:2px;padding:0 4px}.titlebar-preferences{padding-left:8px}.titlebar-preferences [data-titlebar-action=companion]{margin-left:10px}.titlebar-history [data-titlebar-action=add]{padding:0 7px;border:0;background:transparent}.titlebar-history [data-titlebar-action=add] span{display:none}.titlebar-history button,.titlebar-preferences button:not([data-titlebar-action=update]){width:32px;min-width:32px;height:32px;padding:7px}.titlebar-history svg,.titlebar-preferences svg{width:18px;height:18px}.window-controls{border:0}.window-controls button{height:44px}' + narrowTitlebar + '@media(max-width:700px){.titlebar-preferences{justify-content:flex-start;padding-left:8px}}'},
  extension:{...sample.extension, css:sample.extension.css + ':host{--folio-chrome:28,37,44}:host([data-theme=light]){--folio-chrome:219,229,237}:host .atelier-layout.folio-workspace{background:rgb(var(--folio-chrome))}:host .folio-workspace .folio-rail{border:0;background:rgb(var(--folio-chrome))}:host .folio-workspace::before{content:"";position:absolute;inset:0 0 0 52px;border:1px solid var(--color-border-primary);border-radius:12px 12px 0 0;pointer-events:none;z-index:3}:host .folio-workspace .desktop-content{border-radius:0 12px 0 0;background:rgb(var(--color-bg-primary))}:host .folio-home-workspace .desktop-tabs{border-radius:0 12px 0 0;background:rgb(var(--color-bg-primary))}:host .folio-workspace .desktop-catalog{border-radius:12px 0 0 0;overflow:hidden}:host .folio-workspace .folio-rail :is(a,button){width:36px;height:36px;min-width:36px;min-height:36px;margin:0 auto;padding:0}:host .folio-workspace .folio-rail :is(a,button) span{width:19px;height:19px}:host .folio-workspace .folio-rail :is(a,button).nav-current{background:rgba(255,255,255,.08);box-shadow:none;color:rgb(var(--color-text-primary));font-weight:400}:host([data-theme=light]) .folio-workspace .folio-rail :is(a,button).nav-current{background:rgba(0,0,0,.08)}:host .folio-workspace .folio-rail :is(a,button).nav-current span{color:inherit}'}
} : sample);
export const previousFolioSlimSamples: readonly DesignPack[] = previousFolioRailSamples.map(sample => sample.extension.id === "folio" ? {
  ...sample,
  titlebar:{...sample.titlebar!, css:sample.titlebar!.css + '@media(min-width:701px){:host{height:36px}:host .desktop-titlebar{min-height:36px}:host .desktop-titlebar>div:last-child,:host .desktop-titlebar>div:last-child>button{height:36px}:host .desktop-brand{font-size:17px}:host .desktop-brand img{width:20px;height:20px}}'},
} : sample);
export const previousToolOrderSamples: readonly DesignPack[] = previousFolioSlimSamples.map(sample => sample.extension.id === "folio" ? {
  ...sample,
  titlebar:{...sample.titlebar!, html:sample.titlebar!.html.replace('<nav class="titlebar-preferences" aria-label="ツール">', '<nav class="titlebar-preferences" aria-label="ツール"><button data-titlebar-action="help" aria-label="使い方" title="使い方"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 3M12 17h.01"/></svg></button>'), css:sample.titlebar!.css + ':host .desktop-titlebar .titlebar-history [aria-label=ゲーム追加]{height:26px;min-width:26px;padding:0 8px;margin-left:4px;border-radius:4px}:host .desktop-titlebar .titlebar-history [aria-label=ゲーム追加] svg{width:16px;height:16px}'},
} : sample);
function orderTitlebarTools(html: string) {
  return html.replace(/(<nav class="titlebar-preferences"[^>]*>)([\s\S]*?)(<\/nav>)/, (_, open, tools: string, close) => {
    const buttons = [...tools.matchAll(/<button data-titlebar-action="([a-z-]+)"[\s\S]*?<\/button>/g)];
    return open + titlebarToolOrder.map(action => buttons.find(button => button[1] === action)?.[0] ?? "").join("") + close;
  });
}
export const previousTrayMenuSamples: readonly DesignPack[] = previousToolOrderSamples.map(sample => ({
  ...sample,
  titlebar: { ...sample.titlebar!,
    html: orderTitlebarTools(sample.titlebar!.html),
    css: sample.titlebar!.css.replace('.titlebar-preferences [data-titlebar-action=companion],.titlebar-preferences [data-titlebar-action=theme]', '.titlebar-preferences [data-titlebar-action=companion],.titlebar-preferences [data-titlebar-action=help]'),
  },
}));
const updatedTraySamples = previousTrayMenuSamples.map(sample => ({
  ...sample,
  surfaces: { ...sample.surfaces, trayMenu: (sample.extension.id === "folio"
    ? folioPalette.replaceAll(':host([data-theme=light])', ':root[data-theme=light] .tray-root').replaceAll(':host', '.tray-root')
    : orbitTrayPalette) + trayMenu + (sample.extension.id === "folio" ? '.tray-root{--tray-radius:4px}' : '') },
}));
// Keep the two migration targets in their historical order.
export const designSamples: readonly DesignPack[] = [
  ...updatedTraySamples,
  nagiDesign(snapshot("shiori", "", ""), {html: orderTitlebarTools(desktopTitlebarHtml), css: titlebarBase}),
];
const oldFolio = {...snapshot("folio",previousFolio,atelierTitlebar + folioPalette),name:"Folio · AtelierとSession"};
export const previousFolioSamples: readonly DesignPack[] = [oldFolio, {...oldFolio,surfaces:{bigPicture:folioBigPicture}}];
const oldOrbit = snapshot("orbit",previousOrbit,orbitTitlebar);
export const previousOrbitSamples: readonly DesignPack[] = [oldOrbit, {...oldOrbit,surfaces:{bigPicture:orbitBigPicture}}, {...oldOrbit,surfaces:{bigPicture:orbitBigPicture,tooltip:orbitTooltip}}];
