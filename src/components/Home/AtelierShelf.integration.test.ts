import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import AtelierShelf from "./AtelierShelf.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("@/store/startProcessMap", () => ({ startingGameIds: writable(new Set()) }));
// svelte-spa-router's link action rewrites href on mount, not on prop updates.
vi.mock("svelte-spa-router", () => ({ link: (node: HTMLAnchorElement) => {
  node.setAttribute("href", `#${node.getAttribute("href")}`);
  return { destroy() {} };
} }));
const game: CollectionElement = {
  id: 7, gamename: "作品", gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-09", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: null, likeAt: null, playStatus: 0, totalPlayTimeSeconds: 0,
  registeredAt: "2026-10-09T00:00:00Z", exePath: "C:\\game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-09",
};
let component: AtelierShelf;
afterEach(() => component?.$destroy());
describe("Atelier作品棚とルーターの接続", () => {
  it("検索で同じセルに別作品が入ってもhashリンクと起動IDを保持する", async () => {
    const elements = writable([game, { ...game, id: 8 }]);
    component = new AtelierShelf({ target: document.body, props: { elements, setVirtualHeight: vi.fn(), contentsWidth: writable(900), contentsScrollY: writable(0), containerHeight: writable(600) } });
    const previous = document.querySelector("a");
    elements.set([{ ...game, id: 9 }]);
    await tick();
    const next = document.querySelector("a");
    expect(next).not.toBe(previous);
    expect(next?.getAttribute("href")).toMatch(/^#\/works\/9/);
    const play = vi.fn();
    component.$on("play", play);
    document.querySelector("button")!.click();
    expect(play.mock.calls[0][0].detail.id).toBe(9);
  });
});
