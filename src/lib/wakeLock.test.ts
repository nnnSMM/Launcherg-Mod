import { describe, expect, it, vi } from "vitest";
import { releaseOwnedWakeLock } from "./wakeLock";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("releaseOwnedWakeLock", () => {
  it("release中に保持条件が戻った場合は解放完了後に再取得する", async () => {
    const release = deferred();
    const sentinel = { release: vi.fn(() => release.promise) };
    let current: typeof sentinel | null = sentinel;
    let shouldHold = false;
    const reacquire = vi.fn();

    const releasing = releaseOwnedWakeLock({
      sentinel,
      getCurrent: () => current,
      clearCurrent: () => {
        current = null;
      },
      shouldReacquire: () => shouldHold,
      reacquire,
    });
    shouldHold = true;
    release.resolve();
    await releasing;

    expect(current).toBeNull();
    expect(reacquire).toHaveBeenCalledOnce();
  });

  it("古いsentinelのrelease完了で新しいsentinelを消さない", async () => {
    const release = deferred();
    const oldSentinel = { release: vi.fn(() => release.promise) };
    const nextSentinel = { release: vi.fn(async () => {}) };
    let current: typeof oldSentinel | null = oldSentinel;

    const releasing = releaseOwnedWakeLock({
      sentinel: oldSentinel,
      getCurrent: () => current,
      clearCurrent: () => {
        current = null;
      },
      shouldReacquire: () => true,
      reacquire: vi.fn(),
    });
    current = nextSentinel;
    release.resolve();
    await releasing;

    expect(current).toBe(nextSentinel);
  });
});
