import { derived } from "svelte/store";
import { localStorageWritable } from "@/lib/utils";
import type { CollectionElement } from "@/lib/types";

export const PLAY_NEXT_KEY = "session-play-next";
export function normalizePlayNext(value: unknown): number[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0))]
    : [];
}

// Resolve against the whole collection, so filtering or a failed refresh cannot erase the list.
export function resolvePlayNext(ids: number[], collection: CollectionElement[]): CollectionElement[] {
  const byId = new Map(collection.map(element => [element.id, element]));
  return ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
}

export function createPlayNext() {
  const saved = localStorageWritable<unknown>(PLAY_NEXT_KEY, []);
  const values = derived(saved, normalizePlayNext);
  return {
    subscribe: values.subscribe,
    toggle: (id: number) => {
      if (!Number.isSafeInteger(id) || id <= 0) return;
      saved.update(value => {
        const ids = normalizePlayNext(value);
        return ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
      });
    },
    remove: (id: number) => saved.update(value => normalizePlayNext(value).filter(item => item !== id)),
    move: (id: number, direction: -1 | 1, visibleIds?: number[]) => saved.update(value => {
      const ids = normalizePlayNext(value);
      const visible = visibleIds ? ids.filter(item => visibleIds.includes(item)) : ids;
      const index = visible.indexOf(id);
      const neighbor = visible[index + direction];
      if (index < 0 || neighbor === undefined) return ids;
      const source = ids.indexOf(id);
      const target = ids.indexOf(neighbor);
      [ids[source], ids[target]] = [ids[target], ids[source]];
      return ids;
    }),
  };
}

export const playNext = createPlayNext();
