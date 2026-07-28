import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getScreenshots: vi.fn(),
  importScreenshot: vi.fn(),
  open: vi.fn(),
  reportError: vi.fn(),
  showErrorToast: vi.fn(),
  listen: vi.fn(),
  listener: null as null | ((event: { payload: number }) => void),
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
    mocks.getScreenshots.mockResolvedValueOnce([]);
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

  it("古い更新イベントの応答で新しいスクリーンショットを上書きしない", async () => {
    const component = new ScreenshotGallery({
      target: document.body,
      props: { gameId: 1 },
    });
    await vi.waitFor(() => {
      expect(mocks.listener).not.toBeNull();
    });

    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.getScreenshots
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });

    second.resolve([screenshot(2, "new.png")]);
    await vi.waitFor(() => {
      expect(document.querySelector('img[alt="new.png"]')).not.toBeNull();
    });

    first.resolve([screenshot(1, "stale.png")]);
    await first.promise;
    await Promise.resolve();
    await tick();

    expect(document.querySelector('img[alt="new.png"]')).not.toBeNull();
    expect(document.querySelector('img[alt="stale.png"]')).toBeNull();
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
    expect(mocks.getScreenshots).toHaveBeenCalledTimes(1);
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
