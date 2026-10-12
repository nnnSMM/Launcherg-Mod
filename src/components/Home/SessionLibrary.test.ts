import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import SessionLibrary from "./SessionLibrary.svelte";
import { query } from "@/store/query";
import { currentAttributes, toggleAttribute } from "@/store/viewSettings";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: (node: HTMLAnchorElement) => {
  node.setAttribute("href", `#${node.getAttribute("href")}`);
  return { destroy() {} };
} }));
const game = (id: number): CollectionElement => ({
  id, gamename: `作品${id}`, gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど", sellday: "2026-10-10", isNukige: false,
  installAt: null, firstPlayAt: null, lastPlayAt: null, likeAt: null, playStatus: 0, totalPlayTimeSeconds: 0,
  registeredAt: "2026-10-10", exePath: "game.exe", lnkPath: "", icon: "", thumbnail: "cover.png", thumbnailWidth: 600, thumbnailHeight: 800, updatedAt: "2026-10-10",
});
let component: SessionLibrary;
beforeEach(() => {
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
  query.set("");
  for (const attribute of get(currentAttributes)) if (attribute.enabled) toggleAttribute(attribute.key);
});
afterEach(() => { component?.$destroy(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const mount = (collection: CollectionElement[]) => {
  component = new SessionLibrary({ target: document.body, props: { collection, elements: collection, recent: [], startingIds: new Set() } });
};

describe("Sessionの標準作品一覧", () => {
  it("画像は詳細リンクになり、下部は最新のプレイ作品を保持して起動できる", async () => {
    const collection = [{...game(1), lastPlayAt:"2026-10-10"}, {...game(2), lastPlayAt:"2026-10-12"}, { ...game(3), exePath: "", lastPlayAt:"invalid" }];
    mount(collection);
    const play = vi.fn(); component.$on("play", play);
    const cover = document.querySelector<HTMLAnchorElement>('[aria-label="作品1の詳細を開く"]')!;
    expect(cover.tagName).toBe("A");
    expect(cover.getAttribute("href")).toMatch(/^#\/works\/1\?/);
    expect(document.querySelector(".session-selected-label")).toBeNull();
    cover.click(); await tick();
    expect([...document.querySelectorAll<HTMLAnchorElement>(".session-player a")].every(anchor => anchor.getAttribute("href")?.startsWith("#/works/2?"))).toBe(true);
    document.querySelector<HTMLButtonElement>(".session-primary-play")!.click();
    expect(play.mock.calls[0][0].detail.id).toBe(2);
    component.$set({ startingIds: new Set([2]) }); await tick();
    expect(document.querySelector<HTMLButtonElement>(".session-primary-play")!.disabled).toBe(true);
    component.$set({ collection: [...collection.slice(0,2), {...collection[2],lastPlayAt:"2026-10-13"}] }); await tick();
    expect(document.querySelector<HTMLButtonElement>(".session-primary-play")!.disabled).toBe(true);
    expect(document.querySelector(".session-player")?.textContent).toContain("実行ファイルを登録");
    expect(document.querySelector("a button")).toBeNull();
  });
  it("絞り込みで最新作が隠れても下部を変えず、履歴がなければ作品を捏造しない", async () => {
    const collection = [{...game(1), lastPlayAt:"2026-10-10"}, {...game(2), lastPlayAt:"2026-10-12"}];
    mount(collection);
    component.$set({elements:[collection[0]],recent:[collection[0]]}); await tick();
    expect(document.querySelector(".session-poster h2")?.textContent).toBe("作品1");
    expect(document.querySelector(".session-player h2")?.textContent).toBe("作品2");
    component.$set({collection:collection.map(element => ({...element,lastPlayAt:null}))}); await tick();
    expect(document.querySelector(".session-player")?.textContent).toContain("まだプレイ記録がありません");
    expect(document.querySelector(".session-player h2")).toBeNull();
  });
  it("標準一覧に専用保存リストを持たず、既存の最近遊んだ作品と検索を表示する", async () => {
    const collection = [game(1), game(2)]; mount(collection);
    expect(document.body.textContent).not.toContain("次に遊ぶ");
    expect(document.querySelector(".session-queue")).toBeNull();
    component.$set({recent:[collection[1]]}); await tick();
    [...document.querySelectorAll<HTMLButtonElement>(".session-browse-modes button")][1].click(); await tick();
    expect(document.querySelector(".session-poster h2")?.textContent).toBe("作品2");
    [...document.querySelectorAll<HTMLButtonElement>(".session-browse-modes button")][0].click(); await tick();
    component.$set({ elements: [collection[0]] }); await tick();
    expect(document.querySelectorAll(".session-poster")).toHaveLength(1);
    expect(document.querySelector(".session-poster h2")?.textContent).toBe("作品1");
  });
  it("大量一覧を24件に制限し、末尾ページと絞り込み後の先頭を表示する", async () => {
    const collection = Array.from({ length: 50 }, (_, index) => game(index + 1)); mount(collection);
    const next = () => [...document.querySelectorAll<HTMLButtonElement>(".session-pagination button")][1];
    expect(document.querySelectorAll(".session-poster")).toHaveLength(24);
    // jsdom has no native scrolling implementation.
    Object.defineProperty(document.querySelector(".session-collection"), "scrollTo", { value: vi.fn() });
    next().click(); await tick(); next().click(); await tick();
    expect(document.querySelectorAll(".session-poster")).toHaveLength(2);
    expect(document.querySelector(".session-poster h2 a")?.getAttribute("href")).toMatch(/^#\/works\/49\?/);
    component.$set({ elements: [collection[4]] }); await tick();
    expect(document.querySelector(".session-poster h2 a")?.getAttribute("href")).toMatch(/^#\/works\/5\?/);
    expect(document.querySelector(".session-pagination")?.textContent).toContain("1 / 1");
  });
});
