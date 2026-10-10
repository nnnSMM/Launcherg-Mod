import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { exampleDesignPack } from "@/lib/designPack";
function markPreviewReady(m: typeof import("./customDesign")) {
  const pack = get(m.previewDesign);
  if (pack) m.customDesign.reportPreviewStatus(pack.extension, "ready");
}
describe("カスタムデザインの保存と復元", () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); });
  it("プレビューは保存せず、保存後は再読込で復元する", async () => {
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.preview(exampleDesignPack);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBeNull();
    expect(get(m.effectiveCustomDesign)?.name).toBe(exampleDesignPack.name);
    markPreviewReady(m);
    m.customDesign.savePreview();
    expect(get(m.previewDesign)).toBeNull();
    expect(get(m.previewReadiness)).toBe("unchecked");
    vi.resetModules();
    const restored = await import("./customDesign");
    expect(get(restored.effectiveCustomDesign)).toBeNull();
    restored.customDesign.setRenderingEnabled(true);
    expect(get(restored.effectiveCustomDesign)).toEqual(exampleDesignPack);
    restored.customDesign.preview({ ...exampleDesignPack, name: "temporary" });
    vi.resetModules();
    const reloaded = await import("./customDesign");
    reloaded.customDesign.setRenderingEnabled(true);
    expect(get(reloaded.effectiveCustomDesign)?.name).toBe(exampleDesignPack.name);
  });
  it("キャンセル・標準への切替・前の案へ復元でき、標準の保存値を保持する", async () => {
    localStorage.setItem("desktop-design", '"gallery"');
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.preview(exampleDesignPack); markPreviewReady(m); m.customDesign.savePreview();
    m.customDesign.preview({ ...exampleDesignPack, name: "second" });
    expect(get(m.effectiveCustomDesign)?.name).toBe("second");
    m.customDesign.cancelPreview(); expect(get(m.effectiveCustomDesign)?.name).toBe(exampleDesignPack.name);
    m.customDesign.preview({ ...exampleDesignPack, name: "second" }); markPreviewReady(m); m.customDesign.savePreview();
    m.customDesign.restorePrevious(); expect(get(m.effectiveCustomDesign)?.name).toBe(exampleDesignPack.name);
    m.customDesign.deactivate(); expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(localStorage.getItem("desktop-design")).toBe('"gallery"');
    m.customDesign.activate(); expect(get(m.effectiveCustomDesign)?.name).toBe(exampleDesignPack.name);
  });
  it("保存失敗では現在の設定とプレビューを保持する", async () => {
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    m.customDesign.preview(exampleDesignPack);
    markPreviewReady(m);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(() => m.customDesign.savePreview()).toThrow("quota");
    expect(get(m.customDesignState).pack).toBeNull();
    expect(get(m.previewDesign)).toEqual(exampleDesignPack);
  });
  it("壊れた保存値を適用せず、補助画面やビッグピクチャーでは表示を停止する", async () => {
    localStorage.setItem("ai-extension-pack-v1", '{"active":true,"pack":{"css":"bad"},"previous":null}');
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true); expect(get(m.effectiveCustomDesign)).toBeNull();
    m.customDesign.preview(exampleDesignPack); markPreviewReady(m); m.customDesign.savePreview();
    m.customDesign.setRenderingEnabled(false); expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(get(m.customDesignState).active).toBe(true);
  });
  it("前のパックだけが壊れていれば現在のパックを復元する", async () => {
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack: exampleDesignPack, previous: { css: "bad" } }));
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    expect(get(m.effectiveCustomDesign)).toEqual(exampleDesignPack);
    expect(get(m.customDesignState)).toEqual({ active: true, pack: exampleDesignPack, previous: null });
  });
  it("現在のパックが壊れていれば標準状態へ復帰する", async () => {
    localStorage.setItem("ai-extension-pack-v1", JSON.stringify({ active: true, pack: { css: "bad" }, previous: exampleDesignPack }));
    const m = await import("./customDesign");
    m.customDesign.setRenderingEnabled(true);
    expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(get(m.customDesignState)).toEqual({ active: false, pack: null, previous: null });
  });
  it("未確認・失敗中や古い拡張の通知ではプレビューを保存しない", async () => {
    const m = await import("./customDesign");
    m.customDesign.preview(exampleDesignPack);
    expect(get(m.previewReadiness)).toBe("unchecked");
    m.customDesign.savePreview();
    expect(get(m.customDesignState).pack).toBeNull();
    expect(get(m.previewDesign)).toEqual(exampleDesignPack);

    const staleExtension = get(m.previewDesign)!.extension;
    m.customDesign.preview({ ...exampleDesignPack, name: "next" });
    m.customDesign.reportPreviewStatus(staleExtension, "ready");
    expect(get(m.previewReadiness)).toBe("unchecked");
    m.customDesign.savePreview();
    expect(get(m.customDesignState).pack).toBeNull();

    const currentExtension = get(m.previewDesign)!.extension;
    m.customDesign.reportPreviewStatus(currentExtension, "failed");
    m.customDesign.savePreview();
    expect(get(m.customDesignState).pack).toBeNull();
    expect(get(m.previewDesign)?.name).toBe("next");
  });
});
