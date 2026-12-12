import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { CollectionElement } from "@/lib/types";
import LibraryShelf from "./LibraryShelf.svelte";
import RecordShelf from "./RecordShelf.svelte";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: () => ({ destroy() {} }) }));
vi.mock("@/store/startProcessMap", () => ({ startingGameIds: writable(new Set()) }));

const games = Array.from({ length: 500 }, (_, i) => ({
  id: i + 1, gamename: "作品" + (i + 1), brandname: "ブランド",
  playStatus: 2, totalPlayTimeSeconds: 0, exePath: i ? "game.exe" : "", thumbnail: "",
} as CollectionElement));

let component: LibraryShelf | RecordShelf;
afterEach(() => component?.$destroy());

it("表紙とリストで表示範囲だけを描き、検索後は古い行に空白を残さない", async () => {
  const setVirtualHeight = vi.fn();
  const shelf = new LibraryShelf({
    target: document.body,
    props: {
      games, list: false, setVirtualHeight, contentsWidth: writable(800),
      contentsScrollY: writable(4200), containerHeight: writable(640),
    },
  });
  component = shelf;
  expect(document.querySelectorAll("article").length).toBeLessThan(30);
  shelf.$set({ list: true });
  await tick();
  expect(setVirtualHeight).toHaveBeenLastCalledWith(42000);
  expect(document.querySelector("article small")?.textContent).toBe("クリア済み0分");
  shelf.$set({ games: games.slice(0, 1) });
  await tick();
  expect(document.querySelector<HTMLElement>(".shelf")?.style.top).toBe("0px");
  expect(document.querySelector("strong")?.textContent).toBe("作品1");
});

it("起動先のない作品は詳細だけを表示し、選択後は対象のゲームだけを起動する", async () => {
  const picks = new RecordShelf({
    target: document.body,
    props: { games: games.slice(0, 2), shortcutId: 1, startingIds: new Set([2]) },
  });
  component = picks;
  const play = vi.fn();
  picks.$on("play", e => play(e.detail.id));
  expect(document.querySelector(".play")).toBeNull();
  document.querySelector<HTMLButtonElement>('[aria-label="前の作品"]')!.click();
  await tick();
  expect(document.querySelector("h1")?.textContent).toBe("作品2");
  expect(document.querySelector<HTMLButtonElement>(".play")?.disabled).toBe(true);
  picks.$set({ startingIds: new Set() });
  await tick();
  document.querySelector<HTMLButtonElement>(".play")!.click();
  expect(play).toHaveBeenCalledWith(2);
});
