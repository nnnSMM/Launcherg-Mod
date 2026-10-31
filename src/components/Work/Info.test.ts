import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkById } from "@/mock/demoCatalog";

const mocks = vi.hoisted(() => ({
  getSeiyaUrl: vi.fn(),
  reportError: vi.fn(),
  open: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-shell", () => ({ open: mocks.open }));

vi.mock("@/store/seiya", () => ({
  seiya: { getUrl: mocks.getSeiyaUrl },
}));

vi.mock("@/store/memo", async () => {
  const { writable } = await import("svelte/store");
  return { memo: writable([]) };
});

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

import Info from "./Info.svelte";

describe("Work Info optional links", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it.each(["標準画面", "Orbit", "Folio"])("%sの作品詳細から外部リンクを開く", async (layout) => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    mocks.getSeiyaUrl.mockResolvedValue("https://example.com/seiya");
    const work = {...getWorkById(20988)!, officialHomePage:"https://example.com/official"};
    let target: HTMLElement | ShadowRoot = document.body;
    if (layout !== "標準画面") {
      const outer = document.createElement("div");
      document.body.append(outer);
      const workspace = outer.attachShadow({mode:"open"});
      const host = document.createElement("main");
      host.dataset.nativeView = "work";
      workspace.append(host);
      target = host.attachShadow({mode:"open"});
    }
    const component = new Info({target, props:{work, element:{id:work.id, gamename:work.name, brandname:work.brandName, sellday:work.sellday, totalPlayTimeSeconds:0, firstPlayAt:null, lastPlayAt:null, playStatus:0} as any}});
    try {
      await vi.waitFor(() => expect([...target.querySelectorAll("a")].some(link => link.textContent?.includes("誠也の部屋"))).toBe(true));
      for (const [label, url] of [
        ["公式サイト", "https://example.com/official"],
        ["エロゲー批評空間", `https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=${work.id}`],
        ["誠也の部屋", "https://example.com/seiya"],
      ]) {
        const anchor = [...target.querySelectorAll("a")].find(link => link.textContent?.includes(label))!;
        const event = new MouseEvent("click", {bubbles:true, cancelable:true, composed:true});
        anchor.firstElementChild!.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(mocks.open).toHaveBeenLastCalledWith(url);
      }
      expect(mocks.open).toHaveBeenCalledTimes(3);
    } finally { component.$destroy(); }
  });

  it("keeps the work view usable when the optional Seiya link fails", async () => {
    const error = new Error("network unavailable");
    mocks.getSeiyaUrl.mockRejectedValue(error);
    const work = getWorkById(20988);
    expect(work).not.toBeNull();
    const component = new Info({
      target: document.body,
      props: {
        work: work!,
        element: {
          id: work!.id,
          gamename: work!.name,
          brandname: work!.brandName,
          sellday: work!.sellday,
          totalPlayTimeSeconds: 0,
          firstPlayAt: null,
          lastPlayAt: null,
          playStatus: 0,
        } as any,
      },
    });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith("work.seiyaUrl", error);
    });

    expect(
      document.querySelector(`a[href="${work!.officialHomePage}"]`),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("エロゲー批評空間");
    component.$destroy();
  });
});
