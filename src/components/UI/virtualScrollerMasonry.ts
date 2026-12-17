import type { CollectionElement } from "@/lib/types";
import { calculateVisibleMasonryCells } from "./masonryVisibility";
import { chooseColumns, greedyScore, nextTop } from "./masonryPlacement";
import { type Readable, derived } from "svelte/store";

type Tile = { height: number; element: CollectionElement };
type Position = { top: number; left: number; width: number };
export type Cell = Position & Tile;
export type Layout = Cell[][];

type Grid<T extends Tile> = {
  minItemWidth: number;
  itemGap: number;
  bulk: boolean;
  measure: (item: CollectionElement, width: number) => T;
};

const library: Grid<Tile> = {
  minItemWidth: 208,
  itemGap: 16,
  bulk: false,
  measure(element, width) {
    const { thumbnailWidth: w, thumbnailHeight: h } = element;
    return { height: w && h && w > 0 ? Math.floor((width / w) * h) : 128, element };
  },
};

function bottom(column: Cell[]) {
  const last = column[column.length - 1];
  return last ? last.top + last.height : 0;
}

export function evaluateGreedy(base: Layout, remaining: CollectionElement[], itemWidth: number) {
  const heights = remaining.map(item => library.measure(item, itemWidth).height);
  return greedyScore(base.map(bottom), heights, 0, library.itemGap, false);
}

function dimensions(width: number, min: number, gap: number) {
  const columns = Math.max(1, Math.floor((width + gap) / (min + gap)));
  return { columns, itemWidth: Math.floor((width - gap * (columns - 1)) / columns) };
}

type Placement = { columns: number; heights: number[]; order: number[] };

function place<T extends Tile>(items: CollectionElement[], columns: number, width: number, grid: Grid<T>, last?: Placement) {
  const tiles = items.map(item => grid.measure(item, width));
  // Only the column count and ordered heights affect placement within one grid.
  // Keep the last search separate from resize-only layouts, which retain their columns.
  const heights = tiles.map(tile => tile.height);
  const order = last && last.columns === columns && last.heights.length === heights.length &&
    heights.every((h, i) => Object.is(h, last.heights[i]))
    ? last.order : chooseColumns(heights, columns, grid.itemGap, grid.bulk);
  if (last) Object.assign(last, { columns, heights, order });
  const layout: (T & Position)[][] = Array.from({ length: columns }, () => []);
  tiles.forEach((tile, i) => {
    const col = order[i];
    const top = nextTop(bottom(layout[col]), grid.itemGap);
    layout[col].push({ top, left: col * (width + grid.itemGap), width, ...tile });
  });
  return layout;
}

export function calculateLayouts(elements: CollectionElement[], containerWidth: number) {
  if (!containerWidth || !elements.length) return { layout: [], columns: 0, itemWidth: 0 };
  const { columns, itemWidth } = dimensions(containerWidth, library.minItemWidth, library.itemGap);
  return { layout: place(elements, columns, itemWidth, library), columns, itemWidth };
}

export const useVirtualScrollerMasonry = (
  elements: Readable<CollectionElement[]>,
  setVirtualHeight: (height: number) => void,
  contentsWidth: Readable<number>,
  contentsScrollY: Readable<number>,
  containerHeight: Readable<number>,
) => useMasonry(elements, setVirtualHeight, contentsWidth, contentsScrollY, containerHeight, library);

export function useMasonry<T extends Tile>(
  elements: Readable<CollectionElement[]>,
  setVirtualHeight: (height: number) => void,
  contentsWidth: Readable<number>,
  contentsScrollY: Readable<number>,
  containerHeight: Readable<number>,
  grid: Grid<T>,
) {
  const { itemGap, minItemWidth, bulk, measure } = grid;
  let placement: Placement = { columns: 0, heights: [], order: [] };
  let layout: (T & Position)[][] = [];
  const snapshot = ({ id, playStatus, thumbnail, thumbnailWidth, thumbnailHeight }: CollectionElement) =>
    ({ id, playStatus, thumbnail, thumbnailWidth, thumbnailHeight });
  let previous: ReturnType<typeof snapshot>[] = [];

  const layouts = derived([elements, contentsWidth], ([items, container]) => {
    if (!container || !items.length) {
      placement = { columns: 0, heights: [], order: [] };
      layout = [];
      previous = [];
      setVirtualHeight(0);
      return layout;
    }
    const { columns, itemWidth: width } = dimensions(container, minItemWidth, itemGap);
    const changed = items.length !== previous.length || items.some((item, i) => {
      const old = previous[i];
      return item.id !== old.id || (bulk && (item.playStatus !== old.playStatus ||
        item.thumbnail !== old.thumbnail || item.thumbnailWidth !== old.thumbnailWidth ||
        item.thumbnailHeight !== old.thumbnailHeight));
    });

    if (columns !== layout.length || changed) {
      layout = place(items, columns, width, grid, placement);
    } else {
      // Preserve column assignments on resize. Only the status editor refreshes
      // matching objects in place, including changes unrelated to geometry.
      const latest = bulk ? new Map(items.map(item => [item.id, item])) : null;
      layout = layout.map((column, index) => {
        let top = 0;
        return column.map(({ element }) => {
          const tile = measure(latest?.get(element.id) ?? element, width);
          const cell = { top, left: index * (width + itemGap), width, ...tile };
          top = bulk ? top + (tile.height + itemGap) : top + tile.height + itemGap;
          return cell;
        });
      });
    }
    previous = items.map(snapshot);
    const heights = layout.map(bottom);
    const usable = bulk ? heights.filter(Number.isFinite) : heights;
    setVirtualHeight(usable.length ? Math.max(...usable) : 0);
    return layout;
  });

  const visibleLayouts = derived([layouts, contentsScrollY, containerHeight], ([cells, y, height]) =>
    calculateVisibleMasonryCells(cells, y, height));
  return { visibleLayouts };
}
