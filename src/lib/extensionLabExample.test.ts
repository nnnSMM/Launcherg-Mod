import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { labExtensionPack as exampleExtensionPack } from "./extensionLabExample";
import { extensionMarkup } from "./extensionRuntime";

function sample(route: string, state: unknown = null) {
  let html = "", onEvent!: (event: any) => Promise<void>;
  const library = Array.from({length:300}, (_, index) => ({
    id:index+1, title:`作品 ${index+1} ${"長い作品名".repeat(30)}`, brand:"ブランド", playSeconds:0, status:0, liked:false, launchable:false,
  }));
  const app = {
    data:{route, library, loading:false, error:null}, state,
    escape:(value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    render:(value: string) => { html = value; },
    onData:vi.fn(), onEvent:(handler: typeof onEvent) => { onEvent = handler; },
    call:vi.fn().mockResolvedValue([]),
  };
  runInNewContext(exampleExtensionPack.extension!.javascript, {app});
  return {
    app, view:() => extensionMarkup(html),
    event:(name: string, id = "", extra = {}) => onEvent({type:"click", name, id, token:"gesture", ...extra}),
  };
}

describe("サンプルの大量作品表示", () => {
  it("状態編集をページ分割し、ページ間の選択を一括適用する", async () => {
    const screen = sample("/settings/play-status");
    expect(screen.view().querySelectorAll(".row")).toHaveLength(12);
    await screen.event("check", "1", {type:"change", checked:true});
    await screen.event("next");
    expect(screen.view().querySelector('[data-event="check"]')?.getAttribute("data-id")).toBe("13");
    await screen.event("check", "13", {type:"change", checked:true});
    await screen.event("apply");
    expect(screen.app.call).toHaveBeenCalledWith("library.update", {ids:[1,13], status:1}, "gesture");
    expect(screen.view().querySelector('[data-event="apply"]')?.textContent).toBe("0作品に適用");
  });

  it("次に遊ぶの後半を操作でき、並べ替えはリスト全体の位置で判定する", async () => {
    const screen = sample("/demo", {queue:Array.from({length:300},(_,index)=>index+1), goalHours:100,notes:{7:"メモ"}});
    expect(screen.view().querySelectorAll(".queue-item")).toHaveLength(12);
    expect(screen.view().querySelector('[data-event="up"]')?.hasAttribute("disabled")).toBe(true);
    await screen.event("queue-next");
    expect(screen.view().querySelector('.queue-item [data-event="select"]')?.getAttribute("data-id")).toBe("13");
    expect(screen.view().querySelector('[data-event="up"]')?.hasAttribute("disabled")).toBe(false);
    await screen.event("up", "13");
    const moved = screen.app.call.mock.calls.find(call=>call[0]==="state.save")!;
    expect(moved[1]).toMatchObject({goalHours:100,notes:{7:"メモ"}});
    expect(moved[1].queue.slice(10,14)).toEqual([11,13,12,14]);
    for (let page = 2; page < 25; page++) await screen.event("queue-next");
    expect(screen.view().querySelector('.queue-item [data-event="select"]')?.textContent).toMatch(/^289\./);
    expect([...screen.view().querySelectorAll('[data-event="down"]')].at(-1)?.hasAttribute("disabled")).toBe(true);
  });

  it("追加・取り外しを拡張固有JSONで保存し、保存失敗で表示と他の独自情報を失わない", async () => {
    const screen = sample("/demo", {goalHours:42,notes:{7:"独自メモ"},tags:["休日"]});
    await screen.event("queue", "7");
    expect(screen.app.call).toHaveBeenCalledWith("state.save", {goalHours:42,notes:{7:"独自メモ"},tags:["休日"],queue:[7]}, "gesture");
    expect(screen.view().querySelectorAll(".queue-item")).toHaveLength(1);
    screen.app.call.mockRejectedValueOnce(new Error("保存失敗"));
    await screen.event("queue", "7");
    expect(screen.view().querySelectorAll(".queue-item")).toHaveLength(1);
    expect(screen.view().textContent).toContain("保存失敗");
    await screen.event("queue", "7");
    expect(screen.view().querySelectorAll(".queue-item")).toHaveLength(0);
    const restored = sample("/demo", {queue:[7],goalHours:42,notes:{7:"独自メモ"}});
    expect(restored.view().querySelectorAll(".queue-item")).toHaveLength(1);
  });

  it("保存中の重複書込で独自データを上書きせず、完了後に追加を再開できる", async () => {
    const screen = sample("/demo");
    let complete!: () => void;
    screen.app.call.mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;}));
    const first = screen.event("queue", "1");
    await screen.event("queue", "2");
    expect(screen.app.call.mock.calls.filter(call=>call[0]==="state.save")).toHaveLength(1);
    complete(); await first;
    await screen.event("queue", "2");
    expect(screen.app.call).toHaveBeenLastCalledWith("state.save", {goalHours:100,notes:{},queue:[1,2]}, "gesture");
  });

  it("100件を超える選択の適用を無効にし、減らせば操作を再開できる", async () => {
    const screen = sample("/settings/play-status");
    for (let id = 1; id <= 101; id++) await screen.event("check", String(id), {type:"change", checked:true});
    expect(screen.view().querySelector('[data-event="apply"]')?.hasAttribute("disabled")).toBe(true);
    expect(screen.view().textContent).toContain("100作品まで");
    await screen.event("check", "101", {type:"change", checked:false});
    expect(screen.view().querySelector('[data-event="apply"]')?.hasAttribute("disabled")).toBe(false);
  });
});
