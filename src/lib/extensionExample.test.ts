import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { exampleExtensionPack } from "./extensionExample";
import { MAX_EXTENSION_CSS, parseDesignPack } from "./designPack";
import { extensionCss, extensionMarkup } from "./extensionRuntime";

describe("Sessionの完全再現サンプル", () => {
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
