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
