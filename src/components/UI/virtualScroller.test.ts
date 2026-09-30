import { afterEach, describe, expect, it, vi } from "vitest";
import { useVirtualScroller } from "./virtualScroller";

class ResizeObserverMock implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("useVirtualScroller", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resets the container to the absolute top when requested", () => {
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    const scroller = useVirtualScroller();
    const node = document.createElement("div");
    node.scrollTop = 320;

    const action = scroller.container(node, { scrollToTop: true });

    expect(node.scrollTop).toBe(0);

    action.destroy();
  });
});
