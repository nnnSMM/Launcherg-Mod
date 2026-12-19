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

  const findButton = (text: string) => Array.from(document.querySelectorAll("button"))
    .find(button => button.textContent?.trim() === text);
  const openDiscord = async (available: boolean) => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const status = { available, enabled: false, connection: "idle", revision: 3 };
    const answer = deferred<boolean>();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "discord_presence_status") return { ...status };
      if (command === "discord_presence_set_enabled") {
        status.enabled = await answer.promise;
        return status.enabled;
      }
      return command === "get_all_elements" ? [] : null;
    });
    const component = new Settings({ target: document.body });
    expect(document.querySelector(".discord-settings")).toBeNull();
    findButton("Discord連携")!.click();
    await vi.waitFor(() => expect(document.querySelector(".discord-heading span")).not.toBeNull());
    return { component, answer };
  };

  it("Application IDのないビルドでは有効化ボタンの代わりに理由を表示する", async () => {
    const { component } = await openDiscord(false);
    expect(document.body.textContent).toContain("利用不可");
    expect(document.body.textContent).toContain("LAUNCHERG_DISCORD_APPLICATION_ID");
    expect(document.body.textContent).not.toContain("登録済みの表紙URL");
    expect(findButton("有効にする")).toBeUndefined();
    findButton("ショートカット")!.click();
    await vi.waitFor(() => expect(document.querySelector("#shortcutKey")).not.toBeNull());
    component.$destroy();
  });

  it.each([true, false])("確認中の二重送信を防ぎ、確認結果を表示する（承認 %s）", async accepted => {
    const { component, answer } = await openDiscord(true);
    expect(document.body.textContent).toContain("ゲームごとの設定は不要");
    const enable = findButton("有効にする")!;
    enable.click();
    enable.click();
    await vi.waitFor(() => expect(enable.disabled).toBe(true));
    expect(document.body.textContent).toContain("確認画面");
    expect(mocks.invoke.mock.calls.filter(([name]) => name === "discord_presence_set_enabled")).toHaveLength(1);
    answer.resolve(accepted);
    await vi.waitFor(() => expect(document.body.textContent).toContain(
      accepted ? "共有対象のゲームを待っています" : "有効化をキャンセルしました"));
    expect(document.querySelector(".discord-heading span")?.textContent).toBe(accepted ? "オン" : "オフ");
    component.$destroy();
  });

  it("復旧保留中でも古い画面から全体停止でき、解除未確認を区別する", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const status = { enabled: true, revision: 4, recovery: true, saving: false,
      saveFailed: false, guardedWrites: false, available: true,
      connection: "clearUnconfirmed" };
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "discord_presence_status" ? status : command === "get_all_elements" ? [] : null);
    const component = new Settings({ target: document.body });
    findButton("Discord連携")!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("送信停止・解除未確認"));
    expect(document.body.textContent).toContain("登録済みの表紙URL");
    expect(document.body.textContent).toContain("表紙の内容は自動判定されません");
    expect(document.body.textContent).toContain("PC内の画像は送信しません");
    const off = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("共有をオフのままにする"));
    expect(off).toBeDefined();
    off?.click();
    expect(mocks.invoke).toHaveBeenCalledWith("discord_presence_set_enabled", { enabled: false, revision: 4, resume: false });
    component.$destroy();
  });

  it("作品ごとに確認画面なしで匿名に変更し、自動共有に戻せる", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const token = { gameId: 12, registration: 7, revision: 9 };
    let mode = "auto";
    mocks.invoke.mockImplementation(async (command: string, args: { mode: string }) => {
      if (command === "discord_presence_game") return { token, enabled: true, mode, canShare: true };
      if (command === "discord_presence_set_game") mode = args.mode;
    });
    const popover = new SettingPopover({ target: document.body, props: { gameId: 12 } });
    findButton("Discord連携")!.click();
    const active = (text: string) => expect(findButton(text)?.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => active("作品名と表紙を共有"));
    findButton("匿名で共有")!.click();
    await vi.waitFor(() => active("匿名で共有"));
    findButton("作品名と表紙を共有")!.click();
    await vi.waitFor(() => active("作品名と表紙を共有"));
    expect(mocks.invoke.mock.calls.filter(([name]) => name === "discord_presence_set_game")).toEqual([
      ["discord_presence_set_game", { token, mode: "anonymous" }],
      ["discord_presence_set_game", { token, mode: "auto" }],
    ]);
    popover.$destroy();
  });

  it("作品メニューでは現在の作品トークンで失敗したモードだけを再試行できる", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    const token = { gameId: 12, registration: 7, revision: 9 };
    mocks.invoke.mockImplementation(async (command: string) => command === "discord_presence_game" ? {
      token, enabled: true, mode: "off", canShare: false, failedMode: "off",
    } : null);
    const popover = new SettingPopover({ target: document.body, props: { gameId: 12 } });
    findButton("Discord連携")!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("保存を再試行"));
    expect(findButton("送信しない")?.getAttribute("aria-pressed")).toBe("true");
    const retry = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("保存を再試行"));
    retry?.click();
    expect(mocks.invoke).toHaveBeenCalledWith("discord_presence_set_game", { token, mode: "off" });
    popover.$destroy();
  });

  const openSettings = async () => {
    vi.useFakeTimers();
    mocks.invoke.mockImplementation(async (command: string) => command === "get_all_elements" ?
      [{ id: 3, gamename: "ゲーム", brandname: "ブランド", gamenameRuby: "", brandnameRuby: "" }] : null);
    const component = new Settings({ target: document.body });
    await vi.runAllTimersAsync();
    return component;
  };

  it("対象ゲームを選択すると起動先を保存し、選択欄にブランドも表示する", async () => {
    const component = await openSettings();
    const select = document.querySelector<HTMLButtonElement>(".ui-select")!;
    select.click();
    await vi.runAllTimersAsync();
    document.querySelector<HTMLButtonElement>('.glass-menu-surface button[title="ゲーム"]')!.click();
    await vi.runAllTimersAsync();
    expect(select.textContent).toContain("ブランド");
    expect(mocks.invoke).toHaveBeenCalledWith("set_app_setting", { key: "shortcut_game_id", value: "3" });
    component.$destroy();
  });

  it("入力待ちの間だけ組み合わせを登録し、変換中のキーやEscでは変更しない", async () => {
    const component = await openSettings();
    const record = document.querySelector<HTMLButtonElement>(".capture")!;
    const press = (key: string, extra: KeyboardEventInit = {}) =>
      record.dispatchEvent(new KeyboardEvent("keydown", { key, ...extra, bubbles: true, cancelable: true }));
    const input = document.querySelector<HTMLInputElement>("#shortcutKey")!;
    press("a");
    record.click();
    press("Control");
    press("Enter", { isComposing: true });
    press("Escape");
    await vi.runAllTimersAsync();
    expect(input.value).toBe("");
    expect(record.getAttribute("aria-pressed")).toBe("false");
    record.click();
    press("l", { ctrlKey: true, shiftKey: true, code: "KeyL" });
    await vi.runAllTimersAsync();
    expect(input.value).toBe("Ctrl+Shift+L");
    expect(mocks.invoke).toHaveBeenCalledWith("update_shortcut_registration", { newShortcutKey: "Ctrl+Shift+L" });
    component.$destroy();
  });

  it("未確定の欄の登録済みキーは予約し、重複が解消された後にだけ保存する", async () => {
    const component = await openSettings();
    const change = async (key: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>("#" + key)!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
      await vi.runAllTimersAsync();
    };
    await change("pauseShortcutKey", "F2");
    await change("pauseShortcutKey", "Ctrl+");
    await change("screenshotShortcutKey", "F2");
    expect(mocks.invoke).not.toHaveBeenCalledWith("update_screenshot_shortcut_registration", expect.anything());
    await change("shortcutKey", "F1");
    expect(mocks.invoke).not.toHaveBeenCalledWith("update_shortcut_registration", expect.anything());
    await change("pauseShortcutKey", "F3");
    const writes = mocks.invoke.mock.calls.filter(([command]) => command.startsWith("update_"));
    expect(writes.map(([command]) => command)).toEqual([
      "update_pause_shortcut_registration", "update_pause_shortcut_registration",
      "update_screenshot_shortcut_registration", "update_shortcut_registration",
    ]);
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    component.$destroy();
  });

  it("重複・入力途中・保存する前の取り消しは登録しない", async () => {
    const component = await openSettings();
    const input = document.querySelector<HTMLInputElement>("#pauseShortcutKey")!;
    const change = async (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event("input"));
      await vi.runAllTimersAsync();
    };
    await change("F1");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await change("Ctrl+");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    input.value = "Ctrl+P";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await vi.runAllTimersAsync();
    expect(input.value).toBe("");
    expect(mocks.invoke).not.toHaveBeenCalledWith("update_pause_shortcut_registration", expect.anything());
    component.$destroy();
  });

  it("設定の取得に失敗したときは入力を受け付けず再試行できる", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("offline"));
    const component = await openSettings();
    expect(document.querySelector("#shortcutKey")).toBeNull();
    document.querySelector<HTMLButtonElement>(".load-error button")!.click();
    await vi.runAllTimersAsync();
    expect(document.querySelector("#shortcutKey")).not.toBeNull();
    component.$destroy();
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
    expect(document.querySelectorAll(".setting")).toHaveLength(4);
    expect(document.querySelector(".shortcut-settings-fields input, .shortcut-settings-fields button")).toBeNull();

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
