import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  label: "screenshot_notification",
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
  Channel: class { onmessage?: (path: string) => void },
  convertFileSrc: (path: string) => path,
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ close: mocks.close, label: mocks.label }),
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

import ScreenshotNotification from "./ScreenshotNotification.svelte";

describe("ScreenshotNotification timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    mocks.label = "screenshot_notification";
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

  it("待機中は非表示で、連写時は古い終了処理を取り消して最新の通知だけを隠す", async () => {
    mocks.label = "screenshot_notification_4c4a9446-77d9-47b0-b16f-cf05fb60ac02";
    const component = new ScreenshotNotification({ target: document.body });
    expect(mocks.invoke).toHaveBeenCalledWith("connect_screenshot_notification", expect.anything());
    const { channel } = mocks.invoke.mock.calls[0][1];
    expect(document.querySelector("button")).toBeNull();
    channel.onmessage("first.jpg");
    await vi.advanceTimersByTimeAsync(3605);
    channel.onmessage("next.jpg");
    await vi.advanceTimersByTimeAsync(100);
    expect(document.querySelector("img")?.getAttribute("src")).toBe("next.jpg");
    expect(mocks.invoke).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3540);
    expect(mocks.invoke).toHaveBeenLastCalledWith("dismiss_screenshot_notification", { preview: "next.jpg" });
    expect(mocks.close).not.toHaveBeenCalled();
    mocks.mountCleanups.splice(0).forEach(cleanup => cleanup());
    channel.onmessage("late.jpg");
    expect(vi.getTimerCount()).toBe(0);
    component.$destroy();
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
