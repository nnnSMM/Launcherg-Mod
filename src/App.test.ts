import { afterEach, describe, expect, it, vi } from "vitest";
import appSource from "./App.svelte?raw";

// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;

const mocks = vi.hoisted(() => ({
  initializeTabs: vi.fn(),
  syncSelectedToLocation: vi.fn(),
  initializeAllGameCache: vi.fn(),
  repairGameImages: vi.fn(),
  ensureRegisteredStories: vi.fn(),
  registerCollectionElementDetails: vi.fn(),
  initializeAppUpdate: vi.fn(),
  reportError: vi.fn(),
  invoke: vi.fn().mockResolvedValue(undefined),
  setupGlobalTooltips: vi.fn(() => () => {}),
  getLaunchRequest: vi.fn().mockResolvedValue({ mode: "normal", revision: 0 }),
  listen: vi.fn().mockResolvedValue(() => {}),
  windowLabel: "tray_menu",
  mountCleanups: [] as Array<() => void>,
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onDestroy: (callback: () => void) => {
      mocks.mountCleanups.push(callback);
    },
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
  Channel: class { onmessage?: (near: boolean) => void },
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

vi.mock("@/router/route", async () => {
  const { default: Route } = await import("./test/LaunchModeLayout.svelte");
  return { routes: { "/": Route, "*": Route } };
});
vi.mock("@/layouts/Layout.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/components/TitleBar.svelte", async () => import("./test/LaunchModeLayout.svelte"));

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

vi.mock("@/lib/repairGameImages", () => ({
  repairGameImagesForStartup: mocks.repairGameImages,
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
  commandGetLaunchRequest: mocks.getLaunchRequest,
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
    vi.doUnmock("@/views/TrayMenu.svelte");
    mocks.windowLabel = "tray_menu";
  });

  it(
    "tray menu window does not run main-window startup tasks",
    async () => {
      (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__ = {};
      const { default: App } = await import("./App.svelte");
      const { tick } = await import("svelte");
      // Keep Vite's cold compilation outside the wait for the mounted tray menu.
      await import("./views/TrayMenu.svelte");
      const app = new App({ target: document.body });

      await tick();
      await vi.waitFor(() => {
        expect(document.querySelector(".tray-root")).not.toBeNull();
      });

      expect(mocks.initializeTabs).not.toHaveBeenCalled();
      expect(mocks.getLaunchRequest).not.toHaveBeenCalled();
      expect(mocks.syncSelectedToLocation).not.toHaveBeenCalled();
      expect(mocks.initializeAllGameCache).not.toHaveBeenCalled();
      expect(mocks.repairGameImages).not.toHaveBeenCalled();
      expect(mocks.ensureRegisteredStories).not.toHaveBeenCalled();
      expect(mocks.registerCollectionElementDetails).not.toHaveBeenCalled();

      app.$destroy();
    },
    15_000,
  );

  it("一時停止表示は本体を初期化せず、カーソルの接近で薄くなり、クリックや離脱で再開しない", async () => {
    mocks.windowLabel = "overlay";
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const { tick } = await import("svelte");
    await import("./views/Overlay.svelte");
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        "connect_pause_indicator", expect.anything(),
      ));
      const indicator = document.querySelector('[role="status"]')!;
      expect(indicator.textContent).toContain("計測を一時停止中");
      expect(document.querySelector("main, button")).toBeNull();
      expect(mocks.initializeTabs).not.toHaveBeenCalled();
      expect(mocks.setupGlobalTooltips).not.toHaveBeenCalled();
      const { channel } = mocks.invoke.mock.calls[0][1];
      channel.onmessage(true);
      await tick();
      expect(indicator.classList.contains("faded")).toBe(true);
      indicator.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      channel.onmessage(false);
      await tick();
      expect(indicator.classList.contains("faded")).toBe(false);
      expect(mocks.invoke).toHaveBeenCalledOnce();
    } finally {
      app.$destroy();
    }
  });

  it("main window starts update initialization and image repair only once", async () => {
    mocks.windowLabel = "main";
    (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });

    await vi.waitFor(() => {
      expect(mocks.initializeAppUpdate).toHaveBeenCalledOnce();
      expect(mocks.repairGameImages).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    expect(mocks.initializeAppUpdate).toHaveBeenCalledOnce();

    app.$destroy();
  });

  it("initializes the main window in the native requested mode", async () => {
    mocks.windowLabel = "main";
    mocks.getLaunchRequest.mockResolvedValueOnce({ mode: "big-picture", revision: 0 });
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });
    await vi.waitFor(() => expect(mocks.initializeTabs).toHaveBeenCalledWith(true));
    expect(mocks.listen).toHaveBeenCalledWith("launch-request", expect.any(Function));
    app.$destroy();
  });

  it("keeps one route viewport without location-keyed fades", () => {
    const routeViewportMarkup = appSource.match(
      /<div class="route-viewport[\s\S]*?<\/div>/,
    )?.[0];

    expect(routeViewportMarkup).toContain("<Router");
    expect(routeViewportMarkup).not.toContain("in:fade");
    expect(routeViewportMarkup).not.toContain("out:fade");
    expect(appSource).not.toContain("{#key $location}");
  });


  it("keeps the main shell available when detail registration fails", async () => {
    const error = new Error("detail registration failed");
    mocks.windowLabel = "main";
    mocks.registerCollectionElementDetails.mockRejectedValueOnce(error);
    (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith(
        "startup.collectionElementDetails",
        error,
      );
    });
    expect(document.querySelector("main")).not.toBeNull();

    app.$destroy();
  });

  it("shows a reload fallback when a window component fails to load", async () => {
    const error = new Error("tray component failed");
    vi.doMock("@/views/TrayMenu.svelte", () => {
      throw error;
    });
    (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ = {};
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });

    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "画面の読み込みに失敗しました。",
      );
    });
    expect(mocks.reportError).toHaveBeenCalledWith(
      "component.trayMenu",
      expect.any(Error),
    );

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
