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

export const createTrailingSingleFlightLoader = <T>(
  load: () => Promise<T>,
  deadlineMs = 30_000
) => {
  type ActiveLoad = {
    waiter: Deferred<T>;
    deadlineId: ReturnType<typeof setTimeout> | null;
  };

  const activeLoads = new Set<ActiveLoad>();
  let trailingLoad: Deferred<T> | null = null;
  let isRecovering = false;
  let isDisposed = false;

  const pump = () => {
    if (isDisposed || !trailingLoad) {
      return;
    }

    const maxActiveLoads = isRecovering ? 2 : 1;
    if (activeLoads.size >= maxActiveLoads) {
      return;
    }

    const nextLoad = trailingLoad;
    trailingLoad = null;
    startLoad(nextLoad);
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

    if ("value" in result) {
      activeLoad.waiter.resolve(result.value);
    } else {
      activeLoad.waiter.reject(result.error);
    }

    if (activeLoads.size === 0) {
      isRecovering = false;
    }
    pump();
  };

  const startLoad = (waiter: Deferred<T>) => {
    const activeLoad: ActiveLoad = {
      waiter,
      deadlineId: null,
    };
    activeLoad.deadlineId = setTimeout(() => {
      if (isDisposed || !activeLoads.has(activeLoad)) {
        return;
      }
      isRecovering = true;
      pump();
    }, deadlineMs);
    activeLoads.add(activeLoad);

    const underlyingLoad = Promise.resolve().then(load);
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
      const waiter = createDeferred<T>();
      startLoad(waiter);
      return waiter.promise;
    }

    if (trailingLoad === null) {
      trailingLoad = createDeferred<T>();
    }
    return trailingLoad.promise;
  }) as (() => Promise<T>) & { dispose: () => void };

  requestLoad.dispose = () => {
    if (isDisposed) {
      return;
    }
    isDisposed = true;
    const disposeError = new Error("Async loader has been disposed");
    for (const activeLoad of activeLoads) {
      if (activeLoad.deadlineId !== null) {
        clearTimeout(activeLoad.deadlineId);
      }
      activeLoad.waiter.reject(disposeError);
    }
    activeLoads.clear();
    trailingLoad?.reject(disposeError);
    trailingLoad = null;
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
