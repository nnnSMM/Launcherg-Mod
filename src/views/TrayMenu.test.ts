import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getAllElements: vi.fn(),
  getAppSetting: vi.fn(),
  reportError: vi.fn(),
  mountCleanups: [] as Array<() => void>,
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onMount: (callback: () => void | (() => void)) => {
      const cleanup = callback();
      if (typeof cleanup === "function") {
        mocks.mountCleanups.push(cleanup);
      }
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@/lib/command", () => ({
  commandGetAllElements: mocks.getAllElements,
  commandGetAppSetting: mocks.getAppSetting,
  commandHideTrayMenu: vi.fn(),
  commandLaunchShortcutGame: vi.fn(),
  commandPlayGame: vi.fn(),
  commandQuitApp: vi.fn(),
  commandShowMainWindow: vi.fn(),
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

import TrayMenu from "./TrayMenu.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const recentGame = (id: number, gamename: string, lastPlayAt: string) =>
  ({
    id,
    gamename,
    lastPlayAt,
    brandname: "",
    thumbnail: null,
    icon: null,
    updatedAt: "",
  }) as any;

const getMenuState = (component: TrayMenu) =>
  (component as any).$capture_state() as {
    recentGames: Array<{ id: number; gamename: string }>;
    shortcutGame: { id: number; gamename: string } | null;
    isLoading: boolean;
  };

const LOAD_DEADLINE_MS = 30_000;

describe("TrayMenu bounded reloads", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.resetAllMocks();
    mocks.mountCleanups.length = 0;
    mocks.getAllElements.mockResolvedValue([]);
    mocks.getAppSetting.mockResolvedValue(null);
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("通常は1件だけ実行しfocus連打を最新末尾1件へ集約する", async () => {
    vi.useFakeTimers();
    const firstGames = deferred<any[]>();
    const firstSetting = deferred<string | null>();
    const latestGames = deferred<any[]>();
    const latestSetting = deferred<string | null>();
    mocks.getAllElements
      .mockReturnValueOnce(firstGames.promise)
      .mockReturnValueOnce(latestGames.promise);
    mocks.getAppSetting
      .mockReturnValueOnce(firstSetting.promise)
      .mockReturnValueOnce(latestSetting.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledOnce();
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledOnce();
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    firstGames.resolve([
      recentGame(1, "stale game", "2026-07-23T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();

    firstSetting.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("stale game");

    latestGames.resolve([
      recentGame(2, "new game", "2026-07-24T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    latestSetting.resolve(null);
    await vi.advanceTimersByTimeAsync(0);

    expect(document.body.textContent).toContain("new game");
    expect(getMenuState(component).isLoading).toBe(false);
    expect(mocks.reportError).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("ゲーム一覧取得が失敗したattemptでは設定IPCを開始しない", async () => {
    const failure = new Error("games unavailable");
    mocks.getAllElements.mockRejectedValueOnce(failure);
    const component = new TrayMenu({ target: document.body });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith(
        "tray.menu.load",
        failure,
      );
      expect(getMenuState(component).isLoading).toBe(false);
    });
    expect(mocks.getAllElements).toHaveBeenCalledOnce();
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("30秒停止後だけ2件目を開始し遅い旧結果を適用しない", async () => {
    vi.useFakeTimers();
    const stoppedGames = deferred<any[]>();
    const stoppedSetting = deferred<string | null>();
    const recoveredGames = deferred<any[]>();
    const recoveredSetting = deferred<string | null>();
    mocks.getAllElements
      .mockReturnValueOnce(stoppedGames.promise)
      .mockReturnValueOnce(recoveredGames.promise);
    mocks.getAppSetting
      .mockReturnValueOnce(recoveredSetting.promise)
      .mockReturnValueOnce(stoppedSetting.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS - 1);
    expect(mocks.getAllElements).toHaveBeenCalledOnce();
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    recoveredGames.resolve([
      recentGame(2, "recovered game", "2026-07-24T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();

    recoveredSetting.resolve("2");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("recovered game");
    expect(getMenuState(component).shortcutGame?.id).toBe(2);
    expect(getMenuState(component).isLoading).toBe(false);

    stoppedGames.resolve([
      recentGame(1, "late stale game", "2026-07-25T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    stoppedSetting.resolve("1");
    await vi.advanceTimersByTimeAsync(0);

    expect(document.body.textContent).toContain("recovered game");
    expect(document.body.textContent).not.toContain("late stale game");
    expect(getMenuState(component).shortcutGame?.id).toBe(2);
    expect(mocks.reportError).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("停止中の2件が枠を占有している間は3件目を開始しない", async () => {
    vi.useFakeTimers();
    const firstGames = deferred<any[]>();
    const firstSetting = deferred<string | null>();
    const secondGames = deferred<any[]>();
    const secondSetting = deferred<string | null>();
    const latestGames = deferred<any[]>();
    const latestSetting = deferred<string | null>();
    mocks.getAllElements
      .mockReturnValueOnce(firstGames.promise)
      .mockReturnValueOnce(secondGames.promise)
      .mockReturnValueOnce(latestGames.promise);
    mocks.getAppSetting
      .mockReturnValueOnce(firstSetting.promise)
      .mockReturnValueOnce(latestSetting.promise)
      .mockReturnValueOnce(secondSetting.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS * 2);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    firstGames.resolve([
      recentGame(1, "first stale game", "2026-07-23T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();

    firstSetting.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(3);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();

    latestGames.resolve([
      recentGame(3, "latest queued game", "2026-07-25T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    latestSetting.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("latest queued game");

    secondGames.resolve([
      recentGame(2, "second stale game", "2026-07-24T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(3);

    secondSetting.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("latest queued game");
    expect(document.body.textContent).not.toContain("second stale game");
    expect(mocks.reportError).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("破棄時に実行中と末尾要求を無効化し遅延rejectを処理する", async () => {
    vi.useFakeTimers();
    const firstSetting = deferred<string | null>();
    const secondSetting = deferred<string | null>();
    mocks.getAllElements.mockResolvedValue([]);
    mocks.getAppSetting
      .mockReturnValueOnce(firstSetting.promise)
      .mockReturnValueOnce(secondSetting.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    component.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).toHaveBeenCalledTimes(2);

    firstSetting.reject(new Error("late first setting failure"));
    secondSetting.reject(new Error("late second setting failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("最新読み込みの失敗を報告し既存表示を保ったままloadingを解除する", async () => {
    const initialGame = recentGame(
      1,
      "existing game",
      "2026-07-23T10:00:00Z",
    );
    mocks.getAllElements.mockResolvedValueOnce([initialGame]);
    mocks.getAppSetting.mockResolvedValueOnce("1");
    const component = new TrayMenu({ target: document.body });

    await vi.waitFor(() => {
      expect(getMenuState(component).isLoading).toBe(false);
    });
    expect(document.body.textContent).toContain("existing game");
    expect(getMenuState(component).shortcutGame?.id).toBe(1);

    const failure = new Error("tray data unavailable");
    const failedSetting = deferred<string | null>();
    mocks.getAllElements.mockResolvedValueOnce([]);
    mocks.getAppSetting.mockReturnValueOnce(failedSetting.promise);
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(getMenuState(component).isLoading).toBe(true);
    expect(document.body.textContent).toContain("読み込み中");

    failedSetting.reject(failure);
    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith(
        "tray.menu.load",
        failure,
      );
      expect(getMenuState(component).isLoading).toBe(false);
    });
    expect(document.body.textContent).toContain("existing game");
    expect(getMenuState(component).shortcutGame?.id).toBe(1);
    component.$destroy();
  });

  it("履歴の降順上位8件と設定済みショートカットを従来どおり算出する", async () => {
    const games = [
      recentGame(1, "game 1", "2026-07-20T10:00:00Z"),
      recentGame(2, "game 2", "2026-07-21T10:00:00Z"),
      recentGame(3, "game 3", "2026-07-22T10:00:00Z"),
      recentGame(4, "game 4", "2026-07-23T10:00:00Z"),
      recentGame(5, "game 5", "2026-07-24T10:00:00Z"),
      recentGame(6, "game 6", "2026-07-25T10:00:00Z"),
      recentGame(7, "game 7", "2026-07-26T10:00:00Z"),
      recentGame(8, "game 8", "2026-07-27T10:00:00Z"),
      recentGame(9, "game 9", "2026-07-28T10:00:00Z"),
      { ...recentGame(10, "never played", ""), lastPlayAt: null },
    ];
    mocks.getAllElements.mockResolvedValueOnce(games);
    mocks.getAppSetting.mockResolvedValueOnce("5");
    const component = new TrayMenu({ target: document.body });

    await vi.waitFor(() => {
      expect(getMenuState(component).isLoading).toBe(false);
    });
    expect(getMenuState(component).recentGames.map((game) => game.id)).toEqual([
      9, 8, 7, 6, 5, 4, 3, 2,
    ]);
    expect(getMenuState(component).shortcutGame?.id).toBe(5);
    const items = document.querySelectorAll(".tray-recent-row");
    expect(items).toHaveLength(7);
    expect(document.querySelector(".recent-scroll")?.textContent).not.toContain("game 5");
    const arrow = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    arrow("ArrowUp");
    expect(document.activeElement).toBe(items[items.length - 1]);
    arrow("ArrowDown");
    expect(document.activeElement).toBe(document.querySelector(".tray-primary-cta"));
    expect(document.body.textContent).not.toContain("never played");
    component.$destroy();
  });

  it("does not start the settings IPC after the menu is destroyed", async () => {
    vi.useFakeTimers();
    const stoppedGames = deferred<any[]>();
    mocks.getAllElements.mockReturnValueOnce(stoppedGames.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAllElements).toHaveBeenCalledOnce();
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    component.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    stoppedGames.resolve([]);
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.getAppSetting).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not continue an old attempt after recovery has settled its request", async () => {
    vi.useFakeTimers();
    const stoppedGames = deferred<any[]>();
    const recoveredGames = deferred<any[]>();
    const recoveredSetting = deferred<string | null>();
    mocks.getAllElements
      .mockReturnValueOnce(stoppedGames.promise)
      .mockReturnValueOnce(recoveredGames.promise);
    mocks.getAppSetting.mockReturnValueOnce(recoveredSetting.promise);
    const component = new TrayMenu({ target: document.body });

    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE_MS);
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);
    expect(mocks.getAppSetting).not.toHaveBeenCalled();

    recoveredGames.resolve([
      recentGame(2, "recovered game", "2026-07-24T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();
    recoveredSetting.resolve("2");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain("recovered game");

    stoppedGames.resolve([
      recentGame(1, "late stale game", "2026-07-23T10:00:00Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getAppSetting).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("late stale game");

    component.$destroy();
  });
});
