import palette from "./designSamples/shiori-palette.css?raw";
import controls from "./designSamples/shiori-controls.css?raw";
import auxiliary from "./designSamples/shiori-auxiliary.css?raw";

const scope = 'html[data-shiori-design="true"][data-theme]';
const css = (palette+controls+auxiliary)
  .replaceAll(":host:host:host([data-theme])",scope+'[data-shiori-design="true"][data-theme]')
  .replaceAll(":host([data-theme=light])",scope+'[data-theme="light"]')
  .replaceAll(":host([data-theme])",scope)
  .replaceAll(":host",scope);
const styleId = "launcherg-shiori-portals";

export function applyShioriShell(active: boolean, windowLabel = "main") {
  if (!active) {
    delete document.documentElement.dataset.shioriDesign;
    delete document.documentElement.dataset.shioriWindow;
    document.getElementById(styleId)?.remove();
    return;
  }
  document.documentElement.dataset.shioriDesign = "true";
  document.documentElement.dataset.shioriWindow = windowLabel;
  if (!document.getElementById(styleId)) {
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = css;
    document.head.append(style);
  }
}
