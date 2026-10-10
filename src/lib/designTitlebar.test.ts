import { describe, expect, it } from "vitest";
import { exampleDesignPack, parseDesignPack, designRequestPrompt } from "./designPack";
import { titlebarMarkup } from "./designTitlebar";
import { exampleExtensionPack } from "./extensionExample";
const html = '<header><button data-titlebar-action="design">編集</button><div data-titlebar-drag>My Launcher</div><button data-titlebar-action="minimize">−</button><button data-titlebar-action="maximize">□</button><button data-titlebar-action="close">×</button></header>';
describe("HTML・CSSで作るタイトルバー", () => {
  it("任意の構成・SVG・CSSをパックと依頼文に保持し、操作を接続する", () => {
    const titlebar = { html, css: ':host{height:64px}header{display:grid;grid-template-columns:auto 1fr auto auto auto}button{border-radius:20px}' };
    const pack = parseDesignPack(JSON.stringify({ ...exampleDesignPack, titlebar }));
    expect(pack.titlebar).toEqual(titlebar);
    expect(designRequestPrompt("タイトルバーを変える", pack)).toContain('data-titlebar-action');
    const result = titlebarMarkup(titlebar);
    expect(result.fragment.querySelectorAll('button[type="button"]')).toHaveLength(4);
    expect(result.css).toContain('grid-template-columns');
    expect(titlebarMarkup(exampleExtensionPack.titlebar!).fragment.querySelector('[data-titlebar-drag]')?.textContent).toContain("Launcherg");
  });
  it.each([
    html.replace('data-titlebar-action="close"', 'data-titlebar-action="design"'),
    html.replace('data-titlebar-action="close"', 'data-titlebar-action="invoke"'),
    html.replace('data-titlebar-drag', 'data-other'),
    html.replace('<button data-titlebar-action="close">×</button>', '<div data-titlebar-action="close">×</div>'),
    html.replace('<button data-titlebar-action="design">編集</button>', ''),
  ])("復帰・ウィンドウ操作を欠くHTMLや不正な操作を拒否する", value => {
    expect(() => titlebarMarkup({ html: value, css: '' })).toThrow();
  });
  it("HTMLをサニタイズし、外部CSSを拒否する", () => {
    const result = titlebarMarkup({html:html+'<script>evil()</script><img src="https://example.com/a"><button onclick="evil()">button</button>',css:''});
    expect(result.fragment.querySelector('script,img,[onclick]')).toBeNull();
    expect(() => titlebarMarkup({html,css:'@import "https://example.com";'})).toThrow();
  });
});
