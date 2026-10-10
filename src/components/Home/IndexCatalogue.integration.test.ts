import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import IndexCatalogue from "./IndexCatalogue.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("@/store/startProcessMap", () => ({ startingGameIds: writable(new Set()) }));
vi.mock("svelte-spa-router", () => ({ link: (node: HTMLAnchorElement) => {
  node.setAttribute("href", `#${node.getAttribute("href")}`);
  return { destroy() {} };
} }));
const game: CollectionElement = {
  id: 7, gamename: "作品", gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-10", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: null, likeAt: null, playStatus: 0, totalPlayTimeSeconds: 0,
  registeredAt: "2026-10-10T00:00:00Z", exePath: "C:\\game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-10",
};
let component: IndexCatalogue;
afterEach(() => component?.$destroy());
describe("Index目録の絞り込みとレスポンシブ表示", () => {
  it("同じ位置の作品を入れ替え、一列に変えてもhashリンクと起動IDが一致する", async () => {
    const elements = writable([game, { ...game, id: 8 }]);
    const width = writable(1200);
    component = new IndexCatalogue({ target: document.body, props: { elements, setVirtualHeight: vi.fn(), contentsWidth: width, contentsScrollY: writable(0), containerHeight: writable(600) } });
    const previous = document.querySelector("a");
    elements.set([{ ...game, id: 9 }]);
    width.set(288);
    await tick();
    expect(document.querySelector("a")).not.toBe(previous);
    expect(document.querySelector("a")?.getAttribute("href")).toMatch(/^#\/works\/9\?/);
    const play = vi.fn();
    component.$on("play", play);
    document.querySelector("button")!.click();
    expect(play.mock.calls[0][0].detail.id).toBe(9);
  });
});
