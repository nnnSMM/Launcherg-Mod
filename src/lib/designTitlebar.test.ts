import { describe, expect, it } from "vitest";
import { exampleDesignPack, parseDesignPack, designRequestPrompt } from "./designPack";
import { titlebarMarkup } from "./designTitlebar";
import { exampleExtensionPack } from "./extensionExample";
import { sessionTitlebar } from "./sessionTitlebar";
const html = '<header><button data-titlebar-action="design">編集</button><div data-titlebar-drag>My Launcher</div><button data-titlebar-action="minimize">−</button><button data-titlebar-action="maximize">□</button><button data-titlebar-action="close">×</button></header>';
describe("HTML・CSSで作るタイトルバー", () => {
  it("任意の構成・SVG・CSSをパックと依頼文に保持し、操作を接続する", () => {
    const titlebar = { html, css: ':host{height:64px}header{display:grid;grid-template-columns:auto 1fr auto auto auto}button{border-radius:20px}' };
    const pack = parseDesignPack(JSON.stringify({ ...exampleDesignPack, titlebar }));
    expect(pack.titlebar).toEqual(titlebar);
    expect(designRequestPrompt("タイトルバーを変える", pack)).toContain('data-titlebar-action');
    const result = titlebarMarkup(titlebar);
    expect(result.fragment.querySelectorAll('button[type="button"]')).toHaveLength(5);
    expect(result.fragment.querySelector('[data-titlebar-action="update"]')?.textContent).toBe('更新');
    expect(result.css).toContain('grid-template-columns');
    expect(titlebarMarkup(exampleExtensionPack.titlebar!).fragment.querySelector('[data-titlebar-drag]')?.textContent).toContain("Launcherg");
  });
  it("作成者が指定した更新ボタンを維持して重複させない", () => {
    const custom = html.replace('<div data-titlebar-drag>', '<button data-titlebar-action="update">新しい版</button><div data-titlebar-drag>');
    const fragment = titlebarMarkup({html:custom,css:''}).fragment;
    expect(fragment.querySelectorAll('[data-titlebar-action="update"]')).toHaveLength(1);
    expect(fragment.querySelector('[data-titlebar-action="update"]')?.textContent).toBe('新しい版');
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
  it("保存済み旧サンプルの固定SVGだけを状態別に補い、元の定義を変更しない", () => {
    const legacy = {
      ...sessionTitlebar,
      html:sessionTitlebar.html
        .replace(/<svg data-titlebar-state="normal"[\s\S]*?<\/svg><svg data-titlebar-state="maximized"[\s\S]*?<\/svg>/, '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14"/></svg>')
        .replace(/<svg data-titlebar-state="dark"[\s\S]*?<\/svg><svg data-titlebar-state="light"[\s\S]*?<\/svg>/, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 15A8 8 0 0 1 9 5a8 8 0 1 0 10 10"/></svg>'),
    };
    expect(legacy.html).not.toContain("data-titlebar-state");
    const result = titlebarMarkup(legacy);
    expect(result.fragment.querySelectorAll('[data-titlebar-state]')).toHaveLength(4);
    expect(result.fragment.querySelector('[data-titlebar-state="maximized"] rect')).not.toBeNull();
    expect(result.fragment.querySelector('[data-titlebar-state="light"] circle')).not.toBeNull();
    expect(legacy.html).not.toContain("data-titlebar-state");
  });
  it("独自の最大化アイコンや文字を置き換えず、任意の状態別SVGを保持する", () => {
    const custom = html.replace('>□</button>', '><svg data-titlebar-state="normal"><circle r="3"/></svg><svg data-titlebar-state="maximized"><path d="M1 2h3"/></svg></button>');
    expect(titlebarMarkup({html:custom,css:""}).fragment.querySelector('[data-titlebar-state="maximized"] path')?.getAttribute("d")).toBe("M1 2h3");
    expect(titlebarMarkup({html,css:""}).fragment.querySelector('[data-titlebar-action="maximize"]')?.innerHTML).toBe("□");
    const drawing = html.replace('>□</button>', '><svg><circle r="3"/></svg></button>');
    const control = titlebarMarkup({html:drawing,css:""}).fragment.querySelector('[data-titlebar-action="maximize"]')!;
    expect(control.querySelectorAll("svg")).toHaveLength(1);
    expect(control.querySelector("[data-titlebar-state]")).toBeNull();
  });
});
