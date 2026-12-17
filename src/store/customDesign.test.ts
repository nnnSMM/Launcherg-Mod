import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { type DesignPack, exampleDesignPack } from "@/lib/designPack";

describe("カスタムデザインの適用と復元", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); });
  const editCss = (pack: DesignPack) => ({ ...pack, extension: { ...pack.extension, css: pack.extension.css + ".my-edit{color:red}" } });
  const editBar = (pack: DesignPack) => ({ ...pack, titlebar: { ...pack.titlebar!, css: pack.titlebar!.css + "button{color:red}" } });
  const editGallery = (pack: DesignPack) => ({ ...pack, surfaces: { ...pack.surfaces,
    screenshotWindow: (pack.surfaces?.screenshotWindow ?? "") + ".screenshot-window{color:red}" } });

  it.each([
    { revision: "previousTrayMenuSamples", index: 0, history: true, edit: editCss },
    { revision: "previousTrayMenuSamples", index: 1, history: true, edit: editCss },
    { revision: "previousToolOrderSamples", index: 0, history: true, edit: editBar },
    { revision: "previousToolOrderSamples", index: 1, history: true, edit: editBar },
    { revision: "previousFolioUnifiedSamples", index: 1, history: false, edit: editBar },
    { revision: "previousRailSpacingDesignSamples", index: 0, history: false, edit: editCss },
    { revision: "previousRailIconDesignSamples", index: 0, history: false, edit: editCss },
    { revision: "previousRailDesignSamples", index: 0, history: false, edit: editCss },
  ] as const)("$revision の同梱版 $index を更新し、履歴と編集版を保持する", async ({ revision, index, history, edit }) => {
    const samples = await import("@/lib/designSamples");
    const pack = samples[revision][index], edited = edit(pack), current = samples.designSamples[index];
    const previous = history ? edited : null;
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack, previous, designs: [pack, edited] }));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({ active: true, pack: current, previous });
    expect(get(m.savedDesigns)).toEqual([current, edited]);
  });

  it.each([
    { revision: "previousCompactDesignSamples", index: 0, edit: editCss },
    { revision: "previousScreenshotDesignSamples", index: 1, edit: editGallery },
    { revision: "previousTitlebarDesignSamples", index: 1, edit: editBar },
    { revision: "previousSurfaceDesignSamples", index: 1, edit: editGallery },
    { revision: "previousDesignSamples", index: 1, edit: editCss },
    { revision: "legacyDesignSamples", index: 1, edit: editCss },
  ] as const)("$revision のOrbitとFolioを更新し、編集版と保存内容は保持する", async ({ revision, index, edit }) => {
    const samples = await import("@/lib/designSamples");
    const [orbit, folio] = samples[revision], edited = edit(samples[revision][index]);
    const [currentOrbit, currentFolio] = samples.designSamples;
    const saved = JSON.stringify({ active: true, pack: folio, previous: orbit, designs: [orbit, folio, edited], hiddenSamples: [] });
    localStorage.setItem("ai-extension-pack-v1", saved);
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({ active: true, pack: currentFolio, previous: currentOrbit });
    expect(get(m.savedDesigns)).toEqual([currentOrbit, currentFolio, edited]);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(saved);
    if (revision === "previousTitlebarDesignSamples") {
      expect(get(m.customDesignState).pack?.titlebar?.html).not.toContain('data-titlebar-action="home"');
      expect(get(m.savedDesigns)[2].titlebar?.html).toContain('data-titlebar-action="home"');
    }
  });

  it.each([
    { revision: "previousOrbitSamples", selected: 2, target: 0 },
    { revision: "previousFolioSamples", selected: 1, target: 1 },
  ] as const)("$revision の複数の旧版を一つにまとめ、独自編集は保持する", async ({ revision, selected, target }) => {
    const samples = await import("@/lib/designSamples");
    const pack = samples[revision][selected], previous = samples[revision][0], edited = editCss(pack);
    const current = samples.designSamples[target];
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack, previous, designs: [pack, edited], hiddenSamples: [] }));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({ active: true, pack: current, previous: current });
    expect(get(m.savedDesigns)).toEqual([current, edited]);
  });

  it("移行時はオブジェクトのキー順を無視し、配列順の変更と保存時の異なる表記は残す", async () => {
    const { previousTrayMenuSamples, designSamples } = await import("@/lib/designSamples");
    const old = previousTrayMenuSamples[0];
    const pack = Object.fromEntries(Object.entries(old).reverse());
    const edited = { ...old, extension: { ...old.extension, permissions: [...old.extension.permissions].reverse() } };
    const reordered = Object.fromEntries(Object.entries(edited).reverse());
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack, previous: edited, designs: [edited, reordered, edited, null] }));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({ active: true, pack: designSamples[0], previous: edited });
    expect(JSON.stringify(get(m.savedDesigns))).toBe(JSON.stringify([edited, reordered, designSamples[0]]));
  });
  it("別windowの保存済選択を読み直し、不正値の復元でもstorageへ書き戻さない", async () => {
    const m = await import("./customDesign");
    const selected = {...exampleDesignPack,name:"別windowで選んだデザイン"};
    localStorage.setItem(m.CUSTOM_DESIGN_KEY,JSON.stringify({active:true,pack:selected,previous:null,designs:[selected],hiddenSamples:[]}));
    const writes = vi.spyOn(Storage.prototype,"setItem");
    m.customDesign.syncFromStorage();
    expect(get(m.customDesignState)).toEqual({active:true,pack:selected,previous:null});
    expect(get(m.savedDesigns)).toEqual([selected]);
    expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(writes).not.toHaveBeenCalled();
    localStorage.setItem(m.CUSTOM_DESIGN_KEY,"{壊れたJSON");writes.mockClear();
    m.customDesign.syncFromStorage();
    expect(get(m.customDesignState)).toEqual({active:false,pack:null,previous:null});
    expect(get(m.savedDesigns)).toEqual([]);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe("{壊れたJSON");
    expect(writes).not.toHaveBeenCalled();
  });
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
    expect(get(m.customDesignState)).toEqual({ active: false, pack: null, previous: exampleDesignPack });
    expect(get(m.savedDesigns)).toEqual([exampleDesignPack]);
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
  it("複数デザインを追加・保持し、Default選択や再起動でも失わない", async () => {
    const m = await import('./customDesign');
    const first = {...exampleDesignPack,name:'first'}, second = {...exampleDesignPack,name:'second'};
    m.customDesign.add(first); m.customDesign.add(second); m.customDesign.add(first);
    expect(get(m.savedDesigns)).toEqual([first,second]);
    expect(get(m.customDesignState).active).toBe(false);
    m.customDesign.apply(second);
    const view = await import('./extensionView');
    view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    m.customDesign.useDefault();
    expect(get(view.extensionNativeView)).toBe(false); expect(get(view.extensionEditorRecovery)).toBe(false);
    vi.resetModules();
    const restored = await import('./customDesign');
    expect(get(restored.savedDesigns)).toEqual([first,second]);
    expect(get(restored.customDesignState).active).toBe(false);
    restored.customDesign.apply(first);
    expect(get(restored.savedDesigns)).toEqual([first,second]);
    expect(get(restored.customDesignState).pack).toEqual(first);
  });
  it("旧保存の現在・直前を一覧へ移行し、破損した一覧項目だけを除く", async () => {
    const first = {...exampleDesignPack,name:'first'}, second = {...exampleDesignPack,name:'second'};
    localStorage.setItem('ai-extension-pack-v1', JSON.stringify({active:true,pack:second,previous:first}));
    let m = await import('./customDesign');
    expect(get(m.savedDesigns)).toEqual([second,first]);
    vi.resetModules();
    localStorage.setItem('ai-extension-pack-v1', JSON.stringify({active:true,pack:{css:'bad'},previous:null,designs:[first,{css:'bad'},second,first]}));
    m = await import('./customDesign');
    expect(get(m.customDesignState).active).toBe(false);
    expect(get(m.savedDesigns)).toEqual([first,second]);
  });
  it("使用中の削除でDefaultへ切り替え、同じIDの別案と固有データを残す", async () => {
    const m = await import('./customDesign');
    const other = {...exampleDesignPack,name:'同じIDの別案'};
    m.customDesign.apply(other); m.customDesign.apply(exampleDesignPack);
    localStorage.setItem('ai-extension-state:' + exampleDesignPack.extension.id, '{"goal":3}');
    const view = await import('./extensionView');
    view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    m.customDesign.remove(exampleDesignPack);
    expect(get(m.customDesignState)).toEqual({active:false,pack:null,previous:other});
    expect(get(m.savedDesigns)).toEqual([other]);
    expect(get(view.extensionNativeView)).toBe(false); expect(get(view.extensionEditorRecovery)).toBe(false);
    expect(localStorage.getItem('ai-extension-state:' + exampleDesignPack.extension.id)).toBe('{"goal":3}');
    vi.resetModules();
    const restored = await import('./customDesign');
    expect(get(restored.savedDesigns)).toEqual([other]); expect(get(restored.customDesignState).pack).toBeNull();
  });
  it("直前の削除でも使用中を維持し、再起動や履歴から復活しない", async () => {
    const m = await import('./customDesign'); const other = {...exampleDesignPack,name:'別案'};
    m.customDesign.apply(exampleDesignPack); m.customDesign.apply(other); m.customDesign.remove(exampleDesignPack);
    expect(get(m.customDesignState)).toEqual({active:true,pack:other,previous:null});
    m.customDesign.restorePrevious(); expect(get(m.customDesignState).pack).toEqual(other);
    vi.resetModules(); const restored = await import('./customDesign');
    expect(get(restored.savedDesigns)).toEqual([other]); expect(get(restored.customDesignState).previous).toBeNull();
  });
  it("サンプルの削除を保存し、JSONの再追加で一覧へ戻せる", async () => {
    const m = await import('./customDesign'); m.customDesign.remove(exampleDesignPack, 'sample');
    expect(get(m.hiddenDesignSamples)).toEqual(['sample']);
    vi.resetModules(); const restored = await import('./customDesign');
    expect(get(restored.hiddenDesignSamples)).toEqual(['sample']);
    restored.customDesign.add(exampleDesignPack, 'sample');
    expect(get(restored.hiddenDesignSamples)).toEqual([]); expect(get(restored.savedDesigns)).toEqual([exampleDesignPack]);
    expect(get(restored.customDesignState).active).toBe(false);
  });
  it("削除の保存失敗ではパック・一覧・サンプル・復旧モードを変えない", async () => {
    const m = await import('./customDesign'); m.customDesign.apply(exampleDesignPack);
    const view = await import('./extensionView'); view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => {throw new Error('quota');});
    expect(() => m.customDesign.remove(exampleDesignPack, 'sample')).toThrow('quota');
    expect(get(m.customDesignState)).toEqual({active:true,pack:exampleDesignPack,previous:null});
    expect(get(m.savedDesigns)).toEqual([exampleDesignPack]); expect(get(m.hiddenDesignSamples)).toEqual([]);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
    expect(get(view.extensionNativeView)).toBe(true); expect(get(view.extensionEditorRecovery)).toBe(true);
  });
  it.each(['add','useDefault'] as const)("%sの保存失敗でも一覧と適用状態を保持する", async action => {
    const m = await import('./customDesign');
    const view = await import('./extensionView');
    m.customDesign.apply(exampleDesignPack);
    view.extensionNativeView.set(true); view.extensionEditorRecovery.set(true);
    const before = get(m.customDesignState), designs = get(m.savedDesigns);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {throw new Error('quota');});
    expect(() => action === 'add' ? m.customDesign.add({...exampleDesignPack,name:'new'}) : m.customDesign.useDefault()).toThrow('quota');
    expect(get(m.customDesignState)).toEqual(before); expect(get(m.savedDesigns)).toEqual(designs);
    expect(get(view.extensionNativeView)).toBe(true); expect(get(view.extensionEditorRecovery)).toBe(true);
  });
});
