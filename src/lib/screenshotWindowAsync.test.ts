import { describe, expect, it, vi } from "vitest";
import {
  createKeyedSingleFlightLoader,
  createRequestGeneration,
  createTrailingSingleFlightLoader,
  deleteScreenshotsBounded,
  SCREENSHOT_DELETE_CONCURRENCY,
} from "./screenshotWindowAsync";

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

describe("deleteScreenshotsBounded", () => {
  it("deletes every input position once with at most four active operations", async () => {
    const ids = Array.from({ length: 9 }, (_, index) => index + 1);
    const release = deferred<void>();
    let active = 0;
    let maxActive = 0;
    const deleteScreenshot = vi.fn(async (_id: number) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await release.promise;
      active -= 1;
    });

    const deleteTask = deleteScreenshotsBounded(ids, deleteScreenshot);
    await vi.waitFor(() => {
      expect(deleteScreenshot).toHaveBeenCalledTimes(
        SCREENSHOT_DELETE_CONCURRENCY
      );
    });

    release.resolve();
    await deleteTask;

    expect(deleteScreenshot.mock.calls.map(([id]) => id)).toEqual(ids);
    expect(maxActive).toBeLessThanOrEqual(SCREENSHOT_DELETE_CONCURRENCY);
  });

  it("keeps duplicate input positions and accepts an empty batch", async () => {
    const deleteScreenshot = vi.fn().mockResolvedValue(undefined);

    await deleteScreenshotsBounded([], deleteScreenshot);
    await deleteScreenshotsBounded([3, 3, 4], deleteScreenshot);

    expect(deleteScreenshot.mock.calls.map(([id]) => id)).toEqual([3, 3, 4]);
  });

  it("tries every id after failures and rejects with the first input-order error", async () => {
    const ids = Array.from({ length: 7 }, (_, index) => index);
    const firstInputError = new Error("first input error");
    const earlierRejection = new Error("earlier rejection");
    const delayedFailure = deferred<void>();
    const deleteScreenshot = vi.fn((id: number) => {
      if (id === 1) {
        return delayedFailure.promise;
      }
      if (id === 3) {
        return Promise.reject(earlierRejection);
      }
      if (id === 5) {
        throw new Error("synchronous failure");
      }
      return Promise.resolve();
    });

    const deleteTask = deleteScreenshotsBounded(ids, deleteScreenshot);
    await vi.waitFor(() => {
      expect(deleteScreenshot).toHaveBeenCalledTimes(ids.length);
    });
    delayedFailure.reject(firstInputError);

    await expect(deleteTask).rejects.toBe(firstInputError);
    expect(deleteScreenshot.mock.calls.map(([id]) => id)).toEqual(ids);
  });

  it("shares the limit across overlapping batches", async () => {
    const release = deferred<void>();
    const firstIds = Array.from({ length: 6 }, (_, index) => index);
    const secondIds = Array.from({ length: 6 }, (_, index) => index + 100);
    let active = 0;
    let maxActive = 0;
    const deleteScreenshot = vi.fn(async (_id: number) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await release.promise;
      } finally {
        active -= 1;
      }
    });

    const firstBatch = deleteScreenshotsBounded(firstIds, deleteScreenshot);
    const secondBatch = deleteScreenshotsBounded(secondIds, deleteScreenshot);
    await vi.waitFor(() => {
      expect(deleteScreenshot).toHaveBeenCalledTimes(
        SCREENSHOT_DELETE_CONCURRENCY
      );
    });

    release.resolve();
    await Promise.all([firstBatch, secondBatch]);

    expect(deleteScreenshot.mock.calls.map(([id]) => id)).toEqual([
      ...firstIds,
      ...secondIds,
    ]);
    expect(maxActive).toBeLessThanOrEqual(SCREENSHOT_DELETE_CONCURRENCY);
  });

  it("finishes a started batch while a stale lifecycle suppresses its continuation", async () => {
    const ids = [20, 21, 22, 23, 24, 25];
    const release = deferred<void>();
    const deleteScreenshot = vi.fn(async (_id: number) => {
      await release.promise;
    });
    const generation = createRequestGeneration();
    const lifecycleToken = generation.begin();
    let applied = false;

    const deleteTask = deleteScreenshotsBounded(ids, deleteScreenshot).then(
      () => {
        if (generation.isCurrent(lifecycleToken)) {
          applied = true;
        }
      }
    );
    generation.invalidate();
    release.resolve();
    await deleteTask;

    expect(deleteScreenshot.mock.calls.map(([id]) => id)).toEqual(ids);
    expect(applied).toBe(false);
  });
});

describe("createTrailingSingleFlightLoader", () => {
  it("shares one trailing load across overlapping refreshes", async () => {
    const loads = [deferred<number>(), deferred<number>()];
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(loads[0].promise)
      .mockReturnValueOnce(loads[1].promise);
    const requestLoad = createTrailingSingleFlightLoader(load);

    const first = requestLoad();
    const second = requestLoad();
    const third = requestLoad();
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());

    loads[0].resolve(1);
    await expect(first).resolves.toBe(1);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    loads[1].resolve(2);

    await expect(second).resolves.toBe(2);
    await expect(third).resolves.toBe(2);
  });

  it("runs another trailing load requested during the previous trailing load", async () => {
    const loads = [deferred<number>(), deferred<number>(), deferred<number>()];
    const load = vi.fn<[], Promise<number>>();
    loads.forEach((entry) => load.mockReturnValueOnce(entry.promise));
    const requestLoad = createTrailingSingleFlightLoader(load);

    const first = requestLoad();
    const second = requestLoad();
    loads[0].resolve(1);
    await expect(first).resolves.toBe(1);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    const third = requestLoad();
    const fourth = requestLoad();
    loads[1].resolve(2);
    await expect(second).resolves.toBe(2);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    loads[2].resolve(3);

    await expect(third).resolves.toBe(3);
    await expect(fourth).resolves.toBe(3);
  });

  it("continues with a trailing load after the active load rejects", async () => {
    const firstError = new Error("first failed");
    const loads = [deferred<number>(), deferred<number>()];
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(loads[0].promise)
      .mockReturnValueOnce(loads[1].promise);
    const requestLoad = createTrailingSingleFlightLoader(load);

    const first = requestLoad();
    const second = requestLoad();
    loads[0].reject(firstError);

    await expect(first).rejects.toBe(firstError);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    loads[1].resolve(2);
    await expect(second).resolves.toBe(2);
  });
});

describe("createKeyedSingleFlightLoader", () => {
  it("shares pending work for the same key but not a different key", async () => {
    const one = deferred<number>();
    const two = deferred<number>();
    const load = vi.fn((key: number) => (key === 1 ? one.promise : two.promise));
    const requestLoad = createKeyedSingleFlightLoader(load);

    const first = requestLoad(1);
    const repeated = requestLoad(1);
    const other = requestLoad(2);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    one.resolve(10);
    two.resolve(20);

    await expect(first).resolves.toBe(10);
    await expect(repeated).resolves.toBe(10);
    await expect(other).resolves.toBe(20);
  });

  it("allows a retry after rejection", async () => {
    const firstError = new Error("failed");
    const load = vi
      .fn<[number], Promise<number>>()
      .mockRejectedValueOnce(firstError)
      .mockResolvedValueOnce(2);
    const requestLoad = createKeyedSingleFlightLoader(load);

    await expect(requestLoad(1)).rejects.toBe(firstError);
    await expect(requestLoad(1)).resolves.toBe(2);

    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("createRequestGeneration", () => {
  it.each([
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ])(
    "keeps the newest reused-window args for completion order %j",
    (...completionOrder: number[]) => {
      const generation = createRequestGeneration();
      const tokens = [generation.begin(), generation.begin(), generation.begin()];
      const applied: number[] = [];

      completionOrder.forEach((index) => {
        if (generation.isCurrent(tokens[index])) {
          applied.push(index);
        }
      });

      expect(applied).toEqual([2]);
    }
  );

  it("invalidates every pending request on lifecycle cleanup", () => {
    const generation = createRequestGeneration();
    const pendingToken = generation.begin();

    generation.invalidate();

    expect(generation.isCurrent(pendingToken)).toBe(false);
  });
});
