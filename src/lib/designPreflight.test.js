import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { preflightDesignPack } from "./designPreflight";
import { exampleDesignPack, NATIVE_LAYOUTS, DESIGN_SURFACES } from "./designPack";
import { designAuthoringKit } from "./designAuthoringKit";
import { designAuthoringProtocol } from "./designAuthoringProtocol";
import { nativeViewForRoute } from "./extensionNativeViews";
import { extensionAuthoringContract } from "./extensionContract";

const check = pack => preflightDesignPack(JSON.stringify(pack));

describe("外部AIが実行するデザイン検査", () => {
  it("正常JSONも実画面未確認を維持し、生成コードを実行しない", () => {
    const report = check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, javascript: "throw new Error('実行してはいけない');" } });
    expect(report.staticStatus).toBe("pass");
    expect(report.interactionStatus).toBe("not-run");
    expect(report.checks.filter(item => item.status === "not-run").map(item => item.id)).toEqual(designAuthoringProtocol.interactionChecks.map(item => item.id));
  });
  it("JSON・UTF-8容量・配色・CSS・タイトルバー・画面CSSをアプリと同じ条件で拒否する", () => {
    const invalid = [
      "{}", "あ".repeat(65536),
      JSON.stringify({ ...exampleDesignPack, palettes: { ...exampleDesignPack.palettes, dark: { ...exampleDesignPack.palettes?.dark, text: exampleDesignPack.palettes?.dark.background } } }),
      JSON.stringify({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, css: "div{background:url(https://example.com/x)}" } }),
      JSON.stringify({ ...exampleDesignPack, titlebar: { html: "<header data-titlebar-drag></header>", css: "" } }),
      JSON.stringify({ ...exampleDesignPack, surfaces: { tooltip: "@keyframes x{to{opacity:0}}" } }),
    ];
    for (const source of invalid) {
      const report = preflightDesignPack(source);
      expect(report.staticStatus).toBe("fail");
      expect(report.checks.find(item => item.id === "app-import")?.status).toBe("fail");
    }
  });
  it("awaitを許容し、不正JS構文と詳細画面の直接読込を壊す固定slotを検出する", () => {
    expect(check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, javascript: "await Promise.resolve();" } }).staticStatus).toBe("pass");
    const syntax = check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, javascript: "const = ;" } });
    expect(syntax.checks.find(item => item.id === "javascript-syntax")?.status).toBe("fail");
    const slot = check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, view: "workspace", permissions: ["library.read", "native.ui"], html: '<div data-native-view="library"></div>' } });
    expect(slot.checks.find(item => item.id === "initial-native-slot")?.status).toBe("fail");
  });
  it("除去されて無反応になる詳細リンクとonclickを検出し、data-eventの操作を許容する", () => {
    for (const html of ['<a href="/works/101">詳細</a>', '<button onclick="openWork(101)">詳細</button>']) {
      const report = check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, html } });
      expect(report.checks.find(item => item.id === "initial-interactions")?.status).toBe("fail");
    }
    expect(check({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, html: '<button data-event="open-work" data-id="101">詳細</button>' } }).staticStatus).toBe("pass");
  });
  it("参考ありの資料と依頼文で同じ実装契約を渡す", () => {
    const kit = JSON.parse(designAuthoringKit("既存機能を保持", exampleDesignPack));
    expect(kit.protocol).toEqual(designAuthoringProtocol);
    expect(kit.request).toContain(JSON.stringify(kit.protocol, null, 2));
    for (const value of [...NATIVE_LAYOUTS, ...DESIGN_SURFACES]) expect(extensionAuthoringContract).toContain(value);
    for (const item of designAuthoringProtocol.routes) for (const route of item.routes) {
      expect(nativeViewForRoute(route.replace(":registeredId", "101"))).toBe(item.nativeView === "host-managed-design" ? "design" : item.nativeView);
    }
  });
  it("配布する単一HTMLをそのまま開き、依存なしで同じ検査を実行する", () => {
    const html = readFileSync("src/lib/designAuthoringAssets/design-validator.html", "utf8");
    const kit = JSON.parse(designAuthoringKit("検査"));
    expect(kit.files).toEqual([{ path: "launcherg-design-check.html", mediaType: "text/html", content: html }]);
    const page = new JSDOM(html, { runScripts: "dangerously" });
    try {
      const source = page.window.document.getElementById("design-json");
      if (!(source instanceof page.window.HTMLTextAreaElement)) throw new Error("JSON入力がありません");
      source.value = JSON.stringify(exampleDesignPack);
      page.window.document.getElementById("check")?.click();
      expect(JSON.parse(page.window.document.getElementById("result").textContent)).toEqual(check(exampleDesignPack));
      source.value = "{}";
      page.window.document.getElementById("check")?.click();
      expect(JSON.parse(page.window.document.getElementById("result").textContent).staticStatus).toBe("fail");
    } finally { page.window.close(); }
  });
});
