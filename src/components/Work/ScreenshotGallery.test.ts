import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getScreenshots: vi.fn(),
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
  open: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("@/lib/command", () => ({
  commandGetGameScreenshots: mocks.getScreenshots,
  commandImportScreenshot: vi.fn(),
  commandOpenScreenshotWindow: vi.fn(),
}));

vi.mock("@/lib/errors", () => ({
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
  reportError: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: vi.fn(),
}));

import ScreenshotGallery from "./ScreenshotGallery.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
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
