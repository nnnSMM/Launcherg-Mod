import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tick } from "svelte";
import APopoverTestHelper from "./APopoverTestHelper.svelte";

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
});
