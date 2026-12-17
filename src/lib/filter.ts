export type Option<T> = { label: string; value: T; detail?: string; icon?: string; otherLabels?: string[] };

import type { CollectionElement } from "@/lib/types";
import { normalizeSearch } from "@/lib/normalizeSearch";
import { readable, type Readable, type Writable } from "svelte/store";
import { toHiragana, toRomaji } from "wanakana";

// 同じ読みを使う作品やブランドは、検索時に一度だけ変換する。
const readings = new Map<string, string[]>();
function aliases(ruby: string) {
  if (!ruby) return [];
  const known = readings.get(ruby);
  if (known) return known;
  const result = [ruby, toHiragana(ruby), toRomaji(ruby)];
  if (readings.size >= 8192) readings.clear();
  readings.set(ruby, result);
  return result;
}

export const collectionElementsToOptions = (elements: CollectionElement[]) =>
  elements.map(({ id, gamename, gamenameRuby, brandname, brandnameRuby }) => {
    // 共有キャッシュを超える一覧でも、入力するたびに同じ読みを変換し直さない。
    let labels: string[] | undefined;
    return {
      label: gamename,
      detail: brandname,
      value: id,
      get otherLabels() {
        labels ??= [...aliases(gamenameRuby), brandname, ...aliases(brandnameRuby)];
        return labels.slice();
      },
    };
  });

export const useFilter = <T>(
  query: Writable<string>,
  options: Readable<Option<T>[]>,
  getOptions: () => Option<T>[],
  delayMs = 200,
) => {
  const filtered = readable<Option<T>[]>([...getOptions()], (set) => {
    const cache = new Map<string, Option<T>[]>();
    let terms = new WeakMap<Option<T>, string[]>();
    let latestQuery = "";
    let lazyQueryTimer: ReturnType<typeof setTimeout> | null = null;

    const applyFilter = (rawQuery: string) => {
      const normalizedQuery = normalizeSearch(rawQuery.trim());
      if (!normalizedQuery) {
        set([...getOptions()]);
        return;
      }

      const cached = Array.from(cache.entries()).find(([input]) =>
        normalizedQuery.includes(input),
      );
      const targetOptions = cached ? cached[1] : getOptions();
      const nextFiltered = targetOptions.filter((option) => {
        let keys = terms.get(option);
        if (!keys) {
          keys = [option.label, ...(option.otherLabels ?? [])].map(normalizeSearch);
          terms.set(option, keys);
        }
        return keys.some((key) => key.includes(normalizedQuery));
      });
      if (cache.size >= 32) cache.clear();
      cache.set(normalizedQuery, nextFiltered);
      set(nextFiltered);
    };

    const unsubscribeQuery = query.subscribe((nextQuery) => {
      latestQuery = nextQuery;
      if (lazyQueryTimer) {
        clearTimeout(lazyQueryTimer);
      }
      if (!delayMs) {
        applyFilter(latestQuery);
        return;
      }
      lazyQueryTimer = setTimeout(() => {
        applyFilter(latestQuery);
        lazyQueryTimer = null;
      }, delayMs);
    });

    const unsubscribeOptions = options.subscribe(() => {
      cache.clear();
      terms = new WeakMap();
      applyFilter(latestQuery);
    });

    return () => {
      if (lazyQueryTimer) {
        clearTimeout(lazyQueryTimer);
      }
      unsubscribeQuery();
      unsubscribeOptions();
    };
  });

  return { query, filtered };
};
