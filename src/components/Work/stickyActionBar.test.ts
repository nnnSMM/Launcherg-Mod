import { describe, expect, it } from "vitest";
import { shouldStickActionBar } from "./stickyActionBar";

const createObservation = ({
  isIntersecting,
  targetTop,
  targetBottom = targetTop + 36,
  rootTop = 100,
  hasRootBounds = true,
}: {
  isIntersecting: boolean;
  targetTop: number;
  targetBottom?: number;
  rootTop?: number;
  hasRootBounds?: boolean;
}) => ({
  isIntersecting,
  boundingClientRect: {
    top: targetTop,
    bottom: targetBottom,
  } as DOMRectReadOnly,
  rootBounds: hasRootBounds
    ? ({ top: rootTop } as DOMRectReadOnly)
    : null,
});

describe("shouldStickActionBar", () => {
  it("keeps the original layout while the action position is visible", () => {
    expect(
      shouldStickActionBar(
        createObservation({ isIntersecting: true, targetTop: 100 }),
      ),
    ).toBe(false);
  });

  it("ignores the zero-size position while the cover palette is pending", () => {
    expect(
      shouldStickActionBar(
        createObservation({ isIntersecting: false, targetTop: 0, targetBottom: 0 }),
      ),
    ).toBe(false);
  });

  it("does not show the compact bar while the action position is below the viewport", () => {
    expect(
      shouldStickActionBar(
        createObservation({ isIntersecting: false, targetTop: 700 }),
      ),
    ).toBe(false);
  });

  it("keeps the original layout while any part of the action position remains visible", () => {
    expect(
      shouldStickActionBar(
        createObservation({
          isIntersecting: false,
          targetTop: 80,
          targetBottom: 116,
        }),
      ),
    ).toBe(false);
  });

  it("shows the compact bar only after the whole action position passes above the viewport", () => {
    expect(
      shouldStickActionBar(
        createObservation({
          isIntersecting: false,
          targetTop: 64,
          targetBottom: 100,
        }),
      ),
    ).toBe(true);
  });

  it("fails closed while the observer root bounds are unavailable", () => {
    expect(
      shouldStickActionBar(
        createObservation({
          isIntersecting: false,
          targetTop: -36,
          targetBottom: 0,
          hasRootBounds: false,
        }),
      ),
    ).toBe(false);
  });
});
