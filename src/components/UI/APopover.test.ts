import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import Select from "./Select.svelte";
import APopoverTestHelper from "./APopoverTestHelper.svelte";
vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {...actual, onMount:(callback:()=>void | (()=>void)) => {
    const cleanup=callback(); if (typeof cleanup === "function") actual.onDestroy(cleanup);
  }};
});

describe("APopover", () => {
  let component: APopoverTestHelper | undefined;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    component?.$destroy();
    component = undefined;
  });

  it("検索中のIME確定と候補選択を分け、閉じると選択ボタンに戻る", async () => {
    const select = new Select({
      target: document.body,
      props: {
        enableFilter: true,
        options: [{ label: "指定なし", value: 0 }, { label: "作品名", value: 1, otherLabels: ["ブランド"] }],
        value: 0,
      },
    });
    try {
      const trigger = document.querySelector<HTMLButtonElement>(".ui-select")!;
      trigger.click();
      const filter = () => document.querySelector<HTMLInputElement>(".glass-menu-surface input")!;
      await vi.waitFor(() => expect(document.activeElement).toBe(filter()));
      const press = (key: string, isComposing = false) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true }));
      const search = async (text: string) => {
        filter().value = text;
        filter().dispatchEvent(new Event("input", { bubbles: true }));
        await tick();
      };
      await search("見つからない");
      press("Enter");
      expect(document.querySelector(".glass-menu-surface [role=status]")?.textContent).toContain("該当するゲームがありません");
      await search("ブランド");
      press("Enter", true);
      press("Escape", true);
      await tick();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      press("ArrowDown");
      expect(document.activeElement?.textContent).toContain("作品名");
      press("ArrowUp");
      expect(document.activeElement).toBe(filter());
      press("Enter");
      await tick();
      expect(trigger.textContent).toContain("作品名");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(trigger);
    } finally {
      select.$destroy();
    }
  });

  it("上矢印で末尾から開き、HomeとEndで両端を選べる", async () => {
    const select = new Select({ target: document.body, props: {
      focusOptions: true, options: [{ label: "先頭", value: 1 }, { label: "末尾", value: 2 }], value: 1,
    } });
    try {
      const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      document.querySelector<HTMLButtonElement>(".ui-select")!.focus();
      key("ArrowUp");
      await vi.waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe("末尾"));
      key("Home");
      expect(document.activeElement?.textContent?.trim()).toBe("先頭");
      key("End");
      expect(document.activeElement?.textContent?.trim()).toBe("末尾");
    } finally { select.$destroy(); }
  });

  it("keeps the panel above a low trigger when its content shrinks", async () => {
    component = new APopoverTestHelper({ target: document.body, props: { placement: "more-space" } });
    const trigger = document.querySelector<HTMLButtonElement>("#trigger-btn")!;
    const top = window.innerHeight - 180;
    trigger.parentElement!.getBoundingClientRect = () => new DOMRect(200, top, 32, 32);
    trigger.click();
    await tick();
    const panel = document.querySelector<HTMLElement>(".glass-menu-surface")!;
    let height = 220;
    Object.defineProperties(panel, {
      scrollHeight: { get: () => height },
      offsetHeight: { get: () => height },
    });
    for (height of [220, 100]) {
      window.dispatchEvent(new Event("resize"));
      await tick();
      await tick();
      expect(panel.style.top).toBe(`${top - height - 8}px`);
    }
  });

  it("renders the glass menu surface when opened", async () => {
    const target = document.body;
    component = new APopoverTestHelper({
      target,
    });
    await tick();

    const triggerBtn = target.querySelector("#trigger-btn") as HTMLButtonElement | null;
    expect(triggerBtn).not.toBeNull();

    triggerBtn?.click();
    await tick();
    await tick();

    const popoverContent = target.querySelector("#popover-content");
    expect(popoverContent).not.toBeNull();

    const container = popoverContent?.closest(".fixed") as HTMLDivElement | null;
    expect(container).not.toBeNull();
    expect(container?.className).toContain("glass-menu-surface");
    expect(container?.classList.contains("invisible")).toBe(false);
  });

  it("keeps the panel hidden until its fixed position is calculated", async () => {
    component = new APopoverTestHelper({ target: document.body });
    await tick();

    const triggerBtn = document.querySelector(
      "#trigger-btn",
    ) as HTMLButtonElement;
    triggerBtn.click();
    await tick();

    const panel = document
      .querySelector("#popover-content")
      ?.closest(".fixed") as HTMLDivElement | null;
    expect(panel?.classList.contains("invisible")).toBe(true);

    await tick();
    expect(panel?.classList.contains("invisible")).toBe(false);
    expect(panel?.style.top).not.toBe("");
    expect(panel?.style.left).not.toBe("");
  });

  it("keeps the popover open when a pointer drag starts inside and ends outside", async () => {
    const target = document.body;
    component = new APopoverTestHelper({
      target,
    });
    await tick();

    const triggerBtn = target.querySelector("#trigger-btn") as HTMLButtonElement | null;
    expect(triggerBtn).not.toBeNull();
    triggerBtn?.click();
    await tick();
    await tick();

    const popoverContent = target.querySelector("#popover-content") as HTMLDivElement | null;
    expect(popoverContent).not.toBeNull();

    popoverContent?.dispatchEvent(
      new Event("pointerdown", { bubbles: true, cancelable: true }),
    );
    document.body.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    await tick();

    expect(target.querySelector("#popover-content")).not.toBeNull();
  });
  it("recognizes a retargeted pointer event from its Shadow DOM trigger", async () => {
    const host=document.createElement("div");document.body.append(host);
    const target=document.createElement("div");host.attachShadow({mode:"open"}).append(target);
    component=new APopoverTestHelper({target});await tick();
    const trigger=target.querySelector("#trigger-btn") as HTMLButtonElement;
    trigger.click();await tick();await tick();
    trigger.dispatchEvent(new Event("pointerdown",{bubbles:true,composed:true}));
    document.body.dispatchEvent(new MouseEvent("click",{bubbles:true}));await tick();
    expect(document.querySelector("#popover-content")).not.toBeNull();
    document.body.dispatchEvent(new Event("pointerdown",{bubbles:true}));
    document.body.dispatchEvent(new MouseEvent("click",{bubbles:true}));await tick();
    expect(document.querySelector("#popover-content")).toBeNull();
  });
});
