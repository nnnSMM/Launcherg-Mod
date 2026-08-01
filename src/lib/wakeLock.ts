type WakeLockSentinelLike = {
  release: () => Promise<void>;
};

export const releaseOwnedWakeLock = async <T extends WakeLockSentinelLike>({
  sentinel,
  getCurrent,
  clearCurrent,
  shouldReacquire,
  reacquire,
}: {
  sentinel: T;
  getCurrent: () => T | null;
  clearCurrent: () => void;
  shouldReacquire: () => boolean;
  reacquire: () => void;
}) => {
  try {
    await sentinel.release();
  } catch {
    // A rejected release still means this sentinel must not block reacquiring.
  }
  if (getCurrent() === sentinel) {
    clearCurrent();
  }
  if (shouldReacquire()) {
    reacquire();
  }
};
