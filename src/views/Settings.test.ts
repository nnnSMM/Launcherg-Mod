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
import SettingPopover from "@/components/Work/SettingPopover.svelte";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("Settings lifecycle", () => {
  beforeEach(() => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", true);
    document.body.innerHTML = "";
    mocks.mountCleanups.length = 0;
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("復旧保留中でも古い画面から全体停止でき、解除未確認を区別する", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const status = { enabled: true, revision: 4, recovery: true, saving: false,
      saveFailed: false, guardedWrites: false, available: true, titleSharing: false,
      connection: "clearUnconfirmed" };
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "discord_presence_status" ? status : command === "get_all_elements" ? [] : null);
    const component = new Settings({ target: document.body });
    await vi.waitFor(() => expect(document.body.textContent).toContain("送信停止・解除未確認"));
    const off = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("共有をオフのままにする"));
    expect(off).toBeDefined();
    off?.click();
    expect(mocks.invoke).toHaveBeenCalledWith("discord_presence_set_enabled", { enabled: false, revision: 4, resume: false });
    component.$destroy();
  });

  it("作品メニューでは現在の作品トークンで失敗したモードだけを再試行できる", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const token = { gameId: 12, registration: 7, revision: 9 };
    mocks.invoke.mockImplementation(async (command: string) => command === "discord_presence_game" ? {
      token, title: "作品名", mode: "off", canShare: false, approvalCurrent: false, failedMode: "off",
    } : null);
    const popover = new SettingPopover({ target: document.body, props: { gameId: 12 } });
    await vi.waitFor(() => expect(document.body.textContent).toContain("保存を再試行"));
    const select = document.querySelector("select")!;
    expect(select.value).toBe("off");
    expect(select.querySelector<HTMLOptionElement>('option[value="share"]')?.disabled).toBe(true);
    const retry = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("保存を再試行"));
    retry?.click();
    expect(mocks.invoke).toHaveBeenCalledWith("discord_presence_set_game", { token, mode: "off" });
    popover.$destroy();
  });

  it("画面破棄後は残りの設定取得とstate更新を続けない", async () => {
    const games = deferred<unknown[]>();
    mocks.invoke.mockReturnValueOnce(games.promise);
    const component = new Settings({ target: document.body });
    await Promise.resolve();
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
    await Promise.resolve();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(50);
    await Promise.resolve();

    expect(mocks.invoke).toHaveBeenNthCalledWith(1, "get_all_elements", {});
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, "get_all_elements", {});
    expect(mocks.reportError).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("自動保存待ちのまま移動しても最新のキー設定を保存する", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockImplementation(async (command:string)=>command === "get_all_elements" ? [] : null);
    const component = new Settings({target:document.body});
    await vi.runAllTimersAsync();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="例: Ctrl+Shift+L"]')!;
    input.value="Ctrl+Shift+L";input.dispatchEvent(new Event("input",{bubbles:true}));
    await Promise.resolve();
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup=>cleanup());component.$destroy();
    await Promise.resolve();
    expect(mocks.invoke).toHaveBeenCalledWith("update_shortcut_registration",{newShortcutKey:"Ctrl+Shift+L"});
    await vi.runAllTimersAsync();
    expect(mocks.invoke.mock.calls.filter(([command])=>command === "update_shortcut_registration")).toHaveLength(1);
  });

  it("離脱時の保存完了前に再訪したら保存を待って読み込む", async () => {
    vi.useFakeTimers();
    const saved = deferred<void>();
    mocks.invoke.mockImplementation(async (command:string)=> {
      if (command === "get_all_elements") return [];
      if (command === "update_shortcut_registration") return saved.promise;
      return null;
    });
    let component = new Settings({target:document.body});await vi.runAllTimersAsync();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="例: Ctrl+Shift+L"]')!;
    input.value="Ctrl+Shift+L";input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup=>cleanup());component.$destroy();
    document.body.innerHTML="";
    const reads = mocks.invoke.mock.calls.filter(([command])=>command === "get_all_elements").length;
    component = new Settings({target:document.body});await Promise.resolve();
    expect(mocks.invoke.mock.calls.filter(([command])=>command === "get_all_elements")).toHaveLength(reads);
    saved.resolve();await vi.runAllTimersAsync();
    expect(mocks.invoke.mock.calls.filter(([command])=>command === "get_all_elements")).toHaveLength(reads+1);
    component.$destroy();
  });

  it("離脱時の保存失敗を通知する", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockImplementation(async (command:string)=> {
      if (command === "get_all_elements") return [];
      if (command === "update_shortcut_registration") throw new Error("save failed");
      return null;
    });
    const component = new Settings({target:document.body});await vi.runAllTimersAsync();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="例: Ctrl+Shift+L"]')!;
    input.value="Ctrl+Shift+L";input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup=>cleanup());component.$destroy();
    await vi.runAllTimersAsync();
    expect(mocks.showErrorToast).toHaveBeenCalledWith("ショートカットキーの保存に失敗しました");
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
