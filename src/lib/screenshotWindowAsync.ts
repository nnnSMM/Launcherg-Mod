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
  load: () => Promise<T>
) => {
  let activeLoad: Promise<T> | null = null;
  let trailingLoad: Deferred<T> | null = null;

  const finishLoad = (completedLoad: Promise<T>) => {
    if (activeLoad !== completedLoad) {
      return;
    }

    activeLoad = null;
    const queuedLoad = trailingLoad;
    trailingLoad = null;
    if (!queuedLoad) {
      return;
    }

    const nextLoad = startLoad();
    void nextLoad.then(queuedLoad.resolve, queuedLoad.reject);
  };

  const startLoad = (): Promise<T> => {
    const nextLoad = Promise.resolve().then(load);
    activeLoad = nextLoad;
    void nextLoad.then(
      () => finishLoad(nextLoad),
      () => finishLoad(nextLoad)
    );
    return nextLoad;
  };

  return (): Promise<T> => {
    if (!activeLoad) {
      return startLoad();
    }

    if (!trailingLoad) {
      trailingLoad = createDeferred<T>();
    }
    return trailingLoad.promise;
  };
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
