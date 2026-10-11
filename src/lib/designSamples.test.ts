import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { designSamples } from "./designSamples";
import { formatDesignPack, MAX_EXTENSION_CSS, parseDesignPack } from "./designPack";
import { extensionCss, extensionMarkup } from "./extensionRuntime";
import { titlebarMarkup } from "./designTitlebar";

describe("完全再現デザインとFolioのJSON", () => {
  it("FolioはAtelierのホームとSessionの表紙・背景・詳細の構成を持つ", () => {
    const sample = designSamples.find(sample => sample.extension.id === "folio")!;
    expect(sample.extension.nativeLayout).toBe("folio");
    for (const selector of [".atelier-feature", ".session-art-backdrop", ".work-hero-cover img", ".work-information", ".desktop-content:has(.session-hero-overlay)"]) expect(sample.extension.css).toContain(selector);
    expect(sample.titlebar?.css).toContain(":host{height:56px}");
    for (const css of [sample.extension.css, sample.titlebar!.css]) {
      expect(css.replace(/\s/g, "")).toContain("--color-bg-primary:18,26,35");
      expect(css.replace(/\s/g, "")).toContain("--folio-record-ink:156,205,232");
    }
  });
  it.each(designSamples)("$name は通常のJSON取込・CSS・タイトルバー検証を通る", sample => {
    expect(parseDesignPack(formatDesignPack(sample))).toEqual(sample);
    expect(new TextEncoder().encode(sample.extension.css).length).toBeLessThan(MAX_EXTENSION_CSS);
    expect(extensionCss(sample.extension.css)).toContain(":host");
    expect(titlebarMarkup(sample.titlebar!).fragment.querySelectorAll('[data-titlebar-action="design"]')).toHaveLength(1);
  });
  it.each(designSamples)("$name の全画面と編集のslotを維持する", sample => {
    // Startup can occur on any saved route; route-specific slots are rendered
    // only after the worker receives the current route.
    expect(extensionMarkup(sample.extension.html).querySelectorAll("[data-native-view]")).toHaveLength(0);
    for (const [route, name] of [["/demo","library"],["/works/7","work"],["/stats","stats"],["/settings/play-status","play-status"],["/settings/shortcut","shortcuts"],["/settings/design","library"]]) {
      let html = "";
      const app = {data:{route}, escape:String, render:(value:string) => {html=value;}, onData:vi.fn(), onEvent:vi.fn()};
      runInNewContext(sample.extension.javascript, {app});
      const slots = extensionMarkup(html).querySelectorAll("[data-native-view]");
      expect(slots).toHaveLength(1);
      expect(slots[0].getAttribute("data-native-view")).toBe(name);
    }
  });
  it("構成と配色を各案の最終ソースから再生成できる", () => {
    const files = [...["glass","gallery","atelier","orbit","index"].flatMap(name => [name + ".css",name + "-titlebar.css"]), "folio.css"];
    const before = files.map(file => readFileSync("src/lib/designSamples/" + file,"utf8"));
    execFileSync(process.execPath,["script/build-design-samples.mjs"]);
    expect(files.map(file => readFileSync("src/lib/designSamples/" + file,"utf8"))).toEqual(before);
    for (const [id, selector, color] of [["glass",".home-feature","22,27,34"],["gallery",".home-feature","20,35,43"],["atelier",".atelier-work","34,32,29"],["orbit",".orbit-stage","20,23,24"],["index",".index-desk","23,22,28"]]) {
      const pack = designSamples.find(sample => sample.extension.id === id)!;
      expect(pack.extension.css).toContain(selector);
      expect(pack.extension.css.replace(/\s/g, "")).toContain("--color-bg-primary:" + color);
      expect(pack.extension.nativeLayout).toBe(id);
      expect(pack.extension.css).toContain(":host([data-theme=light])");
    }
  });
});
