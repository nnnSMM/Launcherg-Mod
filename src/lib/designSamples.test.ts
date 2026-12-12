import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { designSamples, previousToolOrderSamples } from "./designSamples";
import { formatDesignPack, MAX_EXTENSION_CSS, parseDesignPack } from "./designPack";
import { extensionCss, extensionMarkup } from "./extensionRuntime";
import { titlebarMarkup } from "./designTitlebar";
import postcss from "postcss";

describe("同梱デザインのJSON", () => {
  it("移行対象のOrbitとFolioの後ろにNagiを表示する", () => {
    expect(designSamples.map(sample => sample.extension.id)).toEqual(["orbit", "folio", "nagi"]);
  });
  it.each(designSamples)("$name の右側ツールは外観・プレイ・ヘルプの順で、既存操作を保持する", sample => {
    const before = previousToolOrderSamples.find(pack => pack.extension.id === sample.extension.id);
    const tools = (html: string) => [...extensionMarkup(html).querySelectorAll('.titlebar-preferences [data-titlebar-action]')].map(button => button.getAttribute('data-titlebar-action'));
    const actions = tools(sample.titlebar!.html);
    expect(actions).toEqual(sample.extension.id === 'folio' ? ['design','theme','companion','big-picture','help'] : ['design','theme','companion','big-picture']);
    if (before) expect([...actions].sort()).toEqual(tools(before.titlebar!.html).sort());
  });
  it("同梱デザインはBig Picture用の画面スタイルを通常パックに含める", () => {
    for (const sample of designSamples) {
      expect(sample.surfaces?.bigPicture).toContain(".big-picture");
      expect(sample.surfaces?.tooltip).toContain(".tippy-box");
      expect(sample.surfaces?.tooltip).toContain('[data-theme="light"]');
      expect(sample.surfaces?.screenshotWindow).toContain('.screenshot-window');
      expect(sample.surfaces?.screenshotWindow).toContain(':root[data-theme=light] .screenshot-window');
      expect(sample.surfaces?.trayMenu).toContain('.tray-root');
      expect(sample.surfaces?.trayMenu).toContain(':root[data-theme=light] .tray-root');
      for (const selector of ['.tray-primary-cta', '.tray-shortcut-card', '.tray-recent-name', '.tray-recent-meta', '.tray-play-glyph', '.tray-quit', ':focus-visible', '::-webkit-scrollbar-thumb']) expect(sample.surfaces?.trayMenu).toContain(selector);
      expect(new TextEncoder().encode(sample.surfaces!.trayMenu!).length).toBeLessThanOrEqual(8192);
      expect(parseDesignPack(formatDesignPack(sample))).toEqual(sample);
    }
  });
  it("Big Pictureの全配色を同梱デザインの各テーマが上書きする", () => {
    const source = readFileSync("src/views/BigPicture.svelte", "utf8").split("<style>")[1];
    const tokens = new Set([...source.matchAll(/var\((--bp-[\w-]+|--ink|--muted|--accent)\)/g)].map(match => match[1]));
    const palette = (rule: postcss.Rule) => new Map(rule.nodes.flatMap(node => node.type === "decl" ? [[node.prop, node.value] as const] : []));
    const [defaultDark, defaultLight] = postcss.parse(source.split("</style>")[0]).nodes as postcss.Rule[];
    const folio = postcss.parse(designSamples[1].surfaces!.bigPicture!).nodes[0] as postcss.Rule;
    const [orbitDark, orbitLight] = postcss.parse(designSamples[0].surfaces!.bigPicture!).nodes as postcss.Rule[];
    const [nagiDark, nagiLight] = postcss.parse(designSamples[2].surfaces!.bigPicture!).nodes as postcss.Rule[];
    for (const rule of [defaultDark, defaultLight, folio, orbitDark, orbitLight, nagiDark, nagiLight]) {
      const values = palette(rule);
      for (const token of tokens) {
        expect(values.has(token), `${rule.selector}: ${token}`).toBe(true);
        expect(values.get(token)).not.toContain(`var(${token})`);
      }
    }
    expect(palette(folio).get("--bp-page")).toBe("#101a24");
    expect(palette(folio).get("--accent")).toBe("#66c0f4");
    expect(palette(orbitDark).get("--accent")).toBe("#cbe959");
    expect(palette(orbitLight).get("--accent")).toBe("#466013");
    expect(palette(nagiDark).get("--accent")).toBe(designSamples[2].palettes!.dark.accent.toLowerCase());
    expect(palette(nagiLight).get("--accent")).toBe(designSamples[2].palettes!.light.accent.toLowerCase());
  });
  it("FolioはAtelierのホームとSessionの表紙・背景・詳細の構成を持つ", () => {
    const sample = designSamples.find(sample => sample.extension.id === "folio")!;
    expect(sample.extension.nativeLayout).toBe("folio");
    for (const selector of [".atelier-feature", ".session-art-backdrop", ".work-hero-cover img", ".work-information", ".desktop-content:has(.session-hero-overlay)"]) expect(sample.extension.css).toContain(selector);
    expect(sample.titlebar?.css).toContain("height:36px");
    for (const css of [sample.extension.css, sample.titlebar!.css]) {
      expect(css.replace(/\s/g, "")).toContain("--color-bg-primary:18,26,35");
      expect(css.replace(/\s/g, "")).toContain("--folio-record-ink:156,205,232");
    }
  });
  it.each(designSamples)("$name は通常のJSON取込・CSS・タイトルバー検証を通る", sample => {
    expect(parseDesignPack(formatDesignPack(sample))).toEqual(sample);
    expect(new TextEncoder().encode(sample.extension.css).length).toBeLessThan(MAX_EXTENSION_CSS);
    expect(extensionCss(sample.extension.css)).toContain(":host");
    const titlebar = titlebarMarkup(sample.titlebar!).fragment;
    expect(titlebar.querySelectorAll('[data-titlebar-action="design"]')).toHaveLength(1);
    expect(titlebar.querySelector('[data-titlebar-action="home"]')).toBeNull();
    for (const action of ["sidebar", "back", "forward", "add"]) {
      expect(titlebar.querySelectorAll(`[data-titlebar-action="${action}"]`)).toHaveLength(1);
    }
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
    for (const [id, selector, color] of [["orbit",".orbit-stage","20,23,24"]]) {
      const pack = designSamples.find(sample => sample.extension.id === id)!;
      expect(pack.extension.css).toContain(selector);
      expect(pack.extension.css.replace(/\s/g, "")).toContain("--color-bg-primary:" + color);
      expect(pack.extension.nativeLayout).toBe(id);
      expect(pack.extension.css).toContain(":host([data-theme=light])");
    }
  });
});
