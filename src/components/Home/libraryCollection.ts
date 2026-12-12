import { onMount } from "svelte";
import { derived, get } from "svelte/store";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { search } from "@/components/Sidebar/search";
import { manageAsyncCleanup } from "@/lib/asyncCleanup";
import { commandGetAppSetting } from "@/lib/command";
import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
import { collectionElementsToOptions, useFilter } from "@/lib/filter";
import { showErrorToast } from "@/lib/toast";
import type { CollectionElement, CollectionElementsWithLabel } from "@/lib/types";
import { localStorageWritable } from "@/lib/utils";
import { backgroundState } from "@/store/background";
import { query } from "@/store/query";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import { launchGame } from "@/store/startProcessMap";
import { currentAttributes, currentSortOrder } from "@/store/viewSettings";

const flatten = (groups: CollectionElementsWithLabel[]) => groups.flatMap(group => group.elements);

// Embedded views have no sidebar. Each owns its filter cache, debounce timer and subscriptions.
function filteredLibrary<T>(select: (groups: CollectionElementsWithLabel[]) => T) {
  const options = derived(sidebarCollectionElements, collectionElementsToOptions);
  const { filtered } = useFilter(query, options, () => get(options));
  return derived([filtered, currentAttributes, currentSortOrder], ([matches, attributes, order]) =>
    select(search(matches, attributes, order)));
}

function loadCollection(context: string) {
  void sidebarCollectionElements.load().catch(error => reportError(context, error));
}

function createPlayer(view: "home" | "pulse" | "shiori") {
  const admin = localStorageWritable<Record<number, boolean>>("play-admin-cache", {});
  return async (id: number) => {
    const record = get(admin);
    const homeAdmin = view === "home" ? record[id] || false : undefined;
    try {
      await launchGame(id, homeAdmin ?? !!record[id]);
    } catch (error) {
      reportError(view === "home" ? "game.play.home" : `${view}.library.play`, error);
      showErrorToast(getFriendlyErrorMessage(error, "ゲームの起動に失敗しました"));
    }
  };
}

export function recentlyPlayedGames(elements: CollectionElement[]) {
  const recent: { game: CollectionElement; time: number }[] = [];
  for (const game of elements) {
    if (!game.lastPlayAt) continue;
    const time = Date.parse(game.lastPlayAt);
    // Invalid dates compare as ties even against valid dates. Preserve native sort order then.
    if (Number.isNaN(time)) {
      return elements.filter(item => item.lastPlayAt)
        .map(item => ({ game: item, time: Date.parse(item.lastPlayAt!) }))
        .sort((a, b) => b.time - a.time).slice(0, 10).map(item => item.game);
    }
    if (recent.length === 10 && time <= recent[9].time) continue;
    let index = recent.length;
    while (index && time > recent[index - 1].time) index--;
    recent.splice(index, 0, { game, time });
    if (recent.length > 10) recent.pop();
  }
  return recent.map(item => item.game);
}

export function useHomeLibrary(embedded: boolean, setShortcut: (id: number | null) => void) {
  onMount(() => {
    backgroundState.set({ imageUrl: null, opacity: 0 });
    const loadShortcut = async () => {
      const id = Number(await commandGetAppSetting("shortcut_game_id"));
      setShortcut(Number.isFinite(id) ? id : null);
    };
    const reload = () => { void loadShortcut().catch(error => reportError("home.shortcut.load", error)); };
    reload();
    loadCollection("home.collection.load");
    return manageAsyncCleanup(
      listen("shortcut-game-changed", reload),
      error => reportError("home.shortcut.listen", error),
    );
  });
  const shown = embedded ? filteredLibrary(groups => groups) : sidebarCollectionElements.shown;
  const flattenShown = derived(shown, flatten);
  return {
    flattenShown,
    recentlyPlayed: derived(flattenShown, recentlyPlayedGames),
    handlePlay: createPlayer("home"),
    retryCollection: () => loadCollection("home.collection.retry"),
  };
}

export function usePagedLibrary(view: "pulse" | "shiori") {
  const retry = () => loadCollection(`${view}.library.load`);
  onMount(() => {
    backgroundState.set({ imageUrl: null, opacity: 0 });
    retry();
  });
  return { elements: filteredLibrary(flatten), play: createPlayer(view), retry };
}

const placeholder = "/images/dummy_thumbnail.svg";

export function cover(element: CollectionElement) {
  return element.thumbnail ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}` : placeholder;
}

export function fallback(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  if (!image.src.endsWith(placeholder)) image.src = placeholder;
}
