import { afterEach, describe, it, expect, vi } from "vitest";
import { parseMarkdown } from "./markdown";

// @tauri-apps/api/core の convertFileSrc をモックする
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `tauri-src://${path}`,
}));

describe("parseMarkdown", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    '<svg><a xlink:href="javascript:alert(1)">x</a></svg>',
    '<svg><animate attributeName="href" values="javascript:alert(1)"></animate></svg>',
    '<svg><foreignObject><p onclick="alert(1)">x</p></foreignObject></svg>',
    '<math><mtext><img src="x" onerror="alert(1)"></mtext></math>',
    '<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>',
  ])("SVG/MathMLの能動コンテンツを許可しない: %s", (md) => {
    const html = parseMarkdown(md);
    expect(html).not.toMatch(/<(?:svg|math|animate|foreignObject|script|annotation-xml)/i);
    expect(html).not.toMatch(/(?:javascript:|xlink:|onerror|onclick)/i);
  });

  it("HTML要素でもnamespace属性・未知の属性/要素を拒否する", () => {
    const html = parseMarkdown('<p xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="javascript:alert(1)" style="color:red">safe</p><a href="&#106;avascript:alert(1)" ping="https://evil.test" target="_blank">link</a><animate attributeName="href" values="javascript:alert(1)"></animate>');
    expect(html).toContain('<p>safe</p>');
    expect(html).toContain('<a>link</a>');
    expect(html).not.toMatch(/(?:xmlns|xlink|javascript|style=|ping=|target=|animate)/i);
  });

  it("SVG/HTML data URL画像を拒否し通常のPNG画像を維持する", () => {
    const html = parseMarkdown('<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg"><img src="data:text/html;base64,PHNjcmlwdD4="><img src="data:image/png;base64,aGVsbG8=">');
    expect(html).not.toContain('src="data:image/svg');
    expect(html).not.toContain('src="data:text/html');
    expect(html).toContain('src="data:image/png;base64,aGVsbG8="');
  });

  it("DOMParserがない場合も未検証HTMLを返さない", () => {
    vi.stubGlobal("DOMParser", undefined);
    expect(parseMarkdown('<svg onload="alert(1)"></svg>')).not.toContain('<svg');
  });
  it("通常のマークダウンがHTMLに正しく変換されること", () => {
    const md = "# 見出し\n\n- リスト1\n- リスト2\n\nこれは**太字**です。";
    const html = parseMarkdown(md);
    expect(html).toContain('<h1 id="見出し">見出し</h1>');
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>リスト1</li>");
    expect(html).toContain("<strong>太字</strong>");
  });

  it("Web画像パス（http, https）はそのまま出力されること", () => {
    const md = "![web画像](https://example.com/image.png)";
    const html = parseMarkdown(md);
    expect(html).toContain('src="https://example.com/image.png"');
    expect(html).toContain('alt="web画像"');
  });

  it("dataスキーム画像はそのまま出力されること", () => {
    const md = "![data画像](data:image/png;base64,iVBORw0KGgo=)";
    const html = parseMarkdown(md);
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  it("ローカル画像パスは convertFileSrc が適用されたパスに変換されること", () => {
    const md = "![ローカル画像](C:\\path\\to\\local\\image.png)";
    const html = parseMarkdown(md);
    expect(html).toContain('src="tauri-src://C:\\path\\to\\local\\image.png"');
    expect(html).toContain('alt="ローカル画像"');
  });

  it("危険なHTMLとイベント属性を除去すること", () => {
    const md = '<script>alert(1)</script><img src="https://example.com/a.png" onerror="alert(1)"><a href="javascript:alert(1)">x</a>';
    const html = parseMarkdown(md);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('src="https://example.com/a.png"');
  });
});
