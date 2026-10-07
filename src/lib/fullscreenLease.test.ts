import { describe, expect, it, vi } from "vitest";
import { createFullscreenLease } from "./fullscreenLease";

describe("fullscreen mode ownership", () => {
  it("restores the preceding fullscreen state on exit", async () => {
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(true), setFullscreen: vi.fn().mockResolvedValue(undefined) };
    const lease = createFullscreenLease(windowHandle);
    await lease.ready;
    await lease.release();
    await lease.release();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true], [true]]);
  });
  it("does not enter fullscreen when the view is destroyed during state lookup", async () => {
    let resolveState!: (value: boolean) => void;
    const windowHandle = { isFullscreen: vi.fn(() => new Promise<boolean>((resolve) => resolveState = resolve)), setFullscreen: vi.fn().mockResolvedValue(undefined) };
    const lease = createFullscreenLease(windowHandle);
    await Promise.resolve();
    const cleanup = lease.release();
    resolveState(false);
    await cleanup;
    expect(windowHandle.setFullscreen).not.toHaveBeenCalled();
  });
  it("finishes a pending entry and its cleanup before the next mode enters", async () => {
    let finishEntry!: () => void;
    const setFullscreen = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => finishEntry = resolve)).mockResolvedValue(undefined);
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(false), setFullscreen };
    const first = createFullscreenLease(windowHandle);
    await vi.waitFor(() => expect(setFullscreen).toHaveBeenCalledOnce());
    const cleanup = first.release();
    const second = createFullscreenLease(windowHandle);
    finishEntry();
    await cleanup;
    await second.ready;
    expect(setFullscreen.mock.calls).toEqual([[true], [false], [true]]);
    await second.release();
    expect(setFullscreen.mock.calls).toEqual([[true], [false], [true], [false]]);
  });
  it("keeps exit retryable after a failed restoration", async () => {
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(false), setFullscreen: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("window unavailable")).mockResolvedValue(undefined) };
    const lease = createFullscreenLease(windowHandle);
    await lease.ready;
    await expect(lease.release()).rejects.toThrow("window unavailable");
    await lease.release();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true], [false], [false]]);
  });
});
