import type { DesignPack, DesignPalette } from "./designPackCore";

export const designColorRoles = ["background", "surface", "raised", "accent"] as const;
export type DesignColors = Pick<DesignPalette, typeof designColorRoles[number]>;

const defaults: Record<"dark" | "light", DesignColors> = {
  dark: {background: "#161b22", surface: "#21262d", raised: "#30363d", accent: "#487af9"},
  light: {background: "#f6f8fa", surface: "#ffffff", raised: "#eaeef2", accent: "#2f6feb"},
};

function* hostRules(css: string) {
  let depth = 0, selectorStart = 0, declarationsStart = 0;
  let selector = "", nested = false;
  for (const token of css.matchAll(/"[^"]*"|'[^']*'|[{};]/g)) {
    const index = token.index!;
    if (token[0] === "{") {
      if (depth++ === 0) {
        selector = css.slice(selectorStart, index).trim();
        declarationsStart = index + 1;
        nested = false;
      } else nested = true;
    } else if (token[0] === "}" && --depth === 0) {
      const host = /^:host(?:\(\[data-theme\s*=\s*["']?(dark|light)["']?\]\))?$/.exec(selector);
      if (host && !nested) yield {theme: host[1], declarations: css.slice(declarationsStart, index)};
      selectorStart = index + 1;
    } else if (token[0] === ";" && depth === 0) {
      selectorStart = index + 1;
    }
  }
}

export function referenceColors(pack: DesignPack | null, mode: "dark" | "light"): Partial<DesignColors> {
  const palette = pack?.palettes?.[mode];
  if (palette) {
    const {background, surface, raised, accent} = palette;
    return {background, surface, raised, accent};
  }

  const base: Record<string, string> = {}, themed: Record<string, string> = {};
  const css = (pack?.extension.css ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const {theme, declarations} of hostRules(css)) {
    if (theme && theme !== mode) continue;
    const values = theme ? themed : base;
    const literalDeclarations = declarations.replace(/"[^"]*"|'[^']*'/g, "x");
    for (const color of literalDeclarations.matchAll(/(?:^|;)\s*--color-(bg-primary|bg-secondary|bg-tertiary|accent-accent|accent-primary)\s*:\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?=;|$)/g)) {
      const channels = color.slice(2).map(Number);
      if (channels.every(value => value <= 255)) values[color[1]] = "#" + channels.map(value => value.toString(16).padStart(2, "0")).join("");
    }
  }
  const colors = {...base, ...themed};
  return {
    background: colors["bg-primary"],
    surface: colors["bg-secondary"],
    raised: colors["bg-tertiary"],
    accent: colors["accent-accent"] ?? colors["accent-primary"],
  };
}

export function designColors(pack: DesignPack | null, mode: "dark" | "light"): DesignColors {
  const fallback = defaults[mode];
  const {background = fallback.background, surface = fallback.surface, raised = fallback.raised, accent = fallback.accent} = referenceColors(pack, mode);
  return {background, surface, raised, accent};
}
