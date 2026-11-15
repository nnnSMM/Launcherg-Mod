import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import postcss from "postcss";
import { designAuthoringKit, saveDesignAuthoringKit } from "./designAuthoringKit";
import { designAnatomyGuide, designComponentSources } from "./designAnatomy";
import { nativeDesignFoundations, nativeStyleLayers } from "./nativeDesignFoundation";
import { designSamples } from "./designSamples";

const platform = vi.hoisted(() => ({save:vi.fn(), write:vi.fn()}));
vi.mock("@tauri-apps/plugin-dialog", () => ({save:platform.save}));
vi.mock("@tauri-apps/plugin-fs", () => ({writeFile:platform.write}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); platform.save.mockReset(); platform.write.mockReset(); document.body.replaceChildren(); });

describe("AIの制作資料と標準部品の土台", () => {
  it("参考なしでは依頼文・入力形式・検査だけを渡す", () => {
    const kit = JSON.parse(designAuthoringKit("画像を主役に"));
    expect(kit.format).toBe("launcherg-design-authoring-kit");
    expect(kit.request).toContain("要望: 画像を主役に");
    expect(kit.outputSchema.properties.format.enum).toEqual(["launcherg-design"]);
    expect(kit.files[0].path).toBe("launcherg-design-check.html");
    expect(kit).not.toHaveProperty("components");
    expect(kit).not.toHaveProperty("nativeFoundations");
    expect(kit.request).not.toContain("参考の実装");
  });
  it("参考ありでは実装から得た部品・全構成の土台を渡す", () => {
    const kit = JSON.parse(designAuthoringKit("画像を主役に", designSamples[0]));
    expect(kit.nativeFoundations).toEqual(nativeDesignFoundations);
    expect(kit.components).toEqual(designComponentSources);
    expect(kit.tooltipTemplate).toContain('data-tippy-root');
    expect(kit.outputSchema.properties.surfaces.properties.tooltip).toBeDefined();
    for (const source of kit.components) {
      expect(source.template).not.toMatch(/<script\b|<style\b/);
      expect(source.template).toBeTruthy();
      const original = readFileSync(source.path, "utf8").replace(/\r\n/g, "\n");
      expect(source.style).toBe([...original.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1].trim()).join("\n"));
    }
    const session = kit.components.find((component: {path:string}) => component.path.endsWith("SessionLibrary.svelte"));
    expect(session.template).toContain('<h2><a href=');
    const guide = designAnatomyGuide();
    expect(guide).toContain("article.session-poster");
    expect(guide).not.toContain("article.session-poster.selected");
    expect(guide).not.toContain("session-queue");
    expect(guide).toContain("[aria-pressed={dynamic}]");
    expect(guide).not.toContain("exePath");
    expect(designAnatomyGuide("folio")).toContain("PlayJournal.svelte");
    expect(designAnatomyGuide("session")).not.toContain("PlayJournal.svelte");
  });
  it("選択した参考全文と一致する依頼を保存する", () => {
    const reference = designSamples.find(sample => sample.extension.id === "folio")!;
    const kit = JSON.parse(designAuthoringKit("状態編集を刷新", reference));
    expect(kit.request).toContain(JSON.stringify(reference, null, 2));
    expect(kit.request).toContain("構成: folio");
  });
  it("土台は全構成で配色を引き継ぎ、importantを持たない", () => {
    for (const [layout, css] of Object.entries(nativeDesignFoundations)) {
      if (layout === "pulse") { expect(css).toBe(""); continue; }
      const ast = postcss.parse(css);
      expect(ast.first?.type).toBe("atrule");
      ast.walkDecls(declaration => {
        expect(declaration.important).toBeFalsy();
        expect(declaration.prop.startsWith("--") && !["--index-radius", "--orbit-radius"].includes(declaration.prop)).toBe(false);
        for (const variable of declaration.value.matchAll(/var\((--(?:orbit|index|session|atelier|folio)-[\w-]+)([^)]*)\)/g)) {
          expect(["--index-radius", "--orbit-radius"].includes(variable[1]) || variable[2].startsWith(",")).toBe(true);
        }
      });
    }
    expect(nativeDesignFoundations.session).not.toContain(".session-queue");
    expect(nativeDesignFoundations.session).toContain(".session-bulk");
  });
  it("部品の配置を土台より優先し、media条件とkeyframesを保持する", () => {
    const style = document.createElement("style");
    style.textContent = ".flex{display:flex}.forced{display:block!important}.folio-home-workspace.s-Example .desktop-catalog.s-Example{grid-column:1}@media(max-width:900px){.grid{display:grid}.desktop-layout.svelte-build{grid-template-columns:1fr}}@keyframes pulse{from{opacity:0}to{opacity:1}}";
    document.head.append(style);
    try {
      const layers = nativeStyleLayers(style.sheet!.cssRules);
      expect(layers.utilities).toContain(".flex");
      expect(layers.utilities).toContain("@media");
      expect(layers.utilities).toContain("@keyframes");
      expect(layers.utilities).not.toContain("desktop-catalog");
      expect(layers.utilities).not.toContain(".forced");
      expect(layers.components).toContain(".forced");
      expect(layers.components).toContain("desktop-catalog");
      expect(layers.components).toContain("svelte-build");
      expect(layers.components).toContain("@media");
      expect(layers.components).not.toContain("@keyframes");
    } finally { style.remove(); }
  });
  it("同じ実装から決定的に再生成でき、生成物に古い部品構造を残さない", () => {
    const files = [...Object.keys(nativeDesignFoundations).map(layout=>layout + ".css"), "components.json", "checklist-inventory.json", "design-validator.html"].map(file=>"src/lib/designAuthoringAssets/" + file);
    const before = files.map(file=>readFileSync(file,"utf8"));
    execFileSync(process.execPath,["script/build-design-authoring.mjs"]);
    expect(files.map(file=>readFileSync(file,"utf8"))).toEqual(before);
  });
  it("ネイティブでは保存ダイアログの指定先だけへ書き、キャンセルと書込失敗を扱う", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    platform.save.mockResolvedValueOnce(null);
    expect(await saveDesignAuthoringKit("資料")).toBe(false);
    expect(platform.write).not.toHaveBeenCalled();
    platform.save.mockResolvedValueOnce("E:/chosen.json");
    expect(await saveDesignAuthoringKit("資料")).toBe(true);
    expect(platform.write).toHaveBeenCalledWith("E:/chosen.json", new TextEncoder().encode("資料"));
    platform.save.mockResolvedValueOnce("E:/chosen.json");
    platform.write.mockRejectedValueOnce(new Error("write failed"));
    await expect(saveDesignAuthoringKit("資料")).rejects.toThrow("write failed");
  });
  it("ブラウザーでは制作資料だけをダウンロードし、一時URLを解放する", async () => {
    vi.useFakeTimers();
    const create = vi.fn(()=>"blob:kit"), revoke=vi.fn();
    vi.stubGlobal("URL", {createObjectURL:create, revokeObjectURL:revoke});
    const clicked = vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(function(this:HTMLAnchorElement) {
      expect(this.download).toBe("launcherg-design-authoring-kit.json");
      expect(this.href).toBe("blob:kit");
    });
    try {
      expect(await saveDesignAuthoringKit("資料")).toBe(true);
      expect(clicked).toHaveBeenCalledOnce();
      expect(create.mock.calls[0]).toHaveLength(1);
      expect(document.querySelector("a")).toBeNull();
      await vi.advanceTimersByTimeAsync(1000);
      expect(revoke).toHaveBeenCalledWith("blob:kit");
    } finally { vi.useRealTimers(); }
  });
});
