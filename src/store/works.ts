import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { getWorkByScrape } from "@/lib/scrapeWork";
import type { CollectionElement, Work } from "@/lib/types";
import { readLocalStorageJson, writeLocalStorageJson, type Cache } from "@/lib/utils";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";

const WORKS_CACHE_VERSION = 8;
const WORKS_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const DESCRIPTION_PREFETCH_DELAY_MS = 500;
const RETRY_DELAY_MS = 60_000;

type Story = Pick<Work, "name" | "brandName" | "description">;

// Local registration is enough for play, records, memos and screenshots.
// This temporary view never goes into the scraped work cache.
const registeredWork = (game: CollectionElement): Work => ({
  id: game.id,
  name: game.gamename,
  brandId: 0,
  brandName: game.brandname,
  sellday: game.sellday,
  detailStatus: "loading",
  officialHomePage: "",
  imgUrl: "",
  statistics: { playTime: "—", median: 0, average: 0, count: 0 },
  creators: { illustrators: [], writers: [], voiceActors: [] },
  musics: [],
});

const hasStoryDescription = (work: Story | undefined) =>
  typeof work?.description === "string" && !!work.description.trim();

const withStory = (work: Work, previous?: Story): Work => {
  if (hasStoryDescription(work) || !previous || !hasStoryDescription(previous)
      || !work.name || work.name !== previous.name || work.brandName !== previous.brandName) {
    return work;
  }
  return { ...work, description: previous.description };
};

// The desktop and development WebViews have separate localStorage origins.
// An optional local recovery file contains only stories, never launch settings.
const loadRecoveredStories = async (): Promise<Record<number, Story>> => {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return {};
  try {
    const bytes = await readFile(`work-stories-v${WORKS_CACHE_VERSION}.json`, {
      baseDir: BaseDirectory.AppLocalData,
    });
    const data = JSON.parse(new TextDecoder().decode(bytes));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
};

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const createWorks = () => {
  // A cache hit should not serialize the entire library back to WebView storage.
  const stored = readLocalStorageJson<Cache<number, Work>>("works-cache", {});
  const cache = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const save = () => writeLocalStorageJson("works-cache", cache);
  let recovered: ReturnType<typeof loadRecoveredStories> | undefined;
  const recover = () => recovered ??= loadRecoveredStories().then(stories => {
    let restored = false;
    for (const key of Object.keys(stories)) {
      const id = Number(key);
      const entry = cache[id];
      if (entry?.version !== WORKS_CACHE_VERSION || entry.value?.id !== id) continue;
      const value = withStory(entry.value, stories[id]);
      if (value !== entry.value) {
        entry.value = value;
        restored = true;
      }
    }
    if (restored) save();
    return stories;
  });
  const pending = new Map<number, Promise<Work>>();
  const retryAfter = new Map<number, number>();

  const cached = (id: number) => {
    const entry = cache[id];
    return entry?.version === WORKS_CACHE_VERSION && entry.value?.id === id &&
      typeof entry.value.name === "string" && entry.value.name.trim()
      ? entry.value : undefined;
  };

  const load = async (id: number) => {
    if (!hasStoryDescription(cached(id))) await recover();
    const entry = cache[id];
    const available = cached(id);
    if (available && (Date.now() < (retryAfter.get(id) ?? 0)
        || (hasStoryDescription(available) && Date.now() < entry.createdAt + WORKS_CACHE_TTL_MS))) {
      return available;
    }

    // Refresh only this work. A failed request must not evict this or another work's story.
    let fetched: Work;
    try {
      fetched = await getWorkByScrape(id);
      if (!fetched.name.trim()) throw new Error("作品名を取得できませんでした");
    } catch (error) {
      if (!available) throw error;
      retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
      return available;
    }
    if (available?.brandName && !fetched.brandName.trim()) {
      retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
      return available;
    }
    const merged = withStory(fetched, available);
    const value = hasStoryDescription(merged) ? merged : withStory(merged, (await recover())[id]);
    if (hasStoryDescription(value)) retryAfter.delete(id);
    else retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
    cache[id] = { value, createdAt: Date.now(), version: WORKS_CACHE_VERSION };
    save();
    return value;
  };

  const refresh = (id: number) => {
    const running = pending.get(id);
    if (running) return running;
    const request = load(id).finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  };

  return {
    async get(id: number, onUpdate?: (work: Work) => void, registration?: CollectionElement) {
      const local = onUpdate && registration?.id === id && !cached(id)
        ? registeredWork(registration) : undefined;
      if (!local && !hasStoryDescription(cached(id))) await recover();
      const available = cached(id) ?? local;
      const request = refresh(id);
      if (!onUpdate || !available) return request;

      // Keep the current detail page usable while external data is loading.
      void request.then(value => {
        if (value !== available) onUpdate(value);
      }, error => {
        console.warn("[works] refresh failed", error);
        if (local) onUpdate({ ...local, detailStatus: "unavailable" });
      });
      return available;
    },
    ensureRegisteredStories: async () => {
      let elements;
      try {
        elements = await sidebarCollectionElements.snapshot();
      } catch (error) {
        console.warn("[works] failed to load registered games", error);
        return;
      }

      if (elements.every(element => hasStoryDescription(cached(element.id)))) return;
      await recover();
      for (const element of elements) {
        if (hasStoryDescription(cached(element.id))) {
          continue;
        }

        try {
          await refresh(element.id);
        } catch (error) {
          console.warn(
            `[works] failed to fetch missing story for ${element.id}`,
            error
          );
        }
        await wait(DESCRIPTION_PREFETCH_DELAY_MS);
      }
    },
  };
};

export const works = createWorks();
