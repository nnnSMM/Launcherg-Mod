import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import { commandCancelDmmWait } from "@/lib/command";
import { trackingState } from "@/store/trackingState";
import { startingGameIds } from "@/store/startProcessMap";
import { get } from "svelte/store";
import DmmLaunchWait from "./DmmLaunchWait.svelte";

vi.mock("@/lib/command", () => ({ commandCancelDmmWait: vi.fn() }));
vi.mock("@/store/sidebarCollectionElements", async () => ({
  sidebarCollectionElements: (await import("svelte/store")).readable([
    { id: 7, gamename: "対象作品" },
  ]),
}));

it("DMMの起動待ちだけを解除し、遅れて起動した作品は通常の計測表示に戻す", async () => {
  const update = (phase: "discovering" | "launchUncertain" | "tracking") => trackingState.set({
    revision: 1, isTracking: true, isPaused: false, activeGameId: null, activeProcessId: null,
    sessions: [
      { gameId: 7, sessionId: "42", phase, isPaused: false,
        canCancelDmmWait: phase === "discovering", processId: phase === "tracking" ? 99 : null },
      { gameId: 8, sessionId: "43", phase: "discovering", processId: null, isPaused: false },
    ],
  });
  update("discovering");
  const component = new DmmLaunchWait({ target: document.body });
  try {
    expect(document.body.textContent).toContain("対象作品");
    expect(document.querySelectorAll("button")).toHaveLength(1);
    const button = document.querySelector("button")!;
    vi.mocked(commandCancelDmmWait).mockResolvedValue(true);
    button.click();
    button.click();
    expect(commandCancelDmmWait).toHaveBeenCalledTimes(1);
    expect(commandCancelDmmWait).toHaveBeenCalledWith(7, "42");
    update("launchUncertain");
    await tick();
    expect(document.querySelector("button")).toBeNull();
    expect(get(startingGameIds)).toEqual(new Set([8]));
    update("tracking");
    await tick();
    expect(document.querySelector("button")).toBeNull();
  } finally {
    component.$destroy();
    trackingState.set(null);
  }
});
