import palette from "./designSamples/pulse-palette.css?raw";
import controls from "./designSamples/pulse-controls.css?raw";
import auxiliary from "./designSamples/pulse-auxiliary.css?raw";

// Native dialogs/menus can be portalled out of the design's Shadow DOM.
// Only our bundled stylesheet is exposed here, never imported extension CSS.
// The theme attribute also outranks lazy Svelte styles loaded after this sheet.
const scope = 'html[data-builtin-design="pulse"][data-theme]';
const css = (palette + controls + auxiliary)
  .replaceAll(":host([data-theme=light])", scope + '[data-theme="light"]')
  .replaceAll(":host([data-theme])", scope)
  .replaceAll(":host", scope);
const styleId = "launcherg-pulse-portals";

export function applyPulseShell(active: boolean) {
  if (!active) {
    delete document.documentElement.dataset.builtinDesign;
    document.getElementById(styleId)?.remove();
    return;
  }
  document.documentElement.dataset.builtinDesign = "pulse";
  if (!document.getElementById(styleId)) {
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = css;
    document.head.append(style);
  }
}
