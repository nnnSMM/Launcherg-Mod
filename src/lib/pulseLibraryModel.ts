import type { CollectionElement } from "./types";

// The resume item comes from the complete collection, independently of filters.
export function latestPlayed(collection: CollectionElement[]): CollectionElement | null {
  let newest: CollectionElement | null = null;
  let latest = -Infinity;
  for (const element of collection) {
    const date = element.lastPlayAt ? Date.parse(element.lastPlayAt) : NaN;
    if (Number.isFinite(date) && date > latest) { newest = element; latest = date; }
  }
  return newest;
}

export function libraryPage(elements: CollectionElement[], requested: number, size = 24) {
  const pages = Math.max(1, Math.ceil(elements.length / size));
  const page = Math.max(0, Math.min(requested, pages - 1));
  return {page, pages, elements:elements.slice(page * size, (page + 1) * size)};
}
