import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable, type Writable } from "svelte/store";
import { tick } from "svelte";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import { query } from "@/store/query";
import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
import { launchGame } from "@/store/startProcessMap";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core",()=>({convertFileSrc:(path:string)=>path}));
vi.mock("svelte-spa-router",()=>({push:vi.fn(),link:()=>({destroy(){}})}));
vi.mock("@/lib/command",()=>({commandGetAppSetting:vi.fn().mockResolvedValue("1")}));
vi.mock("@/store/startProcessMap",()=>({launchGame:vi.fn(),startingGameIds:writable(new Set())}));
vi.mock("@/store/sidebarCollectionElements",()=>{
  const store=writable<CollectionElement[]>([]);
  return {sidebarCollectionElements:{...store,value:()=>get(store),loading:writable(false),error:writable(null),load:vi.fn()}};
});
import RestoredLibrary from "./RestoredLibrary.svelte";
const games=[1,2,3].map(id=>({id,gamename:`作品${id}`,gamenameRuby:`さくひん${id}`,brandname:"ブランド",brandnameRuby:"ぶらんど",sellday:"2026-10-10",exePath:"game.exe",lnkPath:"",thumbnail:"",playStatus:id===2?1:0,totalPlayTimeSeconds:3600,lastPlayAt:id===1?"2026-10-01T12:00:00":id===2?"2026-10-09T12:00:00":"invalid"} as CollectionElement));
let component:RestoredLibrary|undefined;
const collectionStore=sidebarCollectionElements as unknown as Writable<CollectionElement[]>;
beforeEach(()=>{
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__",false);
  vi.stubGlobal("ResizeObserver",class {observe(){} disconnect(){}});
  vi.useFakeTimers();query.set("");currentSortOrder.set("gamename-asc");
  for(const attribute of get(currentAttributes)) if(attribute.enabled) toggleAttribute(attribute.key);
  collectionStore.set(games);vi.mocked(launchGame).mockClear();
});
afterEach(()=>{component?.$destroy();component=undefined;document.body.replaceChildren();vi.useRealTimers();vi.unstubAllGlobals();});
describe("Folioホームの最後にプレイした作品",()=>{
  it("全コレクションから有効な最終プレイ日を選び、検索・状態絞り込みに影響されず更新と起動を反映する",async()=>{
    component=new RestoredLibrary({target:document.body,props:{layout:"atelier",folio:true}});await tick();
    const player=()=>document.querySelector('.session-player')!;
    expect(player().textContent).toContain("作品2");
    expect(document.querySelector('[aria-label="最近の履歴"]')).toBeNull();
    query.set("作品1");await vi.advanceTimersByTimeAsync(200);toggleAttribute("unplayed");await tick();
    expect(player().querySelector('a')?.getAttribute('href')).toContain('/works/2');
    collectionStore.set(games.map(game=>game.id===3 ? {...game,lastPlayAt:"2026-10-11T12:00:00"} : game));await tick();
    expect(player().textContent).toContain("作品3");
    player().querySelector<HTMLButtonElement>('button')!.click();await tick();
    expect(launchGame).toHaveBeenCalledWith(3,false);
  });
  it("未プレイ作品と無効な日付だけでは起動対象を作らない",async()=>{
    collectionStore.set([{...games[0],lastPlayAt:null},games[2]]);
    component=new RestoredLibrary({target:document.body,props:{layout:"atelier",folio:true}});await tick();
    expect(document.querySelector('.session-player')?.textContent).toContain("まだプレイ記録がありません");
    expect(document.querySelector('.session-primary-play')).toBeNull();
  });
});

describe.each([{layout:"orbit",folio:false},{layout:"atelier",folio:true}] as const)("$layout ホームの絞り込み", props=>{
  it("すべての条件を表示し、選択と解除ができる",async()=>{
    collectionStore.set(games.map(game=>({...game,lastPlayAt:null})));
    component=new RestoredLibrary({target:document.body,props});await tick();
    const group=document.querySelector('[aria-label="ライブラリの絞り込み"]')!;
    const buttons=Array.from(group.querySelectorAll('button'));
    expect(buttons.map(button=>button.textContent?.trim())).toEqual(["未プレイ","プレイ中","クリア済み","中断","抜きゲー","非抜きゲー","お気に入り","パスが存在"]);
    buttons[2].click();await tick();
    expect(buttons[2].getAttribute('aria-pressed')).toBe('true');
    expect(get(currentAttributes).find(attribute=>attribute.key==='cleared')?.enabled).toBe(true);
    group.querySelector<HTMLButtonElement>('.clear-filters')!.click();await tick();
    expect(buttons[2].getAttribute('aria-pressed')).toBe('false');
  });
});
