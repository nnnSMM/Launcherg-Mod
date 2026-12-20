import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { CollectionElement } from "@/lib/types";
import { trackingState } from "@/store/trackingState";
import { dmmShortcutGuideId } from "@/store/startProcessMap";

const mocks = await vi.hoisted(async () => {
  const { writable } = await import("svelte/store");
  return { load: vi.fn(), refetch: vi.fn(), launch: vi.fn(), push: vi.fn(), listen: vi.fn(), unlisten: vi.fn(), reportError: vi.fn(), isFullscreen: vi.fn(), setFullscreen: vi.fn(), restoreFullscreen: vi.fn(), cleanups: [] as Array<() => void>, library: writable<CollectionElement[]>([]), loading: writable(false), error: writable<string | null>(null) };
});
const { library, loading, error } = mocks;

vi.mock("svelte", async () => ({
  ...await vi.importActual<typeof import("svelte")>("svelte"),
  onMount: (callback: () => void | (() => void)) => {
    const cleanup = callback();
    if (cleanup) mocks.cleanups.push(cleanup);
  },
}));
vi.mock("@/store/sidebarCollectionElements", () => ({ sidebarCollectionElements: { subscribe: mocks.library.subscribe, load: mocks.load, refetch: mocks.refetch, loading: mocks.loading, error: mocks.error } }));
vi.mock("svelte-spa-router", () => ({ push: mocks.push }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@/lib/errors", () => ({ reportError: mocks.reportError, getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback }));
vi.mock("@/lib/command", () => ({ commandPlayGame: mocks.launch, commandIsMainWindowFullscreen: mocks.isFullscreen, commandSetMainWindowFullscreen: mocks.setFullscreen, commandRestoreMainWindowFullscreen: mocks.restoreFullscreen }));

import BigPicture from "./BigPicture.svelte";

const game = (id: number, changes: Partial<CollectionElement> = {}) => ({
  id, gamename: `ゲーム${id}`, gamenameRuby: "げーむ", brandname: "ブランド", brandnameRuby: "ぶらんど", exePath: "game.exe", lnkPath: "", thumbnail: "", updatedAt: "", totalPlayTimeSeconds: 0, lastPlayAt: null, likeAt: null, ...changes,
} as CollectionElement);

describe("big picture touch flow", () => {
  let component: BigPicture;
  const nativeDialogMethods = ["showModal", "close"] as const;
  const originalDialogMethods = nativeDialogMethods.map((name) => Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name));
  const originalTauriInternals = Object.getOwnPropertyDescriptor(window, "__TAURI_INTERNALS__");
  const click = async (text: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === text);
    expect(button).toBeDefined();
    button!.click();
    await tick();
  };
  const selectFirst = async () => {
    document.querySelector<HTMLButtonElement>(".game-tile")!.click();
    await tick();
  };
  const openSettings = async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="表示設定"]')!.click();
    await tick();
    expect(document.querySelector<HTMLDialogElement>('dialog')!.open).toBe(true);
  };
  const pressKey = async (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    document.activeElement!.dispatchEvent(event);
    await tick();
    return event;
  };
  beforeEach(() => {
    // @ts-expect-error Compile-time Vite constant.
    globalThis.__PUBLIC_DEMO_BUILD__ = false;
    mocks.load.mockResolvedValue([]);
    mocks.refetch.mockResolvedValue([]);
    mocks.launch.mockResolvedValue(undefined);
    mocks.push.mockResolvedValue(undefined);
    mocks.listen.mockResolvedValue(mocks.unlisten);
    mocks.isFullscreen.mockResolvedValue(false);
    mocks.setFullscreen.mockResolvedValue(undefined);
    mocks.restoreFullscreen.mockResolvedValue(undefined);
    library.set([game(1), game(2, { exePath: "", likeAt: "2026-01-01" })]);
    loading.set(false);
    error.set(null);
    trackingState.set(null);
    // jsdom has no top layer; model the native dialog's open/close state.
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); } },
    });
  });
  afterEach(() => {
    mocks.cleanups.splice(0).forEach((cleanup) => cleanup());
    component?.$destroy();
    nativeDialogMethods.forEach((name, index) => {
      const original = originalDialogMethods[index];
      if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
    });
    if (originalTauriInternals) Object.defineProperty(window, "__TAURI_INTERNALS__", originalTauriInternals);
    else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });
  it("1万作品でも表示範囲だけを描画し、範囲外への移動・並べ替え後の復帰に追従する", async () => {
    const games = Array.from({ length: 10000 }, (_, i) =>
      game(i + 1, { gamename: "作品" + String(i).padStart(5, "0") }));
    library.set(games);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: 200,
    } as DOMRect);
    try {
      component = new BigPicture({ target: document.body });
      const grid = document.querySelector<HTMLElement>(".game-grid")!;
      grid.style.rowGap = "10px";
      const viewport = grid.parentElement!;
      const tiles = () => [...document.querySelectorAll<HTMLButtonElement>(".game-tile")];
      expect(tiles().length).toBeLessThan(30);
      await tick();
      await tick();
      expect(grid.style.paddingBottom).toBe((3334 - 6) * 210 + "px");
      const last = tiles().at(-1)!;
      const target = Number(last.parentElement!.dataset.gameIndex) + 3;
      last.focus();
      await pressKey("ArrowDown");
      await tick();
      expect(document.activeElement?.parentElement?.dataset.gameIndex).toBe(String(target));
      expect(viewport.scrollTop).toBeGreaterThan(0);

      viewport.scrollTop = 3334 * 210 - 600;
      viewport.dispatchEvent(new Event("scroll"));
      await tick();
      expect(tiles().length).toBeLessThan(30);
      expect(tiles().at(-1)?.parentElement?.dataset.gameId).toBe("10000");
      expect(document.activeElement).toBe(viewport);
      await pressKey("ArrowDown");
      expect(document.activeElement?.parentElement?.dataset.gameIndex).toBe("9996");
      library.set(games.map(game => game.id === 9997 ? { ...game, lastPlayAt: "2026-11-30" } : game));
      await tick();
      expect(document.activeElement).toBe(viewport);
      tiles().at(-1)!.click();
      await tick();
      library.set([...games.slice(0, -1), { ...games[9999], lastPlayAt: "2026-12-01" }]);
      await tick();
      await pressKey("Escape");
      await tick();
      expect(document.activeElement).toBe(tiles()[0]);
      expect(document.activeElement?.parentElement?.dataset.gameId).toBe("10000");
      expect(tiles().length).toBeLessThan(30);
    } finally {
      height.mockRestore();
      bounds.mockRestore();
    }
  });

  it("再取得された表紙は同じゲームID・パスでも再表示する", async () => {
    library.set([game(1, { thumbnail: "cover.png", updatedAt: "before" })]);
    component = new BigPicture({ target: document.body });
    await tick();
    const cover = () => document.querySelector<HTMLImageElement>(".tile-cover img")!;
    expect(cover().src).toContain("cover.png?v=before");
    cover().dispatchEvent(new Event("error"));
    await tick();
    expect(cover().src).toContain("dummy_thumbnail.svg");
    library.set([game(1, { thumbnail: "cover.png", updatedAt: "after" })]);
    await tick();
    expect(cover().src).toContain("cover.png?v=after");
  });
  it("opens a game with a tap and accepts the native null success response", async () => {
    mocks.launch.mockResolvedValueOnce(null);
    localStorage.setItem("play-admin-cache", JSON.stringify({ 1: true }));
    component = new BigPicture({ target: document.body });
    await tick();
    expect(document.querySelectorAll(".game-tile")).toHaveLength(1);
    await selectFirst();
    await click("プレイ");
    expect(mocks.launch).toHaveBeenCalledWith(1, true);
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".play-button")!.disabled).toBe(false));
    expect(document.body.textContent).not.toContain("起動しました");
    await click("ゲーム一覧へ");
    expect(document.querySelectorAll(".game-tile")).toHaveLength(1);
  });
  it("検索から矢印で不揃いな最終行まで移動し、戻ると並べ替え後も同じ作品にフォーカスする", async () => {
    const games = Array.from({ length: 5 }, (_, i) => game(i + 1));
    library.set(games);
    component = new BigPicture({ target: document.body });
    await tick();
    const input = document.querySelector<HTMLInputElement>(".search input")!;
    const tiles = document.querySelectorAll<HTMLButtonElement>(".game-tile");
    input.focus();
    expect((await pressKey("ArrowDown", { isComposing: true })).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
    await pressKey("ArrowDown");
    expect(document.activeElement).toBe(tiles[0]);
    await pressKey("ArrowUp");
    expect(document.activeElement).toBe(input);
    await pressKey("ArrowDown");
    await pressKey("ArrowRight");
    await pressKey("ArrowRight");
    expect(document.activeElement).toBe(tiles[2]);
    await pressKey("ArrowDown");
    expect(document.activeElement).toBe(tiles[4]);
    tiles[4].click();
    await tick();
    expect(document.activeElement).toBe(document.querySelector(".detail-info h1"));
    await pressKey("ArrowDown");
    expect(document.activeElement).toBe(document.querySelector(".play-button"));
    library.set([...games.slice(0, 4), game(5, { lastPlayAt: "2026-10-01" })]);
    await tick();
    await pressKey("Escape");
    expect(document.activeElement).toBe(document.querySelector(".game-tile"));
    expect(document.activeElement?.getAttribute("aria-label")).toContain("ゲーム5");
    await pressKey("Escape", { repeat: true });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.launch).not.toHaveBeenCalled();
  });
  it("実際の列数で上下移動し、修飾キー付きの操作を奪わない", async () => {
    library.set([game(1), game(2), game(3), game(4)]);
    component = new BigPicture({ target: document.body });
    await tick();
    document.querySelector<HTMLElement>(".game-grid")!.style.setProperty("--game-columns", "2");
    const tiles = document.querySelectorAll<HTMLButtonElement>(".game-tile");
    tiles[0].focus();
    expect((await pressKey("ArrowDown", { shiftKey: true })).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(tiles[0]);
    await pressKey("ArrowDown");
    expect(document.activeElement).toBe(tiles[2]);
    await pressKey("ArrowUp");
    expect(document.activeElement).toBe(tiles[0]);
  });
  it("disables launching unconfigured games and games already starting", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    await click("お気に入り");
    await selectFirst();
    expect(document.querySelector<HTMLButtonElement>(".play-button")!.disabled).toBe(true);
    await click("プレイ");
    expect(mocks.launch).not.toHaveBeenCalled();
    await click("ゲーム一覧へ");
    await click("遊べるゲーム");
    const session = { gameId: 1, sessionId: "a", isPaused: false };
    trackingState.set({
      revision: 1, isTracking: true, isPaused: false, activeGameId: null, activeProcessId: null,
      sessions: [{ ...session, phase: "discovering", processId: null }],
    });
    await tick();
    expect(document.querySelector<HTMLButtonElement>(".tile-play")!.disabled).toBe(true);
    await selectFirst();
    expect(document.querySelector<HTMLButtonElement>(".play-button")!.disabled).toBe(true);
    await click("起動中…");
    expect(mocks.launch).not.toHaveBeenCalled();
    trackingState.set({
      revision: 2, isTracking: true, isPaused: false, activeGameId: 1, activeProcessId: 123,
      sessions: [{ ...session, phase: "tracking", processId: 123 }],
    });
    await tick();
    await click("ゲームに戻る");
    expect(mocks.launch).toHaveBeenCalledOnce();
  });
  it("continues the most recent playable game with one tap", async () => {
    library.set([game(1, { lastPlayAt: "2026-10-01" }), game(2, { lastPlayAt: "2026-10-02", exePath: "" })]);
    component = new BigPicture({ target: document.body });
    await tick();
    expect(document.querySelector('.resume-badge')?.textContent).toBe("つづきから");
    document.querySelector<HTMLButtonElement>('[aria-label="ゲーム1をプレイ"]')!.click();
    await tick();
    expect(mocks.launch).toHaveBeenCalledWith(1, false);
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".tile-play")!.disabled).toBe(false));
    expect(document.body.textContent).not.toContain("起動しました");
    expect(document.querySelector('.game-detail')).toBeNull();
  });
  it("ignores a late launch failure after navigating away", async () => {
    let failLaunch!: (error: Error) => void;
    mocks.launch.mockReturnValueOnce(new Promise<void>((_, reject) => { failLaunch = reject; }));
    component = new BigPicture({ target: document.body });
    await tick();
    await selectFirst();
    await click("プレイ");
    await click("ゲーム一覧へ");
    failLaunch(new Error("late failure"));
    await vi.waitFor(() => expect(mocks.reportError).toHaveBeenCalled());
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  it("shows launch failures without announcing success", async () => {
    mocks.launch.mockRejectedValueOnce(new Error("launch failed"));
    component = new BigPicture({ target: document.body });
    await tick();
    await selectFirst();
    await click("プレイ");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe("ゲームの起動に失敗しました"));
    expect(document.querySelector('[role="status"]')).toBeNull();
  });
  it("refreshes play records on native updates and disposes the listener", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    expect(mocks.listen).toHaveBeenCalledWith("collection-element-updated", expect.any(Function));
    const onUpdate = mocks.listen.mock.calls[0][1];
    onUpdate({ payload: 1 });
    expect(mocks.refetch).toHaveBeenCalledOnce();
    mocks.cleanups.splice(0).forEach((cleanup) => cleanup());
    await vi.waitFor(() => expect(mocks.unlisten).toHaveBeenCalledOnce());
    onUpdate({ payload: 1 });
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });
  it("offers a normal-screen exit without a global startup toggle", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    await click("通常画面へ");
    expect(mocks.push).toHaveBeenCalledWith("/");
  });
  it("uses native fullscreen and awaits snapshot restoration before exiting", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
    mocks.restoreFullscreen.mockRejectedValueOnce(new Error("restore failed"));
    component = new BigPicture({ target: document.body });
    await vi.waitFor(() => expect(mocks.setFullscreen).toHaveBeenCalledWith(true));
    await click("通常画面へ");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("通常画面に戻れませんでした"));
    expect(mocks.push).not.toHaveBeenCalled();
    await click("通常画面へ");
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/"));
    expect(mocks.restoreFullscreen).toHaveBeenCalledTimes(2);
  });
  it("復元中に終了ボタンやEscapeを連打しても、元のサイズに戻るまで遷移せず一度だけ復元する", async () => {
    Object.defineProperty(window,"__TAURI_INTERNALS__",{configurable:true,value:{}});
    let finishRestore!:()=>void;
    mocks.restoreFullscreen.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishRestore=resolve;}));
    component=new BigPicture({target:document.body});
    await vi.waitFor(()=>expect(mocks.setFullscreen).toHaveBeenCalledWith(true));
    await click("通常画面へ");
    await vi.waitFor(()=>expect(mocks.restoreFullscreen).toHaveBeenCalledOnce());
    const button=document.querySelector<HTMLButtonElement>('.exit-button')!;
    expect(button.disabled).toBe(true);
    button.click();
    window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    await tick();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.restoreFullscreen).toHaveBeenCalledOnce();
    finishRestore();
    await vi.waitFor(()=>expect(mocks.push).toHaveBeenCalledOnce());
    expect(mocks.push).toHaveBeenCalledWith("/");
    mocks.cleanups.splice(0).forEach(cleanup=>cleanup());
    await tick();await tick();
    expect(mocks.restoreFullscreen).toHaveBeenCalledOnce();
  });
  it("offers small, standard and large, then saves the choice and closes settings", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    await openSettings();
    expect(document.activeElement?.textContent).toBe("大きめ");
    await pressKey("ArrowLeft");
    expect(document.activeElement?.textContent).toBe("標準");
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("false");
    expect([...document.querySelectorAll('button')].find((button) => button.textContent === "大きめ")?.getAttribute('aria-pressed')).toBe("true");
    expect([...document.querySelectorAll('button')].some((button) => button.textContent === "特大")).toBe(false);
    expect(document.querySelector('dialog')!.textContent).not.toContain("Moonlight");
    await click("小さめ");
    expect(JSON.parse(localStorage.getItem("big-picture-size")!)).toBe("small");
    expect(document.querySelector<HTMLDialogElement>('dialog')!.open).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('[aria-label="表示設定"]'));
    await openSettings();
    expect([...document.querySelectorAll('button')].find((button) => button.textContent === "小さめ")?.getAttribute('aria-pressed')).toBe("true");
  });
  it("DMMの案内中はEscapeでBig Pictureを終了しない", async () => {
    component = new BigPicture({ target: document.body });
    await openSettings();
    dmmShortcutGuideId.set(7);
    try {
      await tick();
      expect(document.querySelector<HTMLDialogElement>("dialog")!.open).toBe(false);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await tick();
      expect(mocks.push).not.toHaveBeenCalled();
      expect(mocks.restoreFullscreen).not.toHaveBeenCalled();
    } finally {
      dmmShortcutGuideId.set(null);
    }
  });

  it("dismisses settings with close, backdrop or Escape without exiting the mode", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    await openSettings();
    document.querySelector<HTMLButtonElement>('[aria-label="表示設定を閉じる"]')!.click();
    await tick();
    expect(document.querySelector<HTMLDialogElement>('dialog')!.open).toBe(false);
    await openSettings();
    const dialog = document.querySelector<HTMLDialogElement>('dialog')!;
    dialog.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    dialog.click();
    await tick();
    expect(dialog.open).toBe(false);
    await openSettings();
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(dialog.open).toBe(false);
    expect(mocks.push).not.toHaveBeenCalled();
  });
  it("keeps settings open after a drag starts inside and ends on the backdrop", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    await openSettings();
    document.querySelector('.options-panel')!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.querySelector<HTMLDialogElement>('dialog')!.click();
    await tick();
    expect(document.querySelector<HTMLDialogElement>('dialog')!.open).toBe(true);
    expect(mocks.launch).not.toHaveBeenCalled();
  });
  it("clears search in one tap or with Escape and keeps the current filter", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    await click("お気に入り");
    const input = document.querySelector<HTMLInputElement>('[aria-label="ゲームを検索"]')!;
    const searchForMissingGame = async () => {
      input.value = "見つからない作品";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
      expect(document.querySelectorAll('.game-tile')).toHaveLength(0);
    };
    await searchForMissingGame();
    document.querySelector<HTMLButtonElement>('.clear-search')!.click();
    await tick();
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(document.querySelectorAll('.game-tile')).toHaveLength(1);
    expect([...document.querySelectorAll('button')].find((button) => button.textContent === "お気に入り")?.getAttribute('aria-pressed')).toBe("true");
    await searchForMissingGame();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(input.value).toBe("");
    expect(mocks.push).not.toHaveBeenCalled();
  });
  it("leaves Escape to the Japanese IME while composing a search", async () => {
    component = new BigPicture({ target: document.body });
    await tick();
    const input = document.querySelector<HTMLInputElement>('[aria-label="ゲームを検索"]')!;
    for (const value of ["変換中", ""]) {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
      for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
        const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...options });
        input.dispatchEvent(event);
        await tick();
        expect(input.value).toBe(value);
        expect(event.defaultPrevented).toBe(false);
        expect(mocks.push).not.toHaveBeenCalled();
      }
    }
  });
});
