import { commandCancelDmmWait, commandGetTrackingState, commandPlayGame, commandTakeDmmGuide, type TrackingSession } from "@/lib/command";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { reportError, trackingNotice } from "@/lib/errors";
import { showInfoToast } from "@/lib/toast";
import { derived, get, writable } from "svelte/store";
import { trackingState } from "@/store/trackingState";

const pendingStarts = writable(new Map<number, Promise<void>>());
export const dmmShortcutGuideId = writable<number | null>(null);
let refreshAfterPlay: (() => Promise<void>) | undefined;
const isStarting = ({ phase }: TrackingSession) => phase === "launching" || phase === "discovering";

// 起動要求の受付後も、本体の検出を待つ間だけ同じ作品のPlayを止める。
let lastStarting = new Set<number>();
export const startingGameIds = derived([pendingStarts, trackingState], ([pending, state], set) => {
  const ids = new Set(pending.keys());
  for (const session of state?.sessions ?? []) {
    if (isStarting(session)) ids.add(session.gameId);
  }
  // Pending, launching and discovering all show the same busy button.
  if (lastStarting.size === ids.size && [...ids].every(id => lastStarting.has(id))) return;
  lastStarting = ids;
  set(ids);
}, lastStarting);

export const startProcessMap = derived(trackingState, (state) => {
  const processes: Record<number, number> = {};
  for (const session of state?.sessions ?? []) {
    if (session.phase === "tracking" && session.processId !== null) {
      processes[session.gameId] = session.processId;
    }
  }
  return processes;
});

export const launchGame = (
  gameId: number,
  isRunAsAdmin: boolean,
  upscaleOnce = false,
): Promise<void> => {
  const pending = get(pendingStarts);
  const existing = pending.get(gameId);
  if (existing) return existing;

  // 受付結果が状態通知より先に届いても、待機表示を途切れさせない。
  const request = (upscaleOnce
    ? commandPlayGame(gameId, isRunAsAdmin, true)
    : commandPlayGame(gameId, isRunAsAdmin))
    .finally(refreshAfterPlay)
    .finally(() => {
      pending.delete(gameId);
      pendingStarts.set(pending);
    });
  pending.set(gameId, request);
  pendingStarts.set(pending);
  return request;
};

export const cancelDmmWait = (session: TrackingSession) =>
  commandCancelDmmWait(session.gameId, session.sessionId).finally(refreshAfterPlay);

export const listenForTrackingState = () => {
  let disposed = false;
  let revision = -1;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  const unlisteners: UnlistenFn[] = [];

  const refresh = async () => {
    if (disposed) return;
    try {
      const state = await commandGetTrackingState();
      if (disposed || state.revision <= revision) return;
      revision = state.revision;
      trackingState.set(state);
    } catch (error) {
      if (!disposed) reportError("tracking.state", error);
    } finally {
      // 最後の通知が欠けてもPlayを無期限にロックしない。
      clearTimeout(recoveryTimer);
      if (!disposed && get(trackingState)?.sessions.some(isStarting)) {
        recoveryTimer = setTimeout(refresh, 5000);
      }
    }
  };

  const add = async (pending: Promise<UnlistenFn>) => {
    const unsubscribe = await pending;
    if (disposed) unsubscribe();
    else unlisteners.push(unsubscribe);
  };

  const receiveGuide = async () => {
    if (disposed) return;
    try {
      const id = await commandTakeDmmGuide();
      if (!disposed && id != null) dmmShortcutGuideId.set(id);
    } catch (error) {
      if (!disposed) reportError("tracking.guide", error);
    }
  };

  refreshAfterPlay = refresh;
  void Promise.all([
    add(listen("tracking-state-changed", refresh)),
    add(listen<[number, string]>("game-launch-notice", ({ payload: [id, code] }) => {
      if (code === "DMM_SHORTCUT_GUIDE") {
        void receiveGuide();
        return;
      }
      const message = trackingNotice(code);
      if (message) showInfoToast(id > 0 ? `作品 #${id}  ${message}` : message);
    })).then(receiveGuide),
  ]).catch((error) => {
    if (!disposed) reportError("tracking.subscribe", error);
  }).then(refresh);

  return () => {
    disposed = true;
    clearTimeout(recoveryTimer);
    if (refreshAfterPlay === refresh) refreshAfterPlay = undefined;
    unlisteners.forEach((unsubscribe) => unsubscribe());
  };
};
