import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import { commandPlayGame, commandResumePauseTracking } from "@/lib/command";
import { trackingState } from "@/store/trackingState";
import Actions from "./Actions.svelte";

vi.mock("@/lib/command", () => ({
  commandPlayGame: vi.fn(),
  commandResumePauseTracking: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/store/sidebarCollectionElements", async () => ({
  sidebarCollectionElements: (await import("svelte/store")).readable([
    { id: 7, exePath: "game.exe", gamename: "対象作品" },
  ]),
}));

it("一時停止中だけ作品のボタンでその計測を再開し、別作品やゲームの起動には触れない", async () => {
  const update = (isPaused: boolean) => trackingState.set({
    revision: 1, isTracking: true, isPaused: false, activeGameId: 3, activeProcessId: 10,
    sessions: [
      { gameId: 3, processId: 10, sessionId: "1", phase: "tracking", isPaused: false },
      { gameId: 7, processId: 20, sessionId: "2", phase: "tracking", isPaused },
    ],
  });
  update(true);
  const component = new Actions({ target: document.body, props: { id: 7 } });
  try {
    const button = Array.from(document.querySelectorAll("button"))
      .find(entry => entry.textContent?.trim() === "計測を再開")!;
    button.click();
    button.click();
    expect(commandResumePauseTracking).toHaveBeenCalledOnce();
    expect(commandResumePauseTracking).toHaveBeenCalledWith(7, "2");
    expect(commandPlayGame).not.toHaveBeenCalled();
    update(false);
    await tick();
    expect(document.body.textContent).not.toContain("計測を再開");
    expect(document.body.textContent).toContain("ゲームに戻る");
  } finally {
    component.$destroy();
    trackingState.set(null);
  }
});
