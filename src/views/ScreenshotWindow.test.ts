import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { Screenshot } from "@/lib/types";
import ScreenshotGrid from "@/components/ScreenshotWindow/ScreenshotGrid.svelte";
import ScreenshotWindow from "./ScreenshotWindow.svelte";

const mocks = vi.hoisted(() => ({
  cleanups: [] as Array<() => void>,
  deleteScreenshots: vi.fn(),
  deleteScreenshot: vi.fn(),
  listen: vi.fn(async (_event: string, _listener: (event: { payload: { game_id: number } | Screenshot }) => Promise<void>) => () => {}),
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
vi.mock("@tauri-apps/plugin-fs", () => ({
  stat: async (filename: string) => ({ size: filename === "1.png" ? 10 : 0 }),
}));
vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));
vi.mock("@/lib/errors", () => ({ reportError: vi.fn(), getFriendlyErrorMessage: String }));
vi.mock("@/lib/command", () => ({
  commandGetAllScreenshots: async () => [1, 2].map((id) => ({
    id, gameId: id, filename: id + ".png", createdAt: "2026-01-01",
  })),
  commandGetScreenshotGames: async () => [1, 2].map((id) => ({
    id, gamename: "作品" + id, gamenameRuby: id === 2 ? "サクヒンニ" : undefined,
  })),
  commandDeleteScreenshots: mocks.deleteScreenshots,
  commandDeleteScreenshot: mocks.deleteScreenshot,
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
    grid.$set({ contentWidth: 1020 });
    await tick();
    const anchor = grid.anchorIndex(3000);
    expect(anchor).toBeGreaterThan(0);
    grid.$set({ list: true });
    await tick();
    grid.$set({ scrollTop: grid.offsetFor(anchor) });
    await tick();
    expect(grid.anchorIndex(grid.offsetFor(anchor))).toBe(anchor);
    expect(document.querySelector('img[alt="' + anchor + '.png"]')).toBeTruthy();
    expect(document.querySelectorAll(".screenshot-card")).toHaveLength(15);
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

  it("連写を一覧と画像列に即時反映して閲覧中の画像は切り替えない", async () => {
    const notify = mocks.listen.mock.calls.find(([name]) => name === "screenshots-updated")![1];
    const shot = { id: 3, gameId: 2, orderIndex: 1, filename: "3.png", thumbnailFilename: null, createdAt: "2026-12-19" };
    await notify({ payload: shot });
    await notify({ payload: shot });
    await tick();
    expect(document.querySelectorAll(".screenshot-card")).toHaveLength(3);
    expect(button(".screenshot-card").textContent).toContain("作品2");
    button(".screenshot-card").click();
    await tick();
    expect(document.querySelector(".shot-position")?.textContent).toBe("1 / 3");
    await notify({ payload: { ...shot, id: 4, filename: "4.png" } });
    await tick();
    expect(document.querySelector(".shot-position")?.textContent).toBe("2 / 4");
  });

  it("再読み込み中に撮影した画像を古い取得結果で消さず、作品の絞り込みも保つ", async () => {
    const onArgs = mocks.listen.mock.calls.find(([name]) => name === "screenshot-window-args")![1];
    const notify = mocks.listen.mock.calls.find(([name]) => name === "screenshots-updated")![1];
    const reload = onArgs({ payload: { game_id: 1 } });
    const shot = { id: 3, gameId: 1, orderIndex: 1, filename: "3.png", thumbnailFilename: null, createdAt: "2026-12-19" };
    void notify({ payload: shot });
    void notify({ payload: { ...shot, id: 4, gameId: 2, filename: "4.png" } });
    await reload;
    await tick();
    expect(document.querySelectorAll(".screenshot-card")).toHaveLength(2);
    expect(button(".screenshot-card").querySelector("img")?.getAttribute("alt")).toBe("3.png");
  });

  it("グリッドとリストを切り替えても選択・表示内容・画像の順序を維持する", async () => {
    expect(button(".screenshot-card").textContent).toContain("作品1");
    expect(button(".screenshot-card").textContent).toContain("2026/01/01");
    button('[title="一括編集"]').click();
    await tick();
    button(".screenshot-card").click();
    await tick();
    button('[aria-label="リストで表示"]').click();
    await tick();
    expect(button(".screenshot-card.list").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll(".screenshot-card.list")[1]?.textContent).toContain("作品2");
    expect(button(".delete-selection").textContent).toContain("1件");
    button('[aria-label="グリッドで表示"]').click();
    await tick();
    expect(button(".screenshot-card").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".screenshot-card.list")).toBeNull();
  });

  it("最後の画像を削除した作品の名前を保ち、空の一覧から全作品へ戻れる", async () => {
    const onArgs = mocks.listen.mock.calls[0][1];
    await onArgs({ payload: { game_id: 1 } });
    button('[title="一括編集"]').click();
    await tick();
    button(".screenshot-card").click();
    await tick();
    button(".delete-selection").click();
    await tick();
    button("[role=dialog] button:last-child").click();
    await vi.waitFor(() => expect(button(".empty button")).toBeTruthy());
    expect(button(".selector-trigger").textContent).toContain("作品1");
    button(".empty button").click();
    await tick();
    expect(button(".selector-trigger").textContent).toContain("すべてのゲーム");
    expect(button(".screenshot-card").textContent).toContain("作品2");
  });

  it.each(["作品2", "さくひんに"])("作品検索「%s」でIME変換中のEnterを無視し、確定時に一致する作品へ切り替える", async (query) => {
    const trigger = button(".screenshot-game-selector button");
    trigger.click();
    await tick();
    await tick();
    const input = document.querySelector("input")!;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    key("Enter", { isComposing: true });
    await tick();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    key("Enter");
    await tick();
    expect(document.activeElement).toBe(trigger);
    expect(document.querySelectorAll(".screenshot-card")).toHaveLength(1);
    expect(button(".screenshot-card").textContent).toContain("作品2");
  });

  it("画像の移動で表示位置を更新し、サイズが不明のときは容量を表示しない", async () => {
    button(".screenshot-card").click();
    await vi.waitFor(() => expect(document.querySelector(".file-size")?.textContent).toBe("10 B"));
    expect(document.querySelector(".shot-position")?.textContent).toBe("1 / 2");
    button('[aria-label="次の画像"]').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector(".shot-position")?.textContent).toBe("2 / 2");
    expect(document.querySelector(".file-size")).toBeNull();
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
    button('.delete-selection').click();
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
    const trigger = button('.delete-selection');
    trigger.focus();
    trigger.click();
    await tick();
    expect(document.querySelector("#delete-title")?.textContent).toContain("選択した1件");
    expect(document.querySelector(".delete-preview")).toBeNull();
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

  it("削除の応答を待つ間に撮影しても、削除した画像の次の画像を表示する", async () => {
    const notify = mocks.listen.mock.calls.find(([name]) => name === "screenshots-updated")![1];
    let complete!: () => void;
    mocks.deleteScreenshot.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
    button(".screenshot-card").click();
    await tick();
    button(".screenshot-viewer-footer button:last-child").click();
    await tick();
    button("[role=dialog] button:last-child").click();
    expect(mocks.deleteScreenshot).toHaveBeenCalledWith(1);
    await notify({ payload: { id: 3, gameId: 1, orderIndex: 1, filename: "3.png", thumbnailFilename: null, createdAt: "2026-12-19" } });
    await tick();
    complete();
    await vi.waitFor(() => expect(document.querySelector(".shot-position")?.textContent).toBe("2 / 2"));
  });

  it("個別の削除確認には対象画像と作品名を表示してキャンセルにフォーカスする", async () => {
    button(".screenshot-card").click();
    await tick();
    button(".screenshot-viewer-footer button:last-child").click();
    await tick();
    expect(document.querySelector(".delete-preview")?.textContent).toContain("作品1");
    expect(document.querySelector(".delete-preview img")?.getAttribute("src")).toContain("1.png");
    expect(document.activeElement?.textContent).toContain("キャンセル");
    key("Escape");
    await tick();
    expect(document.querySelector("[role=dialog]")).toBeNull();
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
