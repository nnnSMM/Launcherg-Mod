import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import { exampleDesignPack } from "@/lib/designPack";
let component: { $destroy(): void } | undefined;
beforeEach(() => { vi.resetModules(); localStorage.clear(); document.body.innerHTML = ""; });
afterEach(() => { component?.$destroy(); });
describe("プレビューの保存操作", () => {
  it("起動未確認・失敗中は保存せず、起動確認後だけ保存できる", async () => {
    const m = await import("@/store/customDesign");
    m.customDesign.preview(exampleDesignPack);
    const { default: Bar } = await import("./DesignPreviewBar.svelte"); component = new Bar({target:document.body});
    const button = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent === "このデザインを保存")!;
    expect(button().disabled).toBe(true); button().click(); expect(get(m.customDesignState).pack).toBeNull();
    const extension = get(m.previewDesign)!.extension;
    m.customDesign.reportPreviewStatus(extension, "failed"); await tick();
    expect(button().disabled).toBe(true); expect(document.body.textContent).toContain("実行に失敗");
    m.customDesign.reportPreviewStatus({...extension}, "ready"); await tick(); expect(button().disabled).toBe(true);
    m.customDesign.reportPreviewStatus(extension, "ready"); await tick(); expect(button().disabled).toBe(false);
    button().click(); await tick(); expect(get(m.customDesignState).pack).toEqual(exampleDesignPack); expect(get(m.previewDesign)).toBeNull();
  });
});
