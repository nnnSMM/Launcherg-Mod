import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextMenuComponent from "./ContextMenu.svelte";
import { tick } from "svelte";

describe("ContextMenu", () => {
  let component: ContextMenuComponent | undefined;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    component?.$destroy();
    component = undefined;
  });

  it("コンテキストメニューコンテナがグラス仕様（bg-bg-secondary/70, backdrop-blur-md, shadow-lg）を持っていること", () => {
    const target = document.body;
    component = new ContextMenuComponent({
      target,
      props: {
        x: 100,
        y: 100,
        options: [{ label: "テストオプション", onSelect: () => {} }],
      },
    });

    const menuEl = target.querySelector('[role="menu"]');
    expect(menuEl).not.toBeNull();
    if (menuEl) {
      expect(menuEl.className).toContain("glass-menu-surface");
    }

    const buttonEl = target.querySelector("button");
    expect(buttonEl).not.toBeNull();
    if (buttonEl) {
      const classes = buttonEl.className.split(" ");
      expect(classes).toContain("bg-transparent");
      expect(classes).not.toContain("bg-bg-tertiary");
    }
  });
  it("Shadow DOMではウィンドウ座標に対応するbodyへ配置し、破棄時に取り除く", () => {
    const host=document.createElement("div");document.body.append(host);
    const target=document.createElement("div"), root=host.attachShadow({mode:"open"});root.append(target);
    const select=vi.fn();component=new ContextMenuComponent({target,props:{x:100,y:200,options:[{label:"選ぶ",onSelect:select}]}});
    const menu=document.body.querySelector('[role="menu"]') as HTMLElement;
    expect(menu?.parentElement).toBe(document.body);expect(root.querySelector('[role="menu"]')).toBeNull();
    expect(menu.style.left).toBe("100px");expect(menu.style.top).toBe("200px");
    menu.querySelector("button")!.click();expect(select).toHaveBeenCalledOnce();
    component.$destroy();component=undefined;expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
  it("表示後に候補へフォーカスし、矢印とEscで移動・復帰、外側のクリックで閉じる", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    component = new ContextMenuComponent({ target: document.body, props: {
      x: 10, y: 10, options: ["一", "二"].map(label => ({ label, onSelect: vi.fn() })),
    } });
    const close = vi.fn();
    component.$on("close", close);
    const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const items = document.querySelectorAll('[role="menuitem"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(items[0]));
    key("ArrowUp");
    expect(document.activeElement).toBe(items[1]);
    key("Escape");
    expect(document.activeElement).toBe(opener);
    expect(close).toHaveBeenCalledOnce();
    opener.addEventListener("click", event => event.stopPropagation());
    opener.click();
    expect(close).toHaveBeenCalledTimes(2);
  });
  it("右下端ではメニュー全体を画面内へ移し、リサイズにも追従する", async () => {
    component = new ContextMenuComponent({target:document.body,props:{x:1000,y:750,options:[{label:"選ぶ",onSelect:vi.fn()}]}});
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    Object.defineProperties(menu,{offsetWidth:{value:200},offsetHeight:{value:120}});
    await tick(); await tick();
    expect(menu.style.left).toBe(`${window.innerWidth - 208}px`);
    expect(menu.style.top).toBe(`${window.innerHeight - 128}px`);
    component.$set({x:20,y:30}); await tick(); await tick();
    expect(menu.style.left).toBe("20px"); expect(menu.style.top).toBe("30px");
  });
});
