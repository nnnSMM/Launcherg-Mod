import { afterEach, describe, expect, it, vi } from "vitest";
import { loadImageWithTimeout } from "./imageLoading";

describe("loadImageWithTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("画像イベントが発生しなくても有限時間で中断する", async () => {
    vi.useFakeTimers();
    class PendingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
    }
    vi.stubGlobal("Image", PendingImage);

    const loading = loadImageWithTimeout("blob:pending", 1_000);
    const rejection = expect(loading).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(1_000);

    await rejection;
  });

  it("読み込み成功時は画像をそのまま返してtimerを解除する", async () => {
    vi.useFakeTimers();
    class LoadedImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = "";

      set src(nextSrc: string) {
        this.value = nextSrc;
        queueMicrotask(() => this.onload?.());
      }

      get src() {
        return this.value;
      }
    }
    vi.stubGlobal("Image", LoadedImage);

    await expect(loadImageWithTimeout("blob:loaded", 1_000)).resolves.toMatchObject({
      src: "blob:loaded",
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
