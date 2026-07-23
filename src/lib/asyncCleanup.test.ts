import { describe, expect, it, vi } from "vitest";
import { createCleanupRegistry, manageAsyncCleanup } from "./asyncCleanup";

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

describe("createCleanupRegistry", () => {
  it("破棄後に登録されたcleanupも直ちに実行する", () => {
    const registry = createCleanupRegistry();
    const cleanup = vi.fn();

    registry.dispose();
    registry.add(cleanup);

    expect(cleanup).toHaveBeenCalledOnce();
    expect(registry.isDisposed()).toBe(true);
  });

  it("一つのcleanup失敗で残りの解放を止めない", () => {
    const error = new Error("cleanup failed");
    const onError = vi.fn();
    const cleanup = vi.fn();
    const registry = createCleanupRegistry(onError);
    registry.add(() => {
      throw error;
    });
    registry.add(cleanup);

    registry.dispose();

    expect(onError).toHaveBeenCalledWith(error);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("依存先より先に利用側を解放できるよう登録の逆順で実行する", () => {
    const order: string[] = [];
    const registry = createCleanupRegistry();
    registry.add(() => order.push("context"));
    registry.add(() => order.push("listener"));

    registry.dispose();

    expect(order).toEqual(["listener", "context"]);
  });
});
