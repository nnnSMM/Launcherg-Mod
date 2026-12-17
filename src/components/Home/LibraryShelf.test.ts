import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import type { CollectionElement } from "@/lib/types";
import LibraryShelf from "./LibraryShelf.svelte";
import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
import { query } from "@/store/query";
import LibraryToolbar from "./LibraryToolbar.svelte";
import RecentGames from "./RecentGames.svelte";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("svelte-spa-router", () => ({ link: () => ({ destroy() {} }) }));
vi.mock("@/store/startProcessMap", () => ({ startingGameIds: writable(new Set()) }));

const games = Array.from({ length: 500 }, (_, i) => ({
  id: i + 1, gamename: "作品" + (i + 1), brandname: "ブランド",
  playStatus: 2, totalPlayTimeSeconds: 0, exePath: i ? "game.exe" : "", thumbnail: "",
} as CollectionElement));

let component: LibraryShelf | RecentGames | LibraryToolbar;
afterEach(() => component?.$destroy());

it("絞り込みの条件を続けて選べてリセット後も検索とお気に入りは維持する", async () => {
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  const active = () => get(currentAttributes).filter(item => item.enabled).map(item => item.key);
  const before = active();
  const search = get(query);
  try {
    before.forEach(toggleAttribute);
    query.set("作品");
    toggleAttribute("like");
    component = new LibraryToolbar({ target: document.body, props: { count: 12, list: false } });
    button('[aria-label="絞り込み"]').click();
    await vi.waitFor(() => expect(document.activeElement).toBe(button(".states button")));
    button(".states button").click();
    button(".states button:nth-child(2)").click();
    button(".filters .option:last-of-type").click();
    await tick();
    expect(active()).toEqual(["playing", "like", "exist_path"]);
    button(".filter-footer button").focus();
    button(".filter-footer button").click();
    await tick();
    expect(active()).toEqual(["like"]);
    expect(get(query)).toBe("作品");
    expect(document.activeElement).toBe(button(".done"));
    button(".done").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(document.activeElement).toBe(button('[aria-label="絞り込み"]'));
    expect(document.querySelector(".filters")).toBeNull();
  } finally {
    active().forEach(toggleAttribute);
    before.forEach(toggleAttribute);
    query.set(search);
  }
});

it("日付の並べ替えは新しい順で開き、古い順を明示して別の年月にも引き継げる", async () => {
  const order = get(currentSortOrder);
  const choose = async (label: string) => {
    document.querySelector<HTMLButtonElement>('[aria-label="ゲームの並べ替え"]')!.click();
    await tick();
    Array.from(document.querySelectorAll<HTMLButtonElement>(".sort-menu button"))
      .find(button => button.textContent?.trim() === label)!.click();
    await tick();
  };
  try {
    currentSortOrder.set("gamename-asc");
    component = new LibraryToolbar({ target: document.body, props: { count: 12, list: false } });
    await choose("発売年");
    expect(get(currentSortOrder)).toBe("sellyear-desc");
    await choose("古い順");
    expect(get(currentSortOrder)).toBe("sellyear-asc");
    await choose("登録した年");
    expect(get(currentSortOrder)).toBe("registered-asc");
  } finally {
    currentSortOrder.set(order);
  }
});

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
  expect(setVirtualHeight).toHaveBeenLastCalledWith(41000);
  expect(document.querySelector("article small")?.textContent).toBe("クリア済み0分");
  shelf.$set({ games: games.slice(0, 1) });
  await tick();
  expect(document.querySelector<HTMLElement>(".shelf")?.style.top).toBe("0px");
  expect(document.querySelector("strong")?.textContent).toBe("作品1");
});

it("表示形式と列数を変えても同じ作品の行を表示し、通常のスクロールには干渉しない", async () => {
  const contentsScrollY = writable(0);
  const contentsWidth = writable(800);
  const contentsScrollTo = vi.fn((y: number) => contentsScrollY.set(y));
  const shelf = new LibraryShelf({
    target: document.body,
    props: {
      games, list: false, setVirtualHeight: vi.fn(), contentsWidth,
      contentsScrollY, contentsScrollTo, containerHeight: writable(640),
    },
  });
  component = shelf;
  contentsScrollY.set(285 * 10); // 3列の11行目、作品31から
  await tick();
  expect(contentsScrollTo).not.toHaveBeenCalled();
  shelf.$set({ list: true });
  await tick();
  await tick();
  expect(contentsScrollTo).toHaveBeenLastCalledWith(82 * 30);
  expect(document.querySelector(".played")?.textContent).toBe("—");
  shelf.$set({ list: false });
  await tick();
  await tick();
  expect(contentsScrollTo).toHaveBeenLastCalledWith(285 * 10);
  contentsWidth.set(960); // 4列の8行目、作品31は3列目になる
  await tick();
  await tick();
  expect(contentsScrollTo).toHaveBeenLastCalledWith(263 * 7);
  contentsWidth.set(800);
  await tick();
  await tick();
  expect(contentsScrollTo).toHaveBeenLastCalledWith(285 * 10);
  contentsScrollY.set(285 * 12);
  await tick();
  contentsWidth.set(960);
  await tick();
  await tick();
  expect(contentsScrollTo).toHaveBeenLastCalledWith(263 * 9);
});

it("最近の各作品は選択操作なしで直接起動でき、起動先未設定なら詳細だけを表示する", async () => {
  const picks = new RecentGames({
    target: document.body,
    props: { games: games.slice(0, 2), shortcutId: 1, startingIds: new Set([2]) },
  });
  component = picks;
  const play = vi.fn();
  picks.$on("play", e => play(e.detail.id));
  const cards = document.querySelectorAll(".recent article");
  expect(cards[0].querySelector("button")).toBeNull();
  expect(cards[0].querySelector("a strong")?.textContent).toBe("作品1");
  expect(cards[1].querySelector("button")?.disabled).toBe(true);
  picks.$set({ startingIds: new Set() });
  await tick();
  cards[1].querySelector("button")!.click();
  expect(play).toHaveBeenCalledWith(2);
});

it("最近のプレイはドラッグで送り、離した位置での起動を防ぎ、通常クリックは維持する", async () => {
  const picks = new RecentGames({
    target: document.body,
    props: { games: games.slice(0, 10), shortcutId: null, startingIds: new Set() },
  });
  component = picks;
  const play = vi.fn();
  picks.$on("play", e => play(e.detail.id));
  const row = document.querySelector<HTMLElement>(".recent")!;
  const launch = row.querySelector("button")!;
  const scrollTo = vi.fn((value?: ScrollToOptions | number) => {
    row.scrollLeft = typeof value === "number" ? value : value?.left ?? 0;
  });
  row.scrollTo = scrollTo;
  launch.setPointerCapture = vi.fn();
  function pointer(type: string, x: number) {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, detail: 1, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
    launch.dispatchEvent(event);
  }
  pointer("pointerdown", 200);
  pointer("pointermove", 90);
  expect(row.scrollLeft).toBe(110);
  pointer("pointerup", 90);
  pointer("click", 90);
  expect(row.scrollLeft).toBeGreaterThan(0);
  expect(play).not.toHaveBeenCalled();

  pointer("pointerdown", 90);
  pointer("pointermove", 92);
  pointer("pointerup", 92);
  pointer("click", 92);
  expect(play).toHaveBeenCalledWith(2);
  expect(scrollTo).toHaveBeenCalledOnce();
  row.scrollLeft = 0;
  const next = document.querySelector<HTMLButtonElement>('[aria-label="次の作品"]')!;
  next.click();
  const step = row.scrollLeft;
  next.click();
  expect(step).toBeGreaterThan(0);
  expect(row.scrollLeft).toBeCloseTo(step * 2);
});

it.each(["絞り込み", "ゲームの並べ替え"])("%s をキーボードで開き、候補間を移動して元のボタンへ戻れる", async label => {
  component = new LibraryToolbar({ target: document.body, props: { count: 12, list: false } });
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!;
  const key = (name: string) => document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  );
  trigger.focus();
  key("Enter");
  await vi.waitFor(() => expect(document.activeElement?.closest(".glass-menu-surface")).toBeTruthy());
  const buttons = document.querySelectorAll(".glass-menu-surface button");
  expect(document.activeElement).toBe(buttons[0]);
  key("ArrowDown");
  expect(document.activeElement).toBe(buttons[1]);
  key("Escape");
  await tick();
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector(".glass-menu-surface")).toBeNull();
});

it("表紙では列数に合わせて移動し、リストでは一行ずつ移動する", async () => {
  const shelf = new LibraryShelf({
    target: document.body,
    props: {
      games, list: false, setVirtualHeight: vi.fn(), contentsWidth: writable(800),
      contentsScrollY: writable(0), containerHeight: writable(640),
    },
  });
  component = shelf;
  const key = (key: string) => document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  const links = document.querySelectorAll<HTMLAnchorElement>(".shelf a");
  links[0].focus();
  key("ArrowDown");
  expect(document.activeElement).toBe(links[3]);
  key("ArrowRight");
  expect(document.activeElement).toBe(links[4]);
  shelf.$set({ list: true });
  await tick();
  key("ArrowUp");
  expect(document.activeElement).toBe(links[3]);
});

it("初回読み込み時の表紙と実データで列数と行高が変わらない", async () => {
  const shelf = new LibraryShelf({
    target: document.body,
    props: {
      games: [], loading: true, list: false, setVirtualHeight: vi.fn(), contentsWidth: writable(800),
      contentsScrollY: writable(0), containerHeight: writable(640),
    },
  });
  component = shelf;
  const grid = document.querySelector<HTMLElement>(".shelf")!;
  const style = grid.style.cssText;
  expect(grid.querySelectorAll(".placeholder")).toHaveLength(6);
  shelf.$set({ loading: false, games: [{ ...games[0], gamename: "𠮷野" }] });
  await tick();
  expect(grid.style.cssText).toEqual(style);
  expect(grid.querySelector(".placeholder")).toBeNull();
  expect(grid.querySelector(".fallback")?.textContent).toBe("𠮷");
});

it("メニューを開く途中で Esc を押しても後からフォーカスが移らない", async () => {
  component = new LibraryToolbar({ target: document.body, props: { count: 12, list: false } });
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="絞り込み"]')!;
  trigger.focus();
  trigger.click();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await tick();
  await tick();
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector(".glass-menu-surface")).toBeNull();
});
