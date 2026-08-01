type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

export const loadSequentialPair = async <First, Second>(
  first: () => Promise<First>,
  second: () => Promise<Second>,
  canStartSecond: () => boolean = () => true
): Promise<[First, Second]> => {
  const firstValue = await first();
  if (!canStartSecond()) {
    throw new Error("Sequential load retired before its second stage");
  }
  const secondValue = await second();
  return [firstValue, secondValue];
};

export const createTrailingSingleFlightLoader = <T>(
  load: (canContinue: () => boolean) => Promise<T>,
  deadlineMs = 30_000
) => {
  type LoadRequest = {
    waiter: Deferred<T>;
    activeAttempts: number;
    nextAttemptIndex: number;
    errors: Map<number, unknown>;
    isSettled: boolean;
    isRecoveryEligible: boolean;
    hasStartedRecovery: boolean;
  };

  type ActiveLoad = {
    request: LoadRequest;
    attemptIndex: number;
    deadlineId: ReturnType<typeof setTimeout> | null;
  };

  const activeLoads = new Set<ActiveLoad>();
  const pendingRecoveryRequests = new Set<LoadRequest>();
  let trailingLoad: LoadRequest | null = null;
  let isRecovering = false;
  let isDisposed = false;

  const createLoadRequest = (): LoadRequest => ({
    waiter: createDeferred<T>(),
    activeAttempts: 0,
    nextAttemptIndex: 0,
    errors: new Map(),
    isSettled: false,
    isRecoveryEligible: false,
    hasStartedRecovery: false,
  });

  const settleRequest = (
    request: LoadRequest,
    result: { value: T } | { error: unknown }
  ) => {
    if (request.isSettled) {
      return;
    }
    request.isSettled = true;
    pendingRecoveryRequests.delete(request);
    if ("value" in result) {
      request.waiter.resolve(result.value);
    } else {
      request.waiter.reject(result.error);
    }
  };

  const firstAttemptError = (request: LoadRequest): unknown =>
    [...request.errors.entries()].sort(
      ([leftIndex], [rightIndex]) => leftIndex - rightIndex
    )[0]?.[1];

  const pump = () => {
    if (isDisposed) {
      return;
    }

    const maxActiveLoads = isRecovering ? 2 : 1;
    while (activeLoads.size < maxActiveLoads) {
      if (trailingLoad) {
        const nextLoad = trailingLoad;
        trailingLoad = null;
        startLoad(nextLoad, false);
        continue;
      }

      const recoveryRequest = [...pendingRecoveryRequests]
        .reverse()
        .find(
          (request) => !request.isSettled && !request.hasStartedRecovery
        );
      if (!recoveryRequest) {
        return;
      }
      pendingRecoveryRequests.delete(recoveryRequest);
      startLoad(recoveryRequest, true);
    }
  };

  const finishLoad = (
    activeLoad: ActiveLoad,
    result: { value: T } | { error: unknown }
  ) => {
    if (activeLoad.deadlineId !== null) {
      clearTimeout(activeLoad.deadlineId);
    }
    if (!activeLoads.delete(activeLoad) || isDisposed) {
      return;
    }
    const { request } = activeLoad;
    request.activeAttempts -= 1;

    if ("value" in result) {
      settleRequest(request, result);
    } else {
      request.errors.set(activeLoad.attemptIndex, result.error);
      if (!request.isSettled) {
        if (request.hasStartedRecovery) {
          if (request.activeAttempts === 0) {
            settleRequest(request, {
              error: firstAttemptError(request),
            });
          }
        } else if (request.isRecoveryEligible) {
          pendingRecoveryRequests.add(request);
        } else {
          settleRequest(request, result);
        }
      }
    }

    if (activeLoads.size === 0) {
      isRecovering = false;
    }
    pump();
  };

  const startLoad = (request: LoadRequest, isRecovery: boolean) => {
    if (isRecovery) {
      request.hasStartedRecovery = true;
      pendingRecoveryRequests.delete(request);
    }
    const activeLoad: ActiveLoad = {
      request,
      attemptIndex: request.nextAttemptIndex,
      deadlineId: null,
    };
    request.nextAttemptIndex += 1;
    request.activeAttempts += 1;
    activeLoads.add(activeLoad);
    if (!isRecovery) {
      activeLoad.deadlineId = setTimeout(() => {
        if (
          isDisposed ||
          !activeLoads.has(activeLoad) ||
          request.isSettled
        ) {
          return;
        }
        isRecovering = true;
        if (!trailingLoad) {
          request.isRecoveryEligible = true;
          pendingRecoveryRequests.add(request);
        }
        pump();
      }, deadlineMs);
    }

    const underlyingLoad = Promise.resolve().then(() =>
      load(
        () =>
          !isDisposed &&
          activeLoads.has(activeLoad) &&
          !request.isSettled
      )
    );
    void underlyingLoad.then(
      (value) => finishLoad(activeLoad, { value }),
      (error) => finishLoad(activeLoad, { error })
    );
  };

  const requestLoad = (() => {
    if (isDisposed) {
      return Promise.reject(new Error("Async loader has been disposed"));
    }

    const maxActiveLoads = isRecovering ? 2 : 1;
    if (activeLoads.size < maxActiveLoads && !trailingLoad) {
      const request = createLoadRequest();
      startLoad(request, false);
      return request.waiter.promise;
    }

    if (trailingLoad === null) {
      trailingLoad = createLoadRequest();
    }
    return trailingLoad.waiter.promise;
  }) as (() => Promise<T>) & { dispose: () => void };

  requestLoad.dispose = () => {
    if (isDisposed) {
      return;
    }
    isDisposed = true;
    const disposeError = new Error("Async loader has been disposed");
    const requests = new Set<LoadRequest>();
    for (const activeLoad of activeLoads) {
      if (activeLoad.deadlineId !== null) {
        clearTimeout(activeLoad.deadlineId);
      }
      requests.add(activeLoad.request);
    }
    for (const request of pendingRecoveryRequests) {
      requests.add(request);
    }
    if (trailingLoad) {
      requests.add(trailingLoad);
    }
    for (const request of requests) {
      settleRequest(request, { error: disposeError });
    }
    activeLoads.clear();
    pendingRecoveryRequests.clear();
    trailingLoad = null;
    isRecovering = false;
  };

  return requestLoad;
};

export const createKeyedSingleFlightLoader = <Key, Value>(
  load: (key: Key) => Promise<Value>
) => {
  const activeLoads = new Map<Key, Promise<Value>>();

  return (key: Key): Promise<Value> => {
    const activeLoad = activeLoads.get(key);
    if (activeLoad) {
      return activeLoad;
    }

    const nextLoad = Promise.resolve().then(() => load(key));
    activeLoads.set(key, nextLoad);
    void nextLoad.then(
      () => {
        if (activeLoads.get(key) === nextLoad) {
          activeLoads.delete(key);
        }
      },
      () => {
        if (activeLoads.get(key) === nextLoad) {
          activeLoads.delete(key);
        }
      }
    );
    return nextLoad;
  };
};

export const createRequestGeneration = () => {
  let currentGeneration = 0;

  return {
    begin: () => {
      currentGeneration += 1;
      return currentGeneration;
    },
    isCurrent: (generation: number) => generation === currentGeneration,
    invalidate: () => {
      currentGeneration += 1;
    },
  };
};

export const applyCurrentRequest = (
  isCurrent: () => boolean,
  apply: () => void
): boolean => {
  if (!isCurrent()) {
    return false;
  }
  apply();
  return true;
};

export const applyCurrentRequestAndComplete = async (
  isCurrent: () => boolean,
  apply: () => void,
  beforeComplete: () => Promise<void>,
  complete: () => Promise<void>
): Promise<boolean> => {
  if (!isCurrent()) {
    return false;
  }

  apply();
  await beforeComplete();
  if (!isCurrent()) {
    return false;
  }

  await complete();
  return true;
};

export const resolveViewerIndexAfterDelete = (
  remainingIds: readonly number[],
  currentIndex: number,
  deletedIndex: number,
  deletedId: number,
  visibleId: number | undefined
): number => {
  if (remainingIds.length === 0) {
    return 0;
  }

  if (visibleId !== undefined && visibleId !== deletedId) {
    const visibleIndex = remainingIds.indexOf(visibleId);
    if (visibleIndex >= 0) {
      return visibleIndex;
    }
  }

  const replacementIndex = deletedIndex >= 0 ? deletedIndex : currentIndex;
  return Math.min(replacementIndex, remainingIds.length - 1);
};
