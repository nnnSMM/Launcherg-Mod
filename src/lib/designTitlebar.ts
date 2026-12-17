import { extensionCss, extensionMarkup } from "./extensionRuntime";
import type { DesignTitlebar } from "./designPack";

export const titlebarActions = {
  sidebar: true, back: true, forward: true, home: true, add: true,
  shortcuts: true, companion: true, "big-picture": true, theme: true,
  stats: true, "play-status": true, help: true,
} as const;
export type TitlebarAction = keyof typeof titlebarActions | "update" | "design" | "standard" | "minimize" | "maximize" | "close";
export const titlebarToolOrder = ["stats", "play-status", "shortcuts", "design", "theme", "companion", "big-picture", "help"] as const;
const allowed = new Set<string>([...Object.keys(titlebarActions), "update", "design", "standard", "minimize", "maximize", "close"]);

const stateIcons = {
  maximize: [
    ["normal", '<rect x="5" y="5" width="14" height="14"/>'],
    ["maximized", '<path d="M8 8V4h12v12h-4"/><rect x="4" y="8" width="12" height="12"/>'],
  ],
  theme: [
    ["dark", '<path d="M19 15A8 8 0 0 1 9 5a8 8 0 1 0 10 10"/>'],
    ["light", '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'],
  ],
} as const;
export function titlebarStateIconMarkup(action: "maximize" | "theme") {
  return stateIcons[action].map(([state, icon]) => `<svg data-titlebar-state="${state}" viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`).join("");
}

export function titlebarMarkup(definition: DesignTitlebar): { fragment: DocumentFragment; css: string } {
  const fragment = extensionMarkup(definition.html);
  const actions = new Set<string>();
  for (const control of fragment.querySelectorAll("[data-titlebar-action]")) {
    const action = control.getAttribute("data-titlebar-action")!;
    if (control.tagName !== "BUTTON" || !allowed.has(action) || actions.has(action)) throw new Error("タイトルバーの操作は対応するbuttonに1つずつ指定してください。");
    control.setAttribute("type", "button");
    actions.add(action);
  }
  for (const action of ["design", "minimize", "maximize", "close"]) {
    if (!actions.has(action)) throw new Error(`タイトルバーには${action}ボタンが必要です。`);
  }
  if (!actions.has("update")) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.titlebarAction = "update";
    button.setAttribute("aria-label", "更新があります");
    button.setAttribute("title", "更新があります");
    button.textContent = "更新";
    fragment.querySelector('[data-titlebar-action="design"]')!.before(button);
  }
  if (!fragment.querySelector("[data-titlebar-drag]")) throw new Error("タイトルバーにはウィンドウ移動領域が必要です。");
  // Older samples saved only the normal icon. Upgrade that exact SVG without
  // replacing custom drawings or changing the persisted user's definition.
  for (const action of ["maximize", "theme"] as const) {
    const control = fragment.querySelector(`[data-titlebar-action="${action}"]`);
    const icons = control?.querySelectorAll("svg");
    const legacyDrawing = extensionMarkup(`<svg>${stateIcons[action][0][1]}</svg>`).querySelector("svg")!.innerHTML;
    if (icons?.length === 1 && !control?.querySelector("[data-titlebar-state]") && icons[0].innerHTML === legacyDrawing) {
      icons[0].replaceWith(extensionMarkup(titlebarStateIconMarkup(action)));
    }
  }
  fragment.querySelectorAll("img:not([data-titlebar-icon])").forEach(image => image.remove());
  return { fragment, css: extensionCss(definition.css) };
}
