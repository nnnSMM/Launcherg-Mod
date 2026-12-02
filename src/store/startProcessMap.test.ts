import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  playGame: vi.fn(),
  getTrackingState: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandPlayGame: mocks.playGame,
  commandGetTrackingState: mocks.getTrackingState,
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import type { TrackingState } from "@/lib/command";
import {
  launchGame,
  listenForTrackingState,
  startProcessMap,
  startingGameIds,
} from "./startProcessMap";

describe("launchGame", () => {
  beforeEach(() => {
    mocks.playGame.mockReset();
    startProcessMap.set({});
    startingGameIds.set(new Set());
  });

  afterEach(() => {
    startingGameIds.set(new Set());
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
