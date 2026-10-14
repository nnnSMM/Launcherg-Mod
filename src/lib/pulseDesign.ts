import type { DesignPack } from "./designPack";
import { pulseTitlebarHtml } from "./pulseTitlebar";
import pulse from "./designSamples/pulse.css?raw";
import palette from "./designSamples/pulse-palette.css?raw";
import controls from "./designSamples/pulse-controls.css?raw";
import titlebar from "./designSamples/pulse-titlebar.css?raw";

// Only this authored CSS is compacted; user JSON is never rewritten.
const css = (palette + controls + pulse).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{};,>])\s*/g, "$1").trim();
export const pulseDesignPack: DesignPack = {
  format:"launcherg-extension", version:1, name:"Pulse",
  palettes:{
    dark:{background:"#131720",surface:"#1E2430",raised:"#2B3342",text:"#F1F4FA",muted:"#BDC8D8",accent:"#C5BEFF",actionText:"#131720",border:"#424D62"},
    light:{background:"#F5F6FC",surface:"#FFFFFF",raised:"#E5E9F3",text:"#212839",muted:"#47556C",accent:"#5146A8",actionText:"#FFFFFF",border:"#B7C0D4"},
  },
  titlebar:{html:pulseTitlebarHtml,css:palette + titlebar},
  extension:{id:"pulse", view:"workspace", permissions:["library.read","native.ui"], nativeLayout:"pulse", nativeRoutes:["/settings/shortcut"],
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
