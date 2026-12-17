import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { journalSession } from "@/store/pageSession";
import PlayJournal from "./PlayJournal.svelte";
import type { CollectionElement } from "@/lib/types";

vi.mock("@tauri-apps/api/core",()=>({convertFileSrc:(path:string)=>path}));
vi.mock("svelte-spa-router",()=>({link:()=>({destroy(){}})}));
const elements = [1,2].map(id=>({id,gamename:`Game ${id}`,brandname:"Brand"} as CollectionElement));
const rows = [{collectionElementId:1,playDate:"2024-02-01",playTimeSeconds:3600},{collectionElementId:2,playDate:"2024-02-29",playTimeSeconds:7200}];
let component:PlayJournal;
beforeEach(()=>journalSession.set(null));
afterEach(()=>{component?.$destroy();document.body.innerHTML="";});

describe("プレイ記録のカレンダー操作",()=>{
  it("読み込み中に選んだ日を取得後も保ち、取得中は時間の強弱を表示しない",async()=>{
    component = new PlayJournal({target:document.body,props:{elements,rows,busy:true}});
    const day = document.querySelector<HTMLButtonElement>('button.journal-day');
    const label = day!.getAttribute('aria-label')!.split(' ')[0];
    day!.click();await tick();
    expect(document.querySelectorAll('.journal-day-meter')).toHaveLength(0);
    component.$set({busy:false});await tick();
    expect(document.querySelector('[aria-pressed="true"]')?.getAttribute('aria-label')).toContain(label);
  });
  it("最後の記録を開き、日付の選択から該当作品へ進める。再取得しても選択を保つ",async()=>{
    component = new PlayJournal({target:document.body,props:{elements,rows}});
    const detail = ()=>document.querySelector('.journal-day-detail')!;
    expect(detail().textContent).toContain("2月29日");
    expect(detail().querySelector('a')?.getAttribute('href')).toContain("/works/2");
    (document.querySelector('[aria-label^="2024-02-01"]') as HTMLButtonElement).click();await tick();
    expect(detail().textContent).toContain("Game 1");
    component.$set({rows:[...rows,{collectionElementId:2,playDate:"2024-02-01",playTimeSeconds:1800}]});await tick();
    expect(detail().querySelectorAll('a')).toHaveLength(2);
    expect(document.querySelector('[aria-label^="2024-02-01"]')?.getAttribute('aria-pressed')).toBe("true");
  });
  it("月の移動では月別合計と空表示を更新し、最後の記録へ戻れる",async()=>{
    component = new PlayJournal({target:document.body,props:{elements,rows}});
    (document.querySelector('[aria-label="次の月"]') as HTMLButtonElement).click();await tick();
    expect(document.querySelector('.journal-month-switch h2')?.textContent).toBe("2024年3月");
    expect(document.querySelector('.journal-month-games')?.textContent).toContain("この月のプレイ記録はありません");
    (Array.from(document.querySelectorAll('button')).find(button=>button.textContent==="最後の記録へ")!).click();await tick();
    expect(document.querySelector('.journal-month-switch h2')?.textContent).toBe("2024年2月");
    expect(document.querySelector('.journal-total strong')?.textContent).toBe("3時間");
  });
  it("作品画面から戻って再生成されても月と選択日を保持する",async()=>{
    component = new PlayJournal({target:document.body,props:{elements,rows}});
    (document.querySelector('[aria-label="次の月"]') as HTMLButtonElement).click();await tick();
    (document.querySelector('[aria-label^="2024-03-12"]') as HTMLButtonElement).click();await tick();
    component.$destroy();document.body.innerHTML="";
    component = new PlayJournal({target:document.body,props:{elements:[],rows:[],busy:true}});
    component.$set({elements,rows,busy:false});await tick();
    expect(document.querySelector('.journal-month-switch h2')?.textContent).toBe("2024年3月");
    expect(document.querySelector('[aria-label^="2024-03-12"]')?.getAttribute('aria-pressed')).toBe("true");
  });
  it("読込失敗を空の記録と区別し、再読込イベントを送る",async()=>{
    component = new PlayJournal({target:document.body,props:{elements,rows,error:"取得に失敗"}});
    const retry=vi.fn();component.$on("retry",retry);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("取得に失敗");
    expect(document.querySelector('.journal-total strong')?.textContent).toBe("—");
    expect(document.querySelectorAll('.journal-game')).toHaveLength(0);
    (document.querySelector('[role="alert"] button') as HTMLButtonElement).click();expect(retry).toHaveBeenCalledOnce();
    component.$set({busy:true});await tick();expect((document.querySelector('[role="alert"] button') as HTMLButtonElement).disabled).toBe(true);
  });
});
