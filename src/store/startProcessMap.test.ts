import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  playGame: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandPlayGame: mocks.playGame,
}));

import {
  launchGame,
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
    let resolve!: (value: number | null) => void;
    const pending = new Promise<number | null>((nextResolve) => {
      resolve = nextResolve;
    });
    mocks.playGame.mockReturnValueOnce(pending);

    const first = launchGame(7, false);
    const second = launchGame(7, true);

    expect(second).toBe(first);
    expect(mocks.playGame).toHaveBeenCalledOnce();
    expect(get(startingGameIds)).toEqual(new Set([7]));

    resolve(123);
    await expect(first).resolves.toBe(123);
    expect(get(startProcessMap)).toEqual({ 7: 123 });
    expect(get(startingGameIds)).toEqual(new Set());
  });

  it("起動失敗時もボタンの保留状態を解除する", async () => {
    const error = new Error("launch failed");
    mocks.playGame.mockRejectedValueOnce(error);

    await expect(launchGame(8, false)).rejects.toBe(error);
    expect(get(startingGameIds)).toEqual(new Set());
  });
});
