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

  it("accepts an empty batch without invoking the importer", async () => {
    const importScreenshot = vi.fn().mockResolvedValue(undefined);

    await importScreenshotsBounded([], importScreenshot);

    expect(importScreenshot).not.toHaveBeenCalled();
  });

  it("imports duplicate path entries once per input position", async () => {
    const importScreenshot = vi.fn().mockResolvedValue(undefined);

    await importScreenshotsBounded(
      ["same.png", "same.png", "other.png"],
      importScreenshot
    );

    expect(importScreenshot.mock.calls.map(([path]) => path)).toEqual([
      "same.png",
      "same.png",
      "other.png",
    ]);
  });

  it("continues after a synchronous throw and preserves input-order errors", async () => {
    const firstError = new Error("first");
    const secondError = new Error("second");
    const importScreenshot = vi.fn((path: string) => {
      if (path === "1.png") throw firstError;
      if (path === "3.png") throw secondError;
      return Promise.resolve();
    });

    await expect(
      importScreenshotsBounded(
        ["0.png", "1.png", "2.png", "3.png", "4.png"],
        importScreenshot
      )
    ).rejects.toBe(firstError);

    expect(importScreenshot.mock.calls.map(([path]) => path)).toEqual([
      "0.png",
      "1.png",
      "2.png",
      "3.png",
      "4.png",
    ]);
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

  it("refills a failed worker slot while the other imports remain pending", async () => {
    const paths = Array.from({ length: 5 }, (_, index) => `${index}.png`);
    const imports = paths.map(() => deferred<void>());
    const expectedError = new Error("failed");
    const importScreenshot = vi.fn(
      (path: string) => imports[Number.parseInt(path, 10)].promise
    );

    const importTask = importScreenshotsBounded(paths, importScreenshot);
    await vi.waitFor(() => {
      expect(importScreenshot).toHaveBeenCalledTimes(
        SCREENSHOT_IMPORT_CONCURRENCY
      );
    });

    imports[1].reject(expectedError);
    await vi.waitFor(() => {
      expect(importScreenshot).toHaveBeenCalledTimes(paths.length);
    });
    imports[0].resolve();
    imports.slice(2).forEach((entry) => entry.resolve());

    await expect(importTask).rejects.toBe(expectedError);
  });

  it("shares the four-operation limit across overlapping batches", async () => {
    const release = deferred<void>();
    const firstPaths = Array.from({ length: 6 }, (_, index) => `a${index}`);
    const secondPaths = Array.from({ length: 6 }, (_, index) => `b${index}`);
    const secondBatchError = new Error("second batch failed");
    let active = 0;
    let maxActive = 0;
    const startedPaths: string[] = [];
    const runImport = async (path: string) => {
      startedPaths.push(path);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await release.promise;
        if (path === "b1") {
          throw secondBatchError;
        }
      } finally {
        active -= 1;
      }
    };
    const firstConsumerImporter = vi.fn(runImport);
    const secondConsumerImporter = vi.fn(runImport);

    const firstBatch = importScreenshotsBounded(
      firstPaths,
      firstConsumerImporter
    );
    const secondBatch = importScreenshotsBounded(
      secondPaths,
      secondConsumerImporter
    );
    const batchesSettled = Promise.allSettled([firstBatch, secondBatch]);
    await vi.waitFor(() => {
      expect(
        firstConsumerImporter.mock.calls.length
        + secondConsumerImporter.mock.calls.length
      ).toBe(
        SCREENSHOT_IMPORT_CONCURRENCY
      );
    });
    expect(maxActive).toBe(SCREENSHOT_IMPORT_CONCURRENCY);

    release.resolve();
    const results = await batchesSettled;

    expect(startedPaths).toEqual([
      ...firstPaths,
      ...secondPaths,
    ]);
    expect(maxActive).toBeLessThanOrEqual(SCREENSHOT_IMPORT_CONCURRENCY);
    expect(results[0]).toEqual({ status: "fulfilled", value: undefined });
    expect(results[1]).toEqual({
      status: "rejected",
      reason: secondBatchError,
    });
  });
});
