import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { getWorkByScrape } from "@/lib/scrapeWork";
import type { Work } from "@/lib/types";
import { createLocalStorageWritable, type Cache } from "@/lib/utils";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";

const WORKS_CACHE_VERSION = 8;
const WORKS_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const DESCRIPTION_PREFETCH_DELAY_MS = 500;
const RETRY_DELAY_MS = 60_000;

type Story = Pick<Work, "name" | "brandName" | "description">;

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
  const [cache, getCache] = createLocalStorageWritable<Cache<number, Work>>("works-cache", {});
  const recovered = loadRecoveredStories().then(stories => {
    const values = getCache();
    const restored: Cache<number, Work> = {};
    for (const key of Object.keys(stories)) {
      const id = Number(key);
      const entry = values[id];
      if (entry?.version !== WORKS_CACHE_VERSION || entry.value?.id !== id) continue;
      const value = withStory(entry.value, stories[id]);
      if (value !== entry.value) restored[id] = { ...entry, value };
    }
    if (Object.keys(restored).length) cache.set({ ...values, ...restored });
    return stories;
  });
  const pending = new Map<number, Promise<Work>>();
  const retryAfter = new Map<number, number>();

  const cached = (id: number) => {
    const entry = getCache()[id];
    return entry?.version === WORKS_CACHE_VERSION && entry.value?.id === id
      ? entry.value : undefined;
  };

  const load = async (id: number) => {
    const stories = await recovered;
    const entry = getCache()[id];
    const available = cached(id);
    if (available && (Date.now() < (retryAfter.get(id) ?? 0)
        || (hasStoryDescription(available) && Date.now() < entry.createdAt + WORKS_CACHE_TTL_MS))) {
      return available;
    }

    // Refresh only this work. A failed request must not evict this or another work's story.
    let fetched: Work;
    try {
      fetched = await getWorkByScrape(id);
    } catch (error) {
      if (!available) throw error;
      retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
      return available;
    }
    if (available && (!fetched.name.trim() || (available.brandName && !fetched.brandName.trim()))) {
      retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
      return available;
    }
    const value = withStory(withStory(fetched, available), stories[id]);
    if (hasStoryDescription(value)) retryAfter.delete(id);
    else retryAfter.set(id, Date.now() + RETRY_DELAY_MS);
    cache.update(values => ({
      ...values,
      [id]: { value, createdAt: Date.now(), version: WORKS_CACHE_VERSION },
    }));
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
    async get(id: number, onUpdate?: (work: Work) => void) {
      await recovered;
      const available = cached(id);
      const request = refresh(id);
      if (!onUpdate || !available) return request;

      // A slow external source must not block an already cached detail page.
      void request.then(value => {
        if (value !== available) onUpdate(value);
      }).catch(error => console.warn("[works] refresh failed", error));
      return available;
    },
    ensureRegisteredStories: async () => {
      let elements;
      try {
        elements = await sidebarCollectionElements.load();
      } catch (error) {
        console.warn("[works] failed to load registered games", error);
        return;
      }

      await recovered;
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
