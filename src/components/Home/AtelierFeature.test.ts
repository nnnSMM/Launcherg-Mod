import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import AtelierFeature from "./AtelierFeature.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: () => ({ destroy() {} }) }));
const game: CollectionElement = {
  id: 7, gamename: "作品", gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-09", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: "2026-10-09T00:00:00Z", likeAt: null, playStatus: 1, totalPlayTimeSeconds: 3600,
  registeredAt: "2026-10-09T00:00:00Z", exePath: "C:\\game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-09",
};
let component: AtelierFeature;
afterEach(() => component?.$destroy());

describe("Atelierの再開と履歴", () => {
  it("詳細リンクと起動操作を独立させ、同じゲームIDを通知する", () => {
    component = new AtelierFeature({ target: document.body, props: { featured: game, recent: [game], startingIds: new Set() } });
    const play = vi.fn();
    component.$on("play", play);
    const buttons = [...document.querySelectorAll("button")];
    expect(document.querySelector("a button")).toBeNull();
    buttons.find(button => button.textContent?.includes("プレイする"))!.click();
    buttons.find(button => button.getAttribute("aria-label") === "作品を起動")!.click();
    expect(play).toHaveBeenCalledTimes(2);
    expect(play.mock.calls.every(([event]) => event.detail.id === 7)).toBe(true);
    expect(document.querySelector("a")?.getAttribute("href")).toContain("/works/7");
  });
  it("起動中は再開・履歴の両方で連打を防ぎ、パスなし作品は詳細へ誘導する", async () => {
    component = new AtelierFeature({ target: document.body, props: { featured: game, recent: [game], startingIds: new Set([7]) } });
    expect([...document.querySelectorAll("button")].every(button => button.disabled)).toBe(true);
    component.$set({ featured: { ...game, exePath: "" }, recent: [{ ...game, exePath: "" }], startingIds: new Set() });
    await tick();
    expect(document.querySelector("button")?.disabled).toBe(true);
    expect(document.querySelector('[aria-label="作品を起動"]')).toBeNull();
    expect(document.body.textContent).toContain("詳細画面で実行ファイルを登録");
  });
  it("履歴10件を省略せず表示する", () => {
    component = new AtelierFeature({ target: document.body, props: { featured: null, recent: Array.from({ length: 10 }, (_, index) => ({ ...game, id: index })), startingIds: new Set() } });
    expect(document.querySelectorAll(".atelier-recent-item")).toHaveLength(10);
  });
});
