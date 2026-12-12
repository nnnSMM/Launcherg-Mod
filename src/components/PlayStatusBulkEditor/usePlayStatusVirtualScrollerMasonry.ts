import type { CollectionElement } from "@/lib/types";
import { useMasonry } from "@/components/UI/virtualScrollerMasonry";
import type { Readable } from "svelte/store";

interface MasonryOptions {
  minItemWidth: number;
  itemGap: number;
  tileInternalPadding: number;
  titleAreaHeight?: number;
  placeholderAspectRatio?: number;
}

export function usePlayStatusVirtualScrollerMasonry(
  elements: Readable<CollectionElement[]>,
  setVirtualHeight: (height: number) => void,
  contentsWidth: Readable<number>,
  contentsScrollY: Readable<number>,
  containerHeight: Readable<number>,
  options: MasonryOptions
) {
  const { tileInternalPadding, titleAreaHeight = 40, placeholderAspectRatio = 4 / 3 } = options;
  return useMasonry(elements, setVirtualHeight, contentsWidth, contentsScrollY, containerHeight, {
    minItemWidth: options.minItemWidth,
    itemGap: options.itemGap,
    bulk: true,
    measure(element, width) {
      const { thumbnailWidth: w, thumbnailHeight: h } = element;
      const imgDisplayWidth = Math.max(1, width - 2 * tileInternalPadding);
      const imgDisplayHeight = Math.floor(w && h && w > 0
        ? imgDisplayWidth * (h / w)
        : imgDisplayWidth / placeholderAspectRatio);
      return { height: imgDisplayHeight + titleAreaHeight, element, imgDisplayWidth, imgDisplayHeight };
    },
  });
}
