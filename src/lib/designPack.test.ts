import { describe, expect, it } from "vitest";
import { contrastRatio, designPackVariables, designRequestPrompt, designPackSchema, exampleDesignPack, formatDesignPack, MAX_DESIGN_LENGTH, parseDesignPack } from "./designPack";
const sample = () => JSON.parse(JSON.stringify(exampleDesignPack));
describe("AIデザインの検証", () => {
  it("補助画面CSSを任意指定でき、未知の画面とUTF-8で8KB超のCSSを拒否する", () => {
    const pack = sample();
    pack.surfaces = {bigPicture: ".big-picture{color:red}", companion: ".mobile-shell{color:blue}", tooltip: ".tippy-box{color:red}"};
    expect(parseDesignPack(JSON.stringify(pack)).surfaces).toEqual(pack.surfaces);
    pack.surfaces.unknown = "";
    expect(() => parseDesignPack(JSON.stringify(pack))).toThrow();
    delete pack.surfaces.unknown;
    pack.surfaces.bigPicture = "あ".repeat(2731);
    expect(() => parseDesignPack(JSON.stringify(pack))).toThrow("8KB");
  });
  it("引退した専用権限を新規生成向けSchemaに出さず、既存パックの定義は失わない", () => {
    expect(JSON.stringify(designPackSchema)).not.toContain("queue.");
    const old = sample(); old.extension.permissions = ["library.read", "queue.read", "queue.write"];
    expect(parseDesignPack(JSON.stringify(old)).extension.permissions).toEqual(old.extension.permissions);
  });
  it("明暗のサンプルを検証し、指定された値だけCSS変数にする", () => {
    const pack = parseDesignPack(JSON.stringify(exampleDesignPack));
    expect(designPackVariables(pack, "light")["--color-accent-primary"]).toBe("102, 50, 139");
    expect(designPackVariables(pack, "dark")["--session-action-text"]).toBe("39, 22, 62");
    expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
  });
  it.each([
    (p: any) => { p.version = 2; },
    (p: any) => { p.css = "body{display:none}"; },
    (p: any) => { p.extension.view = "hidden"; },
    (p: any) => { p.extension.permissions = ["invoke"]; },
    (p: any) => { p.extension.id = "../other"; },
    (p: any) => { p.palettes.dark.background = "url(https://example.com)"; },
    (p: any) => { p.palettes.dark.text = p.palettes.dark.background; },
    (p: any) => { delete p.palettes.light; },
    (p: any) => { p.palettes.dark.actionText = p.palettes.dark.accent; },
  ])("未対応の値やコード・読めない配色を拒否する", mutate => {
    const pack = sample(); mutate(pack);
    expect(() => parseDesignPack(JSON.stringify(pack))).toThrow();
  });
  it("不正なJSON、大きすぎる入力、未知のキーを拒否する", () => {
    expect(() => parseDesignPack("```json\n{}\n```" )).toThrow("JSON");
    expect(() => parseDesignPack("あ".repeat(MAX_DESIGN_LENGTH / 2))).toThrow("64KB");
    expect(() => parseDesignPack(JSON.stringify(sample()).replace('"format":', '"__proto__":{},"format":'))).toThrow("未対応");
  });
  it("整形後のJSONがUTF-8上限を超える場合はコンパクト形式にする", () => {
    const pack = sample();
    const encoder = new TextEncoder();
    const baseBytes = encoder.encode(JSON.stringify(pack)).byteLength;
    const oldScriptBytes = encoder.encode(pack.extension.javascript).byteLength;
    pack.extension.javascript = "あ".repeat(Math.floor((MAX_DESIGN_LENGTH - baseBytes + oldScriptBytes - 32) / 3));
    const compact = JSON.stringify(pack);
    expect(encoder.encode(compact).byteLength).toBeLessThanOrEqual(MAX_DESIGN_LENGTH);
    expect(compact.length).toBeLessThan(MAX_DESIGN_LENGTH);
    expect(encoder.encode(JSON.stringify(pack, null, 2)).byteLength).toBeGreaterThan(MAX_DESIGN_LENGTH);
    expect(formatDesignPack(pack)).toBe(compact);
  });
  it("参考ありは名前と取得できた配色だけを短い依頼文に加える", () => {
    const prompt = designRequestPrompt("表紙を大きく", exampleDesignPack);
    expect(prompt).toContain("表紙を大きく");
    expect(prompt).toContain('"launcherg-extension"');
    expect(prompt).toContain("frontend-design要約");
    expect(prompt).toContain('app.call("state.save",次のJSON,e.token) は state.write');
    expect(prompt).toContain(JSON.stringify({name:exampleDesignPack.name,dark:{background:"#191622",surface:"#252032",raised:"#332B43",accent:"#CEB8FF"},light:{background:"#FAF7FF",surface:"#F0EAF9",raised:"#E5DBF0",accent:"#66328B"}}));
    expect(prompt).not.toContain("exePath");
    expect(prompt).not.toContain(exampleDesignPack.extension.javascript);
    expect(prompt.length - designRequestPrompt("表紙を大きく").length).toBeLessThan(300);
  });
  it("従来のCSS配色を明暗で読み分け、解析できた色だけを参考にする", () => {
    const reference = {...exampleDesignPack, palettes:undefined, extension:{...exampleDesignPack.extension,
      view:"workspace" as const, nativeLayout:"folio" as const,
      css:':host([data-theme="light"]){--color-bg-primary: 246,240,234}\n:host{--color-bg-primary: 16,24,32; --color-accent-primary: 41,97,121; --ignored:";--color-bg-primary:250,251,252;";}\n@media(max-width:1px){:host{--color-bg-primary:250,251,252;}}',
    }};
    const prompt = designRequestPrompt("青緑を強調色に", reference);
    expect(prompt).toContain(JSON.stringify({
      name:reference.name, layout:"folio", dark:{background:"#101820",accent:"#296179"},
      light:{background:"#f6f0ea",accent:"#296179"},
    }));
    expect(prompt).toContain("要望を優先");
    expect(prompt).not.toContain(reference.extension.css);
  });
  it("参考なしは要望と組み立て用の項目を提示する", () => {
    for (const prompt of [designRequestPrompt("ゼロから作る", null), designRequestPrompt("ゼロから作る")]) {
      expect(prompt).toContain("ゼロから作る");
      expect(prompt).toContain('"launcherg-extension"');
      expect(prompt).toContain("メモ保存・画像管理は標準部品");
      expect(prompt).toContain("/settings/play-status → play-status");
      expect(prompt).toContain("route.open の {route} は /、/demo、/stats");
      expect(prompt).toContain("lastPlayedAt/launchable");
      expect(prompt).toContain("ホームの情報配置");
      expect(prompt).toContain("構図の異なる案");
      expect(prompt).toContain("app.onEvent");
      expect(prompt).not.toMatch(/session|launcherg-design|layout:/i);
      expect(prompt).toContain('app.call("state.save",次のJSON,e.token) は state.write');
      expect(prompt).toContain("app.state（初回null）");
      expect(prompt).toContain("保存成功後に保持中の状態と表示を更新");
      expect(prompt).toContain("/、/demo、/extensions/current → library");
      expect(prompt).not.toContain("JSON Schema:");
      expect(prompt.length).toBeLessThan(2700);
      expect(prompt).not.toContain("参考の実装");
      expect(prompt).not.toContain(exampleDesignPack.name);
    }
  });
  it.each(["html", "css"])("タイトルバーの%sを文字数ではなくUTF-8の8KBで制限する", field => {
    const pack = sample();
    pack.titlebar = { html: "<header></header>", css: "" };
    pack.titlebar[field] = "あ".repeat(2731);
    expect(() => parseDesignPack(JSON.stringify(pack))).toThrow("8KB");
    pack.titlebar[field] = "あ".repeat(2730);
    expect(() => parseDesignPack(JSON.stringify(pack))).not.toThrow();
  });
});
