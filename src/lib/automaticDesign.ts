import {
  contrastRatio, DESIGN_SURFACES, designPackSchema, designPackVariables, formatDesignPack,
  NATIVE_LAYOUTS, readDesignJson, validateDesignPackValue, validateDesignSchema,
  type DesignPack, type DesignPalette, type NativeLayout, type Schema,
} from "./designPackCore";
import { designWorkspaceHtml, workspaceScript } from "./designWorkspace";
import { sessionTitlebar } from "./sessionTitlebar";
import { desktopTitlebarHtml } from "./desktopTitlebar";
import { validateDesignPack, validateDesignPackStyles } from "./validateDesignPack";
import { designColorRoles, referenceColors, type DesignColors } from "./designColors";

const format = "launcherg-design";
const layouts: Record<NativeLayout, string> = {
  glass: "サイドバーと一覧", gallery: "サイドバーと作品ギャラリー", atelier: "上部ナビと特集",
  orbit: "縦ナビとステージ", index: "ドックと目録", session: "上部ナビと表紙グリッド",
  folio: "左目録と下部の起動バー", pulse: "横型の作品棚と再開", shiori: "文字付きの左ナビと作品棚",
};
const gaps = { compact: "8px", balanced: "14px", spacious: "20px" };
const radii = { square: "0px", soft: "6px", round: "14px" };
const fonts = { sans: "system-ui,sans-serif", serif: '"Yu Mincho",serif', mono: '"Cascadia Mono",monospace' };
const artworkFits = { full: "contain", crop: "cover" };
type Recipe = {
  format: typeof format; version: 1; name: string; id: string; layout: NativeLayout;
  density: keyof typeof gaps; corners: keyof typeof radii; type: keyof typeof fonts; artwork: keyof typeof artworkFits;
  dark: DesignColors; light: DesignColors;
};

const choice = (values: readonly string[]): Schema => ({type: "string", enum: values});
const object = (properties: Record<string, Schema>): Schema => ({type: "object", properties, required: Object.keys(properties), additionalProperties: false});
const colorsSchema = object(Object.fromEntries(designColorRoles.map(role => [role, {type: "string", pattern: "^#[0-9a-fA-F]{6}$"}])));
export const automaticDesignSchema = object({
  format: choice([format]), version: {type: "integer", enum: [1]}, name: designPackSchema.properties!.name,
  id: designPackSchema.properties!.extension.properties!.id, layout: choice(NATIVE_LAYOUTS),
  density: choice(Object.keys(gaps)), corners: choice(Object.keys(radii)), type: choice(Object.keys(fonts)),
  artwork: choice(Object.keys(artworkFits)), dark: colorsSchema, light: colorsSchema,
} satisfies Record<keyof Recipe, Schema>);

const designOutputInstruction = '完成したデザインJSONを、コピーしてそのまま「デザインを追加」に貼り付けられるよう、`json` のコードブロックで提示してください。';

export function automaticDesignPrompt(request: string, reference: DesignPack | null = null): string {
  const appearance = reference ? JSON.stringify({
    name: reference.name,
    layout: reference.extension.view === "workspace" ? reference.extension.nativeLayout ?? "session" : undefined,
    dark: referenceColors(reference, "dark"),
    light: referenceColors(reference, "light"),
  }) : "";
  return `Launcherg-Modの全画面を一貫したUIにデザインしてください。
要望: ${request.trim() || "おまかせ"}${appearance ? `\n参考（要望を優先し、構成と配色を参考にする）: ${appearance}` : ""}
ゲームを探す・詳細を見る・起動する・記録を読む・状態を整理するWindowsアプリです。詳細のメモ・画像管理や設定、タイトルバー、補助画面も含め、操作と画面への接続はアプリが組み立てます。
レイアウト・配色・文字・余白・表紙の扱いを決め、以下のJSON項目をすべて埋めてください。
format: "${format}"、version: 1、name: デザイン名（60文字以内）、id: 英小文字で始まる英小文字・数字・ハイフンの3〜40文字
layout: ${NATIVE_LAYOUTS.map(layout => `${layout}（${layouts[layout]}）`).join(" / ")}
density: ${Object.keys(gaps).join(" / ")}（詰める / 標準 / 広く）、corners: ${Object.keys(radii).join(" / ")}（角 / 小丸 / 大丸）、type: ${Object.keys(fonts).join(" / ")}（ゴシック / 明朝 / 等幅）、artwork: ${Object.keys(artworkFits).join(" / ")}（全体を収める / 枠を埋める）
dark と light: それぞれ background（背景）、surface（パネル）、raised（重なった面）、accent（強調）の色を #RRGGBB で指定。文字色とコントラストはアプリが調整します。
${designOutputInstruction}`;
}

function mix(from: string, to: string, fraction: number): string {
  return "#" + [1, 3, 5].map(offset => {
    const a = Number.parseInt(from.slice(offset, offset + 2), 16);
    const b = Number.parseInt(to.slice(offset, offset + 2), 16);
    return Math.round(a + (b - a) * fraction).toString(16).padStart(2, "0");
  }).join("").toUpperCase();
}

function readableColor(color: string, target: string, backgrounds: string[], minimum: number): string {
  for (let step = 0; step < 20; step++) {
    const candidate = mix(color, target, step / 20);
    if (backgrounds.every(background => contrastRatio(candidate, background) >= minimum)) return candidate;
  }
  return target;
}

function palette(colors: DesignColors, mode: "dark" | "light"): DesignPalette {
  const [text, anchor] = mode === "dark" ? ["#FFFFFF", "#000000"] : ["#000000", "#FFFFFF"];
  const panel = (color: string) => readableColor(color, anchor, [text], 6);
  const background = panel(colors.background), surface = panel(colors.surface), raised = panel(colors.raised);
  const backgrounds = [background, surface, raised];
  const accent = readableColor(colors.accent, text, backgrounds, 4.5);
  const muted = readableColor(mix(surface, text, .70), text, backgrounds, 4.5);
  const actionText = contrastRatio(accent, "#000000") >= 4.5 ? "#000000" : "#FFFFFF";
  return {background, surface, raised, accent, text, muted, actionText, border: mix(surface, text, .28)};
}

function compile(recipe: Recipe): DesignPack {
  const gap = gaps[recipe.density], radius = radii[recipe.corners], font = fonts[recipe.type];
  const typography = `font-family:${font}`;
  const corners = `border-radius:${radius}`;
  const session = recipe.layout === "session";
  const titlebar = {
    html: session ? sessionTitlebar.html : desktopTitlebarHtml,
    css: sessionTitlebar.css + `\n:host button,.desktop-brand{${typography}} button:not(.window-controls button){${corners}}
@media(max-width:700px){.titlebar-brand-area{display:flex;position:absolute;left:0;top:48px;height:48px;width:clamp(24px,25vw,132px)}.desktop-brand{overflow:hidden;white-space:nowrap}}`,
  };
  const extension: DesignPack["extension"] = {
    id: recipe.id, view: "workspace", nativeLayout: recipe.layout, nativeRoutes: ["/settings/shortcut"],
    permissions: session ? ["native.ui", "library.read", "route.open"] : ["native.ui", "library.read"],
    html: designWorkspaceHtml, javascript: workspaceScript(session),
    css: `:host{${typography}} .ai-shell{display:grid;height:100%;min-height:0;grid-template-rows:${session ? "auto " : ""}minmax(0,1fr)}
.ai-content{display:block;min-height:0;min-width:0;height:100%}
.ai-nav{display:flex;flex-wrap:wrap;align-items:center;gap:${gap};padding:6px ${gap};border-bottom:1px solid var(--color-border-primary);background:rgb(var(--color-bg-secondary))}
.ai-nav button{padding:6px 12px;${corners};color:rgb(var(--color-text-primary))}
.ai-nav button:hover,.ai-nav button[aria-current]{background:rgb(var(--color-bg-tertiary))}
.ai-nav button:focus-visible{outline:2px solid rgb(var(--color-accent-primary))}
.native-content :is(h1,h2,h3,.ui-button,.ui-field,.ui-select){${typography}}
.native-content :is(.ui-button,.ui-card,.ui-field,.ui-select,.design-card,.session-poster,.shiori-artwork,.pulse-artwork,.work-hero-cover){${corners}}
.native-content :is(.session-posters,.shiori-artworks,.pulse-artworks){gap:${gap}}
.native-content :is(.session-poster-art,.shiori-artwork,.pulse-artwork,.work-hero-cover,.home-feature-cover) img{object-fit:${artworkFits[recipe.artwork]}}`,
  };
  const pack: DesignPack = {
    format: "launcherg-extension", version: 1, name: recipe.name, extension, titlebar,
    palettes: {dark: palette(recipe.dark, "dark"), light: palette(recipe.light, "light")},
  };
  const variables = (mode: "dark" | "light") => Object.entries(designPackVariables(pack, mode)).map(([key, value]) => `${key}:${value};`).join("");
  const windowCss = `#app{${variables("dark")}}:root[data-theme=light] #app{${variables("light")}} #app :is(button,input,select,textarea){${corners}}`;
  const background = "rgb(var(--color-bg-primary))", panel = "rgb(var(--color-bg-secondary))";
  const raised = "rgb(var(--color-bg-tertiary))", ink = "rgb(var(--color-text-primary))";
  const muted = "rgb(var(--color-text-secondary))", accent = "rgb(var(--color-accent-primary))";
  const border = "var(--color-border-primary)", actionInk = "rgb(var(--session-action-text))";
  const windowStyles: Record<Exclude<typeof DESIGN_SURFACES[number], "tooltip">, string> = {
    bigPicture: `#app .big-picture{${typography};--bp-page:${background};--bp-header:${panel};--bp-button:${raised};--bp-tile:${panel};--bp-tile-hover:${raised};--bp-search:${panel};--bp-dialog:${panel};--bp-border:${border};--bp-search-border:${border};--bp-launch-bg:${accent};--bp-launch-border:${accent};--bp-launch-hover:${accent};--bp-launch-text:${actionInk};--bp-action-ink:${actionInk};--bp-action-hover:${accent};--ink:${ink};--muted:${muted};--accent:${accent}}`,
    overlay: `#app .pause-overlay{${typography};background:rgba(var(--color-bg-primary),.88)}#app .pause-overlay .text-center{color:${ink}}`,
    screenshotWindow: `#app .screenshot-window{${typography}}#app .screenshot-viewer-footer{${typography};background:${panel};border-color:${border};color:${ink}}`,
    screenshotNotification: `#app .notification-shell{${typography};${corners};background:${panel};color:${ink};border-color:${border}}`,
    trayMenu: `#app .tray-root{${typography}}#app .tray-primary-cta{background:${panel};color:${ink};border-color:${border}}#app .tray-primary-cta:hover,#app .tray-recent-row:hover{background:${raised}}`,
    companion: `#app .mobile-shell{${variables("dark")}${typography};background:${background};color:${ink}}#app .mobile-shell .topbar{background:${panel};border-color:${border}}`,
  };
  pack.surfaces = Object.fromEntries(DESIGN_SURFACES.map(surface => [surface, surface === "tooltip"
    ? `.tippy-box{${typography};${corners};${variables("dark")}background:rgb(var(--color-tooltip-bg));color:rgb(var(--color-tooltip-text))}:root[data-theme=light] .tippy-box{${variables("light")}}`
    : windowCss + windowStyles[surface]]));
  return validateDesignPack(formatDesignPack(pack));
}

export function readDesignImport(text: string): DesignPack {
  const value = readDesignJson(text);
  if (typeof value === "object" && value !== null && "format" in value && value.format === format) {
    validateDesignSchema(value, automaticDesignSchema, "design");
    return compile(value as Recipe);
  }
  return validateDesignPackStyles(validateDesignPackValue(value));
}
