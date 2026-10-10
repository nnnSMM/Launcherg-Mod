import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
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
