import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;

const mocks = vi.hoisted(() => ({
  initializeTabs: vi.fn(),
  syncSelectedToLocation: vi.fn(),
  initializeAllGameCache: vi.fn(),
  ensureRegisteredStories: vi.fn(),
  registerCollectionElementDetails: vi.fn(),
  initializeAppUpdate: vi.fn(),
  reportError: vi.fn(),
  setupGlobalTooltips: vi.fn(() => () => {}),
  windowLabel: "tray_menu",
  mountCleanups: [] as Array<() => void>,
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onMount: (callback: () => void | (() => void)) => {
      const cleanup = callback();
      if (typeof cleanup === "function") {
        mocks.mountCleanups.push(cleanup);
      }
    },
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: mocks.windowLabel }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@/store/tabs", () => ({
  initialize: mocks.initializeTabs,
  routeLoaded: vi.fn(),
  syncSelectedToLocation: mocks.syncSelectedToLocation,
}));

vi.mock("@/store/theme", () => ({
  theme: {
    subscribe: (run: (theme: "dark") => void) => {
      run("dark");
      return () => {};
    },
    initialize: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/scrapeAllGame", () => ({
  initializeAllGameCache: mocks.initializeAllGameCache,
}));

vi.mock("@/store/works", () => ({
  works: { ensureRegisteredStories: mocks.ensureRegisteredStories },
}));

vi.mock("@/store/update", () => ({
  appUpdate: { initialize: mocks.initializeAppUpdate },
}));

vi.mock("@/lib/registerCollectionElementDetails", () => ({
  registerCollectionElementDetailsForStartup:
    mocks.registerCollectionElementDetails,
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
  setupGlobalErrorLogging: () => () => {},
}));

vi.mock("@/lib/historyTrack", () => ({
  setupHistoryTracker: () => () => {},
}));

vi.mock("@/lib/tooltip", () => ({
  setupGlobalTooltips: mocks.setupGlobalTooltips,
}));

vi.mock("@/lib/pwa", () => ({
  isStandalonePwa: () => false,
}));

vi.mock("@/lib/command", () => ({
  commandGetAllElements: vi.fn().mockResolvedValue([]),
  commandGetAppSetting: vi.fn().mockResolvedValue(null),
  commandHideTrayMenu: vi.fn(),
  commandLaunchShortcutGame: vi.fn(),
  commandPlayGame: vi.fn(),
  commandQuitApp: vi.fn(),
  commandShowMainWindow: vi.fn(),
}));

describe("App window initialization", () => {
  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    delete (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.resetModules();
    mocks.windowLabel = "tray_menu";
  });

  it(
    "tray menu window does not run main-window startup tasks",
    async () => {
      (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__ = {};
      const { default: App } = await import("./App.svelte");
      const { tick } = await import("svelte");
      const app = new App({ target: document.body });

      await tick();
      await vi.waitFor(() => {
        expect(document.querySelector(".tray-root")).not.toBeNull();
      });

      expect(mocks.initializeTabs).not.toHaveBeenCalled();
      expect(mocks.syncSelectedToLocation).not.toHaveBeenCalled();
      expect(mocks.initializeAllGameCache).not.toHaveBeenCalled();
      expect(mocks.ensureRegisteredStories).not.toHaveBeenCalled();
      expect(mocks.registerCollectionElementDetails).not.toHaveBeenCalled();

      app.$destroy();
    },
    15_000,
  );

  it("main window starts update initialization only once", async () => {
    mocks.windowLabel = "main";
    (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });

    await vi.waitFor(() => {
      expect(mocks.initializeAppUpdate).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(mocks.initializeAppUpdate).toHaveBeenCalledOnce();

    app.$destroy();
  });

  it("reports tooltip startup rejection without leaving it unhandled", async () => {
    const error = new Error("tooltip setup failed");
    mocks.setupGlobalTooltips.mockImplementationOnce(() => {
      throw error;
    });
    (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith("startup.tooltips", error);
    });

    app.$destroy();
  });
});
