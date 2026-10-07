type FullscreenWindow = {
  isFullscreen: () => Promise<boolean>;
  setFullscreen: (fullscreen: boolean) => Promise<void>;
};

// Serialize transitions so a late cleanup cannot undo a newly opened mode.
let transitions: Promise<void> = Promise.resolve();
const enqueue = (operation: () => Promise<void>) => {
  const result = transitions.then(operation);
  transitions = result.catch(() => {});
  return result;
};

export const createFullscreenLease = (windowHandle: FullscreenWindow) => {
  let released = false;
  let entered = false;
  let previous = false;
  const ready = enqueue(async () => {
    if (released) return;
    previous = await windowHandle.isFullscreen();
    if (released) return;
    await windowHandle.setFullscreen(true);
    entered = true;
  });
  const release = () => {
    released = true;
    return enqueue(async () => {
      if (!entered) return;
      await windowHandle.setFullscreen(previous);
      entered = false;
    });
  };
  return { ready, release };
};
