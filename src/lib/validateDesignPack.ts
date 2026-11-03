import { parseDesignPack } from "./designPackCore";
import { extensionCss } from "./extensionRuntime";
import { titlebarMarkup } from "./designTitlebar";
import { scopedSurfaceCss, scopedTooltipCss } from "./designSurfaceStyles";

export function validateDesignPack(text: string) {
  const pack = parseDesignPack(text);
  extensionCss(pack.extension.css);
  if (pack.titlebar) titlebarMarkup(pack.titlebar);
  for (const [surface, css] of Object.entries(pack.surfaces ?? {})) (surface === "tooltip" ? scopedTooltipCss : scopedSurfaceCss)(css);
  return pack;
}
