import { extensionCss } from "./extensionRuntime";
import type { DesignSurface } from "./designPackCore";

const styleId = "launcherg-ai-surface";
const recoveryId = "launcherg-ai-surface-recovery";
const root = ':is(#app, #app *)';
const tooltipRoot = ':is([data-tippy-root] .tippy-box, [data-tippy-root] .tippy-box *)';
const tooltipStyleId = "launcherg-design-tooltip";
const portalsStyleId = "launcherg-design-portals";
const surfaceRoots: Partial<Record<DesignSurface, string>> = {
  tooltip: tooltipRoot,
  memo: ':is(#app [data-design-memo], #app [data-design-memo] *)',
  portals: ':is(.glass-menu-surface, .glass-menu-surface *, [data-design-dialog], [data-design-dialog] *, .toastify, .toastify *)',
};

// Split only selector-list commas, not commas inside :is(), attributes or strings.
function selectors(text: string): string[] {
  const result: string[] = [];
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && depth === 0) { result.push(text.slice(start, i).trim()); start = i + 1; }
  }
  result.push(text.slice(start).trim());
  return result;
}

export function scopedDesignSurfaceCss(surface: DesignSurface, css: string): string {
  return scopeCss(css, surfaceRoots[surface] ?? root);
}

function scopeCss(css: string, scope: string): string {
  const clean = extensionCss(css);
  if (new TextEncoder().encode(clean).byteLength > 8192) throw new Error("各画面のCSSは8KB以内にしてください。");
  if (!clean.trim()) return "";
  // Parse in a disabled stylesheet. Never expose unscoped generated rules.
  const parser = document.createElement("style");
  parser.media = "not all";
  parser.textContent = clean;
  document.head.append(parser);
  try {
    if (!parser.sheet || !parser.sheet.cssRules.length) throw new Error("画面CSSを解析できません。");
    const compile = (rules: CSSRuleList): string => Array.from(rules).map(rule => {
      if (rule.type === 1) {
        const style = rule as CSSStyleRule;
        const scoped = selectors(style.selectorText).map(selector => {
          const pseudo = selector.match(/(::[a-z-]+(?:\([^()]*\))?)$/i)?.[1] ?? "";
          const subject = pseudo ? selector.slice(0, -pseudo.length) : selector;
          if (!subject.trim()) throw new Error("画面CSSのセレクターを確認してください。");
          return `${scope}:is(${subject})${pseudo}`;
        });
        return `${scoped.join(",")}{${style.style.cssText}}`;
      }
      const group = rule as CSSGroupingRule;
      if (!/^@(media|supports|container)\b/i.test(rule.cssText) || !group.cssRules) throw new Error("画面CSSではmedia・supports・container以外の@規則を使えません。");
      const prelude = rule.cssText.slice(0, rule.cssText.indexOf("{"));
      return `${prelude}{${compile(group.cssRules)}}`;
    }).join("\n");
    return compile(parser.sheet.cssRules);
  } finally { parser.remove(); }
}

export function applyTooltipStyles(css?: string | null): void {
  applyScopedStyles(tooltipStyleId, "tooltip", css);
}

export function applyPortalStyles(css?: string | null): void {
  applyScopedStyles(portalsStyleId, "portals", css);
}

function applyScopedStyles(id: string, surface: DesignSurface, css?: string | null): void {
  const scoped = css ? scopedDesignSurfaceCss(surface, css) : "";
  let style = document.getElementById(id);
  if (!scoped) { style?.remove(); return; }
  if (!style) { style = document.createElement("style"); style.id = id; document.head.append(style); }
  if (style.textContent !== scoped) style.textContent = scoped;
}

export function applySurfaceStyles(surface: DesignSurface | null, css?: string | null, onRecovery?: () => void, forceRecovery = false): void {
  document.getElementById(styleId)?.remove();
  document.getElementById(recoveryId)?.remove();
  delete document.documentElement.dataset.aiSurface;
  if (!surface || (!css && !forceRecovery)) return;
  const scoped = css ? scopedDesignSurfaceCss(surface, css) : "";
  if (!scoped && !forceRecovery) return;
  document.documentElement.dataset.aiSurface = surface;
  if (scoped) {
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = scoped;
    document.head.append(style);
  }
  if (surface === "companion" || surface === "overlay") {
    // The generated CSS cannot reach this sibling of #app or its shadow tree.
    const host = document.createElement("div");
    host.id = recoveryId;
    host.style.cssText = "position:fixed;right:4px;top:4px;z-index:2147483647";
    const shadow = host.attachShadow({mode:"open"});
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "標準表示に戻す";
    button.style.cssText = "font:12px system-ui;padding:6px 8px;border:1px solid #777;border-radius:5px;background:#fff;color:#111;cursor:pointer";
    button.addEventListener("click", () => { clearSurfaceStyles(surface); onRecovery?.(); });
    shadow.append(button);
    document.body.append(host);
  }
}

export function clearSurfaceStyles(surface: DesignSurface): void {
  if (document.documentElement.dataset.aiSurface === surface) applySurfaceStyles(null);
}
