import { BIG_PICTURE_PATH } from "./bigPicture";

export type LaunchMode = "normal" | "big-picture";
export type LaunchRequest = { mode: LaunchMode; revision: number };

// Subscribe before reading the snapshot; a second invocation can arrive while
// the WebView is still initializing. Revisions prevent a stale read winning.
export const createLaunchModeRouting = ({ subscribe, read, initialize, navigate, currentPath, onError }: {
  subscribe: (receive: (request: LaunchRequest) => void) => Promise<() => void>;
  read: () => Promise<LaunchRequest>;
  initialize: (mode: LaunchMode) => void | Promise<void>;
  navigate: (path: string) => Promise<void>;
  currentPath: () => string;
  onError: (error: unknown) => void;
}) => {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  let initialized = false;
  let latestRevision = -1;
  let transitions = Promise.resolve();
  const receive = (request: LaunchRequest) => {
    if (disposed || !Number.isSafeInteger(request?.revision) || request.revision < 0 ||
      (request.mode !== "normal" && request.mode !== "big-picture") || request.revision <= latestRevision) return transitions;
    latestRevision = request.revision;
    transitions = transitions.then(async () => {
      if (disposed || request.revision !== latestRevision) return;
      if (!initialized) {
        initialized = true;
        await initialize(request.mode);
      } else if (request.mode === "big-picture" && currentPath() !== BIG_PICTURE_PATH) {
        await navigate(BIG_PICTURE_PATH);
      } else if (request.mode === "normal" && currentPath() === BIG_PICTURE_PATH) {
        await navigate("/");
      }
    }).catch(onError);
    return transitions;
  };
  const ready = (async () => {
    const stop = await subscribe((request) => { void receive(request); });
    if (disposed) { stop(); return; }
    unlisten = stop;
    await receive(await read());
  })().catch(async (error) => {
    onError(error);
    if (!disposed && latestRevision < 0) await receive({ mode: "normal", revision: 0 });
  });
  return {
    ready,
    dispose() { disposed = true; unlisten?.(); unlisten = null; },
  };
};
