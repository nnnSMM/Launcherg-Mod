// Fixed cover/caption proportions keep the editorial shelf aligned. Only the
// visible rows (plus one surrounding row) mount, even for large collections.
export function calculateAtelierShelf(count: number, width: number, scroll: number, viewport: number) {
  const gap = 24;
  if (count <= 0 || width <= 0) return { totalHeight: 0, cells: [] };
  const columns = Math.max(1, Math.floor((width + gap) / (210 + gap)));
  const itemWidth = Math.floor((width - gap * (columns - 1)) / columns);
  const itemHeight = Math.round(itemWidth * 0.68) + 88;
  const stride = itemHeight + gap;
  const rows = Math.ceil(count / columns);
  const firstRow = Math.max(0, Math.floor(scroll / stride) - 1);
  const lastRow = Math.min(rows, Math.ceil((Math.max(0, scroll) + viewport) / stride) + 1);
  const cells = Array.from({ length: Math.max(0, Math.min(count, lastRow * columns) - firstRow * columns) }, (_, offset) => {
    const index = firstRow * columns + offset;
    return { index, left: (index % columns) * (itemWidth + gap), top: Math.floor(index / columns) * stride, width: itemWidth, height: itemHeight };
  });
  return { totalHeight: rows * stride - gap, cells };
}
