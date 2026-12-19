import { afterEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { tick } from "svelte";
import { recentlyPlayedGames } from "@/components/Home/libraryCollection";
import { query } from "@/store/query";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import { clearLibraryFilters, currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
vi.mock("@tauri-apps/api/core",()=>({convertFileSrc:(path:string)=>path}));
vi.mock("svelte-spa-router",()=>({push:vi.fn(),link:()=>({destroy(){}})}));
vi.mock("@/lib/command",()=>({commandGetAppSetting:vi.fn()}));
vi.mock("@/store/startProcessMap",()=>({launchGame:vi.fn(),startingGameIds:writable(new Set())}));
vi.mock("@/store/sidebarCollectionElements",()=>{
  const games=[1,2].map(id=>({id,gamename:`作品${id}`,gamenameRuby:`さくひん${id}`,brandname:"ブランド",brandnameRuby:"ぶらんど",sellday:"2026-10-10",exePath:"game.exe",lnkPath:"",thumbnail:"",playStatus:id===2?1:0,totalPlayTimeSeconds:0,lastPlayAt:null}));
  const store=writable(games);
  return {sidebarCollectionElements:{...store,value:()=>get(store),loading:writable(false),error:writable(null),load:vi.fn(),shown:writable([{label:"stale",elements:[games[0]]}])}};
});
import Home from "./Home.svelte";
let component:Home|undefined;
afterEach(()=>{component?.$destroy();component=undefined;vi.useRealTimers();});
it("最近の10件は同時刻なら一覧順、無効な日時が混じっても従来の並びを保つ", () => {
  const base = get(sidebarCollectionElements)[0];
  const games = Array.from({ length: 30 }, (_, id) => ({
    ...base, id, lastPlayAt: id % 5 ? `2026-01-0${id % 3 + 1}` : null,
  }));
  expect(recentlyPlayedGames(games).map(game => game.id)).toEqual([2, 8, 11, 14, 17, 23, 26, 29, 1, 4]);
  games[4].lastPlayAt = "invalid";
  const expected = games.filter(game => game.lastPlayAt)
    .sort((a, b) => Date.parse(b.lastPlayAt!) - Date.parse(a.lastPlayAt!)).slice(0, 10);
  expect(recentlyPlayedGames(games)).toEqual(expected);
  expect(recentlyPlayedGames([])).toEqual([]);
});

it("0件に絞り込んでもメニューを閉じるまで最近のプレイを残し、件数はすぐ更新する", async () => {
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
  const { shown } = sidebarCollectionElements;
  const initial = get(shown);
  const search = get(query);
  const active = get(currentAttributes).filter(attr => attr.enabled).map(attr => attr.key);
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  try {
    clearLibraryFilters();
    const game = { ...initial[0].elements[0], lastPlayAt: "2026-05-01T12:00:00+09:00" };
    shown.set([{ label: "", elements: [game] }]);
    component = new Home({ target: document.body });
    await tick();
    const recent = document.querySelector(".recent");
    expect(recent).toBeTruthy();
    button('[aria-label="絞り込み"]').click();
    await vi.waitFor(() => expect(document.querySelector(".states button")).toBeTruthy());
    button(".states button:nth-child(2)").click();
    shown.set([]);
    await tick();
    expect(button(".filter-footer .done").textContent).toContain("0本を表示");
    expect(document.querySelector(".recent")).toBe(recent);
    button(".filter-footer .done").click();
    await tick();
    expect(document.querySelector(".recent")).toBeNull();
    expect(document.querySelector(".empty")).toBeTruthy();
    button(".conditions .clear").click();
    shown.set([{ label: "", elements: [game] }]);
    await tick();
    expect(document.querySelector(".recent")).toBeTruthy();
  } finally {
    shown.set(initial);
    clearLibraryFilters();
    active.forEach(toggleAttribute);
    query.set(search);
    vi.unstubAllGlobals();
  }
});

describe("Sidebarを持たないSessionライブラリ",()=>{
  it("独立して一覧を検索・クリア・並べ替え・状態絞り込みする",async()=>{
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__",false);vi.useFakeTimers();query.set("");currentSortOrder.set("gamename-asc");
    for (const attribute of get(currentAttributes)) if (attribute.enabled) toggleAttribute(attribute.key);
    component=new Home({target:document.body,props:{collectionLayout:true}});await tick();
    const posters=()=>document.querySelectorAll(".session-poster");expect(posters()).toHaveLength(2);
    const input=document.querySelector("input")!;input.value="作品2";input.dispatchEvent(new Event("input",{bubbles:true}));await vi.advanceTimersByTimeAsync(200);await tick();
    expect(posters()).toHaveLength(1);expect(posters()[0].textContent).toContain("作品2");
    document.querySelector<HTMLButtonElement>('[aria-label="検索文字列をクリア"]')!.click();await vi.advanceTimersByTimeAsync(200);await tick();expect(posters()).toHaveLength(2);
    currentSortOrder.set("gamename-desc");await tick();expect(posters()[0].textContent).toContain("作品2");
    toggleAttribute("playing");await tick();expect(posters()).toHaveLength(1);expect(posters()[0].textContent).toContain("作品2");
  });
});
