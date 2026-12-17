import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  invoke: vi.fn(),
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
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ close: mocks.close }),
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

import ScreenshotNotification from "./ScreenshotNotification.svelte";

describe("ScreenshotNotification timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    mocks.close.mockResolvedValue(undefined);
    mocks.invoke.mockResolvedValue(undefined);
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("連続クリックでもwindow closeを一度だけ実行する", async () => {
    const component = new ScreenshotNotification({ target: document.body });
    const button = document.querySelector("button") as HTMLButtonElement;

    button.click();
    button.click();
    await vi.advanceTimersByTimeAsync(40);

    expect(mocks.close).toHaveBeenCalledOnce();
    component.$destroy();
  });

  it("破棄cleanupで自動close timerを解除する", async () => {
    const component = new ScreenshotNotification({ target: document.body });
    expect(vi.getTimerCount()).toBe(1);

    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    await vi.advanceTimersByTimeAsync(4_000);

    expect(mocks.close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    component.$destroy();
  });

  it("古い通知 URL のウィンドウハンドルへフォーカスを移さない", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "?restoreHwnd=123");
    try {
      const component = new ScreenshotNotification({ target: document.body });
      await vi.advanceTimersByTimeAsync(4_000);
      expect(mocks.invoke).not.toHaveBeenCalled();
      component.$destroy();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("window close失敗後は表示を戻してクリックで再試行できる", async () => {
    const error = new Error("close failed");
    mocks.close
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);
    const component = new ScreenshotNotification({ target: document.body });

    (document.querySelector("button") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(40);
    await Promise.resolve();

    expect(mocks.reportError).toHaveBeenCalledWith(
      "screenshot.notification.close",
      error,
    );
    expect(document.querySelector("button")).not.toBeNull();

    (document.querySelector("button") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(40);

    expect(mocks.close).toHaveBeenCalledTimes(2);
    component.$destroy();
  });
});
