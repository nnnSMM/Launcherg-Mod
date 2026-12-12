import { createWritable, readLocalStorageJson, writeLocalStorageJson } from "@/lib/utils";

export const THEME_SETTING_KEY = "theme";

export type AppTheme = "dark" | "light";

const isAppTheme = (value: string | null | undefined): value is AppTheme =>
  value === "dark" || value === "light";

// Paint new windows with the last confirmed theme while the app setting loads.
const cacheKey = "launcherg:confirmed-theme";
const cachedTheme = () => readLocalStorageJson<string>(cacheKey, "dark");
const cached = cachedTheme();
const [themeStore, getTheme] = createWritable<AppTheme>(isAppTheme(cached) ? cached : "dark");
let revision = 0;

const applyTheme = (theme: AppTheme) => {
  document.documentElement.dataset.theme = theme;
};

themeStore.subscribe(applyTheme);

export const theme = {
  subscribe: themeStore.subscribe,
  value: getTheme,
  onStorage(event: StorageEvent) {
    if (event.key !== cacheKey) return;
    const next = cachedTheme();
    if (isAppTheme(next)) {
      revision++;
      themeStore.set(next);
    }
  },
  async initialize() {
    const request = ++revision;
    const { commandGetAppSetting } = await import("@/lib/command");
    const saved = await commandGetAppSetting(THEME_SETTING_KEY);
    if (revision !== request) return;
    const confirmed = isAppTheme(saved) ? saved : "dark";
    themeStore.set(confirmed);
    writeLocalStorageJson(cacheKey, confirmed);
  },
  async set(nextTheme: AppTheme) {
    const request = ++revision;
    themeStore.set(nextTheme);
    const { commandSetAppSetting } = await import("@/lib/command");
    await commandSetAppSetting(
      THEME_SETTING_KEY,
      nextTheme === "dark" ? null : nextTheme,
    );
    if (revision === request) writeLocalStorageJson(cacheKey, nextTheme);
  },
};
