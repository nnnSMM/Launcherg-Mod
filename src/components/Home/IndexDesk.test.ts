import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import IndexDesk from "./IndexDesk.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: (node: HTMLAnchorElement) => {
  node.setAttribute("href", `#${node.getAttribute("href")}`);
  return { destroy() {} };
} }));
const game: CollectionElement = {
  id: 7, gamename: "作品", gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-10", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: "2026-10-10T00:00:00Z", likeAt: null, playStatus: 1, totalPlayTimeSeconds: 3600,
  registeredAt: "2026-10-10T00:00:00Z", exePath: "C:\\game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-10",
};
let component: IndexDesk;
afterEach(() => component?.$destroy());
const previewLinks = () => [...document.querySelectorAll<HTMLAnchorElement>(".index-preview a")];

describe("Indexの作品選択", () => {
  it("選択・ショートカット復帰・検索後の復帰で詳細リンクと起動IDを同期する", async () => {
    const next = { ...game, id: 8, gamename: "次の作品" };
    component = new IndexDesk({ target: document.body, props: { featured: game, recent: [game, next], shortcut: true, startingIds: new Set() } });
    const play = vi.fn();
    component.$on("play", play);
    document.querySelector<HTMLButtonElement>('[aria-label="次の作品をプレビュー"]')!.click();
    await tick();
    expect(previewLinks().every(anchor => anchor.getAttribute("href")?.startsWith("#/works/8?"))).toBe(true);
    document.querySelector<HTMLButtonElement>(".index-primary-play")!.click();
    expect(play.mock.calls[0][0].detail.id).toBe(8);
    document.querySelector<HTMLButtonElement>(".index-preview-label button")!.click();
    await tick();
    expect(previewLinks().every(anchor => anchor.getAttribute("href")?.startsWith("#/works/7?"))).toBe(true);
    document.querySelector<HTMLButtonElement>('[aria-label="次の作品をプレビュー"]')!.click();
    await tick();
    component.$set({ recent: [game] });
    await tick();
    expect(previewLinks().every(anchor => anchor.getAttribute("href")?.startsWith("#/works/7?"))).toBe(true);
    expect(document.querySelector("a button")).toBeNull();
  });
  it("10件の直接詳細・起動を保ち、起動中とパスなしの操作を制限する", async () => {
    component = new IndexDesk({ target: document.body, props: { featured: game, recent: Array.from({ length: 10 }, (_, index) => ({ ...game, id: index + 7 })), startingIds: new Set([7]) } });
    expect(document.querySelectorAll(".index-history-detail")).toHaveLength(10);
    expect(document.querySelector<HTMLButtonElement>(".index-primary-play")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[aria-label="作品を起動"]')!.disabled).toBe(true);
    component.$set({ featured: { ...game, exePath: "" }, recent: [], startingIds: new Set() });
    await tick();
    expect(document.querySelector<HTMLButtonElement>(".index-primary-play")!.disabled).toBe(true);
    expect(document.querySelector(".index-path-hint")?.textContent).toContain("実行ファイルを登録");
  });
});
