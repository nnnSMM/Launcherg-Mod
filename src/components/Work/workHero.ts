import type { CollectionElement } from "@/lib/types";

// Reserve the same space before and after the original image is measured.
export function workHero(game?: CollectionElement, measuredWidth = 0, measuredHeight = 0) {
  const width = measuredWidth || game?.thumbnailWidth || 0;
  const height = measuredHeight || game?.thumbnailHeight || 0;
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  const length = game?.gamename.length ?? 0;
  return {
    ratio,
    limit: width > 0 ? `${width * 1.5}px` : null,
    framed: ratio < 1.24 || (width > 0 && width < 360),
    titleSize: length > 40 ? "text-2xl" : length > 20 ? "text-3xl" : "text-4xl",
  };
}
