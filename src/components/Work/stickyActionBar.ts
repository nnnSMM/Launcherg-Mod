type StickyActionBarObservation = Pick<
  IntersectionObserverEntry,
  "isIntersecting" | "boundingClientRect" | "rootBounds"
>;

export const shouldStickActionBar = (
  entry: StickyActionBarObservation,
) => {
  if (!entry.rootBounds) return false;

  return (
    !entry.isIntersecting &&
    entry.boundingClientRect.bottom > entry.boundingClientRect.top &&
    entry.boundingClientRect.bottom <= entry.rootBounds.top
  );
};
