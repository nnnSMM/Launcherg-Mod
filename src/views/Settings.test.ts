import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  reportError: vi.fn(),
  showErrorToast: vi.fn(),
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
  invoke: mocks.invoke,
}));

vi.mock("@/lib/errors", () => ({
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
  reportError: mocks.reportError,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
}));

import Settings from "./Settings.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("Settings lifecycle", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    mocks.mountCleanups.length = 0;
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("画面破棄後は残りの設定取得とstate更新を続けない", async () => {
    const games = deferred<unknown[]>();
    mocks.invoke.mockReturnValueOnce(games.promise);
    const component = new Settings({ target: document.body });
    expect(mocks.invoke).toHaveBeenCalledWith("get_all_elements", {});
    expect(
      document.querySelector('[aria-label="設定を読み込み中"]'),
    ).not.toBeNull();

    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    games.resolve([]);
    await games.promise;
    await Promise.resolve();

    expect(mocks.invoke).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("設定を読み込み中");
    expect(mocks.showErrorToast).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("Modules state未登録なら共通command wrapper経由で再試行する", async () => {
    vi.useFakeTimers();
    const stateError =
      'state not managed for field `modules` on command `get_all_elements`. You must call `.manage()` before using this command';
    mocks.invoke
      .mockRejectedValueOnce(stateError)
      .mockResolvedValueOnce([])
      .mockResolvedValue(null);

    const component = new Settings({ target: document.body });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(50);
    await Promise.resolve();

    expect(mocks.invoke).toHaveBeenNthCalledWith(1, "get_all_elements", {});
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, "get_all_elements", {});
    expect(mocks.reportError).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("入力を止めてから保存し、保存失敗時は直前の値へ戻す", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "get_all_elements") return [];
      if (command === "get_app_setting") return null;
      if (command === "update_shortcut_registration") {
        throw new Error("shortcut registration failed");
      }
      return null;
    });

    const component = new Settings({ target: document.body });
    await vi.runAllTimersAsync();
    await Promise.resolve();

    const input = document.querySelector(
      'input[placeholder="例: Ctrl+Shift+L"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();

    input.value = "Ctrl+Shift+L";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "update_shortcut_registration",
      expect.anything(),
    );
    await vi.advanceTimersByTimeAsync(349);
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "update_shortcut_registration",
      expect.anything(),
    );

    await vi.advanceTimersByTimeAsync(1);
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.invoke).toHaveBeenCalledWith("update_shortcut_registration", {
      newShortcutKey: "Ctrl+Shift+L",
    });
    expect(input.value).toBe("");
    expect(mocks.showErrorToast).toHaveBeenCalledWith(
      "ショートカットキーの保存に失敗しました",
    );
  });
});
