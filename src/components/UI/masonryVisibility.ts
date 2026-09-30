type PositionedCell = { top: number; height: number };

const findFirstVisibleByBottom = <T extends PositionedCell>(
  column: T[],
  scrollTop: number,
): number => {
  let low = 0;
  let high = column.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (column[mid].top + column[mid].height < scrollTop) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
};

const findFirstByTop = <T extends PositionedCell>(
  column: T[],
  targetTop: number,
): number => {
  let low = 0;
  let high = column.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (column[mid].top < targetTop) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
};

export const calculateVisibleMasonryCells = <T extends PositionedCell>(
  columns: T[][],
  scrollTop: number,
  viewportHeight: number,
  buffer = 5,
): T[] => {
  const visible: T[] = [];
  for (const column of columns) {
    if (column.length === 0) continue;
    const first = findFirstVisibleByBottom(column, scrollTop);
    if (first >= column.length) continue;
    const lastByTop = findFirstByTop(column, scrollTop + viewportHeight);
    const last = lastByTop >= column.length ? column.length - 1 : lastByTop;
    const start = Math.max(first - buffer, 0);
    const end = Math.min(last + buffer, column.length - 1);
    visible.push(...column.slice(start, end + 1));
  }
  return visible;
};
