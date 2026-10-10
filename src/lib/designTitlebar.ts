import { extensionCss, extensionMarkup } from "./extensionRuntime";
import type { DesignTitlebar } from "./designPack";

export const titlebarActions = {
  sidebar: true, back: true, forward: true, home: true, add: true,
  shortcuts: true, companion: true, "big-picture": true, theme: true,
  stats: true, "play-status": true, help: true,
} as const;
export type TitlebarAction = keyof typeof titlebarActions | "design" | "standard" | "minimize" | "maximize" | "close";
const allowed = new Set<string>([...Object.keys(titlebarActions), "design", "standard", "minimize", "maximize", "close"]);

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
  if (!fragment.querySelector("[data-titlebar-drag]")) throw new Error("タイトルバーにはウィンドウ移動領域が必要です。");
  fragment.querySelectorAll("img:not([data-titlebar-icon])").forEach(image => image.remove());
  return { fragment, css: extensionCss(definition.css) };
}
