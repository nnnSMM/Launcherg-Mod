import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { exampleDesignPack } from "@/lib/designPack";

describe("カスタムデザインの適用と復元", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([0, 1])("トレイ未対応の同梱版%sだけを更新し、編集版を保持する", async index => {
    const { previousTrayMenuSamples, designSamples } = await import("@/lib/designSamples");
    const pack = previousTrayMenuSamples[index];
    const edited = { ...pack, extension: { ...pack.extension, css: pack.extension.css + '.custom{color:red}' } };
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack,previous:edited,designs:[pack,edited]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[index]);
    expect(get(m.customDesignState).previous).toEqual(edited);
    expect(get(m.savedDesigns)).toEqual([designSamples[index],edited]);
  });
  it.each([0, 1])("旧順序の同梱デザイン%sだけを更新し、独自の編集版は保持する", async index => {
    const {previousToolOrderSamples, designSamples} = await import("@/lib/designSamples");
    const pack = previousToolOrderSamples[index];
    const edited = {...pack, titlebar:{...pack.titlebar!, css:pack.titlebar!.css + "button{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack,previous:edited,designs:[pack,edited]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[index]);
    expect(get(m.customDesignState).previous).toEqual(edited);
    expect(get(m.savedDesigns)).toEqual([designSamples[index],edited]);
  });
  it("直前のFolioを更新し、編集版は保持する", async () => {
    const {previousFolioUnifiedSamples, designSamples} = await import("@/lib/designSamples");
    const folio = previousFolioUnifiedSamples[1];
    const edited = {...folio, titlebar:{...folio.titlebar!, css:folio.titlebar!.css + "button{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:folio,previous:null,designs:[folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[1]);
    expect(get(m.savedDesigns)).toEqual([designSamples[1],edited]);
  });
  it("旧間隔の同梱Orbitを更新し、編集版を保持する", async () => {
    const {previousRailSpacingDesignSamples, designSamples} = await import("@/lib/designSamples");
    const orbit = previousRailSpacingDesignSamples[0];
    const edited = {...orbit, extension:{...orbit.extension, css:orbit.extension.css + ".custom{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:orbit,previous:null,designs:[orbit,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[0]);
    expect(get(m.savedDesigns)).toEqual([designSamples[0],edited]);
  });
  it("小さいアイコンの同梱Orbitを更新し、編集版を保持する", async () => {
    const {previousRailIconDesignSamples, designSamples} = await import("@/lib/designSamples");
    const orbit = previousRailIconDesignSamples[0];
    const edited = {...orbit, extension:{...orbit.extension, css:orbit.extension.css + ".custom{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:orbit,previous:null,designs:[orbit,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[0]);
    expect(get(m.savedDesigns)).toEqual([designSamples[0],edited]);
  });
  it("直前のOrbit同梱版を更新し、編集版を保持する", async () => {
    const {previousRailDesignSamples, designSamples} = await import("@/lib/designSamples");
    const orbit = previousRailDesignSamples[0];
    const edited = {...orbit, extension:{...orbit.extension, css:orbit.extension.css + ".custom{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:orbit,previous:null,designs:[orbit,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState).pack).toEqual(designSamples[0]);
    expect(get(m.savedDesigns)).toEqual([designSamples[0],edited]);
  });
  it("旧寸法の同梱版を更新し、編集済みデザインを保持する", async () => {
    const {previousCompactDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = previousCompactDesignSamples;
    const edited = {...orbit, extension:{...orbit.extension, css:orbit.extension.css + ".custom{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
  });
  it("全画面解除ボタンの旧同梱版を更新し、編集済みデザインは保持する", async () => {
    const {previousScreenshotDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = previousScreenshotDesignSamples;
    const edited = {...folio,surfaces:{...folio.surfaces,screenshotWindow:folio.surfaces!.screenshotWindow + ".custom{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1",JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
  });
  it("タイトルバーホーム付きの同梱版を更新し、独自編集は保持する", async () => {
    const {previousTitlebarDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = previousTitlebarDesignSamples;
    const edited = {...folio,titlebar:{...folio.titlebar!,css:folio.titlebar!.css + "button{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1",JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
    expect(get(m.customDesignState).pack?.titlebar?.html).not.toContain('data-titlebar-action="home"');
    expect(get(m.savedDesigns)[2].titlebar?.html).toContain('data-titlebar-action="home"');
  });
  it("スクリーンショット対応前の同梱版を更新し、編集済みの画面スタイルは保持する", async () => {
    const {previousSurfaceDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = previousSurfaceDesignSamples;
    const edited = {...folio,surfaces:{...folio.surfaces,screenshotWindow:'.screenshot-window{color:red}'}};
    localStorage.setItem("ai-extension-pack-v1",JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
  });
  it("旧同梱Orbitだけを更新し、独自編集を保持する", async () => {
    const {previousOrbitSamples, designSamples} = await import("@/lib/designSamples");
    const previous = previousOrbitSamples[2];
    const edited = {...previous,extension:{...previous.extension,css:previous.extension.css + '.custom-orbit{color:red}'}};
    localStorage.setItem("ai-extension-pack-v1",JSON.stringify({active:true,pack:previous,previous:previousOrbitSamples[0],designs:[previous,edited],hiddenSamples:[]}));
    const m = await import('./customDesign');
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[0],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],edited]);
  });
  it("旧Orbit・Folioの同梱版だけツールチップ対応版へ更新し、編集版を維持する", async () => {
    const {previousDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = previousDesignSamples;
    const edited = {...folio, extension:{...folio.extension, css:folio.extension.css + ".my-edit{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
  });
  it("旧Orbit・Folioの同梱版だけ画面スタイル付きへ更新し、同名の編集版を維持する", async () => {
    const {legacyDesignSamples, designSamples} = await import("@/lib/designSamples");
    const [orbit, folio] = legacyDesignSamples;
    const edited = {...folio, extension:{...folio.extension, css:folio.extension.css + ".my-edit{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:folio,previous:orbit,designs:[orbit,folio,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[0]});
    expect(get(m.savedDesigns)).toEqual([designSamples[0],designSamples[1],edited]);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toContain("my-edit");
  });
  it("クリア表示修正前の同梱Folioを更新し、編集版は維持する", async () => {
    const {designSamples, previousFolioSamples} = await import("@/lib/designSamples");
    const [beforeSurfaces, beforeClearBadge] = previousFolioSamples;
    const edited = {...beforeClearBadge, extension:{...beforeClearBadge.extension, css:beforeClearBadge.extension.css + ".my-edit{color:red}"}};
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({active:true,pack:beforeClearBadge,previous:beforeSurfaces,designs:[beforeClearBadge,edited],hiddenSamples:[]}));
    const m = await import("./customDesign");
    expect(get(m.customDesignState)).toEqual({active:true,pack:designSamples[1],previous:designSamples[1]});
    expect(get(m.savedDesigns)).toEqual([designSamples[1],edited]);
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
