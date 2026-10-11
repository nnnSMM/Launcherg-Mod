import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { exampleDesignPack } from "@/lib/designPack";

describe("カスタムデザインの適用と復元", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); });
  it("適用したJSONを保存し、再読込後に復元する", async () => {
    const m = await import("./customDesign");
    const view = await import("./extensionView");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.apply(exampleDesignPack);
    expect(get(m.customDesignState)).toEqual({ active: true, pack: exampleDesignPack, previous: null });
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
    expect(get(view.extensionNativeView)).toBe(false);
    expect(get(view.extensionEditorRecovery)).toBe(false);
    vi.resetModules();
    const restored = await import("./customDesign");
    expect(get(restored.effectiveCustomDesign)).toBeNull();
    restored.customDesign.setRenderingEnabled(true);
    expect(get(restored.effectiveCustomDesign)).toEqual(exampleDesignPack);
  });
  it("不正なパック、CSS、タイトルバーは状態を変更せず拒否する", async () => {
    const m = await import("./customDesign");
    m.customDesign.apply(exampleDesignPack);
    const before = get(m.customDesignState);
    expect(() => m.customDesign.apply({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, css: '@import "https://example.com";' } })).toThrow();
    expect(() => m.customDesign.apply({ ...exampleDesignPack, titlebar: { html: "<script>bad()</script>", css: "" } })).toThrow();
    expect(() => m.customDesign.apply({ ...exampleDesignPack, name: "" })).toThrow();
    expect(get(m.customDesignState)).toEqual(before);
  });
  it("永続化失敗時は現在の設定と表示モードを維持する", async () => {
    const m = await import("./customDesign");
    const view = await import("./extensionView");
    m.customDesign.apply(exampleDesignPack);
    const before = get(m.customDesignState);
    view.extensionNativeView.set(true);
    view.extensionEditorRecovery.set(true);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(() => m.customDesign.apply({ ...exampleDesignPack, name: "second" })).toThrow("quota");
    expect(get(m.customDesignState)).toEqual(before);
    expect(get(view.extensionNativeView)).toBe(true);
    expect(get(view.extensionEditorRecovery)).toBe(true);
  });
  it("前のパックへ戻し、標準表示へ切り替えてから再有効化できる", async () => {
    localStorage.setItem("desktop-design", '"gallery"');
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.apply(exampleDesignPack);
    m.customDesign.apply({ ...exampleDesignPack, name: "second" });
    expect(get(m.effectiveCustomDesign)?.name).toBe("second");
    m.customDesign.restorePrevious();
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
    m.customDesign.deactivate();
    expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(localStorage.getItem("desktop-design")).toBe('"gallery"');
    m.customDesign.activate();
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
  });
  it("同じJSONを再適用しても異なる前パックの履歴を維持する", async () => {
    const m = await import("./customDesign");
    const first = { ...exampleDesignPack, name: "first" };
    const second = { ...exampleDesignPack, name: "second" };
    m.customDesign.apply(first);
    m.customDesign.apply(second);
    m.customDesign.apply(second);
    expect(get(m.customDesignState)).toEqual({ active: true, pack: second, previous: first });
    m.customDesign.deactivate();
    m.customDesign.apply(second);
    expect(get(m.customDesignState)).toEqual({ active: true, pack: second, previous: first });
  });
  it("補助画面では描画を停止し、壊れた履歴があっても現在のパックを復元する", async () => {
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack: exampleDesignPack, previous: { css: "bad" } }));
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(false);
    expect(get(m.effectiveCustomDesign)).toBeNull();
    m.customDesign.setRenderingEnabled(true);
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
    expect(get(m.customDesignState)).toEqual({ active: true, pack: exampleDesignPack, previous: null });
  });
  it("現在の保存パックが壊れていれば標準状態へ復帰する", async () => {
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack: { css: "bad" }, previous: exampleDesignPack }));
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(get(m.customDesignState)).toEqual({ active: false, pack: null, previous: null });
  });
  it.each([
    { ...exampleDesignPack, extension: { ...exampleDesignPack.extension, css: '@import "https://example.com";' } },
    { ...exampleDesignPack, titlebar: { html: '<script>bad()</script>', css: '' } },
  ])("保存済みのCSS・タイトルバーも適用時と同じ検証で復元する (%#)", async damaged => {
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:exampleDesignPack,previous:damaged}));
    const valid = await import("./customDesign");
    valid.customDesign.setRenderingEnabled(true);
    expect(get(valid.effectiveCustomDesign)).toEqual(exampleDesignPack);
    expect(get(valid.customDesignState).previous).toBeNull();
    vi.resetModules();
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:damaged,previous:exampleDesignPack}));
    const invalid = await import("./customDesign");
    invalid.customDesign.setRenderingEnabled(true);
    expect(get(invalid.effectiveCustomDesign)).toBeNull();
  });
  it.each(['activate','restorePrevious'] as const)("%sも編集の復旧モードを解除して画面全体を有効化する", async action => {
    const m = await import("./customDesign");
    const view = await import("./extensionView");
    m.customDesign.apply(exampleDesignPack);
    m.customDesign.apply({...exampleDesignPack,name:'second'});
    m.customDesign.deactivate();
    view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    m.customDesign[action]();
    expect(get(view.extensionNativeView)).toBe(false);
    expect(get(view.extensionEditorRecovery)).toBe(false);
    view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    const before = get(m.customDesignState);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {throw new Error('quota');});
    expect(() => m.customDesign[action]()).toThrow('quota');
    expect(get(m.customDesignState)).toEqual(before);
    expect(get(view.extensionNativeView)).toBe(true);
    expect(get(view.extensionEditorRecovery)).toBe(true);
  });
});
