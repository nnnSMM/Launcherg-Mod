import type { NativeLayout } from "./designPack";
import glass from "./designAuthoringAssets/glass.css?raw";
import gallery from "./designAuthoringAssets/gallery.css?raw";
import atelier from "./designAuthoringAssets/atelier.css?raw";
import orbit from "./designAuthoringAssets/orbit.css?raw";
import index from "./designAuthoringAssets/index.css?raw";
import session from "./designAuthoringAssets/session.css?raw";
import folio from "./designAuthoringAssets/folio.css?raw";
import pulse from "./designAuthoringAssets/pulse.css?raw";
import shiori from "./designAuthoringAssets/shiori.css?raw";

// Pulse owns its structure and styling; no historical snapshot is inserted.
export const nativeDesignFoundations: Record<NativeLayout, string> = {glass, gallery, atelier, orbit, index, session, folio, pulse, shiori};
export const nativeDesignFoundation = (layout: NativeLayout = "session") => nativeDesignFoundations[layout];

// Preserve current component layouts above the historical foundation, while
// keeping generic utilities below it. Recognize development and production scopes.
export function nativeStyleLayers(rules: CSSRuleList): {utilities: string; components: string} {
  let utilities = "", components = "";
  for (const rule of Array.from(rules)) {
    if ("selectorText" in rule) {
      // Important declarations must remain unlayered too: CSS reverses layer
      // priority for them, so a utility layer would defeat custom overrides.
      if (/\.(?:svelte-|s-)[\w-]+/.test(String(rule.selectorText)) || /!\s*important\b/i.test(rule.cssText)) components += rule.cssText;
      else utilities += rule.cssText;
    } else if ("cssRules" in rule && !/^@(?:-webkit-)?keyframes\b/.test(rule.cssText)) {
      const children = nativeStyleLayers(rule.cssRules as CSSRuleList);
      const prefix = rule.cssText.slice(0, rule.cssText.indexOf("{") + 1);
      if (children.utilities) utilities += prefix + children.utilities + "}";
      if (children.components) components += prefix + children.components + "}";
    } else utilities += rule.cssText;
  }
  return {utilities, components};
}
