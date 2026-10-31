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

const PLAY_STATUS_EDITOR_TAB_ID = -100;
const PLAY_STATUS_EDITOR_PATH = "/settings/play-status";
const PLAY_STATUS_EDITOR_TITLE = "プレイ状態一括編集";

const SHORTCUT_SETTINGS_TAB_ID = -101;
const SHORTCUT_SETTINGS_PATH = "/settings/shortcut";
const SHORTCUT_SETTINGS_TITLE = "ショートカット設定";

const STATS_TAB_ID = -102;
const STATS_PATH = "/stats";
const STATS_TITLE = "統計";

const DESIGN_SETTINGS_TAB_ID = -103;
const DESIGN_SETTINGS_PATH = "/settings/design";
const DESIGN_SETTINGS_TITLE = "デザイン";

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

  const findOrCreateFixedTab = (
    tabId: number,
    tabPath: string,
    tabTitle: string,
    tabType: "settings" | "stats",
  ): number => {
    let index = getTabs().findIndex(
      (tab) => tab.id === tabId && tab.type === tabType,
    );

    if (index === -1) {
      index = insertNewTab({
        id: tabId,
        type: tabType,
        scrollTo: 0,
        title: tabTitle,
        path: tabPath,
      });
    }

    return index;
  };

  const getSelectedIndexForLocation = (rawLocation: string): number => {
    const location =
      rawLocation === LEGACY_DISPLAY_SETTINGS_PATH
        ? SHORTCUT_SETTINGS_PATH
        : rawLocation;

    if (ROOT_PATHS.has(location)) {
      return -1;
    }

    if (location === PLAY_STATUS_EDITOR_PATH) {
      return getTabs().findIndex(
        (tab) =>
          tab.id === PLAY_STATUS_EDITOR_TAB_ID && tab.type === "settings",
      );
    }

    if (location === SHORTCUT_SETTINGS_PATH) {
      return getTabs().findIndex(
        (tab) =>
          tab.id === SHORTCUT_SETTINGS_TAB_ID && tab.type === "settings",
      );
    }

    if (location === DESIGN_SETTINGS_PATH) {
      return getTabs().findIndex(
        (tab) => tab.id === DESIGN_SETTINGS_TAB_ID && tab.type === "settings",
      );
    }

    if (location === STATS_PATH) {
      return getTabs().findIndex(
        (tab) => tab.id === STATS_TAB_ID && tab.type === "stats",
      );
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

    if (!isValidTabType(tabTypeSegment)) {
      // Unknown routes are rendered by the router's NotFound page. Do not
      // redirect here, otherwise the user only sees a blank shell and loses
      // the original URL that needs attention.
      return;
    }

    let tabToSelectIndex = -1;

    if (location === PLAY_STATUS_EDITOR_PATH && tabTypeSegment === "settings") {
      tabToSelectIndex = findOrCreateFixedTab(
        PLAY_STATUS_EDITOR_TAB_ID,
        PLAY_STATUS_EDITOR_PATH,
        PLAY_STATUS_EDITOR_TITLE,
        "settings",
      );
    } else if (
      location === SHORTCUT_SETTINGS_PATH &&
      tabTypeSegment === "settings"
    ) {
      tabToSelectIndex = findOrCreateFixedTab(
        SHORTCUT_SETTINGS_TAB_ID,
        SHORTCUT_SETTINGS_PATH,
        SHORTCUT_SETTINGS_TITLE,
        "settings",
      );
    } else if (location === DESIGN_SETTINGS_PATH) {
      tabToSelectIndex = findOrCreateFixedTab(
        DESIGN_SETTINGS_TAB_ID, DESIGN_SETTINGS_PATH, DESIGN_SETTINGS_TITLE, "settings",
      );
    } else if (location === STATS_PATH && tabTypeSegment === "stats") {
      tabToSelectIndex = findOrCreateFixedTab(
        STATS_TAB_ID,
        STATS_PATH,
        STATS_TITLE,
        "stats",
      );
    } else if (tabTypeSegment === "works" || tabTypeSegment === "memos") {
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
      replace(isDemoBuild() ? "/demo" : "/");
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
    tabs.update((currentTabs) =>
      currentTabs.filter((tab) => tab.path !== LEGACY_DISPLAY_SETTINGS_PATH).map((tab) =>
        tab.id === DESIGN_SETTINGS_TAB_ID && tab.type === "settings" && tab.title === "AIデザイン"
          ? { ...tab, title: DESIGN_SETTINGS_TITLE }
          : tab,
      ),
    );

    const lastPath = localStorage.getItem("last-path");
    const isRemovedDiscoverPath = lastPath?.startsWith("/discover") ?? false;
    const normalizedLastPath =
      isRemovedDiscoverPath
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

    if (isRemovedDiscoverPath) {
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
      } else if (reorderedTabs.length > 0) {
        selected.set(0);
      } else {
        selected.set(-1);
      }

      return reorderedTabs;
    });
  };

  const openSpecificTab = (
    tabId: number,
    tabPath: string,
    tabTitle: string,
    tabType: "settings" | "stats",
  ) => {
    const existingTabIndex = getTabs().findIndex((tab) => tab.id === tabId);

    if (existingTabIndex !== -1) {
      selected.set(existingTabIndex);
      if (tabId === DESIGN_SETTINGS_TAB_ID) {
        return push(tabPath);
      }
      return replace(tabPath);
    }

    const newIndex = insertNewTab({
      id: tabId,
      type: tabType,
      scrollTo: 0,
      title: tabTitle,
      path: tabPath,
    });
    selected.set(newIndex);
    return push(tabPath);
  };

  const openSettingsTab = () => {
    openSpecificTab(
      PLAY_STATUS_EDITOR_TAB_ID,
      PLAY_STATUS_EDITOR_PATH,
      PLAY_STATUS_EDITOR_TITLE,
      "settings",
    );
  };

  const openShortcutSettingsTab = () => {
    openSpecificTab(
      SHORTCUT_SETTINGS_TAB_ID,
      SHORTCUT_SETTINGS_PATH,
      SHORTCUT_SETTINGS_TITLE,
      "settings",
    );
  };

  const openStatsTab = () => {
    openSpecificTab(STATS_TAB_ID, STATS_PATH, STATS_TITLE, "stats");
  };

  const openDesignSettingsTab = () => openSpecificTab(
    DESIGN_SETTINGS_TAB_ID, DESIGN_SETTINGS_PATH, DESIGN_SETTINGS_TITLE, "settings",
  );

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
