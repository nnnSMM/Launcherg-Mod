import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import { trackingState } from "@/store/trackingState";
import Actions from "./Actions.svelte";

vi.mock("@/lib/command", () => ({ commandPlayGame: vi.fn() }));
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
      expect(document.querySelector('[aria-label="超解像"]')).toBeNull();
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
    expect(document.querySelector('[aria-label="超解像"]')).toBeNull();
    expect(document.querySelector('[aria-label="起動方法を選択"]')).not.toBeNull();
  } finally {
    component.$destroy();
    trackingState.set(null);
  }
});
