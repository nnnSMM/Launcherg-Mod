import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ open: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: mocks.open }));
vi.mock("@/store/tabs", () => ({ openStatsTab: vi.fn(), openSettingsTab: vi.fn(), openShortcutSettingsTab: vi.fn() }));

import DesktopNavigation from "./DesktopNavigation.svelte";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

it.each([false, true])("使い方を外部ブラウザーで開く（Shadow DOM: %s）", (shadow) => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
  const host = document.createElement('div');
  document.body.append(host);
  const target = shadow ? host.attachShadow({mode:'open'}) : host;
  const component = new DesktopNavigation({ target, props: { tools: true } });
  try {
    const link = target.querySelector<HTMLAnchorElement>('a')!;
    link.querySelector('span')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(mocks.open).toHaveBeenCalledWith('https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md');
  } finally { component.$destroy(); }
});

it("折りたたみ時も各アイコンの行き先が分かり、使い方は外部で開く", () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
  const main = new DesktopNavigation({ target: document.body, props: { iconsOnly: true } });
  const tools = new DesktopNavigation({ target: document.body, props: { tools: true, iconsOnly: true } });
  try {
    const actions = [...document.querySelectorAll<HTMLElement>("nav > *")];
    expect(actions.map(item => item.getAttribute("aria-label"))).toEqual([
      "ゲームライブラリ", "プレイ記録", "プレイ状態一括編集", "ショートカット設定", "使い方",
    ]);
    expect(actions.every(item => item.title && !item.textContent?.trim())).toBe(true);
    expect(actions[0].getAttribute("aria-current")).toBe("page");
    actions[4].click();
    expect(mocks.open).toHaveBeenCalledWith('https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md');
  } finally {
    tools.$destroy();
    main.$destroy();
  }
});
