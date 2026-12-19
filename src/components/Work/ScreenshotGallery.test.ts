import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Screenshot } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  getScreenshots: vi.fn(),
  importScreenshot: vi.fn(),
  open: vi.fn(),
  reportError: vi.fn(),
  showErrorToast: vi.fn(),
  listen: vi.fn(),
  listener: null as null | ((event: { payload: number | Screenshot }) => void),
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

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: mocks.open,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("@/lib/command", () => ({
  commandGetGameScreenshots: mocks.getScreenshots,
  commandImportScreenshot: mocks.importScreenshot,
  commandOpenScreenshotWindow: vi.fn(),
}));

vi.mock("@/lib/errors", () => ({
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
  reportError: mocks.reportError,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
}));

import ScreenshotGallery from "./ScreenshotGallery.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const screenshot = (id: number, filename: string) =>
  ({
    id,
    filename,
    thumbnailFilename: null,
    createdAt: "2026-07-24T00:00:00Z",
  }) as any;

describe("ScreenshotGallery loading", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    mocks.mountCleanups.length = 0;
    mocks.listener = null;
    mocks.getScreenshots.mockReset().mockResolvedValue([]);
    mocks.importScreenshot.mockResolvedValue(undefined);
    mocks.open.mockResolvedValue(null);
    mocks.listen.mockImplementation(async (_event, listener) => {
      mocks.listener = listener;
      return vi.fn();
    });
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("初回の読み込み中も通知を取りこぼさず、計測前の画像数を抑える", async () => {
    const first = deferred<any[]>();
    mocks.getScreenshots.mockReturnValueOnce(first.promise).mockResolvedValueOnce(
      Array.from({ length: 1000 }, (_, id) => screenshot(id, id + ".png")),
    );
    const component = new ScreenshotGallery({ target: document.body, props: { gameId: 1 } });
    mocks.listener?.({ payload: 1 });
    first.resolve([]);
    await vi.waitFor(() => {
      expect(document.querySelector(".gallery-count")?.textContent).toBe("1000枚");
    });
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll(".gallery-panel img").length).toBeLessThanOrEqual(4);
    component.$destroy();
  });

  it("撮影済みの画像を重複なく先頭に追加し、連写中は一覧を再取得しない", async () => {
    const component = new ScreenshotGallery({ target: document.body, props: { gameId: 1 } });
    await vi.waitFor(() => expect(document.body.textContent).toContain("まだスクリーンショットはありません"));
    for (const [id, gameId] of [[1, 1], [2, 1], [2, 1], [3, 2]]) {
      mocks.listener?.({ payload: { ...screenshot(id, id + ".png"), gameId } });
    }
    await vi.waitFor(() => expect(document.querySelector(".gallery-count")?.textContent).toBe("2枚"));
    expect(document.querySelector(".gallery-panel img")?.getAttribute("alt")).toBe("2.png");
    expect(mocks.getScreenshots).toHaveBeenCalledOnce();
    component.$destroy();
  });

  it("更新イベントを実行中1件と末尾1件に集約する", async () => {
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 1 },
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("まだスクリーンショットはありません");
    });

    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.getScreenshots
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });

    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(2);
    });
    expect(mocks.getScreenshots).toHaveBeenLastCalledWith(1);

    first.resolve([screenshot(1, "stale.png")]);
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(3);
    });
    expect(document.querySelector('img[alt="stale.png"]')).toBeNull();

    second.resolve([screenshot(2, "new.png")]);
    await vi.waitFor(() => {
      expect(document.querySelector('img[alt="new.png"]')).not.toBeNull();
    });

    expect(document.querySelector('img[alt="new.png"]')).not.toBeNull();
    expect(document.querySelector('img[alt="stale.png"]')).toBeNull();
    component.$destroy();
  });

  it("gameId変更前の応答を破棄して末尾の対象だけを表示する", async () => {
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 1 },
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("まだスクリーンショットはありません");
    });

    const previousGame = deferred<any[]>();
    const currentGame = deferred<any[]>();
    mocks.getScreenshots
      .mockReturnValueOnce(previousGame.promise)
      .mockReturnValueOnce(currentGame.promise);
    mocks.listener?.({ payload: 1 });
    component.$set({ gameId: 2 });
    mocks.listener?.({ payload: 2 });

    previousGame.resolve([screenshot(1, "previous.png")]);
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenLastCalledWith(2);
    });
    expect(document.querySelector('img[alt="previous.png"]')).toBeNull();

    currentGame.resolve([screenshot(2, "current.png")]);
    await vi.waitFor(() => {
      expect(document.querySelector('img[alt="current.png"]')).not.toBeNull();
    });
    expect(document.querySelector('img[alt="previous.png"]')).toBeNull();
    component.$destroy();
  });
});

describe("ScreenshotGallery import", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    mocks.mountCleanups.length = 0;
    mocks.listener = null;
    mocks.getScreenshots.mockResolvedValue([]);
    mocks.importScreenshot.mockResolvedValue(undefined);
    mocks.open.mockResolvedValue(null);
    mocks.listen.mockImplementation(async (_event, listener) => {
      mocks.listener = listener;
      return vi.fn();
    });
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  const clickImport = () => {
    const button = Array.from(document.querySelectorAll("button")).find(
      (candidate) =>
        candidate.getAttribute("aria-label") ===
        "スクリーンショットをインポート"
    );
    expect(button).toBeDefined();
    (button as HTMLButtonElement).click();
  };

  it("reloads only after every bounded import succeeds", async () => {
    const paths = Array.from({ length: 5 }, (_, index) => `${index}.png`);
    const imports = paths.map(() => deferred<void>());
    mocks.open.mockResolvedValue(paths);
    mocks.importScreenshot.mockImplementation(
      (_gameId: number, path: string) =>
        imports[paths.indexOf(path)].promise
    );
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 7 },
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    });

    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(4);
    });
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);

    imports[0].resolve();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(5);
    });
    imports.slice(1, 4).forEach((entry) => entry.resolve());
    await Promise.resolve();
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);

    imports[4].resolve();
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(2);
    });
    expect(mocks.importScreenshot.mock.calls).toEqual(
      paths.map((path) => [7, path])
    );
    component.$destroy();
  });

  it("reports the first input-order error after trying every selected path", async () => {
    const paths = ["0.png", "1.png", "2.png", "3.png", "4.png"];
    const firstInputError = new Error("first input error");
    const laterInputError = new Error("later input error");
    mocks.open.mockResolvedValue(paths);
    mocks.importScreenshot.mockImplementation(
      (_gameId: number, path: string) => {
        if (path === "1.png") return Promise.reject(firstInputError);
        if (path === "3.png") return Promise.reject(laterInputError);
        return Promise.resolve();
      }
    );
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 8 },
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    });

    clickImport();

    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(paths.length);
      expect(mocks.reportError).toHaveBeenCalledWith(
        "screenshots.import",
        firstInputError
      );
      expect(mocks.showErrorToast).toHaveBeenCalledOnce();
    });
    // Successful paths are visible even if other files failed.
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(2);
    component.$destroy();
  });

  it("shares the four-import limit across overlapping selections", async () => {
    const firstPaths = Array.from({ length: 6 }, (_, index) => `a${index}.png`);
    const secondPaths = Array.from({ length: 6 }, (_, index) => `b${index}.png`);
    const release = deferred<void>();
    let active = 0;
    let maxActive = 0;
    mocks.open
      .mockResolvedValueOnce(firstPaths)
      .mockResolvedValueOnce(secondPaths);
    mocks.importScreenshot.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await release.promise;
      active -= 1;
    });
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 8 },
    });
    await vi.waitFor(() => {
      expect(mocks.listener).not.toBeNull();
    });

    clickImport();
    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(4);
    });
    expect(maxActive).toBe(4);

    release.resolve();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(12);
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots.mock.calls.length).toBeGreaterThan(1);
    });

    expect(mocks.importScreenshot.mock.calls).toEqual(
      [...firstPaths, ...secondPaths].map((path) => [8, path])
    );
    expect(maxActive).toBeLessThanOrEqual(4);
    component.$destroy();
  });

  it("shares the import limit after the originating gallery is remounted", async () => {
    const previousPaths = Array.from(
      { length: 6 },
      (_, index) => `previous${index}.png`
    );
    const currentPaths = Array.from(
      { length: 6 },
      (_, index) => `current${index}.png`
    );
    const release = deferred<void>();
    let active = 0;
    let maxActive = 0;
    mocks.open
      .mockResolvedValueOnce(previousPaths)
      .mockResolvedValueOnce(currentPaths);
    mocks.importScreenshot.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await release.promise;
      active -= 1;
    });
    const previousComponent = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 8 },
    });
    await vi.waitFor(() => {
      expect(mocks.listen).toHaveBeenCalledOnce();
    });

    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(4);
    });
    previousComponent.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());

    const currentComponent = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 9 },
    });
    await vi.waitFor(() => {
      expect(mocks.listen).toHaveBeenCalledTimes(2);
    });
    clickImport();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.importScreenshot).toHaveBeenCalledTimes(4);
    expect(maxActive).toBe(4);

    release.resolve();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledTimes(12);
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(3);
    });
    expect(mocks.importScreenshot.mock.calls).toEqual([
      ...previousPaths.map((path) => [8, path]),
      ...currentPaths.map((path) => [9, path]),
    ]);
    expect(maxActive).toBeLessThanOrEqual(4);
    currentComponent.$destroy();
  });

  it("coalesces import events and the final explicit reload", async () => {
    const importResult = deferred<void>();
    mocks.open.mockResolvedValue(["one.png"]);
    mocks.importScreenshot.mockReturnValue(importResult.promise);
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 8 },
    });
    await vi.waitFor(() => {
      expect(mocks.listener).not.toBeNull();
    });
    expect(mocks.listen).toHaveBeenCalledWith("screenshots-updated", expect.any(Function));
    mocks.getScreenshots.mockResolvedValueOnce([screenshot(3, "final.png")]);

    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledOnce();
    });
    mocks.listener?.({ payload: 8 });
    mocks.listener?.({ payload: 8 });
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    importResult.resolve();
    await vi.waitFor(() => {
      expect(document.querySelector('img[alt="final.png"]')).not.toBeNull();
    });

    expect(mocks.getScreenshots).toHaveBeenCalledTimes(2);
    component.$destroy();
  });

  it("does not reload a different game after the import target changes", async () => {
    const importResult = deferred<void>();
    mocks.open.mockResolvedValue(["one.png"]);
    mocks.importScreenshot.mockReturnValue(importResult.promise);
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 9 },
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    });

    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledWith(9, "one.png");
    });
    component.$set({ gameId: 10 });
    importResult.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    component.$destroy();
  });

  it("does not reload after the gallery is destroyed", async () => {
    const importResult = deferred<void>();
    mocks.open.mockResolvedValue(["one.png"]);
    mocks.importScreenshot.mockReturnValue(importResult.promise);
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 9 },
    });
    await vi.waitFor(() => {
      expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
    });

    clickImport();
    await vi.waitFor(() => {
      expect(mocks.importScreenshot).toHaveBeenCalledWith(9, "one.png");
    });
    component.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    importResult.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
  });
});
