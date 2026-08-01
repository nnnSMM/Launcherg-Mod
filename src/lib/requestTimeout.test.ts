import { afterEach, describe, expect, it, vi } from "vitest";
import { withRequestTimeout } from "./requestTimeout";

describe("withRequestTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("応答しない処理を中断する", async () => {
    vi.useFakeTimers();
    const operation = vi.fn(
      (signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("request aborted"));
          });
        }),
    );

    const result = withRequestTimeout(operation, 1_000);
    const rejection = expect(result).rejects.toThrow("request aborted");
    await vi.advanceTimersByTimeAsync(1_000);

    await rejection;
    expect(operation.mock.calls[0]?.[0].aborted).toBe(true);
  });

  it("完了時にタイマーを解除する", async () => {
    vi.useFakeTimers();

    await expect(
      withRequestTimeout(async () => "done", 1_000),
    ).resolves.toBe("done");
    expect(vi.getTimerCount()).toBe(0);
  });
});
