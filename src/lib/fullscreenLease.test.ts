import { describe, expect, it, vi } from "vitest";
import { createFullscreenLease } from "./fullscreenLease";

describe("fullscreen mode ownership", () => {
  it("uses the native bounds restoration once after the last view exits", async () => {
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(true), setFullscreen: vi.fn().mockResolvedValue(undefined), restore: vi.fn().mockResolvedValue(undefined) };
    const first = createFullscreenLease(windowHandle);
    await first.ready;
    const second = createFullscreenLease(windowHandle);
    await second.ready;
    await first.release();
    expect(windowHandle.restore).not.toHaveBeenCalled();
    await second.release();
    await second.release();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true]]);
    expect(windowHandle.restore).toHaveBeenCalledOnce();
  });
  it("preserves the original state while old and new routed views overlap", async () => {
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(false), setFullscreen: vi.fn().mockResolvedValue(undefined) };
    const outgoing = createFullscreenLease(windowHandle);
    await outgoing.ready;
    const incoming = createFullscreenLease(windowHandle);
    await incoming.ready;
    await outgoing.release();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true]]);
    await incoming.release();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true], [false]]);
    expect(windowHandle.isFullscreen).toHaveBeenCalledOnce();
  });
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
  it("allows a new view to restore after an old destroyed view fails cleanup", async () => {
    const windowHandle = { isFullscreen: vi.fn().mockResolvedValue(false), setFullscreen: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("temporary failure")).mockResolvedValue(undefined) };
    const old = createFullscreenLease(windowHandle);
    await old.ready;
    await expect(old.release()).rejects.toThrow("temporary failure");
    const next = createFullscreenLease(windowHandle);
    await next.ready;
    await next.release();
    expect(windowHandle.isFullscreen).toHaveBeenCalledOnce();
    expect(windowHandle.setFullscreen.mock.calls).toEqual([[true], [false], [true], [false]]);
  });
});
