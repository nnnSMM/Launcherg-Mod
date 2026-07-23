type Cleanup = () => void;

export const createCleanupRegistry = (
  onError: (error: unknown) => void = console.error,
) => {
  let cleanups: Cleanup[] = [];
  let isDisposed = false;

  const runCleanup = (cleanup: Cleanup) => {
    try {
      cleanup();
    } catch (error) {
      onError(error);
    }
  };

  return {
    add(cleanup: Cleanup) {
      if (isDisposed) {
        runCleanup(cleanup);
        return;
      }
      cleanups.push(cleanup);
    },
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      const registeredCleanups = cleanups;
      cleanups = [];
      registeredCleanups.reverse().forEach(runCleanup);
    },
    isDisposed: () => isDisposed,
  };
};

export const manageAsyncCleanup = (
  setup: Promise<Cleanup>,
  onError: (error: unknown) => void = console.error,
): Cleanup => {
  let cleanup: Cleanup | null = null;
  let isDisposed = false;

  const runCleanup = (nextCleanup: Cleanup) => {
    try {
      nextCleanup();
    } catch (error) {
      onError(error);
    }
  };

  void setup.then(
    (nextCleanup) => {
      if (isDisposed) {
        runCleanup(nextCleanup);
      } else {
        cleanup = nextCleanup;
      }
    },
    onError,
  );

  return () => {
    if (isDisposed) {
      return;
    }
    isDisposed = true;
    if (cleanup) {
      runCleanup(cleanup);
      cleanup = null;
    }
  };
};
