import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCurrentRequest,
  applyCurrentRequestAndComplete,
  createKeyedSingleFlightLoader,
  createRequestGeneration,
  createTrailingSingleFlightLoader,
  loadSequentialPair,
  resolveViewerIndexAfterDelete,
} from "./screenshotWindowAsync";

afterEach(() => {
  vi.useRealTimers();
});

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

describe("loadSequentialPair", () => {
  it("does not start the second IPC when the first IPC rejects", async () => {
    const firstError = new Error("first IPC failed");
    const second = vi.fn<[], Promise<number>>();

    await expect(
      loadSequentialPair(
        () => Promise.reject(firstError),
        second
      )
    ).rejects.toBe(firstError);

    expect(second).not.toHaveBeenCalled();
  });

  it("does not start the second IPC after its owner is retired", async () => {
    const first = deferred<number>();
    const second = vi.fn<[], Promise<number>>();
    let isAlive = true;
    const result = loadSequentialPair(
      () => first.promise,
      second,
      () => isAlive
    );

    isAlive = false;
    first.resolve(1);

    await expect(result).rejects.toThrow("retired");
    expect(second).not.toHaveBeenCalled();
  });

  it("keeps recovery attempts within two actual pending IPCs", async () => {
    vi.useFakeTimers();
    const firstStopped = deferred<number>();
    const recoveryFirst = deferred<number>();
    const recoverySecond = deferred<string>();
    const firstStages = [firstStopped, recoveryFirst];
    let nextFirstStage = 0;
    let activeIpcs = 0;
    let peakActiveIpcs = 0;
    let isAlive = true;
    const track = <T>(promise: Promise<T>) => {
      activeIpcs += 1;
      peakActiveIpcs = Math.max(peakActiveIpcs, activeIpcs);
      return promise.finally(() => {
        activeIpcs -= 1;
      });
    };
    const first = vi.fn(() =>
      track(firstStages[nextFirstStage++].promise)
    );
    const second = vi.fn(() => track(recoverySecond.promise));
    const requestLoad = createTrailingSingleFlightLoader(
      (canContinue) =>
        loadSequentialPair(
          first,
          second,
          () => isAlive && canContinue()
        ),
      30_000
    );

    const result = requestLoad();
    await vi.advanceTimersByTimeAsync(0);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    expect(activeIpcs).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(first).toHaveBeenCalledTimes(2);
    expect(activeIpcs).toBe(2);

    recoveryFirst.resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toHaveBeenCalledOnce();
    expect(activeIpcs).toBe(2);
    expect(peakActiveIpcs).toBe(2);

    recoverySecond.resolve("ready");
    await expect(result).resolves.toEqual([2, "ready"]);
    expect(activeIpcs).toBe(1);

    firstStopped.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toHaveBeenCalledOnce();
    expect(activeIpcs).toBe(0);

    isAlive = false;
    requestLoad.dispose();
    expect(vi.getTimerCount()).toBe(0);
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

  it("starts the latest trailing load after a permanently pending load reaches its deadline", async () => {
    vi.useFakeTimers();
    const stopped = deferred<number>();
    const recovered = deferred<number>();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(stopped.promise)
      .mockReturnValueOnce(recovered.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const first = requestLoad();
    const firstOutcome = first.catch((error) => error);
    const latest = requestLoad();
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);
    recovered.resolve(2);
    await expect(latest).resolves.toBe(2);

    requestLoad.dispose();
    await expect(firstOutcome).resolves.toBeInstanceOf(Error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers one standalone request with exactly one second underlying load", async () => {
    vi.useFakeTimers();
    const stopped = deferred<number>();
    const recovered = deferred<number>();
    const acknowledged = vi.fn();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(stopped.promise)
      .mockReturnValueOnce(recovered.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const result = requestLoad().then((value) => {
      acknowledged(value);
      return value;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);
    recovered.resolve(2);

    await expect(result).resolves.toBe(2);
    expect(acknowledged).toHaveBeenCalledOnce();
    expect(acknowledged).toHaveBeenCalledWith(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(2);

    requestLoad.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("prefers a successful standalone attempt over the other attempt's failure", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const recovery = deferred<number>();
    const outcome = vi.fn();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const result = requestLoad();
    void result.then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    recovery.reject(new Error("recovery failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).not.toHaveBeenCalled();

    first.resolve(1);
    await expect(result).resolves.toBe(1);
    expect(outcome).toHaveBeenCalledOnce();
    requestLoad.dispose();
  });

  it("uses the recovery success after the first standalone attempt fails", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const recovery = deferred<number>();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const result = requestLoad();
    await vi.advanceTimersByTimeAsync(30_000);
    first.reject(new Error("first failed"));
    await vi.advanceTimersByTimeAsync(0);

    recovery.resolve(2);
    await expect(result).resolves.toBe(2);
    requestLoad.dispose();
  });

  it("rejects with the first attempt error only after both standalone attempts fail", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const recovery = deferred<number>();
    const firstError = new Error("first attempt failed");
    const recoveryError = new Error("recovery attempt failed");
    const outcome = vi.fn();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const result = requestLoad();
    void result.then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(30_000);

    recovery.reject(recoveryError);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).not.toHaveBeenCalled();

    first.reject(firstError);
    await expect(result).rejects.toBe(firstError);
    expect(outcome).toHaveBeenCalledOnce();
    requestLoad.dispose();
  });

  it("keeps standalone recovery and a later trailing request within two underlying loads", async () => {
    vi.useFakeTimers();
    const firstStopped = deferred<number>();
    const recovery = deferred<number>();
    const latest = deferred<number>();
    const loads = [firstStopped, recovery, latest];
    let nextLoad = 0;
    let activeLoads = 0;
    let peakActiveLoads = 0;
    const load = vi.fn<[], Promise<number>>(() => {
      const entry = loads[nextLoad++];
      activeLoads += 1;
      peakActiveLoads = Math.max(peakActiveLoads, activeLoads);
      return entry.promise.finally(() => {
        activeLoads -= 1;
      });
    });
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const first = requestLoad();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    const latestOne = requestLoad();
    const latestTwo = requestLoad();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    recovery.resolve(2);
    await expect(first).resolves.toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(3);

    latest.resolve(3);
    await expect(latestOne).resolves.toBe(3);
    await expect(latestTwo).resolves.toBe(3);
    expect(peakActiveLoads).toBe(2);
    requestLoad.dispose();
  });

  it("rejects a recovering standalone waiter on dispose and ignores both late completions", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const recovery = deferred<number>();
    const outcome = vi.fn();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const result = requestLoad();
    void result.then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    requestLoad.dispose();
    await expect(result).rejects.toThrow("disposed");
    expect(outcome).toHaveBeenCalledOnce();

    first.resolve(1);
    recovery.resolve(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps two stopped underlying loads and one latest trailing request", async () => {
    vi.useFakeTimers();
    const firstStopped = deferred<number>();
    const secondStopped = deferred<number>();
    const latestLoad = deferred<number>();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(firstStopped.promise)
      .mockReturnValueOnce(secondStopped.promise)
      .mockReturnValueOnce(latestLoad.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const first = requestLoad();
    const second = requestLoad();
    const secondOutcome = second.catch((error) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    const latestOne = requestLoad();
    const latestTwo = requestLoad();
    const latestThree = requestLoad();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);

    firstStopped.resolve(1);
    await expect(first).resolves.toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(3);

    latestLoad.resolve(3);
    await expect(latestOne).resolves.toBe(3);
    await expect(latestTwo).resolves.toBe(3);
    await expect(latestThree).resolves.toBe(3);

    requestLoad.dispose();
    await expect(secondOutcome).resolves.toBeInstanceOf(Error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the deadline timer when a normal load settles", async () => {
    vi.useFakeTimers();
    const pending = deferred<number>();
    const requestLoad = createTrailingSingleFlightLoader(
      () => pending.promise,
      30_000
    );

    const result = requestLoad();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    pending.resolve(1);

    await expect(result).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start a trailing load after lifecycle disposal", async () => {
    vi.useFakeTimers();
    const stopped = deferred<number>();
    const load = vi.fn(() => stopped.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);

    const active = requestLoad();
    const trailing = requestLoad();
    requestLoad.dispose();

    await expect(active).rejects.toThrow("disposed");
    await expect(trailing).rejects.toThrow("disposed");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows only the latest request generation to apply recovered data", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const latest = deferred<number>();
    const load = vi
      .fn<[], Promise<number>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(latest.promise);
    const requestLoad = createTrailingSingleFlightLoader(load, 30_000);
    const generation = createRequestGeneration();
    const applied: number[] = [];
    const fetchAndApply = async () => {
      const requestGeneration = generation.begin();
      const value = await requestLoad();
      applyCurrentRequest(
        () => generation.isCurrent(requestGeneration),
        () => applied.push(value)
      );
    };

    const staleTask = fetchAndApply();
    const latestTask = fetchAndApply();
    await vi.advanceTimersByTimeAsync(30_000);
    latest.resolve(2);
    await latestTask;
    expect(applied).toEqual([2]);

    first.resolve(1);
    await staleTask;
    expect(applied).toEqual([2]);
    expect(vi.getTimerCount()).toBe(0);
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

describe("applyCurrentRequest", () => {
  it("does not let injected initial args replace a newer listener event", () => {
    const generation = createRequestGeneration();
    const initialArgsGeneration = generation.begin();
    const eventArgsGeneration = generation.begin();
    const applied: string[] = [];

    expect(
      applyCurrentRequest(
        () => generation.isCurrent(eventArgsGeneration),
        () => applied.push("listener")
      )
    ).toBe(true);
    expect(
      applyCurrentRequest(
        () => generation.isCurrent(initialArgsGeneration),
        () => applied.push("injected")
      )
    ).toBe(false);
    expect(applied).toEqual(["listener"]);
  });
});

describe("applyCurrentRequestAndComplete", () => {
  it("applies and completes only while the request stays current", async () => {
    const beforeComplete = deferred<void>();
    let current = true;
    const apply = vi.fn();
    const complete = vi.fn().mockResolvedValue(undefined);

    const task = applyCurrentRequestAndComplete(
      () => current,
      apply,
      () => beforeComplete.promise,
      complete
    );
    expect(apply).toHaveBeenCalledOnce();

    current = false;
    beforeComplete.resolve();

    await expect(task).resolves.toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });

  it("does nothing after lifecycle invalidation", async () => {
    const apply = vi.fn();
    const complete = vi.fn().mockResolvedValue(undefined);

    await expect(
      applyCurrentRequestAndComplete(
        () => false,
        apply,
        () => Promise.resolve(),
        complete
      )
    ).resolves.toBe(false);

    expect(apply).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it("completes the request after its applied state is flushed", async () => {
    const order: string[] = [];

    await expect(
      applyCurrentRequestAndComplete(
        () => true,
        () => order.push("apply"),
        async () => {
          order.push("flush");
        },
        async () => {
          order.push("complete");
        }
      )
    ).resolves.toBe(true);

    expect(order).toEqual(["apply", "flush", "complete"]);
  });
});

describe("resolveViewerIndexAfterDelete", () => {
  it("keeps the screenshot selected during an in-flight earlier deletion", () => {
    expect(resolveViewerIndexAfterDelete([2, 3], 1, 0, 1, 2)).toBe(0);
  });

  it("keeps a later selected screenshot after the preceding index is removed", () => {
    expect(resolveViewerIndexAfterDelete([1, 3, 4], 2, 1, 2, 3)).toBe(1);
  });

  it("uses the deleted position and clamps at the final item", () => {
    expect(resolveViewerIndexAfterDelete([1, 3], 1, 1, 2, 2)).toBe(1);
    expect(resolveViewerIndexAfterDelete([1, 2], 2, 2, 3, 3)).toBe(1);
  });
});
