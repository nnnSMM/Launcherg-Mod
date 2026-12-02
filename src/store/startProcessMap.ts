import { createWritable } from "@/lib/utils";
import { commandGetTrackingState, commandPlayGame } from "@/lib/command";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { reportError, trackingNotice } from "@/lib/errors";
import { showInfoToast } from "@/lib/toast";
import { writable } from "svelte/store";
import { trackingState } from "@/store/trackingState";

export const [startProcessMap, getStartProcessMap] = createWritable<{
  [key: string]: number;
}>({});

/** 起動要求をゲーム単位で共有し、IPCの二重実行を防ぐ。 */
export const startingGameIds = writable<Set<number>>(new Set());

const pendingStarts = new Map<number, Promise<void>>();

export const launchGame = (
  gameId: number,
  isRunAsAdmin: boolean,
): Promise<void> => {
  const pending = pendingStarts.get(gameId);
  if (pending) {
    return pending;
  }

  startingGameIds.update((ids) => {
    const next = new Set(ids);
    next.add(gameId);
    return next;
  });

  const request = (async () => {
    try {
      await commandPlayGame(gameId, isRunAsAdmin);
    } finally {
      pendingStarts.delete(gameId);
      startingGameIds.update((ids) => {
        const next = new Set(ids);
        next.delete(gameId);
        return next;
      });
    }
  })();

  pendingStarts.set(gameId, request);
  return request;
};

export const listenForTrackingState = () => {
  let disposed = false;
  let revision = -1;
  const unlisteners: UnlistenFn[] = [];

  const refresh = async () => {
    try {
      const state = await commandGetTrackingState();
      if (disposed || state.revision <= revision) return;
      revision = state.revision;
      trackingState.set(state);
      startProcessMap.set(Object.fromEntries(state.sessions.flatMap((session) =>
        session.phase === "tracking" && session.processId !== null
          ? [[session.gameId, session.processId]]
          : [],
      )));
    } catch (error) {
      if (!disposed) reportError("tracking.state", error);
    }
  };

  const add = async (pending: Promise<UnlistenFn>) => {
    const unsubscribe = await pending;
    if (disposed) unsubscribe();
    else unlisteners.push(unsubscribe);
  };

  void Promise.all([
    add(listen("tracking-state-changed", refresh)),
    add(listen<[number, string]>("game-launch-notice", ({ payload: [id, code] }) => {
      const message = trackingNotice(code);
      if (message) showInfoToast(id > 0 ? `作品 #${id}  ${message}` : message);
    })),
  ]).catch((error) => {
    if (!disposed) reportError("tracking.subscribe", error);
  }).then(refresh);

  return () => {
    disposed = true;
    unlisteners.forEach((unsubscribe) => unsubscribe());
  };
};
