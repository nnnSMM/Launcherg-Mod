import { writable } from "svelte/store";
import { open as tauriOpen } from "@tauri-apps/plugin-shell";

export function createWritable<T>(initialValue: T) {
  let _value = initialValue;
  const store = writable<T>(initialValue);
  store.subscribe((v) => {
    _value = v;
  });
  return [store, () => _value] as const;
}

export const readLocalStorageJson = <T>(key: string, initialValue: T): T => {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) {
      return initialValue;
    }
    return JSON.parse(stored) as T;
  } catch (error) {
    console.warn(
      `[localStorageWritable] Resetting invalid value for "${key}".`,
      error,
    );
    try {
      localStorage.removeItem(key);
    } catch (removeError) {
      console.warn(
        `[localStorageWritable] Failed to remove invalid value for "${key}".`,
        removeError,
      );
    }
    return initialValue;
  }
};

export const writeLocalStorageJson = <T>(key: string, value: T) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(
      `[localStorageWritable] Failed to write value for "${key}".`,
      error,
    );
  }
};

export const localStorageWritable = <T>(key: string, initialValue: T) => {
  const stored = readLocalStorageJson<T | undefined>(key, undefined);
  const store = writable<T>(stored === undefined ? initialValue : stored);
  // Svelte immediately delivers the initial value. Only persist it if missing
  // or invalid, avoiding a synchronous round trip for every restored setting.
  let restored = stored !== undefined;
  store.subscribe((value) => {
    if (!restored) writeLocalStorageJson(key, value);
    restored = false;
  });
  return store;
};

export const createLocalStorageWritable = <T>(key: string, initialValue: T) => {
  let _value = initialValue;
  const store = localStorageWritable<T>(key, initialValue);
  store.subscribe((v) => {
    _value = v;
  });
  return [store, () => _value] as const;
};

export type Cache<S extends string | number, U> = Record<
  S,
  { createdAt: number; value: U; version?: number }
>;

type LocalStorageCacheOptions = {
  invalidateMilliseconds?: number;
  version?: number;
};

const DAY_MILLISECONDS = 1000 * 60 * 60 * 24;

export type LocalStorageCacheGetter<K extends string | number, T> = ((
  key: K
) => Promise<T>) & {
  peek: (key: K) => T | undefined;
  setValue: (key: K, value: T) => void;
};

export const createLocalStorageCache = <K extends string | number, T>(
  key: string,
  fetcher: (key: K) => Promise<T>,
  options: number | LocalStorageCacheOptions = DAY_MILLISECONDS
): LocalStorageCacheGetter<K, T> => {
  const invalidateMilliseconds =
    typeof options === "number"
      ? options
      : options.invalidateMilliseconds ?? DAY_MILLISECONDS;
  const version = typeof options === "number" ? undefined : options.version;
  const initialValue = {} as Cache<K, T>;
  const [cache, getCache] = createLocalStorageWritable(key, initialValue);

  const isFresh = (
    cached: Cache<K, T>[K] | undefined,
    now: number
  ): cached is Cache<K, T>[K] =>
    !!cached &&
    typeof cached.createdAt === "number" &&
    now < cached.createdAt + invalidateMilliseconds &&
    (version === undefined || cached.version === version);

  const prune = (now: number) => {
    cache.update((currentCache) => {
      let changed = false;
      const nextCache = {} as Cache<K, T>;
      for (const [cacheKey, cached] of Object.entries(currentCache) as [
        string,
        Cache<K, T>[K],
      ][]) {
        if (isFresh(cached, now)) {
          nextCache[cacheKey as K] = cached;
        } else {
          changed = true;
        }
      }
      return changed ? nextCache : currentCache;
    });
  };

  const getter = (async (key: K): Promise<T> => {
    const now = new Date().getTime();
    prune(now);
    const cached = getCache()[key];
    if (isFresh(cached, now)) {
      return cached.value;
    }
    const value = await fetcher(key);
    const createdAt = new Date().getTime();
    cache.update((v) => {
      return {
        ...v,
        [key]: { value: value, createdAt, version },
      };
    });
    return value;
  }) as LocalStorageCacheGetter<K, T>;

  getter.peek = (key: K) => getCache()[key]?.value;
  getter.setValue = (key: K, value: T) => {
    const createdAt = new Date().getTime();
    cache.update((v) => ({
      ...v,
      [key]: { value, createdAt, version },
    }));
  };

  return getter;
};

export const convertSpecialCharacters = (str: string) => {
  const tempElement = document.createElement("textarea");
  tempElement.innerHTML = str;
  const val = tempElement.value;
  tempElement.remove();
  return val;
};

export const isNotNullOrUndefined = <T>(
  src: T | null | undefined
): src is T => {
  return src !== null && src !== undefined;
};

export const rand = (max = 100000) => Math.floor(Math.random() * max);

export const formatPlayTime = (totalSeconds: number): string => {
  // 2時間未満 (分で表示)
  if (totalSeconds < 7200) {
    const minutes = Math.floor(totalSeconds / 60);
    return `${minutes}分`;
  }

  // 2時間以上 (時間で表示)
  const hours = totalSeconds / 3600;
  return `${Math.floor(hours * 10) / 10}時間`;
};

export const formatRecordedTime = (seconds: number): string =>
  seconds > 0 && seconds < 60 ? "1分未満" : formatPlayTime(seconds);

export const formatLastPlayed = (
  isoString: string | null | undefined,
): string => {
  if (!isoString) {
    return "";
  }

  const lastPlayedDate = new Date(isoString);
  const now = new Date();

  // 時間をリセットして日付のみで比較
  lastPlayedDate.setHours(0, 0, 0, 0);
  now.setHours(0, 0, 0, 0);

  const diffTime = now.getTime() - lastPlayedDate.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return "今日";
  }
  if (diffDays === 1) {
    return "昨日";
  }
  if (diffDays <= 14) {
    return `${diffDays}日前`;
  }

  // 14日以上前なら年月日を表示
  return new Date(isoString).toLocaleDateString("ja-JP");
};

export async function handleExternalLink(url: string) {
  const isWebUrl = url.startsWith("http://") || url.startsWith("https://");
  if (!isWebUrl) return;

  try {
    if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
      await tauriOpen(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  } catch (e) {
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }
}

export function handleMarkdownClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const anchor = target.closest("a");
  if (anchor) {
    const href = anchor.getAttribute("href") || "";
    if (href.startsWith("http://") || href.startsWith("https://")) {
      e.preventDefault();
      // The shell plugin opens _blank links again at body even if default was prevented.
      if (anchor.target === "_blank" && (window as any).__TAURI_INTERNALS__) {
        e.stopPropagation();
      }
      void handleExternalLink(href);
    }
  }
}

