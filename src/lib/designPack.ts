import { extensionAuthoringContract } from "./extensionContract";
import { designAuthoringGuide, designReferenceGuide } from "./designAuthoring";
import { designAnatomyGuide } from "./designAnatomy";
export const MAX_DESIGN_LENGTH = 65536;
export const MAX_EXTENSION_CSS = 32768;

export function formatDesignPack(pack: DesignPack): string {
  const compact = JSON.stringify(pack);
  const pretty = JSON.stringify(pack, null, 2);
  return new TextEncoder().encode(pretty).byteLength <= MAX_DESIGN_LENGTH ? pretty : compact;
}

type Schema = {
  type: "object" | "string" | "integer" | "array";
  items?: Schema;
  maxItems?: number;
  uniqueItems?: boolean;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  enum?: readonly (string | number)[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
};
const object = (properties: Record<string, Schema>): Schema => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const choice = (values: readonly string[]): Schema => ({ type: "string", enum: values });
const color: Schema = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const paletteSchema = object({ background: color, surface: color, raised: color, text: color, muted: color, accent: color, actionText: color, border: color });
export const EXTENSION_PERMISSIONS = ["library.read", "history.read", "library.write", "work.open", "route.open", "game.launch", "state.write", "native.ui"] as const;
// Preserve saved pack definitions containing retired labels; they grant no API
// access and are excluded from the schema given to external authors.
const RETIRED_PERMISSIONS = ["queue.read", "queue.write"] as const;
export type ExtensionPermission = typeof EXTENSION_PERMISSIONS[number] | typeof RETIRED_PERMISSIONS[number];
export type DesignTitlebar = { html: string; css: string };
export const DESIGN_SURFACES = ["bigPicture", "overlay", "screenshotWindow", "screenshotNotification", "trayMenu", "companion", "tooltip"] as const;
export type DesignSurface = typeof DESIGN_SURFACES[number];
export type SurfaceStyles = Partial<Record<DesignSurface, string>>;
const surfaceStylesSchema: Schema = { type: "object", properties: Object.fromEntries(DESIGN_SURFACES.map(key => [key, { type: "string", maxLength: 8192 }])), required: [], additionalProperties: false };
const titlebarSchema = object({
  html: { type: "string", minLength: 1, maxLength: 8192 },
  css: { type: "string", maxLength: 8192 },
});
export const NATIVE_LAYOUTS = ["glass", "gallery", "atelier", "orbit", "index", "session", "folio", "pulse", "shiori"] as const;
export type NativeLayout = typeof NATIVE_LAYOUTS[number];
export type DesignExtension = { id: string; view: "workspace" | "page"; permissions: ExtensionPermission[]; html: string; css: string; javascript: string; nativeRoutes?: "/settings/shortcut"[]; nativeLayout?: NativeLayout };
const extensionSchema = object({
  id: { type: "string", pattern: "^[a-z][a-z0-9-]{2,39}$" }, view: choice(["workspace", "page"]),
  permissions: { type: "array", items: choice(EXTENSION_PERMISSIONS), maxItems: 10, uniqueItems: true },
  html: { type: "string", maxLength: 40000 }, css: { type: "string", maxLength: MAX_EXTENSION_CSS }, javascript: { type: "string", maxLength: 40000 },
  nativeRoutes: { type: "array", items: choice(["/settings/shortcut"]), maxItems: 1, uniqueItems: true },
  nativeLayout: choice(NATIVE_LAYOUTS),
});
extensionSchema.required = ["id", "view", "permissions", "html", "css", "javascript"];

export const designPackSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Launcherg AI Extension Pack v1",
  ...object({
    format: choice(["launcherg-extension"]), version: { type: "integer", enum: [1] },
    name: { type: "string", minLength: 1, maxLength: 60 },
    palettes: object({ dark: paletteSchema, light: paletteSchema }),
    extension: extensionSchema,
    titlebar: titlebarSchema,
    surfaces: surfaceStylesSchema,
  }),
  required: ["format", "version", "name", "extension"],
};

export type DesignPalette = { background: string; surface: string; raised: string; text: string; muted: string; accent: string; actionText: string; border: string };
export type DesignPack = {
  format: "launcherg-extension"; version: 1; name: string;
  palettes?: { dark: DesignPalette; light: DesignPalette };
  extension: DesignExtension;
  titlebar?: DesignTitlebar;
  surfaces?: SurfaceStyles;
};

export const exampleDesignPack: DesignPack = {
  format: "launcherg-extension", version: 1, name: "Lavender Studio",
  palettes: {
    dark: { background: "#191622", surface: "#252032", raised: "#332B43", text: "#F5F0FF", muted: "#C9BFD8", accent: "#CEB8FF", actionText: "#27163E", border: "#5A4C6C" },
    light: { background: "#FAF7FF", surface: "#F0EAF9", raised: "#E5DBF0", text: "#2D203B", muted: "#5F4C71", accent: "#66328B", actionText: "#FFFFFF", border: "#B6A4CA" },
  },
  extension: { id: "lavender-studio", view: "page", permissions: [], html: "<h1>自分だけの画面</h1>", css: ":host{padding:32px;display:block}h1{font-size:32px}", javascript: "app.render('<h1>自分だけの画面</h1><p>AIに新しいUIや機能を依頼してください。</p>');" },
};

function validate(value: unknown, schema: Schema, path: string): void {
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path}: オブジェクトが必要です。`);
    const entries = value as Record<string, unknown>;
    for (const key of Object.keys(entries)) if (!Object.hasOwn(schema.properties!, key)) throw new Error(`${path}.${key}: 未対応の項目です。`);
    for (const key of schema.required!) {
      if (!Object.hasOwn(entries, key)) throw new Error(`${path}.${key}: 必須項目です。`);
    }
    for (const key of Object.keys(entries)) validate(entries[key], schema.properties![key], `${path}.${key}`);
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length > (schema.maxItems ?? Infinity) || schema.uniqueItems && new Set(value).size !== value.length) throw new Error(`${path}: 配列の件数・重複を確認してください。`);
    value.forEach((entry, index) => validate(entry, schema.items!, `${path}[${index}]`));
  } else if (schema.type === "string") {
    if (typeof value !== "string") throw new Error(`${path}: 文字列が必要です。`);
    if (schema.minLength !== undefined && value.trim().length < schema.minLength || schema.maxLength !== undefined && value.length > schema.maxLength) throw new Error(`${path}: 文字数が範囲外です。`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) throw new Error(`${path}: 対応していない形式です。`);
  } else if (typeof value !== "number" || !Number.isInteger(value) || schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum) {
    throw new Error(`${path}: 対応範囲内の整数が必要です。`);
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) throw new Error(`${path}: 対応していない値です。`);
}

const rgb = (hex: string) => [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
const luminance = (hex: string) => rgb(hex).map(channel => {
  const value = channel / 255;
  return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
}).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
export const contrastRatio = (a: string, b: string) => {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
};

export function parseDesignPack(text: string): DesignPack {
  if (text.length > MAX_DESIGN_LENGTH || new TextEncoder().encode(text).byteLength > MAX_DESIGN_LENGTH) throw new Error("デザインは64KB以内で指定してください。");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("JSONを読み込めません。AIの説明文やコード囲みを除き、JSON全体を貼り付けてください。"); }
  validate(value, {...designPackSchema, properties:{...designPackSchema.properties, extension:{...extensionSchema, properties:{...extensionSchema.properties, permissions:{...extensionSchema.properties!.permissions, items:choice([...EXTENSION_PERMISSIONS, ...RETIRED_PERMISSIONS])}}}}}, "design");
  const pack = value as DesignPack;
  if (pack.titlebar && [pack.titlebar.html, pack.titlebar.css].some(text => new TextEncoder().encode(text).byteLength > 8192)) throw new Error("タイトルバーのHTMLとCSSはそれぞれ8KB以内にしてください。");
  if (Object.values(pack.surfaces ?? {}).some(text => new TextEncoder().encode(text).byteLength > 8192)) throw new Error("各画面のCSSは8KB以内にしてください。");
  for (const [mode, palette] of Object.entries(pack.palettes ?? {})) {
    for (const background of ["background", "surface", "raised"] as const) {
      for (const foreground of ["text", "muted", "accent"] as const) {
        if (contrastRatio(palette[foreground], palette[background]) < 4.5) throw new Error(`palettes.${mode}: ${foreground}と${background}のコントラストを4.5以上にしてください。`);
      }
    }
    if (contrastRatio(palette.accent, palette.actionText) < 4.5) throw new Error(`palettes.${mode}: accentとactionTextのコントラストを4.5以上にしてください。`);
  }
  return pack;
}

export function designPackVariables(pack: DesignPack, mode: "dark" | "light"): Record<string, string> {
  const p = pack.palettes?.[mode];
  if (!p) return {};
  const value = (color: string) => rgb(color).join(", ");
  const mapping: Record<string, string> = {
    "bg-primary": p.background, "bg-secondary": p.surface, "bg-tertiary": p.raised,
    "bg-button": p.raised, "bg-button-hover": p.raised, "bg-disabled": p.surface, "bg-backdrop": p.background,
    "text-primary": p.text, "text-secondary": p.muted, "text-tertiary": p.muted, "text-placeholder": p.muted,
    "accent-primary": p.accent, "accent-primary-hover": p.accent, "accent-accent": p.accent, "text-link": p.accent,
    "tooltip-bg": p.surface, "tooltip-text": p.text, "editor-bg": p.surface, "editor-active": p.raised,
    "editor-border": p.border, "toast-bg": p.surface, "toast-text": p.text,
  };
  const variables = Object.fromEntries(Object.entries(mapping).map(([key, color]) => [`--color-${key}`, value(color)]));
  return { ...variables, "--color-border-primary": p.border, "--session-action-text": value(p.actionText), "--index-action-text": value(p.actionText),
    "--color-accent-success": value(p.accent) };
}

export function designRequestPrompt(request: string, reference: DesignPack | null = null): string {
  const example = reference ? `\n${designReferenceGuide(reference)}\n参考の実装（作品名・履歴・メモは自動収集していません）:\n${JSON.stringify(reference, null, 2)}` : "\n参考デザインは指定されていません。接続方法の例は見た目の指定ではありません。要望から独自に設計してください。";
  return `Launcherg-Modの新しいUIと機能を実装してください。要望: ${request.trim() || "独創的で読みやすく、作品画像を魅力的に見せるUI"}\n返答はJSONオブジェクト1つだけ。説明やコード囲みは不要です。extensionのHTML/CSS/JavaScriptを実装し、動く画面を返してください。palettesは省略可能。指定する場合、色は#RRGGBB、text/muted/accentはbackground/surface/raisedすべてに対してコントラスト4.5以上、actionTextはaccentに対して4.5以上。ファイル全体はUTF-8で64KB以内。\n${designAuthoringGuide}\n${designAnatomyGuide(reference?.extension.nativeLayout)}\n実行環境と公開APIの契約:\n${extensionAuthoringContract}\nJSON Schema:\n${JSON.stringify(designPackSchema, null, 2)}${example}`;
}
