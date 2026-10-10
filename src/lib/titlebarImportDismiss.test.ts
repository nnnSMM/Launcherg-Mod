import { describe, expect, it, vi } from "vitest";
import { dismissTitlebarImport } from "./titlebarImportDismiss";

describe("generated titlebar import menu", () => {
  it("closes outside and on Escape, while keeping panel and shadow trigger clicks inside", () => {
    const panel = document.createElement("div");
    const option = panel.appendChild(document.createElement("button"));
    const host = document.createElement("div");
    const trigger = host.attachShadow({ mode: "open" }).appendChild(document.createElement("button"));
    trigger.dataset.titlebarAction = "add";
    document.body.append(panel, host);
    const close = vi.fn();
    const action = dismissTitlebarImport(panel, close);
    option.click();
    trigger.click();
    expect(close).not.toHaveBeenCalled();
    document.body.click();
    expect(close).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledTimes(2);
    action.destroy();
    document.body.click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledTimes(2);
    panel.remove(); host.remove();
  });
});
