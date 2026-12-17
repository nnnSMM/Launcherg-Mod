import { afterEach, describe, expect, it, vi } from "vitest";
import { afterStartupFrame, shouldRunMainAppStartup } from "./appStartup";

describe("shouldRunMainAppStartup", () => {
  it.each(["overlay", "tray_menu", "screenshot_window"])(
    "%s windowではmain window用の起動処理を実行しない",
    (windowLabel) => {
      expect(
        shouldRunMainAppStartup({
          windowLabel,
          isLandingRoute: false,
          isCompanionRoute: false,
          isScreenshotNotification: false,
        }),
      ).toBe(false);
    },
  );

  it("main windowでは起動処理を実行する", () => {
    expect(
      shouldRunMainAppStartup({
        windowLabel: "main",
        isLandingRoute: false,
        isCompanionRoute: false,
        isScreenshotNotification: false,
      }),
    ).toBe(true);
  });
});

describe("afterStartupFrame", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("初回描画の後に一度だけ補完を開始する", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => frames.push(fn));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const task = afterStartupFrame(run);
    task.ready();
    task.ready();
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledOnce();
    task.ready();
    vi.runAllTimers();
    expect(run).toHaveBeenCalledOnce();
  });

  it("描画されない自動起動でも一度だけ動き、破棄後は動かない", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const task = afterStartupFrame(run);
    const cancelled = afterStartupFrame(run);
    cancelled.cancel();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledOnce();
    task.ready();
    cancelled.ready();
    vi.runAllTimers();
    expect(run).toHaveBeenCalledOnce();
  });
});
