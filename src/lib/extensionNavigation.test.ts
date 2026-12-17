import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { exampleDesignPack } from "./designPack";
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("svelte-spa-router", () => ({ push: router.push, replace: router.push, location: writable("/extensions/current") }));
beforeEach(() => { localStorage.clear(); vi.resetModules(); router.push.mockClear(); vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false); });
describe("デザイン編集への復帰", () => {
  it("主要画面を拡張へ渡し、既存メモ・ショートカット等を横取りしない", async () => {
    const { isExtensionWorkspaceRoute } = await import("./extensionNavigation");
    for (const route of ["/", "/demo", "/works/7?gamename=x", "/stats", "/settings/play-status", "/extensions/current"]) expect(isExtensionWorkspaceRoute(route)).toBe(true);
    for (const route of ["/memos/7", "/settings/shortcut", "/settings", "/big-picture", "/settings/design"]) expect(isExtensionWorkspaceRoute(route)).toBe(false);
  });
  it.each([false, true])("編集中の復旧では標準編集に戻り、適用済み設定=%sを保持する", async active => {
    const m = await import("@/store/customDesign"), native = await import("@/store/extensionView");
    if (active) m.customDesign.apply(exampleDesignPack);
    const nav = await import("./extensionNavigation"); await nav.editExtension(true);
    expect(router.push).toHaveBeenCalledWith("/settings/design");
    expect(get(native.extensionNativeView)).toBe(true);
    expect(get(native.extensionEditorRecovery)).toBe(true);
    expect(get(m.customDesignState).active).toBe(active);
  });
  it("宣言したキー設定だけを拡張で表示する", async () => {
    const { isExtensionWorkspaceRoute } = await import("./extensionNavigation");
    expect(isExtensionWorkspaceRoute("/settings/shortcut", ["/settings/shortcut"])).toBe(true);
    expect(isExtensionWorkspaceRoute("/memos/7", ["/settings/shortcut"])).toBe(false);
  });
  it("専用画面の標準復帰は一覧へ戻り、既存パックを削除しない", async () => {
    const m = await import("@/store/customDesign"); m.customDesign.apply(exampleDesignPack);
    const nav = await import("./extensionNavigation"); await nav.showStandardWorkspace();
    expect(router.push).toHaveBeenCalledWith("/"); expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
  });
  it.each([false, true])("AIデザイン画面から履歴に依存せずライブラリへ戻る（デモ=%s）", async demo => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", demo);
    const m = await import("@/store/customDesign"), native = await import("@/store/extensionView");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.apply(exampleDesignPack);
    const saved = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    m.designStudioDraft.set({ request: "編集中の依頼", definition: "未保存のJSON" });
    native.extensionNativeView.set(true);
    const nav = await import("./extensionNavigation"); await nav.leaveDesignStudio();
    expect(router.push).toHaveBeenCalledWith(demo ? "/demo" : "/");
    expect(get(native.extensionNativeView)).toBe(false);
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(saved);
    expect(get(m.designStudioDraft)).toEqual({ request: "編集中の依頼", definition: "未保存のJSON" });
  });
  it("editExtensionの移動後に復旧モードを設定する", async () => {
    let navigate!: () => void;
    router.push.mockReturnValueOnce(new Promise<void>(resolve => navigate = resolve));
    const native = await import("@/store/extensionView");
    const nav = await import("./extensionNavigation");
    const editing = nav.editExtension(true);
    expect(get(native.extensionNativeView)).toBe(false);
    navigate(); await editing;
    expect(get(native.extensionNativeView)).toBe(true);
    expect(get(native.extensionEditorRecovery)).toBe(true);
  });
});
