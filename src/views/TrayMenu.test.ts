import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getAllElements: vi.fn(),
  getAppSetting: vi.fn(),
  mountCleanups: [] as Array<() => void>,
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onMount: (callback: () => void | (() => void)) => {
      const cleanup = callback();
      if (typeof cleanup === "function") {
        mocks.mountCleanups.push(cleanup);
      }
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@/lib/command", () => ({
  commandGetAllElements: mocks.getAllElements,
  commandGetAppSetting: mocks.getAppSetting,
  commandHideTrayMenu: vi.fn(),
  commandLaunchShortcutGame: vi.fn(),
  commandPlayGame: vi.fn(),
  commandQuitApp: vi.fn(),
  commandShowMainWindow: vi.fn(),
}));

vi.mock("@/lib/errors", () => ({
  reportError: vi.fn(),
}));

import TrayMenu from "./TrayMenu.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

const recentGame = (id: number, gamename: string, lastPlayAt: string) =>
  ({
    id,
    gamename,
    lastPlayAt,
    brandname: "",
    thumbnail: null,
    icon: null,
    updatedAt: "",
  }) as any;

describe("TrayMenu reload ordering", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    mocks.mountCleanups.length = 0;
    mocks.getAppSetting.mockResolvedValue(null);
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("古いfocus読み込みが後から完了しても新しい履歴を上書きしない", async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.getAllElements
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const component = new TrayMenu({ target: document.body });

    window.dispatchEvent(new Event("focus"));
    expect(mocks.getAllElements).toHaveBeenCalledTimes(2);

    second.resolve([
      recentGame(2, "new game", "2026-07-24T10:00:00Z"),
    ]);
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("new game");
    });

    first.resolve([
      recentGame(1, "stale game", "2026-07-23T10:00:00Z"),
    ]);
    await first.promise;
    await Promise.resolve();
    await tick();

    expect(document.body.textContent).toContain("new game");
    expect(document.body.textContent).not.toContain("stale game");
    component.$destroy();
  });
});
