import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { trackingState } from "@/store/trackingState";
import Actions from "./Actions.svelte";

const commands = vi.hoisted(() => ({
  commandGetAppSetting: vi.fn(),
  commandSetAppSetting: vi.fn(),
  commandPlayGame: vi.fn(),
  commandStartGameUpscale: vi.fn(),
  commandUpscaleGeneration: vi.fn().mockResolvedValue("42"),
}));
vi.mock("@/lib/command", () => commands);
vi.mock("@/store/sidebarCollectionElements", async () => ({
  sidebarCollectionElements: {
    ...(await import("svelte/store")).readable([
      { id: 7, exePath: "game.exe", gamename: "対象作品" },
    ]),
    refetch: vi.fn().mockResolvedValue(undefined),
  },
}));

it("固定バーでは上に戻るボタンをその他の操作とお気に入りの左に置く", async () => {
  const component = new Actions({ target: document.body, props: { id: 7 } });
  const scrollToTop = vi.fn();
  component.$on("scrollToTop", scrollToTop);
  const tools = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".work-tools button"));
  try {
    const play = document.querySelector<HTMLButtonElement>(".work-launch button")!;
    play.focus();
    expect(tools().map(button => button.getAttribute("aria-label"))).toEqual([
      "その他の操作", "お気に入りに追加",
    ]);
    component.$set({ sticky: true });
    await tick();
    expect(document.activeElement).toBe(play);
    expect(tools().map(button => button.getAttribute("aria-label"))).toEqual([
      "ページ上部へ戻る", "その他の操作", "お気に入りに追加",
    ]);
    tools()[0].click();
    expect(scrollToTop).toHaveBeenCalledOnce();
    component.$set({ sticky: false });
    await tick();
    expect(document.querySelector(".work-launch button")).toBe(play);
  } finally {
    component.$destroy();
  }
});

it.each([false, true])("検出前とプレイ中は起動できず、計測の一時停止中も表示を維持する (sticky=%s)", async (sticky) => {
  const update = (phase: "launching" | "discovering" | "tracking", isPaused = false) => trackingState.set({
    revision: 1, isTracking: true, isPaused: false, activeGameId: 3, activeProcessId: 10,
    sessions: [
      { gameId: 3, processId: 10, sessionId: "1", phase: "tracking", isPaused: false },
      { gameId: 7, processId: phase === "tracking" ? 20 : null, sessionId: "2", phase, isPaused },
    ],
  });
  update("launching");
  const component = new Actions({ target: document.body, props: { id: 7, sticky } });
  try {
    const button = () => document.querySelector<HTMLButtonElement>('button[data-variant="success"]')!;
    for (const [phase, paused] of [
      ["launching", false], ["discovering", false], ["tracking", false], ["tracking", true],
    ] as const) {
      update(phase, paused);
      await tick();
      expect(button().disabled).toBe(true);
      expect(button().textContent?.trim()).toBe(phase === "tracking" ? "プレイ中" : "起動中…");
      expect(document.body.textContent).not.toMatch(/ゲームに戻る|計測を再開|一時停止中/);
      expect(document.querySelector('[aria-label="起動方法を選択"]')).toBeNull();
      expect(document.querySelector('[aria-label="その他の操作"]')).not.toBeNull();
    }
    trackingState.update(state => ({
      ...state!, sessions: state!.sessions.filter(session => session.gameId !== 7),
    }));
    await tick();
    expect(button().textContent?.trim()).toBe("プレイ");
    expect(button().disabled).toBe(false);
    expect(document.querySelector('[aria-label="起動方法を選択"]')).not.toBeNull();
  } finally {
    component.$destroy();
    trackingState.set(null);
  }
});

describe("作品画面からの超解像", () => {
  let component: Actions;
  const button = (text: string) => Array.from(document.querySelectorAll("button"))
    .find(item => item.textContent?.trim() === text)!;
  const track = (sessionId: string) => trackingState.set({
    revision: 1, isTracking: true, isPaused: false, activeGameId: 7, activeProcessId: 20,
    sessions: [{ gameId: 7, processId: 20, sessionId, phase: "tracking", isPaused: false }],
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      disconnect() {}
    });
    commands.commandGetAppSetting.mockImplementation(async (key: string) =>
      new Map([["upscale_model", "loop"], ["upscale_fps", "120"]]).get(key) ?? null);
    commands.commandPlayGame.mockResolvedValue(undefined);
    component = new Actions({ target: document.body, props: { id: 7 } });
    button("超解像").click();
    await vi.advanceTimersByTimeAsync(200);
  });

  afterEach(() => {
    component.$destroy();
    trackingState.set(null);
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("共通設定から低遅延を選び、自動開始を有効にせず今回だけ起動する", async () => {
    expect(document.body.textContent).toContain("120 FPS（共通）");
    button("低遅延").click();
    await tick();
    button("超解像でプレイ").click();
    await vi.advanceTimersByTimeAsync(1);
    expect(commands.commandSetAppSetting).toHaveBeenCalledWith("upscale_game_7",
      JSON.stringify({ model: "guide8", fps: 120, autoStart: false }));
    expect(commands.commandPlayGame).toHaveBeenCalledWith(7, false, true);
    expect(commands.commandStartGameUpscale).not.toHaveBeenCalled();
  });

  it("自動起動と反復のFPSを作品別に保存してもゲームは起動しない", async () => {
    button("反復").click();
    await tick();
    const fps = document.querySelector<HTMLSelectElement>("#work-upscale-fps")!;
    fps.value = "60";
    fps.dispatchEvent(new Event("change"));
    document.querySelector<HTMLInputElement>(".upscale-dialog input")!.click();
    button("設定を保存").click();
    await vi.advanceTimersByTimeAsync(1);
    expect(commands.commandSetAppSetting).toHaveBeenCalledWith("upscale_game_7",
      JSON.stringify({ model: "loop", fps: 60, autoStart: true }));
    expect(commands.commandPlayGame).not.toHaveBeenCalled();
  });

  it("プレイ中は再起動せず、5秒後に元のセッションだけを対象にする", async () => {
    track("15");
    await tick();
    button("5秒後に開始").click();
    await vi.advanceTimersByTimeAsync(4999);
    expect(commands.commandStartGameUpscale).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(commands.commandStartGameUpscale).toHaveBeenCalledWith(7, "15", "42");
    expect(commands.commandPlayGame).not.toHaveBeenCalled();
  });

  it("タイマーは手動中止とセッション変更の両方で破棄する", async () => {
    track("15");
    await tick();
    button("5秒後に開始").click();
    await vi.advanceTimersByTimeAsync(1);
    button("タイマーを中止").click();
    await vi.advanceTimersByTimeAsync(6000);
    button("5秒後に開始").click();
    await vi.advanceTimersByTimeAsync(1);
    track("16");
    await vi.advanceTimersByTimeAsync(6000);
    expect(commands.commandStartGameUpscale).not.toHaveBeenCalled();
    expect(commands.commandSetAppSetting).not.toHaveBeenCalled();
    button("今すぐ全画面にする").click();
    await vi.advanceTimersByTimeAsync(1);
    expect(commands.commandStartGameUpscale).toHaveBeenCalledWith(7, "16", null);
  });
});
