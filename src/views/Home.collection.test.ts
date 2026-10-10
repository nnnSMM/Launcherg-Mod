import { afterEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { tick } from "svelte";
import { query } from "@/store/query";
import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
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
