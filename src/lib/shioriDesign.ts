import type { DesignPack } from "./designPack";
import { shioriTitlebarHtml } from "./shioriTitlebar";
import palette from "./designSamples/shiori-palette.css?raw";
import controls from "./designSamples/shiori-controls.css?raw";
import workspace from "./designSamples/shiori.css?raw";
import screens from "./designSamples/shiori-screens.css?raw";
import titlebar from "./designSamples/shiori-titlebar.css?raw";

const css = (palette + controls + workspace + screens).replace(/\s+/g," ").replace(/\s*([{};,>])\s*/g,"$1").trim();
export const shioriDesignPack: DesignPack = {
  format:"launcherg-extension",version:1,name:"Shiori · 栞",
  palettes:{
    dark:{background:"#1D1E1A",surface:"#252721",raised:"#31342C",text:"#EFEBDE",muted:"#B7B9A8",accent:"#B8C993",actionText:"#1C2214",border:"#565C4C"},
    light:{background:"#F5F2E9",surface:"#FDFBF5",raised:"#E9E8DB",text:"#2A3125",muted:"#616956",accent:"#4C6333",actionText:"#FFFFF9",border:"#C5C9B8"},
  },
  titlebar:{html:shioriTitlebarHtml,css:palette+titlebar},
  extension:{id:"shiori",view:"workspace",permissions:["library.read","native.ui"],nativeLayout:"shiori",nativeRoutes:["/settings/shortcut"],
    html:'<div role="status" aria-label="書庫を読み込み中"></div>',
    css:css+'.sample-native{display:block;height:100%;min-height:0}',
    javascript:`function draw(){const r=app.data.route;const view=r.startsWith('/works/')?'work':r==='/stats'?'stats':r==='/settings/play-status'?'play-status':r==='/settings/shortcut'?'shortcuts':'library';app.render('<main class="sample-native" data-native-view="'+view+'"></main>');}app.onData(draw);draw();`,
  },
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value === "object") return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}';
  return JSON.stringify(value);
}
const bundled = canonical(shioriDesignPack);
export const isBuiltinShiori = (pack: DesignPack | null) => pack?.extension.id === "shiori" && canonical(pack) === bundled;
