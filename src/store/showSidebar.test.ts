import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const prepareDesign = async (nativeLayout: "index" | "session" | "pulse" | "shiori") => {
  const [{ customDesign }, { exampleDesignPack }] = await Promise.all([
    import("@/store/customDesign"),
    import("@/lib/designPack"),
  ]);
  customDesign.setRenderingEnabled(true);
  customDesign.apply({
    ...exampleDesignPack,
    extension: {
      ...exampleDesignPack.extension,
      nativeLayout,
      permissions: [],
    },
  });
  return customDesign;
};

describe("custom design sidebar visibility", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  it("Shioriは専用の閉じた初期状態を持ち、他案の開閉を変更しない", async () => {
    const {showSidebar} = await import("./showSidebar");
    await prepareDesign("shiori");
    expect(get(showSidebar)).toBe(false);
    showSidebar.set(true);
    expect(localStorage.getItem("shiori-show-sidebar")).toBe("true");
    await prepareDesign("pulse");
    expect(get(showSidebar)).toBe(false);
    await prepareDesign("shiori");
    expect(get(showSidebar)).toBe(true);
  });
  it("Pulseの目録は初期状態で閉じ、他のデザインの表示状態へ影響しない", async () => {
    const { showSidebar } = await import("./showSidebar");
    await prepareDesign("pulse");
    expect(get(showSidebar)).toBe(false);
    showSidebar.set(true);
    expect(localStorage.getItem("pulse-show-sidebar")).toBe("true");
    await prepareDesign("session");
    expect(get(showSidebar)).toBe(false);
    await prepareDesign("pulse");
    expect(get(showSidebar)).toBe(true);
  });

  it("Index starts hidden and keeps its visibility separate from the legacy setting", async () => {
    const { showSidebar } = await import("./showSidebar");
    expect(get(showSidebar)).toBe(true);
    await prepareDesign("index");

    expect(get(showSidebar)).toBe(false);
    showSidebar.set(true);
    expect(get(showSidebar)).toBe(true);
    expect(localStorage.getItem("show-sidebar")).toBe("true");
    showSidebar.update((visible) => !visible);
    expect(get(showSidebar)).toBe(false);
    expect(localStorage.getItem("show-sidebar")).toBe("true");
    expect(localStorage.getItem("index-show-sidebar")).toBe("false");
  });

  it("Session uses its own hidden default and does not change the legacy setting", async () => {
    const { showSidebar } = await import("./showSidebar");
    showSidebar.set(false);
    await prepareDesign("session");

    expect(get(showSidebar)).toBe(false);
    showSidebar.set(true);
    expect(get(showSidebar)).toBe(true);
    expect(localStorage.getItem("show-sidebar")).toBe("false");
    expect(localStorage.getItem("session-show-sidebar")).toBe("true");
  });

  it("returns to the legacy visibility when the custom design is deactivated", async () => {
    const { showSidebar } = await import("./showSidebar");
    showSidebar.set(true);
    const customDesign = await prepareDesign("index");

    expect(get(showSidebar)).toBe(false);
    showSidebar.set(false);
    customDesign.deactivate();
    expect(get(showSidebar)).toBe(true);
  });

  it("reuses the saved Index visibility after the stores are reloaded", async () => {
    const { showSidebar } = await import("./showSidebar");
    await prepareDesign("index");
    showSidebar.set(true);

    vi.resetModules();
    const [{ customDesign }, { showSidebar: reloadedSidebar }] = await Promise.all([
      import("@/store/customDesign"),
      import("./showSidebar"),
    ]);
    customDesign.setRenderingEnabled(true);
    expect(get(reloadedSidebar)).toBe(true);
  });
});
