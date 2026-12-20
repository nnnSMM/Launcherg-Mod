import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  playGame: vi.fn(),
  getTrackingState: vi.fn(),
  takeGuide: vi.fn().mockResolvedValue(null),
  listen: vi.fn(),
  showInfoToast: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandPlayGame: mocks.playGame,
  commandGetTrackingState: mocks.getTrackingState,
  commandTakeDmmGuide: mocks.takeGuide,
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@/lib/toast", () => ({ showInfoToast: mocks.showInfoToast }));

import type { TrackingState } from "@/lib/command";
import { trackingState } from "./trackingState";
import {
  dmmShortcutGuideId,
  launchGame,
  listenForTrackingState,
  startProcessMap,
  startingGameIds,
} from "./startProcessMap";

describe("launchGame", () => {
  beforeEach(() => {
    mocks.playGame.mockReset();
  });

  afterEach(() => {
    trackingState.set(null);
  });

  it("同じゲームの起動要求を1つのIPCにまとめる", async () => {
    let resolve!: (value: void) => void;
    const pending = new Promise<void>((nextResolve) => {
      resolve = nextResolve;
    });
    mocks.playGame.mockReturnValueOnce(pending);

    const first = launchGame(7, false);
    const second = launchGame(7, true);

    expect(second).toBe(first);
    expect(mocks.playGame).toHaveBeenCalledOnce();
    expect(get(startingGameIds)).toEqual(new Set([7]));

    resolve();
    await expect(first).resolves.toBeUndefined();
    expect(get(startProcessMap)).toEqual({});
    expect(get(startingGameIds)).toEqual(new Set());
  });

  it("起動失敗時もボタンの保留状態を解除する", async () => {
    const error = new Error("launch failed");
    mocks.playGame.mockRejectedValueOnce(error);

    await expect(launchGame(8, false)).rejects.toBe(error);
    expect(get(startingGameIds)).toEqual(new Set());
  });

  it("起動受付後も本体を探している作品だけ待ち、確認付き再試行と前面表示を妨げない", async () => {
    mocks.playGame.mockResolvedValue(undefined);
    const request = launchGame(7, false);
    const snapshot: TrackingState = {
      revision: 1, isTracking: true, isPaused: false, activeGameId: null, activeProcessId: null,
      sessions: [
        { gameId: 7, sessionId: "a", phase: "discovering", processId: null, isPaused: false },
        { gameId: 8, sessionId: "b", phase: "launching", processId: null, isPaused: false },
        { gameId: 9, sessionId: "c", phase: "tracking", processId: 123, isPaused: true },
      ],
    };
    trackingState.set(snapshot);
    await request;
    expect(get(startingGameIds)).toEqual(new Set([7, 8]));
    expect(get(startProcessMap)).toEqual({ 9: 123 });
    const [a, b, c] = snapshot.sessions;
    trackingState.set({
      ...snapshot, revision: 2,
      sessions: [{ ...a, phase: "launchUncertain" }, { ...b, phase: "tracking", processId: 456 }, { ...c, phase: "finishing" }],
    });
    expect(get(startingGameIds)).toEqual(new Set());
    expect(get(startProcessMap)).toEqual({ 8: 456 });
  });

  it("起動受付が状態通知より先でも、Playを一瞬有効にしない", async () => {
    const idle: TrackingState = {
      revision: 0, isTracking: false, isPaused: false,
      activeGameId: null, activeProcessId: null, sessions: [],
    };
    mocks.listen.mockResolvedValue(vi.fn());
    mocks.getTrackingState.mockResolvedValueOnce(idle).mockResolvedValue({
      ...idle, revision: 1, isTracking: true,
      sessions: [{ gameId: 7, sessionId: "a", phase: "discovering", processId: null, isPaused: false }],
    } satisfies TrackingState);
    mocks.playGame.mockResolvedValue(undefined);
    const dispose = listenForTrackingState();
    const busy: boolean[] = [];
    const stop = startingGameIds.subscribe((ids) => busy.push(ids.has(7)));
    try {
      await vi.waitFor(() => expect(get(trackingState)).toBe(idle));
      const request = launchGame(7, false);
      const firstBusy = busy.indexOf(true);
      await request;
      expect(firstBusy).toBeGreaterThanOrEqual(0);
      expect(busy.slice(firstBusy)).toEqual([true]);
      trackingState.update(state => state && { ...state, revision: 2,
        sessions: state.sessions.map(session => ({ ...session, phase: "tracking", processId: 42 })) });
      expect(busy.slice(firstBusy)).toEqual([true, false]);
    } finally {
      stop();
      dispose();
    }
  });
});

it("購読後に取得し、新しい応答のあとに届く古い応答と同値応答を適用しない", async () => {
  const unsub = vi.fn();
  let refresh = () => {};
  mocks.listen.mockImplementation(async (name: string, callback: () => void) => {
    if (name === "tracking-state-changed") refresh = callback;
    return unsub;
  });
  const pending: Array<(state: TrackingState) => void> = [];
  mocks.getTrackingState.mockImplementation(() => new Promise<TrackingState>((resolve) => {
    pending.push(resolve);
  }));
  const state = (revision: number, pid?: number): TrackingState => ({
    revision, isTracking: pid !== undefined, isPaused: false,
    activeGameId: pid === undefined ? null : 7, activeProcessId: pid ?? null,
    sessions: pid === undefined ? [] : [{ gameId: 7, sessionId: "session", processId: pid, phase: "tracking", isPaused: false }],
  });

  const dispose = listenForTrackingState();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  refresh();
  pending[1](state(2, 123));
  await vi.waitFor(() => expect(get(startProcessMap)).toEqual({ 7: 123 }));
  pending[0](state(1));
  refresh();
  pending[2](state(2));
  await Promise.resolve();
  expect(get(startProcessMap)).toEqual({ 7: 123 });
  refresh();
  pending[3](state(3));
  await vi.waitFor(() => expect(get(startProcessMap)).toEqual({}));
  dispose();
  expect(unsub).toHaveBeenCalledTimes(2);
});

it("本体検出の通知が途切れても待機を解消し、再試行可能になったら再取得を止める", async () => {
  vi.useFakeTimers();
  mocks.listen.mockResolvedValue(vi.fn());
  const session = { gameId: 7, sessionId: "a", processId: null, isPaused: false };
  const state = { activeGameId: null, activeProcessId: null, isPaused: false };
  mocks.getTrackingState.mockReset()
    .mockResolvedValueOnce({
      ...state, revision: 1, isTracking: true, sessions: [{ ...session, phase: "discovering" }],
    } satisfies TrackingState)
    .mockResolvedValue({
      ...state, revision: 2, isTracking: false, sessions: [{ ...session, phase: "launchUncertain" }],
    } satisfies TrackingState);
  const dispose = listenForTrackingState();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(get(startingGameIds).has(7)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(get(startingGameIds).has(7)).toBe(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.getTrackingState).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    vi.useRealTimers();
    trackingState.set(null);
  }
});

it("購読開始前の起動案内を回収し、ゲーム追加時はトーストだけを表示する", async () => {
  let notify: ((event: { payload: [number, string] }) => void) | undefined;
  mocks.showInfoToast.mockClear();
  mocks.listen.mockImplementation(async (
    name: string,
    callback: (event: { payload: [number, string] }) => void,
  ) => {
    if (name === "game-launch-notice") notify = callback;
    return vi.fn();
  });
  mocks.getTrackingState.mockResolvedValue({
    revision: 0,
    isTracking: false,
    isPaused: false,
    activeGameId: null,
    activeProcessId: null,
    sessions: [],
  } satisfies TrackingState);
  const previousLaunchRequests = mocks.playGame.mock.calls.length;
  mocks.takeGuide.mockResolvedValueOnce(6);
  const dispose = listenForTrackingState();
  try {
    await vi.waitFor(() => expect(get(dmmShortcutGuideId)).toBe(6));
    dmmShortcutGuideId.set(null);
    notify?.({ payload: [7, "STORE_SHORTCUT_REQUIRED"] });
    expect(mocks.showInfoToast).toHaveBeenCalledWith(
      expect.stringContaining("起動にはDMM公式ショートカットが必要です"),
    );
    expect(get(dmmShortcutGuideId)).toBeNull();
    mocks.takeGuide.mockResolvedValueOnce(7);
    notify?.({ payload: [7, "DMM_SHORTCUT_GUIDE"] });
    await vi.waitFor(() => expect(get(dmmShortcutGuideId)).toBe(7));
    expect(mocks.showInfoToast).toHaveBeenCalledTimes(1);
    expect(mocks.playGame).toHaveBeenCalledTimes(previousLaunchRequests);
  } finally {
    dmmShortcutGuideId.set(null);
    dispose();
  }
});
