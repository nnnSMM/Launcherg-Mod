import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import { exampleDesignPack } from "@/lib/designPack";
const router = vi.hoisted(() => ({ push: vi.fn().mockResolvedValue(undefined) }));
vi.mock("svelte-spa-router", async importOriginal => ({ ...await importOriginal<typeof import("svelte-spa-router")>(), push: router.push }));
describe("外部AIのデザイン取込", () => {
  let component: { $destroy(): void } | undefined;
  beforeEach(() => { vi.resetModules(); router.push.mockClear(); localStorage.clear(); document.body.innerHTML = ""; vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false); });
  afterEach(() => { component?.$destroy(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it("依頼文をコピーし、AIのJSONをプレビューできる。無効な更新はプレビューを壊さない", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { default: Studio } = await import("./DesignStudio.svelte");
    const m = await import("@/store/customDesign");
    m.customDesign.setRenderingEnabled(true);
    component = new Studio({ target: document.body });
    const click = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === text)!.click();
    click("AIへの依頼文をコピー"); await tick();
    expect(writeText.mock.calls[0][0]).toContain("JSON Schema:");
    const input = document.querySelector<HTMLTextAreaElement>("#design-definition")!;
    input.value = JSON.stringify({ ...exampleDesignPack, name: "AIから受け取った案" }); input.dispatchEvent(new Event("input")); await tick();
    click("デザインをプレビュー"); await tick();
    expect(get(m.effectiveCustomDesign)?.name).toBe("AIから受け取った案");
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBeNull();
    click("デザインJSONをコピー"); await tick();
    expect(JSON.parse(writeText.mock.calls[1][0]).name).toBe("AIから受け取った案");
    input.value = '{"css":"bad"}'; input.dispatchEvent(new Event("input")); await tick(); click("デザインをプレビュー"); await tick();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(get(m.effectiveCustomDesign)?.name).toBe("AIから受け取った案");
    component.$destroy();
    component = new Studio({ target: document.body });
    expect((document.querySelector("#design-definition") as HTMLTextAreaElement).value).toBe('{"css":"bad"}');
    expect(get(m.previewDesign)?.name).toBe("AIから受け取った案");
  });
  it("未保存の要望とJSONを、プレビューから戻っても保持する", async () => {
    const { default: Studio } = await import("./DesignStudio.svelte");
    component = new Studio({ target: document.body });
    for (const [id,value] of [["design-request","目標を追加"],["design-definition",JSON.stringify({...exampleDesignPack,name:"未保存の案"})]]) {
      const input = document.getElementById(id) as HTMLTextAreaElement; input.value = value; input.dispatchEvent(new Event("input"));
    }
    await tick(); component.$destroy(); component = new Studio({ target: document.body });
    expect((document.getElementById("design-request") as HTMLTextAreaElement).value).toBe("目標を追加");
    expect((document.getElementById("design-definition") as HTMLTextAreaElement).value).toContain("未保存の案");
  });
  it("工程は切り替えて表示し、下書きを保持する", async () => {
    const { default: Studio } = await import("./DesignStudio.svelte");
    component = new Studio({ target: document.body });
    const panels = document.querySelectorAll<HTMLDivElement>(".studio-panel");
    expect(panels[0].hidden).toBe(false); expect(panels[1].hidden).toBe(true);
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("JSONを取り込む"))!.click(); await tick();
    expect(panels[0].hidden).toBe(true); expect(panels[1].hidden).toBe(false);
    const input = document.getElementById("design-definition") as HTMLTextAreaElement;
    input.value = "編集中のJSON"; input.dispatchEvent(new Event("input")); await tick();
    component.$destroy(); component = new Studio({ target: document.body });
    expect((document.getElementById("design-definition") as HTMLTextAreaElement).value).toBe("編集中のJSON");
    expect(document.querySelectorAll<HTMLDivElement>(".studio-panel")[1].hidden).toBe(false);
  });
  it("補助操作は初期状態で折り畳み、開けばSessionサンプルを読み込んでプレビューできる", async () => {
    const { default: Studio } = await import("./DesignStudio.svelte");
    const m = await import("@/store/customDesign");
    m.customDesign.setRenderingEnabled(true);
    component = new Studio({ target: document.body });
    expect([...document.querySelectorAll<HTMLDetailsElement>("details")].every(detail => !detail.open)).toBe(true);
    const sample = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "サンプルJSONを入れる")!;
    const options = sample.closest("details")!;
    options.querySelector("summary")!.click(); expect(options.open).toBe(true);
    sample.click(); await tick();
    expect((document.getElementById("design-definition") as HTMLTextAreaElement).value).toContain("Session · 完全再現サンプル");
    expect(get(m.previewDesign)).toBeNull(); expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBeNull();
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "デザインをプレビュー")!.click(); await tick();
    expect(get(m.previewDesign)?.extension.id).toBe("session");
    expect(router.push).toHaveBeenCalledWith("/extensions/current");
  });
  it("外部リソースを読むCSSは、画面を切り替える前に編集画面で拒否する", async () => {
    const { default: Studio } = await import("./DesignStudio.svelte");
    const m = await import("@/store/customDesign"); component = new Studio({target:document.body});
    const input = document.getElementById("design-definition") as HTMLTextAreaElement;
    input.value = JSON.stringify({...exampleDesignPack,extension:{...exampleDesignPack.extension,css:'@import "https://example.com";'}});
    input.dispatchEvent(new Event("input")); await tick();
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent === "デザインをプレビュー")!.click(); await tick();
    expect(get(m.previewDesign)).toBeNull(); expect(document.querySelector('[role="alert"]')?.textContent).toContain("CSS"); expect(input.value).toContain("example.com");
  });
  it("JSONファイルを検証して読み込み、保存は明示的な操作まで行わない", async () => {
    const { default: Studio } = await import("./DesignStudio.svelte");
    const m = await import("@/store/customDesign");
    component = new Studio({ target: document.body });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name: "design.json", size: 1024, text: () => Promise.resolve(JSON.stringify(exampleDesignPack)) }] });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect((document.querySelector("#design-definition") as HTMLTextAreaElement).value).toContain("Lavender Studio"));
    expect(get(m.previewDesign)).toBeNull();
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBeNull();
    Object.defineProperty(input, "files", { value: [{ name: "bad.json", size: 100, text: () => Promise.resolve("broken") }] });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("JSON"));
    expect((document.querySelector("#design-definition") as HTMLTextAreaElement).value).toContain("Lavender Studio");
  });
});
