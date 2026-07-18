type Cleanup = () => void;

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
