import { designPackVariables, type DesignPack, type DesignTitlebar } from "./designPackCore";
import tray from "./designSamples/tray-menu.css?raw";
import screenshot from "./designSamples/screenshot-window.css?raw";
import screens from "./designSamples/shiori-screens.css?raw";
import library from "./designSamples/nagi.css?raw";
import coast from "./designSamples/nagi-coast.css?raw";
import chrome from "./designSamples/nagi-titlebar.css?raw";
import bigPicture from "./designSamples/nagi-big-picture.css?raw";

const palettes = {
  dark: { background:"#111A2D", surface:"#1C273D", raised:"#273652", text:"#F5F6FF", muted:"#B3C2DA", accent:"#FFBA9C", actionText:"#301E28", border:"#354563" },
  light: { background:"#EFF6F9", surface:"#FFFFFF", raised:"#DFEDF4", text:"#162F47", muted:"#4D657C", accent:"#086479", actionText:"#FFFFFF", border:"#C7DBE4" },
};

const compact = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g," ").replace(/\s*([{};,>])\s*/g,"$1").trim();

export function nagiDesign(base: DesignPack, {html, css}: DesignTitlebar): DesignPack {
  const pack = { ...base, palettes, name:"Nagi · 凪" };
  const colors = (mode: "dark" | "light") => Object.entries(designPackVariables(pack, mode))
    .map(([key, value]) => key + ":" + value + ";").join("");
  const surface = (root: string) => `${root}{${colors("dark")}}:root[data-theme=light] ${root}{${colors("light")}}`;
  return {
    ...pack,
    titlebar: {
      html: html.replace('<img data-titlebar-icon alt="">', '<svg viewBox="0 0 28 24" aria-hidden="true"><path d="M6 12a8 8 0 0 1 16 0M1 14q5-3 13 0t13 0M4 18q4-2 10 0t10 0M10 22h8"/></svg>'),
      css: css + compact(chrome),
    },
    extension: {
      ...base.extension, id:"nagi",
      css: base.extension.css + compact(screens + library + coast),
    },
    surfaces: {
      bigPicture,
      trayMenu: surface(".tray-root") + tray,
      screenshotWindow: surface(".screenshot-window") + ".screenshot-window{--screenshot-radius:12px}"
        + screenshot.replaceAll("color:#fff", "color:rgb(var(--session-action-text))"),
      tooltip: `.tippy-box[data-theme~="default"],.tippy-box[data-theme~="titlebar"]{background:#1c273d;color:#f5f6ff;border:1px solid #647895;border-radius:9px;box-shadow:0 5px 18px #07112a55}
        :root[data-theme="light"] .tippy-box[data-theme~="default"],:root[data-theme="light"] .tippy-box[data-theme~="titlebar"]{background:#fff;color:#162f47;border-color:#a2bfce;box-shadow:0 5px 18px #19384c22}`,
      portals: `:is(.glass-menu-surface,.presentation-modal-panel,.update-dialog,.toastify){background:rgb(var(--color-bg-secondary));color:rgb(var(--color-text-primary));border:1px solid var(--color-border-primary);border-radius:14px;box-shadow:0 12px 42px #08132e38}`,
    },
  };
}
