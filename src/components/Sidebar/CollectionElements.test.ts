import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("simplebar", () => ({
  default: class SimpleBarMock {
    unMount() {}
  },
}));

import { tick } from "svelte";
import { getCollectionElementSeed } from "@/mock/demoCatalog";
import CollectionElements from "./CollectionElements.svelte";

describe("CollectionElements loading state", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("大量の作品は表示範囲だけを描画し、キーボードで末尾まで移動できる", async () => {
    const seed = getCollectionElementSeed(39837)!;
    const elements = Array.from({ length: 1500 }, (_, id) => ({ ...seed, id, icon: "" }));
    const component = new CollectionElements({
      target: document.body,
      props: { desktop: true, collectionElement: [{ label: "すべて", elements }] },
    });
    try {
      const first = document.querySelector("a")!;
      expect(document.querySelectorAll("a").length).toBeLessThan(50);
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await tick();
      await tick();
      expect(document.activeElement?.closest("[data-row]")?.getAttribute("aria-posinset")).toBe("1500");
      component.$set({ collectionElement: [
        { label: "A", elements: elements.slice(0, 1) },
        { label: "B", elements: elements.slice(1) },
      ] });
      await tick();
      expect(document.querySelector("a")).toBeNull();
      document.querySelector("button")!.click();
      await tick();
      expect(document.querySelectorAll("a")).toHaveLength(1);
    } finally {
      component.$destroy();
    }
  });

  it("does not show a false empty result while the collection is loading", async () => {
    const component = new CollectionElements({
      target: document.body,
      props: { collectionElement: [], loading: true },
    });

    expect(
      document.querySelector('[aria-label="ゲーム一覧を読み込み中"]'),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "表示できるゲームがありません",
    );

    component.$set({ desktop: true, collectionElement: [{ label: "すべて", elements: [] }] });
    await tick();
    expect(document.querySelector('[role="status"] .library-item')).not.toBeNull();
    component.$destroy();
  });
});
