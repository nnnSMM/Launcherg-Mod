export const INDEX_ITEM_HEIGHT = 148;
const GAP = 28;

// Keep the two-column reading order and bound the range after a filter change.
export function calculateIndexCatalogue(count: number, width: number, scroll: number, viewport: number) {
  if (count <= 0 || width <= 0) return { totalHeight: 0, cells: [] as { index: number; left: number; top: number; width: number; height: number }[] };
  const columns = width >= 840 ? 2 : 1;
  const itemWidth = (width - GAP * (columns - 1)) / columns;
  const rows = Math.ceil(count / columns);
  const first = Math.min(rows - 1, Math.max(0, Math.floor(scroll / INDEX_ITEM_HEIGHT) - 1));
  const end = Math.min(rows, first + Math.ceil(Math.max(0, viewport) / INDEX_ITEM_HEIGHT) + 3);
  const cells = Array.from({ length: Math.min(count, end * columns) - first * columns }, (_, offset) => {
    const index = first * columns + offset;
    return { index, left: (index % columns) * (itemWidth + GAP), top: Math.floor(index / columns) * INDEX_ITEM_HEIGHT, width: itemWidth, height: INDEX_ITEM_HEIGHT };
  });
  return { totalHeight: rows * INDEX_ITEM_HEIGHT, cells };
}
