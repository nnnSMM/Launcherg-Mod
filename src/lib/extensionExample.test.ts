import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { exampleExtensionPack } from "./extensionExample";
import { MAX_EXTENSION_CSS, parseDesignPack } from "./designPack";
import { extensionCss, extensionMarkup } from "./extensionRuntime";

function listSample(state: unknown = {}) {
  let html = "", onEvent!: (event: any) => Promise<void>;
  const app = {
    state, data:{route:"/demo", library:Array.from({length:300}, (_, index) => ({id:index+1,title:`作品${index+1} ${"長い名前".repeat(100)}`,brand:"ブランド"}))},
    escape:(value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    render:(value:string) => {html=value;}, onData:vi.fn(),
    onEvent:(handler:typeof onEvent) => {onEvent=handler;}, call:vi.fn().mockResolvedValue(null),
  };
  runInNewContext(exampleExtensionPack.extension.javascript, {app});
  return {app, html:()=>html, view:()=>extensionMarkup(html), event:(name:string,id="",extra={})=>onEvent({type:"click",name,id,token:"gesture",...extra})};
}

describe("Sessionの完全再現サンプル", () => {
  it("次に遊ぶを汎用APIだけで保存し、他の拡張情報と再起動後のリストを保持する", async () => {
    const screen=listSample({notes:{7:"メモ"},tags:["休日"]});
    await screen.event("list-add","7");
    expect(screen.app.call).toHaveBeenCalledWith("state.save",{notes:{7:"メモ"},tags:["休日"],queue:[7]},"gesture");
    expect(screen.view().querySelectorAll(".session-design-list li")).toHaveLength(1);
    const restored=listSample({queue:[7],notes:{7:"メモ"}});
    await restored.event("list-open","7");
    expect(restored.app.call).toHaveBeenCalledWith("work.open",{id:7},"gesture");
    await restored.event("list-remove","7");
    expect(restored.view().querySelectorAll(".session-design-list li")).toHaveLength(0);
    expect(exampleExtensionPack.extension.permissions).not.toContain("queue.write");
  });
  it("保存の失敗・完了待ち・重複追加でリストを壊さない", async () => {
    const screen=listSample({queue:[1],goal:42});
    screen.app.call.mockRejectedValueOnce(new Error("保存失敗"));
    await screen.event("list-remove","1");
    expect(screen.view().querySelectorAll(".session-design-list li")).toHaveLength(1);
    expect(screen.view().textContent).toContain("保存失敗");
    let complete!:()=>void;
    screen.app.call.mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;}));
    const pending=screen.event("list-add","2");
    await screen.event("list-add","3");
    expect(screen.app.call).toHaveBeenCalledTimes(2);
    expect(screen.view().querySelector('[data-event="list-remove"]')?.hasAttribute("disabled")).toBe(true);
    complete();await pending;
    expect(screen.view().querySelectorAll(".session-design-list li")).toHaveLength(2);
    await screen.event("list-add","2");
    expect(screen.app.call).toHaveBeenCalledTimes(2);
    expect(screen.app.call).toHaveBeenLastCalledWith("state.save",{queue:[1,2],goal:42},"gesture");
  });
  it("大量のリストを分割し、未登録IDを残しながら最後のページでも並べ替えできる", async () => {
    const screen=listSample({queue:[9999,...Array.from({length:300},(_,index)=>index+1)]});
    expect(screen.view().querySelectorAll(".session-design-list li")).toHaveLength(12);
    expect(screen.view().querySelectorAll('[data-event="list-add"]')).toHaveLength(0);
    for(let page=1;page<25;page++)await screen.event("list-next");
    expect(screen.view().querySelector('.session-list-title')?.getAttribute("data-id")).toBe("289");
    await screen.event("list-up","300");
    expect(screen.app.call).toHaveBeenLastCalledWith("state.save",expect.objectContaining({queue:expect.arrayContaining([9999])}),"gesture");
    expect(screen.app.call.mock.calls[0][1].queue.slice(-3)).toEqual([298,300,299]);
    expect(screen.html().length).toBeLessThan(65536);
    await screen.event("list-add","9999");
    expect(screen.app.call).toHaveBeenCalledOnce();
  });
  it("追加候補を検索でき、個別ゲームだけにサンプル内の追加ボタンを出す", async () => {
    const screen=listSample();
    expect(screen.view().querySelectorAll('[data-event="list-add"]')).toHaveLength(8);
    await screen.event("list-picker-toggle");screen.app.onData.mock.calls[0][0]();
    expect(screen.view().querySelector(".session-list-picker")?.hasAttribute("open")).toBe(true);
    await screen.event("list-search","",{type:"input",value:"作品300 "});
    expect(screen.view().querySelectorAll('[data-event="list-add"]')).toHaveLength(1);
    expect(screen.view().querySelector('[data-event="list-add"]')?.getAttribute("data-id")).toBe("300");
    screen.app.data.route="/works/7";screen.app.onData.mock.calls[0][0]();
    expect(screen.view().querySelector(".session-design-list")).toBeNull();
    expect(screen.view().querySelector('.session-list-detail [data-event="list-add"]')?.textContent).toBe("次に遊ぶに追加");
  });
  it("最終Sessionの明暗配色と全画面CSSを有効なパックとして取り込める", () => {
    const pack = parseDesignPack(JSON.stringify(exampleExtensionPack));
    expect(pack.extension.permissions).toContain("native.ui");
    expect(pack.extension.nativeRoutes).toEqual(["/settings/shortcut"]);
    expect(pack.palettes!.dark.background).toBe("#121F23");
    expect(new TextEncoder().encode(pack.extension.css).length).toBeLessThan(MAX_EXTENSION_CSS);
    expect(extensionCss(pack.extension.css)).toContain(".session-player");
    expect(pack.extension.css).toContain(":host([data-theme=light])");
    for (const selector of [".session-work", ".stats-shell", ".session-bulk", ".shortcut-settings"]) expect(pack.extension.css).toContain(selector);
  });

  it.each([["/demo","library"],["/works/7","work"],["/stats","stats"],["/settings/play-status","play-status"],["/settings/shortcut","shortcuts"]])("%sを機能付きの%s部品で表示する", async (route, view) => {
    let html = "", handle!: (event: unknown) => Promise<void>;
    const app = {data:{route}, escape:String, render:(value:string) => {html=value;}, onData:vi.fn(), onEvent:(value:typeof handle) => {handle=value;}, call:vi.fn(async () => null)};
    runInNewContext(exampleExtensionPack.extension.javascript, {app});
    const fragment = extensionMarkup(html);
    expect(fragment.querySelectorAll("[data-native-view]")).toHaveLength(1);
    expect(fragment.querySelector("[data-native-view]")?.getAttribute("data-native-view")).toBe(view);
    await handle({type:"click",name:"route",id:"/stats",token:"click"});
    expect(app.call).toHaveBeenCalledWith("route.open", {route:"/stats"}, "click");
  });

  it("AIデザイン編集でも外枠ナビを表示し、Workerに編集用native viewを作らせない", () => {
    let html = "";
    const app = {data:{route:"/settings/design"}, escape:String, render:(value:string) => {html=value;}, onData:vi.fn(), onEvent:vi.fn(), call:vi.fn()};
    runInNewContext(exampleExtensionPack.extension.javascript, {app});
    const fragment = extensionMarkup(html);
    expect(fragment.querySelector("[data-native-view]")?.getAttribute("data-native-view")).toBe("library");
    expect(fragment.querySelector('button[data-id="/"]')?.hasAttribute("aria-current")).toBe(false);
    expect(fragment.querySelector(".session-navigation")).not.toBeNull();
  });
});
