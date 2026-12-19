export type Option<T> = {
  label: string;
  value: T;
  detail?: string;
  icon?: string;
  otherLabels?: string[];
  matches?: (normalizedQuery: string) => boolean;
  prepareSearch?: () => void;
};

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
    let names: string[] | undefined;
    let converted: string[] | undefined;
    const getAliases = () => labels ??= [...aliases(gamenameRuby), brandname, ...aliases(brandnameRuby)];
    const getNames = () => names ??= [gamename, gamenameRuby, brandname, brandnameRuby].map(normalizeSearch);
    const getConverted = () => converted ??= getAliases().map(normalizeSearch);
    return {
      label: gamename,
      detail: brandname,
      value: id,
      get otherLabels() {
        return getAliases().slice();
      },
      prepareSearch() {
        getNames();
        getConverted();
      },
      matches(input: string) {
        if (getNames().some(name => name.includes(input))) return true;
        // 通常の仮名は正規化済み。長音・英字混じりの読みやローマ字検索は従来の変換も使う。
        if (/^[ぁ-ゖ一-龯0-9]+$/.test(input) &&
            /^[ぁ-ゖァ-ヶ0-9]*$/.test(gamenameRuby ?? "") &&
            /^[ぁ-ゖァ-ヶ0-9]*$/.test(brandnameRuby ?? "")) return false;
        return getConverted().some(name => name.includes(input));
      },
    };
  });

// Build the optional reading index in short idle slices. An immediate query
// still works synchronously even if the WebView has not granted idle time.
function prepareWhenIdle<T>(options: Option<T>[]) {
  if (typeof requestIdleCallback !== "function" || !options.some(option => option.prepareSearch)) return;
  let index = 0;
  const prepare = (deadline: IdleDeadline) => {
    const until = performance.now() + 4;
    while (index < options.length && deadline.timeRemaining() > 1 && performance.now() < until) {
      options[index++].prepareSearch?.();
    }
    if (index < options.length) task = requestIdleCallback(prepare);
  };
  let task = requestIdleCallback(prepare);
  return () => cancelIdleCallback(task);
}

export const useFilter = <T>(
  query: Writable<string>,
  options: Readable<Option<T>[]>,
  getOptions: () => Option<T>[],
  delayMs = 200,
) => {
  const filtered = readable<Option<T>[]>([], (set) => {
    const cache = new Map<string, Option<T>[]>();
    let terms = new WeakMap<Option<T>, string[]>();
    let latestQuery = "";
    let optionsReady = false;
    let cancelPreparation: (() => void) | undefined;
    let lazyQueryTimer: ReturnType<typeof setTimeout> | null = null;

    const applyFilter = (rawQuery: string) => {
      const normalizedQuery = normalizeSearch(rawQuery.trim());
      if (!normalizedQuery) {
        set([...getOptions()]);
        return;
      }

      const exact = cache.get(normalizedQuery);
      if (exact) {
        set(exact);
        return;
      }
      let targetOptions = getOptions();
      for (const [input, matches] of cache) {
        if (matches.length < targetOptions.length && normalizedQuery.includes(input)) {
          targetOptions = matches;
        }
      }
      const nextFiltered = targetOptions.filter((option) => {
        if (option.matches) return option.matches(normalizedQuery);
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
      // The initial options subscription below applies this query exactly once.
      if (!optionsReady) return;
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

    const unsubscribeOptions = options.subscribe((items) => {
      optionsReady = true;
      cancelPreparation?.();
      cancelPreparation = prepareWhenIdle(items);
      if (lazyQueryTimer) {
        clearTimeout(lazyQueryTimer);
        lazyQueryTimer = null;
      }
      cache.clear();
      terms = new WeakMap();
      applyFilter(latestQuery);
    });

    return () => {
      cancelPreparation?.();
      if (lazyQueryTimer) {
        clearTimeout(lazyQueryTimer);
      }
      unsubscribeQuery();
      unsubscribeOptions();
    };
  });

  return { query, filtered };
};
