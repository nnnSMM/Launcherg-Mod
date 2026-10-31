import { afterEach, describe, expect, it } from "vitest";
import { applySurfaceStyles, scopedSurfaceCss } from "./designSurfaceStyles";

afterEach(() => { applySurfaceStyles(null); document.body.replaceChildren(); });

describe("補助画面のAIデザイン", () => {
  it("複雑なセレクターと疑似要素をアプリ内に限定する", () => {
    document.body.innerHTML = '<div id="app"><div class="card"><button class="play">中</button></div></div><button class="play">外</button>';
    const css = scopedSurfaceCss('.card :is(.play, .other) { color: red } .play:hover::before { content: "x" } @media (max-width: 800px) { .play { display: grid } }');
    const style = document.createElement("style"); style.textContent = css; document.head.append(style);
    try {
      const first = style.sheet!.cssRules[0] as CSSStyleRule;
      const matches = document.querySelectorAll(first.selectorText);
      expect(matches).toHaveLength(1);
      expect(matches[0].textContent).toBe("中");
      expect(css).toContain("::before");
      expect(css).toContain("@media");
    } finally { style.remove(); }
  });
  it.each(['@import "https://example.test/x";', '.x{background:url(https://example.test)}', '@keyframes x{from{opacity:0}to{opacity:1}}', '.x{color:r\\65 d}'])('危険または非対応のCSSを拒否する: %s', css => {
    expect(() => scopedSurfaceCss(css)).toThrow();
    expect(document.querySelector('style[media="not all"]')).toBeNull();
  });
  it("画面切替や標準復帰で前のスタイルを取り除く", () => {
    applySurfaceStyles("bigPicture", ".big-picture{color:red}");
    expect(document.documentElement.dataset.aiSurface).toBe("bigPicture");
    expect(document.getElementById("launcherg-ai-surface")?.textContent).toContain(".big-picture");
    applySurfaceStyles("companion", ".mobile-shell{color:blue}");
    expect(document.querySelectorAll("#launcherg-ai-surface")).toHaveLength(1);
    expect(document.getElementById("launcherg-ai-surface")?.textContent).not.toContain(".big-picture");
    expect(document.getElementById("launcherg-ai-surface-recovery")?.parentElement).toBe(document.body);
    applySurfaceStyles(null);
    expect(document.getElementById("launcherg-ai-surface")).toBeNull();
    expect(document.documentElement.dataset.aiSurface).toBeUndefined();
    expect(document.getElementById("launcherg-ai-surface-recovery")).toBeNull();
  });
  it("一時停止画面の復帰ボタンはCSSの作用範囲外にあり、標準表示へ戻せる", () => {
    applySurfaceStyles("overlay", ".fixed{display:none}");
    const host = document.getElementById("launcherg-ai-surface-recovery")!;
    expect(host.parentElement).toBe(document.body);
    host.shadowRoot!.querySelector("button")!.click();
    expect(document.getElementById("launcherg-ai-surface")).toBeNull();
  });
});
