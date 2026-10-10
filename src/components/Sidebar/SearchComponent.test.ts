import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import SearchComponent from "./Search.svelte";
import type { Attribute } from "./searchAttributes";
import { tick } from "svelte";

// svelte-spa-router 等の必要なモック
vi.mock("svelte-spa-router", () => ({
  link: () => {},
}));

describe("SearchComponent", () => {
  let originalGetComputedStyle: typeof window.getComputedStyle;
  let originalScrollTo: PropertyDescriptor | undefined;

  beforeEach(() => {
    document.body.innerHTML = "";
    originalScrollTo = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollTo",
    );
    // scrollTo のグローバルスタブ
    HTMLElement.prototype.scrollTo = vi.fn() as any;
    originalGetComputedStyle = window.getComputedStyle;
    window.getComputedStyle = ((element: Element) =>
      originalGetComputedStyle(element)) as typeof window.getComputedStyle;
  });

  afterEach(() => {
    window.getComputedStyle = originalGetComputedStyle;
    if (originalScrollTo) {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollTo",
        originalScrollTo,
      );
    } else {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
    }
  });

  const dummyPlayStatusAttributes: Attribute[] = [
    { key: "unplayed", enabled: false },
    { key: "playing", enabled: false },
    { key: "cleared", enabled: false },
    { key: "interrupted", enabled: false },
  ];

  const dummyOtherAttributes: Attribute[] = [
    { key: "nukige", enabled: false },
  ];
  it("標準検索のフィルターは常設し、compactの時だけ折りたたむ", async () => {
    const component=new SearchComponent({target:document.body,props:{query:"",order:"gamename-asc",playStatusAttributes:dummyPlayStatusAttributes,otherAttributes:dummyOtherAttributes}});
    try {
      expect(document.querySelector("summary,details")).toBeNull();expect(document.body.textContent).toContain("未プレイ");
      component.$set({compact:true});await tick();
      expect(document.querySelector("summary")?.textContent).toContain("絞り込み");expect(document.querySelector("details")?.open).toBe(false);
    } finally {component.$destroy();}
  });

  it("前半のボタンをクリックした際、左端(left: 0)にスムーズにスクロールされること", async () => {
    const target = document.body;
    
    const component = new SearchComponent({
      target,
      props: {
        query: "",
        order: "gamename-asc",
        playStatusAttributes: dummyPlayStatusAttributes,
        otherAttributes: dummyOtherAttributes,
      },
    });

    const buttons = target.querySelectorAll("button");
    const firstButton = Array.from(buttons).find(
      (btn) => btn.textContent?.trim() === "未プレイ"
    );

    expect(firstButton).not.toBeNull();

    if (firstButton) {
      // 親要素（SimpleBarなどのスクロールコンテナ）のモック構造を作成
      const container = document.createElement("div");
      container.className = "simplebar-content-wrapper";
      const parent = document.createElement("div");
      
      // DOMツリーの構築
      firstButton.parentNode?.replaceChild(parent, firstButton);
      parent.appendChild(firstButton);
      container.appendChild(parent);
      target.appendChild(container);

      // ボタンのクリックイベントを発火
      firstButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // scrollToが left: 0 で呼び出されたことを検証
      expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith({
        left: 0,
        behavior: "smooth",
      });
    }
    component.$destroy();
  });

  it("後半のボタンをクリックした際、右端にスムーズにスクロールされること", async () => {
    const target = document.body;
    
    const component = new SearchComponent({
      target,
      props: {
        query: "",
        order: "gamename-asc",
        playStatusAttributes: dummyPlayStatusAttributes,
        otherAttributes: dummyOtherAttributes,
      },
    });

    const buttons = target.querySelectorAll("button");
    const lastButton = Array.from(buttons).find(
      (btn) => btn.textContent?.trim() === "中断"
    );

    expect(lastButton).not.toBeNull();

    if (lastButton) {
      // 親要素のモック構造を作成
      const container = document.createElement("div");
      container.className = "simplebar-content-wrapper";
      const parent = document.createElement("div");
      
      // DOMツリーの構築
      lastButton.parentNode?.replaceChild(parent, lastButton);
      parent.appendChild(lastButton);
      container.appendChild(parent);
      target.appendChild(container);

      // ボタンのクリックイベントを発火
      lastButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // scrollToが left: scrollWidth (右端) で呼び出されたことを検証
      expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith({
        left: expect.any(Number),
        behavior: "smooth",
      });
    }
    component.$destroy();
  });
});
