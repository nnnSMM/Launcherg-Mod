import { createLocalStorageWritable } from "@/lib/utils";
import { getPreferredStartupPath } from "@/lib/bigPicture";
import { push, replace, type RouteLoadedEvent } from "svelte-spa-router";
import { writable } from "svelte/store";

// A page change can recreate the tab strip; keep its horizontal position for
// this window without persisting it in the user's saved tabs.
export const tabStripScrollLeft = writable(0);

let isDemoBuildVal = typeof __PUBLIC_DEMO_BUILD__ !== "undefined" && __PUBLIC_DEMO_BUILD__;

export const isDemoBuild = () => isDemoBuildVal;

export const setDemoBuildForTest = (val: boolean) => {
  isDemoBuildVal = val;
};

export type Tab = {
  id: number;
  workId?: number;
  type: "works" | "memos" | "settings" | "stats";
  scrollTo: number;
  title: string;
  path: string;
};

export const isValidTabType = (
  src: string,
): src is "works" | "memos" | "settings" | "stats" => {
  return (
    src === "works" ||
    src === "memos" ||
    src === "settings" ||
    src === "stats"
  );
};

const PLAY_STATUS_EDITOR_PATH = "/settings/play-status";

const SHORTCUT_SETTINGS_PATH = "/settings/shortcut";

const STATS_PATH = "/stats";

const DESIGN_SETTINGS_PATH = "/settings/design";

const LEGACY_DISPLAY_SETTINGS_PATH = "/settings/display";
const ROOT_PATHS = new Set(["/", "/demo"]);

const createTabs = () => {
  const [tabs, getTabs] = createLocalStorageWritable<Tab[]>("tabs", []);
  const [selected, getSelected] = createLocalStorageWritable(
    "tab-selected",
    -1,
  );

  const insertNewTab = (newTab: Tab, preferredIndex?: number): number => {
    const currentIndex = getSelected();
    const currentTabs = getTabs();
    const insertIndex =
      preferredIndex !== undefined && preferredIndex >= 0
        ? preferredIndex
        : currentIndex === -1
        ? currentTabs.length
        : currentIndex + 1;

    tabs.update((current) => {
      const next = [...current];
      next.splice(insertIndex, 0, newTab);
      return next;
    });

    return insertIndex;
  };

  const getSelectedIndexForLocation = (rawLocation: string): number => {
    const location =
      rawLocation === LEGACY_DISPLAY_SETTINGS_PATH
        ? SHORTCUT_SETTINGS_PATH
        : rawLocation;

    if (ROOT_PATHS.has(location)) {
      return -1;
    }

    const pathSegments = location.split("/").filter(Boolean);
    const tabTypeSegment = pathSegments[0];
    const entityId =
      pathSegments[1] &&
      (tabTypeSegment === "works" || tabTypeSegment === "memos")
        ? Number(pathSegments[1])
        : undefined;

    if (
      !isValidTabType(tabTypeSegment) ||
      tabTypeSegment === "settings" ||
      tabTypeSegment === "stats" ||
      !entityId ||
      Number.isNaN(entityId)
    ) {
      return -1;
    }

    return getTabs().findIndex(
      (tab) => tab.workId === entityId && tab.type === tabTypeSegment,
    );
  };

  const syncSelectedToLocation = (rawLocation: string) => {
    const nextSelectedIndex = getSelectedIndexForLocation(rawLocation);
    if (nextSelectedIndex !== getSelected()) {
      selected.set(nextSelectedIndex);
    }
  };

  const routeLoaded = (event: RouteLoadedEvent) => {
    const rawLocation = event.detail.location;
    const location =
      rawLocation === LEGACY_DISPLAY_SETTINGS_PATH
        ? SHORTCUT_SETTINGS_PATH
        : rawLocation;

    localStorage.setItem("last-path", location);

    if (ROOT_PATHS.has(location)) {
      selected.set(-1);
      return;
    }

    const pathSegments = location.split("/").filter(Boolean);
    const tabTypeSegment = pathSegments[0];
    const entityId =
      pathSegments[1] && (tabTypeSegment === "works" || tabTypeSegment === "memos")
        ? Number(pathSegments[1])
        : undefined;

    if (tabTypeSegment !== "works" && tabTypeSegment !== "memos") {
      selected.set(-1);
      // Unknown routes are rendered by the router's NotFound page. Do not
      // redirect here, otherwise the user only sees a blank shell and loses
      // the original URL that needs attention.
      return;
    }

    let tabToSelectIndex = -1;

    if (tabTypeSegment === "works" || tabTypeSegment === "memos") {
      if (!entityId || Number.isNaN(entityId)) {
        console.error(
          "Missing or invalid entityId for works/memos tab at location:",
          location,
        );
        return;
      }

      tabToSelectIndex = getTabs().findIndex(
        (tab) => tab.workId === entityId && tab.type === tabTypeSegment,
      );

      if (tabToSelectIndex === -1) {
        const searchParams = new URLSearchParams(event.detail.querystring);
        const gamename = searchParams.get("gamename");
        let title = gamename || `ID: ${entityId}`;
        if (tabTypeSegment === "memos") {
          title = `メモ - ${title}`;
        }

        const correspondingWorkTabIndex = getTabs().findIndex(
          (tab) => tab.workId === entityId && tab.type === "works",
        );

        const preferredIndex =
          correspondingWorkTabIndex !== -1
            ? correspondingWorkTabIndex + 1
            : undefined;

        tabToSelectIndex = insertNewTab({
          id: new Date().getTime(),
          workId: entityId,
          type: tabTypeSegment,
          scrollTo: 0,
          title,
          path: `/${tabTypeSegment}/${entityId}${
            event.detail.querystring ? `?${event.detail.querystring}` : ""
          }`,
        }, preferredIndex);
      }
    }

    if (tabToSelectIndex !== -1) {
      selected.set(tabToSelectIndex);
    }
  };

  const deleteTab = (idToDelete: number) => {
    const currentTabs = getTabs();
    const deleteIndex = currentTabs.findIndex((tab) => tab.id === idToDelete);
    if (deleteIndex === -1) return;

    const currentSelectedRaw = getSelected();
    let newSelectedRaw = currentSelectedRaw;

    const newTabs = currentTabs.filter((tab) => tab.id !== idToDelete);
    tabs.set(newTabs);

    if (newTabs.length === 0) {
      selected.set(-1);
      if (currentSelectedRaw !== -1) replace(isDemoBuild() ? "/demo" : "/");
      return;
    }

    if (currentSelectedRaw === deleteIndex) {
      newSelectedRaw = Math.max(0, deleteIndex - 1);
      const nextTabToPush = newTabs[newSelectedRaw];
      if (nextTabToPush) {
        replace(nextTabToPush.path);
      } else {
        replace(isDemoBuild() ? "/demo" : "/");
      }
    } else if (currentSelectedRaw > deleteIndex) {
      newSelectedRaw = currentSelectedRaw - 1;
    }

    selected.set(newSelectedRaw);
  };

  const initialize = async (startInBigPicture = false) => {
    const activeTab = getTabs()[getSelected()];
    const restoredTabs = getTabs().filter(tab => tab.type === "works" || tab.type === "memos");
    if (restoredTabs.length !== getTabs().length) tabs.set(restoredTabs);
    selected.set(activeTab ? restoredTabs.findIndex(tab => tab.id === activeTab.id) : -1);

    const lastPath = localStorage.getItem("last-path");
    const isRetiredPath = lastPath?.startsWith("/discover") || lastPath === DESIGN_SETTINGS_PATH || lastPath === "/extensions/current";
    const normalizedLastPath =
      isRetiredPath
        ? null
        : lastPath === LEGACY_DISPLAY_SETTINGS_PATH
        ? SHORTCUT_SETTINGS_PATH
        : lastPath;
    const currentHashPath = window.location.hash.replace(/^#/, "");
    const startupPath = getPreferredStartupPath({
      currentPath: currentHashPath,
      previousPath: normalizedLastPath,
      startInBigPicture,
      isDemo: isDemoBuild(),
    });

    if (isRetiredPath) {
      localStorage.removeItem("last-path");
    }

    if (lastPath === LEGACY_DISPLAY_SETTINGS_PATH) {
      localStorage.setItem("last-path", SHORTCUT_SETTINGS_PATH);
    }

    if (
      startupPath &&
      window.location.pathname === "/" &&
      !isDemoBuild()
    ) {
      await push(startupPath);
      return;
    }

    const currentTabs = getTabs();
    const index = getSelected();

    if (currentTabs.length === 0) {
      selected.set(-1);
      return;
    }

    if (index < 0 || index >= currentTabs.length) {
      selected.set(-1);
    }
  };

  const getSelectedTab = (): Tab | undefined => {
    const selectedIndex = getSelected();
    const currentTabs = getTabs();
    if (selectedIndex >= 0 && selectedIndex < currentTabs.length) {
      return currentTabs[selectedIndex];
    }
    return undefined;
  };

  const reorderTabs = (oldIndex: number, newIndex: number) => {
    tabs.update((currentTabs) => {
      if (
        oldIndex < 0 ||
        oldIndex >= currentTabs.length ||
        newIndex < 0 ||
        newIndex > currentTabs.length
      ) {
        return currentTabs;
      }

      const itemToMove = currentTabs[oldIndex];
      const remainingItems = currentTabs.filter(
        (_, index) => index !== oldIndex,
      );
      const reorderedTabs = [
        ...remainingItems.slice(0, newIndex),
        itemToMove,
        ...remainingItems.slice(newIndex),
      ];
      const activeTabId = getSelectedTab()?.id;

      if (activeTabId !== undefined) {
        const newActiveIndex = reorderedTabs.findIndex(
          (tab) => tab.id === activeTabId,
        );
        selected.set(newActiveIndex !== -1 ? newActiveIndex : 0);
      } else {
        selected.set(-1);
      }

      return reorderedTabs;
    });
  };

  const openPage = (path: string) => {
    selected.set(-1);
    return push(path);
  };

  const openSettingsTab = () => openPage(PLAY_STATUS_EDITOR_PATH);
  const openShortcutSettingsTab = () => openPage(SHORTCUT_SETTINGS_PATH);
  const openStatsTab = () => openPage(STATS_PATH);
  const openDesignSettingsTab = () => openPage(DESIGN_SETTINGS_PATH);

  return {
    tabs,
    selected,
    getSelectedTab,
    routeLoaded,
    deleteTab,
    initialize,
    reorderTabs,
    openSettingsTab,
    openShortcutSettingsTab,
    openStatsTab,
    openDesignSettingsTab,
    syncSelectedToLocation,
  };
};

interface TabsStore {
  tabs: ReturnType<typeof createLocalStorageWritable<Tab[]>>[0];
  selected: ReturnType<typeof createLocalStorageWritable<number>>[0];
  getSelectedTab: () => Tab | undefined;
  routeLoaded: (event: RouteLoadedEvent) => void;
  deleteTab: (idToDelete: number) => void;
  initialize: (startInBigPicture?: boolean) => Promise<void>;
  reorderTabs: (oldIndex: number, newIndex: number) => void;
  openSettingsTab: () => void;
  openShortcutSettingsTab: () => void;
  openStatsTab: () => void;
  openDesignSettingsTab: () => Promise<void>;
  syncSelectedToLocation: (rawLocation: string) => void;
}

const createdTabs: TabsStore = createTabs();

export const {
  tabs,
  selected,
  getSelectedTab,
  routeLoaded,
  deleteTab,
  initialize,
  reorderTabs,
  openSettingsTab,
  openShortcutSettingsTab,
  openStatsTab,
  openDesignSettingsTab,
  syncSelectedToLocation,
} = createdTabs;
