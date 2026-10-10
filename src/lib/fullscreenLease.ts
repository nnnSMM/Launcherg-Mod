type FullscreenWindow = {
  isFullscreen: () => Promise<boolean>;
  setFullscreen: (fullscreen: boolean) => Promise<void>;
  restore?: () => Promise<void>;
};

// Serialize transitions so a late cleanup cannot undo a newly opened mode.
let transitions: Promise<void> = Promise.resolve();
// Svelte outros can briefly keep two routed views mounted in the same window.
let owners = 0;
let restoreWindow: FullscreenWindow | null = null;
let previousFullscreen = false;
let restorePending = false;
const enqueue = (operation: () => Promise<void>) => {
  const result = transitions.then(operation);
  transitions = result.catch(() => {});
  return result;
};

export const createFullscreenLease = (windowHandle: FullscreenWindow) => {
  let released = false;
  let entered = false;
  const ready = enqueue(async () => {
    if (released) return;
    if (owners === 0) {
      if (!restorePending) {
        const previous = await windowHandle.isFullscreen();
        if (released) return;
        previousFullscreen = previous;
        restoreWindow = windowHandle;
        restorePending = true;
      }
      await windowHandle.setFullscreen(true);
    }
    owners += 1;
    entered = true;
  });
  const release = () => {
    released = true;
    return enqueue(async () => {
      if (entered) {
        owners -= 1;
        entered = false;
      }
      if (owners === 0 && restorePending) {
        // A failed cleanup preserves the original state, never a dead owner.
        if (restoreWindow!.restore) await restoreWindow!.restore();
        else await restoreWindow!.setFullscreen(previousFullscreen);
        restoreWindow = null;
        restorePending = false;
      }
    });
  };
  return { ready, release };
};
