import { describe, expect, it } from "vitest";
import { readDesignImport } from "./automaticDesign";
import { DESIGN_SURFACES, NATIVE_LAYOUTS, parseDesignPack } from "./designPackCore";
import { preflightDesignPack, validateDesignImport } from "./designPreflight";
import { nativeViewForRoute } from "./extensionNativeViews";
import { extensionMarkup } from "./extensionRuntime";
import { titlebarMarkup } from "./designTitlebar";

const colors = {background:"#101217",surface:"#181C24",raised:"#222832",accent:"#74DBBB"};
const recipe = {
  format:"launcherg-design", version:1, name:"Sea Glass", id:"sea-glass", layout:"session",
  density:"spacious", corners:"square", type:"sans", artwork:"full",
  dark:colors, light:colors,
};

describe("チャット用デザインを組み立てる", () => {
  it("暗いライト配色も補正し、既存のパック・補助画面・タイトルバーの契約を満たす", () => {
    const text = JSON.stringify(recipe);
    const pack = readDesignImport(text);
    expect(parseDesignPack(JSON.stringify(pack))).toEqual(pack);
    expect(pack.palettes?.dark.background).toBe(colors.background);
    expect(pack.palettes?.light.background).not.toBe(colors.background);
    expect(Object.keys(pack.surfaces ?? {})).toEqual([...DESIGN_SURFACES]);
    expect(pack.surfaces?.overlay).toContain("data-theme=light");
    expect(pack.surfaces?.bigPicture).toContain("--bp-page:");
    expect(titlebarMarkup(pack.titlebar!).fragment.querySelectorAll("button[data-titlebar-action]")).toHaveLength(11);
    expect(preflightDesignPack(text)).toMatchObject({staticStatus:"pass", interactionStatus:"not-run"});
  });

  it.each(NATIVE_LAYOUTS)("%sでルートに対応する標準部品を一つだけ描画する", layout => {
    const pack = readDesignImport(JSON.stringify({...recipe, layout}));
    if (layout !== "session") expect(titlebarMarkup(pack.titlebar!).fragment.querySelector('[data-titlebar-action="sidebar"]')).toBeTruthy();
    const routes = ["/demo", "/works/101?title=test", "/stats", "/settings/play-status", "/settings/shortcut", "/settings/design"];
    const app = {data:{route:"/"}, render:(_html: string) => {}, onData:(_draw: () => void) => {}, onEvent:() => {}};
    let redraw = () => {};
    let output = "";
    app.onData = draw => { redraw = draw; };
    app.render = html => { output = html; };
    new Function("app", pack.extension.javascript)(app);
    for (const route of routes) {
      app.data.route = route;
      redraw();
      const root = extensionMarkup(output);
      const slots = root.querySelectorAll("[data-native-view]");
      expect(slots).toHaveLength(1);
      expect(slots[0].getAttribute("data-native-view")).toBe(route === "/settings/design" ? "library" : nativeViewForRoute(route));
      expect(root.querySelectorAll(".ai-nav")).toHaveLength(layout === "session" ? 1 : 0);
    }
  });

  it("ワークスペース、タイトルバー、各補助画面のCSSを置き換えても標準の操作接続と色補正を使える", () => {
    const input = { ...recipe, css: ".ai-shell{display:flex}", titlebar: {css:""},
      surfaces:{memo: ".CodeMirror{font-size:20px}", bigPicture:"", portals:".glass-menu-surface{border-radius:0}"} };
    const pack = validateDesignImport(JSON.stringify(input));
    expect(pack.extension.css).toBe(input.css);
    expect(pack.extension.javascript).toBe(readDesignImport(JSON.stringify(recipe)).extension.javascript);
    expect(pack.palettes?.light.background).not.toBe(colors.background);
    expect(pack.titlebar?.css).toBe("");
    expect(titlebarMarkup(pack.titlebar!).fragment.querySelector('[data-titlebar-action="close"]')).not.toBeNull();
    expect(pack.surfaces).toMatchObject(input.surfaces);
    expect(pack.surfaces?.overlay).toContain("data-theme=light");
  });

  it.each([
    [{layout:"unknown"}, "design.layout"],
    [{dark:{...colors, background:"red"}}, "design.dark.background"],
    [{javascript:"app.render('unused')"}, "design.javascript"],
  ])("不正な指定を対象の項目名とともに返す", (fields, path) => {
    expect(() => readDesignImport(JSON.stringify({...recipe, ...fields}))).toThrow(path);
  });
});
