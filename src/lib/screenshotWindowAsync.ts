export const SCREENSHOT_DELETE_CONCURRENCY = 4;

type ScreenshotDeleter = (id: number) => Promise<void>;
type DeleteFailure = { error: unknown };
type PendingDelete = {
  id: number;
  deleteScreenshot: ScreenshotDeleter;
  complete: (failure?: DeleteFailure) => void;
};

const createScreenshotDeleteQueue = () => {
  const pendingDeletes: PendingDelete[] = [];
  let activeDeleteCount = 0;
  let isStartingDeletes = false;

  const runDelete = async (pendingDelete: PendingDelete) => {
    let failure: DeleteFailure | undefined;
    try {
      await pendingDelete.deleteScreenshot(pendingDelete.id);
    } catch (error) {
      failure = { error };
    } finally {
      activeDeleteCount -= 1;
      pendingDelete.complete(failure);
      startPendingDeletes();
    }
  };

  const startPendingDeletes = () => {
    if (isStartingDeletes) {
      return;
    }

    isStartingDeletes = true;
    try {
      while (
        activeDeleteCount < SCREENSHOT_DELETE_CONCURRENCY
        && pendingDeletes.length > 0
      ) {
        const pendingDelete = pendingDeletes.shift();
        if (!pendingDelete) {
          return;
        }
        activeDeleteCount += 1;
        void runDelete(pendingDelete);
      }
    } finally {
      isStartingDeletes = false;
    }
  };

  return (
    ids: readonly number[],
    deleteScreenshot: ScreenshotDeleter
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      if (ids.length === 0) {
        resolve();
        return;
      }

      const failures: Array<DeleteFailure | undefined> = new Array(ids.length);
      let remainingDeleteCount = ids.length;

      ids.forEach((id, index) => {
        pendingDeletes.push({
          id,
          deleteScreenshot,
          complete: (failure) => {
            failures[index] = failure;
            remainingDeleteCount -= 1;
            if (remainingDeleteCount > 0) {
              return;
            }

            const firstFailure = failures.find(
              (candidate): candidate is DeleteFailure =>
                candidate !== undefined
            );
            if (firstFailure) {
              reject(firstFailure.error);
            } else {
              resolve();
            }
          },
        });
      });

      startPendingDeletes();
    });
};

const sharedScreenshotDeleteQueue = createScreenshotDeleteQueue();

export const deleteScreenshotsBounded = (
  ids: readonly number[],
  deleteScreenshot: ScreenshotDeleter
) => sharedScreenshotDeleteQueue(ids, deleteScreenshot);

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
