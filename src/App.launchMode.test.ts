import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;

const mocks = vi.hoisted(() => ({
  waitForView: vi.fn(),
  initializeAllGameCache: vi.fn(),
  ensureRegisteredStories: vi.fn(),
  registerCollectionElementDetails: vi.fn(),
  getAllElements: vi.fn().mockResolvedValue([]),
  initializeAppUpdate: vi.fn(),
  reportError: vi.fn(),
  setupGlobalTooltips: vi.fn(() => () => {}),
  getLaunchRequest: vi.fn().mockResolvedValue({ mode: "normal", revision: 0 }),
  listen: vi.fn().mockResolvedValue(() => {}),
  windowLabel: "main",
  mountCleanups: [] as Array<() => void>,
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onMount: (callback: () => void | (() => void)) => {
      let cleanup: void | (() => void), disposed = false;
      const destroy = () => { if (!disposed) { disposed = true; cleanup?.(); } };
      actual.onDestroy(destroy);
      mocks.mountCleanups.push(destroy);
      queueMicrotask(() => { if (!disposed) cleanup = callback(); });
    },
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: mocks.windowLabel }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

vi.mock("@/store/theme", async () => ({
  theme: {
    ...(await import("svelte/store")).writable<"dark" | "light">("dark"),
    initialize: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/scrapeAllGame", () => ({
  initializeAllGameCache: mocks.initializeAllGameCache,
}));

vi.mock("@/lib/repairGameImages", () => ({
  repairGameImagesForStartup: vi.fn(),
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
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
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
  commandGetAllElements: mocks.getAllElements,
  commandGetAllCollectionElementDailyPlayTimes: vi.fn(),
  commandUpdateElementLike: vi.fn(),
  commandUpdateElementPlayStatus: vi.fn(),
  commandGetAppSetting: vi.fn().mockResolvedValue(null),
  commandHideTrayMenu: vi.fn(),
  commandLaunchShortcutGame: vi.fn(),
  commandPlayGame: vi.fn(),
  commandQuitApp: vi.fn(),
  commandShowMainWindow: vi.fn(),
}));

vi.mock("@/layouts/Layout.svelte", async () => import("./test/LaunchModeNavigation.svelte"));
vi.mock("@/components/TitleBar.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/components/Home/ImportDropFiles.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/views/MobileCompanion.svelte", async () => import("@/components/UI/RouteLoading.svelte"));
vi.mock("@/router/route", async () => {
  const { default: Route } = await import("./test/LaunchModeLayout.svelte");
  const { recoverableRoute } = await vi.importActual<typeof import("@/router/route")>("@/router/route");
  const { default: WorkLoading } = await import("@/components/Work/WorkLoading.svelte");
  const load = async () => {
    await mocks.waitForView();
    return { default: Route };
  };
  return { routes: {
    "/": recoverableRoute("route.home", load),
    "/works/:id": recoverableRoute("route.work", load, WorkLoading),
    "/stats": Route,
  } };
});

describe("native startup route restoration", () => {
  beforeAll(async () => {
    // Compile the mock layout before timing the native-mode response and route restoration.
    await Promise.all([import("./App.svelte"), import("@/layouts/Layout.svelte")]);
  }, 20000);
  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    localStorage.clear();
    window.location.hash = "";
  });

  it("同期前に一覧読込が失敗しても、背景同期の完了後に一覧とエラー表示が復旧する", async () => {
    const { get } = await import("svelte/store");
    const { sidebarCollectionElements } = await import("@/store/sidebarCollectionElements");
    const { push } = await import("svelte-spa-router");
    const { default: App } = await import("./App.svelte");
    await push("/");
    let finishSync!: () => void;
    const sync = new Promise<void>(resolve => finishSync = resolve);
    mocks.registerCollectionElementDetails.mockReturnValueOnce(sync);
    const initialCalls = mocks.registerCollectionElementDetails.mock.calls.length;
    const app = new App({target:document.body});
    try {
      await vi.waitFor(() => expect(mocks.registerCollectionElementDetails).toHaveBeenCalledTimes(initialCalls + 1));
      mocks.getAllElements.mockRejectedValueOnce(new Error("unexpected null in metadata"));
      await expect(sidebarCollectionElements.load()).rejects.toThrow("unexpected null");
      expect(get(sidebarCollectionElements.error)).toContain("ゲーム一覧");
      const recovered = [{id:7, gamename:"同期済み作品"}];
      mocks.getAllElements.mockResolvedValueOnce(recovered);
      finishSync();
      await vi.waitFor(() => expect(get(sidebarCollectionElements)).toEqual(recovered));
      expect(get(sidebarCollectionElements.error)).toBeNull();
      expect(get(sidebarCollectionElements.loading)).toBe(false);
    } finally { finishSync(); app.$destroy(); }
  });

  it.each([
    ["/", "/", "画面を読み込み中"],
    ["/works/1", "/works/2", "ゲーム画面を読み込み中"],
  ])("読込中に同じ画面の遷移が重なっても最後の表示を完了する (%s → %s)", async (from, to, label) => {
    const { replace } = await import("svelte-spa-router");
    const { default: App } = await import("./App.svelte");
    await replace(from);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    mocks.waitForView.mockReturnValue(pending);
    const app = new App({ target: document.body });
    try {
      const indicator = `.route-viewport [aria-label="${label}"]`;
      await vi.waitFor(() => expect(document.querySelector(indicator)).not.toBeNull());
      await replace(to);
      finish();
      await vi.waitFor(() => {
        const view = document.querySelector<HTMLElement>(".route-viewport [data-hide-chrome]");
        expect(view).not.toBeNull();
        expect(view?.dataset.workId).toBe(to.split("/")[2]);
        expect(document.querySelector(indicator)).toBeNull();
        expect(localStorage.getItem("last-path")).toBe(to);
      });
    } finally {
      finish();
      mocks.waitForView.mockReset();
      app.$destroy();
    }
  });

  it("preserves the previous normal page while native startup mode is pending", async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    localStorage.setItem("last-path", "/works/7");
    let resolveMode!: (request: { mode: "normal"; revision: number }) => void;
    mocks.getLaunchRequest.mockReturnValueOnce(new Promise((resolve) => { resolveMode = resolve; }));
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelector('[aria-label="画面を読み込み中"]')).not.toBeNull());
      expect(document.querySelector(".route-viewport")).toBeNull();
      expect(localStorage.getItem("last-path")).toBe("/works/7");

      resolveMode({ mode: "normal", revision: 0 });
      await vi.waitFor(() => {
        expect(document.querySelector(".route-viewport")).not.toBeNull();
        expect(window.location.hash).toBe("#/works/7");
        expect(localStorage.getItem("last-path")).toBe("/works/7");
      });
    } finally {
      app.$destroy();
    }
  });

  it.each(["/settings/design", "/extensions/current"])("旧URL %s から通常画面へ戻り、保存内容は変更しない", async path => {
    const { push } = await import("svelte-spa-router");
    const { default: App } = await import("./App.svelte");
    localStorage.setItem("ai-extension-pack-v1", "previous");
    localStorage.setItem("last-path", path);
    await push(path);
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => expect(window.location.hash).toBe("#/"));
      const key = new KeyboardEvent("keydown", { code:"KeyD", ctrlKey:true, shiftKey:true, cancelable:true });
      expect(window.dispatchEvent(key)).toBe(true);
      expect(localStorage.getItem("ai-extension-pack-v1")).toBe("previous");
      expect(document.documentElement.dataset.aiDesign).toBeUndefined();
    } finally { app.$destroy(); }
  });
});
