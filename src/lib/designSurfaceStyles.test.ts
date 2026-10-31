import { afterEach, describe, expect, it } from "vitest";
import { applySurfaceStyles, applyTooltipStyles, scopedSurfaceCss, scopedTooltipCss } from "./designSurfaceStyles";

afterEach(() => { applySurfaceStyles(null); applyTooltipStyles(null); document.body.replaceChildren(); });

describe("補助画面のAIデザイン", () => {
  it("ツールチップCSSは表示中のツールチップ内部だけに作用し、画面CSSとは独立して解除できる", () => {
    document.body.innerHTML = '<div id="app"><div class="tippy-box"><span>通常画面</span></div></div><div data-tippy-root><div class="tippy-box"><span>説明</span></div></div>';
    const css = scopedTooltipCss('span{color:red} .tippy-box::before{content:"!"}');
    const style = document.createElement("style"); style.textContent = css; document.head.append(style);
    try {
      const rule = style.sheet!.cssRules[0] as CSSStyleRule;
      expect([...document.querySelectorAll(rule.selectorText)].map(element => element.textContent)).toEqual(["説明"]);
      expect(css).toContain('::before');
      applySurfaceStyles("bigPicture", ".big-picture{color:blue}");
      applyTooltipStyles('.tippy-box{color:red}');
      applyTooltipStyles(null);
      expect(document.getElementById('launcherg-design-tooltip')).toBeNull();
      expect(document.getElementById('launcherg-ai-surface')).not.toBeNull();
    } finally { style.remove(); }
  });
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
  it("説明用CSSだけを使う一時停止画面でも標準表示へ戻せる", () => {
    applyTooltipStyles('.tippy-box{color:red}');
    applySurfaceStyles("overlay", null, () => applyTooltipStyles(null), true);
    document.getElementById("launcherg-ai-surface-recovery")!.shadowRoot!.querySelector("button")!.click();
    expect(document.getElementById("launcherg-design-tooltip")).toBeNull();
    expect(document.documentElement.dataset.aiSurface).toBeUndefined();
  });
});
