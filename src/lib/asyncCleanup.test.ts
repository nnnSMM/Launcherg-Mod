import { describe, expect, it, vi } from "vitest";
import { manageAsyncCleanup } from "./asyncCleanup";

const createDeferredCleanup = () => {
  let resolve!: (cleanup: () => void) => void;
  const promise = new Promise<() => void>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("manageAsyncCleanup", () => {
  it("setup完了後の破棄でcleanupを一度だけ実行する", async () => {
    const cleanup = vi.fn();
    const dispose = manageAsyncCleanup(Promise.resolve(cleanup));
    await Promise.resolve();

    dispose();
    dispose();

    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("setup完了前に破棄されても解決後すぐcleanupを実行する", async () => {
    const cleanup = vi.fn();
    const deferred = createDeferredCleanup();
    const dispose = manageAsyncCleanup(deferred.promise);

    dispose();
    deferred.resolve(cleanup);
    await deferred.promise;
    await Promise.resolve();

    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("setup失敗を指定されたエラーハンドラへ渡す", async () => {
    const error = new Error("listen failed");
    const onError = vi.fn();

    manageAsyncCleanup(Promise.reject(error), onError);
    await Promise.resolve();

    expect(onError).toHaveBeenCalledWith(error);
  });
});
