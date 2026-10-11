import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import SessionPlayer from "./SessionPlayer.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: (node: HTMLAnchorElement) => {
  node.setAttribute("href", `#${node.getAttribute("href")}`);
  return { destroy() {} };
} }));
const game: CollectionElement = {
  id: 7, gamename: "作品", gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-09", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: "2026-10-09T00:00:00Z", likeAt: null, playStatus: 1, totalPlayTimeSeconds: 3600,
  registeredAt: "2026-10-09T00:00:00Z", exePath: "C:\\game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-09",
};
let component: SessionPlayer;
afterEach(() => { component?.$destroy(); document.body.replaceChildren(); });

describe("共有プレイヤーバー", () => {
  it("ゲームの詳細と起動を同じIDに結び付け、起動中と実行パスなしを制限する", async () => {
    component = new SessionPlayer({ target: document.body, props: { selected: game, startingIds: new Set() } });
    const play = vi.fn(); component.$on("play", play);
    expect(document.querySelector(".session-player a")?.getAttribute("href")).toMatch(/^#\/works\/7\?/);
    document.querySelector<HTMLButtonElement>(".session-primary-play")!.click();
    expect(play.mock.calls[0][0].detail.id).toBe(7);
    component.$set({ selected: { ...game, exePath: "" }, startingIds: new Set() });
    await tick();
    expect(document.querySelector<HTMLButtonElement>(".session-primary-play")!.disabled).toBe(true);
    component.$set({ startingIds: new Set([7]) });
    await tick();
    expect(document.querySelector<HTMLButtonElement>(".session-primary-play")!.disabled).toBe(true);
  });
  it("取得中とエラーを表示し、前の作品を起動対象に残さない", async () => {
    component = new SessionPlayer({ target: document.body, props: { selected: game, loading: true, startingIds: new Set() } });
    expect(document.querySelector(".session-player [role=status]")?.textContent).toContain("読み込んでいます");
    expect(document.querySelector(".session-primary-play")).toBeNull();
    component.$set({ loading: false, error: "接続できません" });
    await tick();
    expect(document.querySelector(".session-player [role=alert]")?.textContent).toContain("接続できません");
    expect(document.querySelector(".session-primary-play")).toBeNull();
  });
});
