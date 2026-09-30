import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("simplebar", () => ({
  default: class SimpleBarMock {
    unMount() {}
  },
}));

import CollectionElements from "./CollectionElements.svelte";

describe("CollectionElements loading state", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("does not show a false empty result while the collection is loading", () => {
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

    component.$destroy();
  });
});
