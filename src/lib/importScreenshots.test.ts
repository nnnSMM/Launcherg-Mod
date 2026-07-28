import { describe, expect, it, vi } from "vitest";
import {
  importScreenshotsBounded,
  SCREENSHOT_IMPORT_CONCURRENCY,
} from "./importScreenshots";

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

describe("importScreenshotsBounded", () => {
  it("imports a single path exactly once", async () => {
    const importScreenshot = vi.fn().mockResolvedValue(undefined);

    await importScreenshotsBounded(["one.png"], importScreenshot);

    expect(importScreenshot).toHaveBeenCalledOnce();
    expect(importScreenshot).toHaveBeenCalledWith("one.png");
  });

  it("imports every path with at most four concurrent operations", async () => {
    const paths = Array.from({ length: 9 }, (_, index) => `${index}.png`);
    const release = deferred<void>();
    let active = 0;
    let maxActive = 0;
    const importScreenshot = vi.fn(async (_path: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await release.promise;
      active -= 1;
    });

    const importTask = importScreenshotsBounded(paths, importScreenshot);
    await vi.waitFor(() => {
      expect(importScreenshot).toHaveBeenCalledTimes(
        SCREENSHOT_IMPORT_CONCURRENCY
      );
    });
    expect(maxActive).toBe(SCREENSHOT_IMPORT_CONCURRENCY);

    release.resolve();
    await importTask;

    expect(importScreenshot.mock.calls.map(([path]) => path)).toEqual(paths);
    expect(maxActive).toBeLessThanOrEqual(SCREENSHOT_IMPORT_CONCURRENCY);
  });

  it("tries every path and throws the first input-order error", async () => {
    const paths = Array.from({ length: 7 }, (_, index) => `${index}.png`);
    const firstInputError = new Error("first input error");
    const earlierRejection = new Error("earlier rejection");
    const delayedFailure = deferred<void>();
    const importScreenshot = vi.fn((path: string) => {
      if (path === "1.png") {
        return delayedFailure.promise;
      }
      if (path === "3.png") {
        return Promise.reject(earlierRejection);
      }
      return Promise.resolve();
    });

    const importTask = importScreenshotsBounded(paths, importScreenshot);
    await vi.waitFor(() => {
      expect(importScreenshot).toHaveBeenCalledTimes(paths.length);
    });
    delayedFailure.reject(firstInputError);

    await expect(importTask).rejects.toBe(firstInputError);
    expect(importScreenshot.mock.calls.map(([path]) => path)).toEqual(paths);
  });
});
