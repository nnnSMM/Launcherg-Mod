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
import { designSkillSummary } from "./designSkill";
import { designScreenBrief } from "./designScreenBrief";
import { EXTENSION_NAVIGATION_ROUTES } from "./extensionApi";

const format = "launcherg-design";
const gaps = { compact: "8px", balanced: "14px", spacious: "20px" };
const radii = { square: "0px", soft: "6px", round: "14px" };
const fonts = { sans: "system-ui,sans-serif", serif: '"Yu Mincho",serif', mono: '"Cascadia Mono",monospace' };
const artworkFits = { full: "contain", crop: "cover" };
type Recipe = {
  format: typeof format; version: 1; name: string; id: string; layout: NativeLayout;
  density: keyof typeof gaps; corners: keyof typeof radii; type: keyof typeof fonts; artwork: keyof typeof artworkFits;
  dark: DesignColors; light: DesignColors;
  css?: string;
  titlebar?: Partial<NonNullable<DesignPack["titlebar"]>>;
  surfaces?: DesignPack["surfaces"];
};

const choice = (values: readonly string[]): Schema => ({type: "string", enum: values});
const object = (properties: Record<string, Schema>): Schema => ({type: "object", properties, required: Object.keys(properties), additionalProperties: false});
const colorsSchema = object(Object.fromEntries(designColorRoles.map(role => [role, {type: "string", pattern: "^#[0-9a-fA-F]{6}$"}])));
const recipeFields = {
  format: choice([format]), version: {type: "integer", enum: [1]}, name: designPackSchema.properties!.name,
  id: designPackSchema.properties!.extension.properties!.id, layout: choice(NATIVE_LAYOUTS),
  density: choice(Object.keys(gaps)), corners: choice(Object.keys(radii)), type: choice(Object.keys(fonts)),
  artwork: choice(Object.keys(artworkFits)), dark: colorsSchema, light: colorsSchema,
} satisfies Record<Exclude<keyof Recipe, "css" | "titlebar" | "surfaces">, Schema>;
export const automaticDesignSchema: Schema = {
  ...object({
    ...recipeFields,
    css: designPackSchema.properties!.extension.properties!.css,
    titlebar: {...designPackSchema.properties!.titlebar, required: []},
    surfaces: designPackSchema.properties!.surfaces,
  }),
  required: Object.keys(recipeFields),
};

const designOutputInstruction = '完成したデザインJSONを、コピーしてそのまま「デザインを追加」に貼り付けられるよう、`json` のコードブロックで提示してください。';

export function automaticDesignPrompt(request: string, reference: DesignPack | null = null): string {
  const appearance = reference ? JSON.stringify({
    name: reference.name,
    layout: reference.extension.view === "workspace" ? reference.extension.nativeLayout ?? "session" : undefined,
    dark: referenceColors(reference, "dark"),
    light: referenceColors(reference, "light"),
  }) : "";
  return `Launcherg-Modの全画面を一貫したUIにデザインしてください。
要望: ${request.trim() || "おまかせ"}${appearance ? `\n参考（要望を優先。添付に元の実装があれば使う）: ${appearance}` : ""}
${reference ? "参考から活かす配置・情報の優先順位・装飾を選び、要望に沿って全画面へ展開してください。" : "ホームの情報配置・ナビ・作品の見せ方を独自HTMLとCSSで設計し、詳細・記録・編集も各画面の役割に合わせて配置してください。"}
${designSkillSummary}
${designScreenBrief}
出力は format:"launcherg-extension", version:1, name, extension:{id,view:"workspace",permissions,html,css,javascript,nativeLayout?,nativeRoutes?}。titlebar:{html,css} と surfaces で別領域も設計。JSONは64KiB以内。nameは60字以内、idは英小文字で始まる英小文字・数字・ハイフンの3〜40字。
Workerは app.data.route/theme/loading/error/library を読み、app.onData(draw) と初回 draw() から app.render(html)。library.read で得る作品情報は id/title/brand/status/liked/playSeconds/lastPlayedAt/launchable など。作品名は app.escape、画像は img[data-work-id]。日別記録は history.read({}) の id/date/seconds。
操作は data-event/data-id と app.onEvent で受け、app.call(method,args,e.token) で接続。work.open/game.launch は {id:Number(e.id)}、起動は launchable=true の作品。route.open の {route} は ${EXTENSION_NAVIGATION_ROUTES.join("、")}。library.update({ids,status?,liked?}) は1〜100件、statusは0〜3（library.write）。その他の移動・起動はメソッド名と同じ権限。1操作のtokenは1回使います。
新機能の保存データは app.state（初回null）。app.call("state.save",次のJSON,e.token) は state.write が必要。拡張固有データを全置換するので、他のキーを保持し、保存成功後に保持中の状態と表示を更新します。
標準部品を使う画面は native.ui と library.read を指定し、上表のslotを描画に1つ。初期HTMLへslotを固定せず、キー設定は nativeRoutes に /settings/shortcut を指定します。標準部品と外枠のShadow DOMは別です。それぞれの領域に届くCSSセレクターを使ってください。
タイトルバーには design/minimize/maximize/close を data-titlebar-action のbuttonで接続し、data-titlebar-drag を設けます。surfaces は ${DESIGN_SURFACES.join(", ")} のCSSです。明色はワークスペース・タイトルバーで :host([data-theme=light])、補助画面で :root[data-theme=light] を使います。
任意の palettes は dark/light 各8色（background/surface/raised/text/muted/accent/actionText/border、#RRGGBB）。文字と面のコントラストを保ち、外部URLに依存しないCSSにします。
制作資料があれば outputSchema、公開API、対象の部品構造、reference を参照してください。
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
    html: recipe.titlebar?.html ?? (session ? sessionTitlebar.html : desktopTitlebarHtml),
    css: recipe.titlebar?.css ?? sessionTitlebar.css + `\n:host button,.desktop-brand{${typography}} button:not(.window-controls button){${corners}}
@media(max-width:700px){.titlebar-brand-area{display:flex;position:absolute;left:0;top:48px;height:48px;width:clamp(24px,25vw,132px)}.desktop-brand{overflow:hidden;white-space:nowrap}}`,
  };
  const extension: DesignPack["extension"] = {
    id: recipe.id, view: "workspace", nativeLayout: recipe.layout, nativeRoutes: ["/settings/shortcut"],
    permissions: session ? ["native.ui", "library.read", "route.open"] : ["native.ui", "library.read"],
    html: designWorkspaceHtml, javascript: workspaceScript(session),
    css: recipe.css ?? `:host{${typography}} .ai-shell{display:grid;height:100%;min-height:0;grid-template-rows:${session ? "auto " : ""}minmax(0,1fr)}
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
  const windowStyles: Record<Exclude<typeof DESIGN_SURFACES[number], "tooltip" | "memo" | "portals">, string> = {
    bigPicture: `#app .big-picture{${typography};--bp-page:${background};--bp-header:${panel};--bp-button:${raised};--bp-tile:${panel};--bp-tile-hover:${raised};--bp-search:${panel};--bp-dialog:${panel};--bp-border:${border};--bp-search-border:${border};--bp-launch-bg:${accent};--bp-launch-border:${accent};--bp-launch-hover:${accent};--bp-launch-text:${actionInk};--bp-action-ink:${actionInk};--bp-action-hover:${accent};--ink:${ink};--muted:${muted};--accent:${accent}}`,
    overlay: `#app .pause-overlay{${typography};background:rgba(var(--color-bg-primary),.88)}#app .pause-overlay .text-center{color:${ink}}`,
    screenshotWindow: `#app .screenshot-window{${typography}}#app .screenshot-viewer-footer{${typography};background:${panel};border-color:${border};color:${ink}}`,
    screenshotNotification: `#app .notification-shell{${typography};${corners};background:${panel};color:${ink};border-color:${border}}`,
    trayMenu: `#app .tray-root{${typography}}#app .tray-primary-cta{background:${panel};color:${ink};border-color:${border}}#app .tray-primary-cta:hover,#app .tray-recent-row:hover{background:${raised}}`,
    companion: `#app .mobile-shell{${variables("dark")}${typography};background:${background};color:${ink}}#app .mobile-shell .topbar{background:${panel};border-color:${border}}`,
  };
  pack.surfaces = {
    ...Object.fromEntries(Object.entries(windowStyles).map(([surface, css]) => [surface, windowCss + css])),
    tooltip: `.tippy-box{${typography};${corners};${variables("dark")}background:rgb(var(--color-tooltip-bg));color:rgb(var(--color-tooltip-text))}:root[data-theme=light] .tippy-box{${variables("light")}}`,
    memo: `[data-design-memo],.CodeMirror,.editor-toolbar{${typography}}`,
    portals: "",
    ...recipe.surfaces,
  };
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
