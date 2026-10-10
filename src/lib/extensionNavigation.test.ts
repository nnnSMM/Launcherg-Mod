import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { exampleDesignPack } from "./designPack";
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("svelte-spa-router", () => ({ push: router.push, location: writable("/extensions/current") }));
beforeEach(() => { localStorage.clear(); vi.resetModules(); router.push.mockClear(); vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false); });
describe("プレビューからの復帰", () => {
  it("主要画面を拡張へ渡し、既存メモ・ショートカット等を横取りしない", async () => {
    const { isExtensionWorkspaceRoute } = await import("./extensionNavigation");
    for (const route of ["/", "/demo", "/works/7?gamename=x", "/stats", "/settings/play-status", "/extensions/current"]) expect(isExtensionWorkspaceRoute(route)).toBe(true);
    for (const route of ["/memos/7", "/settings/shortcut", "/settings", "/big-picture", "/settings/design"]) expect(isExtensionWorkspaceRoute(route)).toBe(false);
  });
  it.each([false,true])("保存済み拡張が有効=%sでも終了時は編集に戻り、拡張を再起動しない", async active => {
    const m = await import("@/store/customDesign"), native = await import("@/store/extensionView");
    m.customDesign.setRenderingEnabled(true);
    if (active) { m.customDesign.preview(exampleDesignPack); m.customDesign.savePreview(); }
    m.customDesign.preview({ ...exampleDesignPack, name: "編集中" });
    const nav = await import("./extensionNavigation"); await nav.exitExtensionPreview();
    expect(router.push).toHaveBeenCalledWith("/settings/design"); expect(get(native.extensionNativeView)).toBe(true); expect(get(m.previewDesign)).toBeNull();
    expect(get(m.customDesignState).active).toBe(active);
  });
  it("宣言したキー設定だけを拡張で表示する", async () => {
    const {isExtensionWorkspaceRoute} = await import("./extensionNavigation");
    expect(isExtensionWorkspaceRoute("/settings/shortcut", ["/settings/shortcut"])).toBe(true);
    expect(isExtensionWorkspaceRoute("/memos/7", ["/settings/shortcut"])).toBe(false);
  });
  it("専用画面の標準復帰は一覧へ戻り、既存パックを削除しない", async () => {
    const m = await import("@/store/customDesign"); m.customDesign.preview(exampleDesignPack); m.customDesign.savePreview();
    const nav = await import("./extensionNavigation"); await nav.showStandardWorkspace();
    expect(router.push).toHaveBeenCalledWith("/"); expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
  });
});
