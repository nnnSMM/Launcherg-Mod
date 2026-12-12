import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import ScreenshotGrid from "@/components/ScreenshotWindow/ScreenshotGrid.svelte";
import ScreenshotWindow from "./ScreenshotWindow.svelte";

const mocks = vi.hoisted(() => ({
  cleanups: [] as Array<() => void>,
  deleteScreenshots: vi.fn(),
  listen: vi.fn(async (_event: string, _listener: (event: { payload: { game_id: number } }) => Promise<void>) => () => {}),
}));

vi.mock("svelte", async (original) => ({
  ...await original<typeof import("svelte")>(),
  onMount(callback: () => void | (() => void)) {
    const cleanup = callback();
    if (typeof cleanup === "function") mocks.cleanups.push(cleanup);
  },
}));
vi.mock("@/components/TitleBar.svelte", async () =>
  import("@/test/ScreenshotTitleBarTestHelper.svelte"));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ listen: mocks.listen, emit: async () => {} }),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ stat: async () => ({ size: 10 }) }));
vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));
vi.mock("@/lib/errors", () => ({ reportError: vi.fn(), getFriendlyErrorMessage: String }));
vi.mock("@/lib/command", () => ({
  commandGetAllScreenshots: async () => [1, 2].map((id) => ({
    id, gameId: id, filename: id + ".png", createdAt: "2026-01-01",
  })),
  commandGetAllElements: async () => [1, 2].map((id) => ({ id, gamename: "作品" + id })),
  commandDeleteScreenshots: mocks.deleteScreenshots,
  commandDeleteScreenshot: vi.fn(),
}));

const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const key = (name: string, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options });
  document.activeElement!.dispatchEvent(event);
  return event;
};

it("一覧の初回計測前に全画像を描画せず、計測後は狭い表示幅に合わせて先頭以外も描画する", async () => {
  const screenshots = Array.from({ length: 1000 }, (_, id) => ({
    id, gameId: 1, filename: id + ".png", thumbnailFilename: null, createdAt: "2026-01-01", orderIndex: id,
  }));
  const grid = new ScreenshotGrid({ target: document.body, props: { screenshots } });
  try {
    expect(document.querySelectorAll(".screenshot-card").length).toBeLessThan(10);
    grid.$set({ contentWidth: 240, viewportHeight: 600, scrollTop: 3000 });
    await tick();
    expect(button(".screenshot-card").style.width).toBe("240px");
    expect(document.querySelector('img[alt="0.png"]')).toBeNull();
    expect(document.querySelector('img[alt="20.png"]')).toBeTruthy();
  } finally {
    grid.$destroy();
  }
});

describe("スクリーンショット一覧", () => {
  let component: ScreenshotWindow;

  beforeEach(async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    component = new ScreenshotWindow({ target: document.body });
    await vi.waitFor(() => expect(button(".screenshot-card")).toBeTruthy());
  });

  afterEach(() => {
    component.$destroy();
    mocks.cleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("検索のEscは選択を維持し、別作品に切り替えたときだけ選択を解除する", async () => {
    button('[title="一括編集"]').click();
    await tick();
    button(".screenshot-card").click();
    await tick();
    const trigger = button(".screenshot-game-selector button");
    trigger.click();
    await tick();
    await tick();
    expect(document.activeElement).toBe(document.querySelector("input"));
    key("Escape", { isComposing: true });
    await tick();
    expect(document.querySelector("input")).toBeTruthy();
    key("Escape");
    await tick();
    expect(document.activeElement).toBe(trigger);
    expect(button(".screenshot-card").getAttribute("aria-pressed")).toBe("true");
    trigger.click();
    await tick();
    button('[title="作品2"]').click();
    await tick();
    expect(button(".screenshot-card").getAttribute("aria-pressed")).toBe("false");
    expect(button("button:disabled").textContent).toContain("削除 (0件)");
    button(".screenshot-card").click();
    await tick();
    button('[data-variant] > div:last-child button:last-child').click();
    await tick();
    button('[role=dialog] button:last-child').click();
    await tick();
    expect(mocks.deleteScreenshots).toHaveBeenCalledWith([2]);
  });

  it("削除確認はキャンセルから始まり、Tabで移動しEscで元のボタンへ戻る", async () => {
    button('[title="一括編集"]').click();
    await tick();
    button(".screenshot-card").click();
    await tick();
    const trigger = button('[data-variant] > div:last-child button:last-child');
    trigger.focus();
    trigger.click();
    await tick();
    const [cancel, confirm] = document.querySelectorAll("[role=dialog] button");
    expect(document.activeElement).toBe(cancel);
    key("Tab");
    expect(document.activeElement).toBe(confirm);
    expect(key("Enter").defaultPrevented).toBe(false);
    key("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    key("Escape");
    await tick();
    expect(document.activeElement).toBe(trigger);
    expect(mocks.deleteScreenshots).not.toHaveBeenCalled();
    key("Escape");
    await tick();
    expect(button(".screenshot-card").hasAttribute("aria-pressed")).toBe(false);
  });

  it("画像を開いて戻ったときに一覧のスクロール位置を復元する", async () => {
    document.querySelector(".custom-scrollbar")!.scrollTop = 180;
    button(".screenshot-card").click();
    await tick();
    expect(document.querySelector(".screenshot-card")).toBeNull();
    key("Escape");
    await tick();
    await tick();
    expect(document.querySelector(".custom-scrollbar")!.scrollTop).toBe(180);
  });

  it("同じ作品で一覧を開き直したときは前に表示していた画像を閉じる", async () => {
    const onArgs = mocks.listen.mock.calls[0][1];
    await onArgs({ payload: { game_id: 1 } });
    button(".screenshot-card").click();
    await tick();
    expect(document.querySelector(".screenshot-card")).toBeNull();
    await onArgs({ payload: { game_id: 1 } });
    expect(document.querySelectorAll(".screenshot-card")).toHaveLength(1);
    expect(document.querySelector('.screenshot-card img[alt="1.png"]')).toBeTruthy();
  });
});
