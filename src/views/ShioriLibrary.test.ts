import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { tick } from "svelte";
import type { CollectionElement } from "@/lib/types";
import { query } from "@/store/query";
import { currentAttributes, toggleAttribute } from "@/store/viewSettings";
import { launchGame } from "@/store/startProcessMap";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import ShioriLibrary from "./ShioriLibrary.svelte";

vi.mock("@tauri-apps/api/core", () => ({convertFileSrc:(path:string)=>path}));
vi.mock("svelte-spa-router", () => ({link:()=>({destroy(){}})}));
const startingGameIds = await vi.hoisted(async () => {
  const {writable} = await import("svelte/store");
  return writable(new Set<number>());
});
vi.mock("@/store/startProcessMap", () => ({startingGameIds,launchGame:vi.fn().mockResolvedValue(undefined)}));
vi.mock("@/store/sidebarCollectionElements", async () => {
  const {writable,get} = await import("svelte/store");
  const data = writable<CollectionElement[]>([]);
  return {sidebarCollectionElements:{...data,value:()=>get(data),loading:writable(false),error:writable<string|null>(null),load:vi.fn().mockResolvedValue([])}};
});
const game = (id:number): CollectionElement => ({
  id,gamename:`作品${id}`,gamenameRuby:"さくひん",brandname:"ブランド",brandnameRuby:"ぶらんど",sellday:"2026-10-10",isNukige:false,
  installAt:null,firstPlayAt:null,lastPlayAt:null,likeAt:null,playStatus:0,totalPlayTimeSeconds:0,
  registeredAt:"2026-10-10",exePath:"game.exe",lnkPath:"",icon:"",thumbnail:"cover.png",thumbnailWidth:600,thumbnailHeight:800,updatedAt:"2026-10-10",
});
let component: ShioriLibrary | undefined;
const collection = sidebarCollectionElements as typeof sidebarCollectionElements & ReturnType<typeof writable<CollectionElement[]>>;
const loading = sidebarCollectionElements.loading as ReturnType<typeof writable<boolean>>;
const failure = sidebarCollectionElements.error as ReturnType<typeof writable<string|null>>;
const mount = (elements:CollectionElement[]) => { collection.set(elements); component = new ShioriLibrary({target:document.body}); };
beforeEach(() => {
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__",false);
  query.set(""); startingGameIds.set(new Set()); loading.set(false);failure.set(null);
  for (const attribute of get(currentAttributes)) if (attribute.enabled) toggleAttribute(attribute.key);
});
afterEach(() => { component?.$destroy();component=undefined; });

describe("Shioriの作品棚の操作", () => {
  it("検索しても再開作品を変えず、表紙リンクと起動操作を分離する", async () => {
    mount([{...game(1),lastPlayAt:"2026-10-10"},{...game(2),lastPlayAt:"2026-10-12"}]);
    expect(document.querySelector(".shiori-resume h2")?.textContent).toBe("作品2");
    query.set("作品1");
    await vi.waitFor(() => expect(document.querySelectorAll(".shiori-artwork")).toHaveLength(1));
    expect(document.querySelector(".shiori-resume h2")?.textContent).toBe("作品2");
    expect(document.querySelector(".shiori-artwork-image")?.tagName).toBe("A");
    expect(document.querySelector("a button")).toBeNull();
    document.querySelector<HTMLButtonElement>(".shiori-resume .shiori-play")!.click();
    expect(launchGame).toHaveBeenCalledWith(2,false);
    startingGameIds.set(new Set([2]));await tick();
    expect(document.querySelector<HTMLButtonElement>(".shiori-resume .shiori-play")!.disabled).toBe(true);
    expect(document.querySelector(".shiori-resume .shiori-play")?.textContent).toContain("起動中");
  });
  it("0件から条件解除でき、起動先のない作品には理由と設定リンクを出す", async () => {
    mount([{...game(1),exePath:""}]);
    expect(document.querySelector<HTMLButtonElement>(".shiori-artwork-foot button")!.disabled).toBe(true);
    expect(document.querySelector(".shiori-unavailable")?.textContent).toContain("起動先が未登録");
    expect(document.querySelector(".shiori-unavailable a")?.getAttribute("href")).toContain("/works/1");
    query.set("見つからない作品");
    await vi.waitFor(() => expect(document.querySelector(".shiori-notice")?.textContent).toContain("条件に合う作品がありません"));
    document.querySelector<HTMLButtonElement>(".shiori-notice button")!.click();
    await vi.waitFor(() => expect(document.querySelectorAll(".shiori-artwork")).toHaveLength(1));
    expect(get(query)).toBe("");
  });
  it("初回の追加導線・読み込み形状・取得エラーからの再試行を表示する", async () => {
    const open = vi.fn();window.addEventListener("launcherg-open-import",open);
    mount([]);
    document.querySelector<HTMLButtonElement>(".shiori-notice button")!.click();
    expect(open).toHaveBeenCalledOnce();window.removeEventListener("launcherg-open-import",open);
    loading.set(true);await tick();
    expect(document.querySelectorAll(".shiori-skeleton")).toHaveLength(4);
    loading.set(false);failure.set("読み込みエラー");await tick();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("読み込みエラー");
    const calls = vi.mocked(sidebarCollectionElements.load).mock.calls.length;
    document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    expect(sidebarCollectionElements.load).toHaveBeenCalledTimes(calls+1);
  });
});
