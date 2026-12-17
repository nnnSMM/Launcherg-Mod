import { DESIGN_SURFACES, parseDesignPack, type DesignPack } from "./designPackCore";
import { extensionCss } from "./extensionRuntime";
import { titlebarMarkup } from "./designTitlebar";
import { scopedDesignSurfaceCss } from "./designSurfaceStyles";

export function validateDesignPack(text: string) {
  return validateDesignPackStyles(parseDesignPack(text));
}

export function validateDesignPackStyles(pack: DesignPack): DesignPack {
  extensionCss(pack.extension.css);
  if (pack.titlebar) titlebarMarkup(pack.titlebar);
  for (const surface of DESIGN_SURFACES) {
    const css = pack.surfaces?.[surface];
    if (css !== undefined) scopedDesignSurfaceCss(surface, css);
  }
  return pack;
}
