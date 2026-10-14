import type { DesignPack } from "./designPack";
import { desktopTitlebarHtml } from "./desktopTitlebar";
import pulse from "./designSamples/pulse.css?raw";
import palette from "./designSamples/pulse-palette.css?raw";
import controls from "./designSamples/pulse-controls.css?raw";
import titlebar from "./designSamples/pulse-titlebar.css?raw";

// Only this authored CSS is compacted; user JSON is never rewritten.
const css = (palette + controls + pulse).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{};,>])\s*/g, "$1").trim();
export const pulseDesignPack: DesignPack = {
  format:"launcherg-extension", version:1, name:"Pulse",
  palettes:{
    dark:{background:"#0C1422",surface:"#141F30",raised:"#202F44",text:"#EDF4FF",muted:"#ADBED4",accent:"#8CCBFF",actionText:"#0C1422",border:"#3C4E67"},
    light:{background:"#F4F8FD",surface:"#FFFFFF",raised:"#E1EAF6",text:"#16253D",muted:"#42556F",accent:"#1B518E",actionText:"#FFFFFF",border:"#AFBED3"},
  },
  titlebar:{html:desktopTitlebarHtml,css:palette + titlebar},
  extension:{id:"pulse", view:"workspace", permissions:["library.read","native.ui"], nativeLayout:"folio", nativeRoutes:["/settings/shortcut"],
    html:'<div role="status" aria-label="画面を読み込み中"></div>',
    css:css + '.sample-native{display:block;height:100%;min-height:0}',
    javascript:`function draw(){const r=app.data.route;const view=r.startsWith('/works/')?'work':r==='/stats'?'stats':r==='/settings/play-status'?'play-status':r==='/settings/shortcut'?'shortcuts':'library';app.render('<main class="sample-native" data-native-view="'+view+'"></main>');}app.onData(draw);draw();`,
  },
};

// IDs are user-defined. Host-only styling is reserved for this exact bundle,
// including an identical JSON import, not an edited or unrelated pack's ID.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === "object") return '{' + Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([key,item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  return JSON.stringify(value);
}
const bundled = canonical(pulseDesignPack);
export const isBuiltinPulse = (pack: DesignPack | null) => pack?.extension.id === "pulse" && canonical(pack) === bundled;
