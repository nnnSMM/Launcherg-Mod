import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;

const mocks = vi.hoisted(() => ({
  initializeAllGameCache: vi.fn(),
  ensureRegisteredStories: vi.fn(),
  registerCollectionElementDetails: vi.fn(),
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

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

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
  commandGetLaunchRequest: mocks.getLaunchRequest,
  commandGetAllElements: vi.fn().mockResolvedValue([]),
  commandGetAppSetting: vi.fn().mockResolvedValue(null),
  commandHideTrayMenu: vi.fn(),
  commandLaunchShortcutGame: vi.fn(),
  commandPlayGame: vi.fn(),
  commandQuitApp: vi.fn(),
  commandShowMainWindow: vi.fn(),
}));

vi.mock("@/layouts/Layout.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/components/TitleBar.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/components/UI/ExtensionWorkspace.svelte", async () => import("./test/LaunchModeExtension.svelte"));
vi.mock("@/components/Home/ImportDropFiles.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/router/route", async () => {
  const { default: Route } = await import("@/components/UI/RouteLoading.svelte");
  return { routes: { "/": Route, "/works/:id": Route } };
});

describe("native startup route restoration", () => {
  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    localStorage.clear();
    window.location.hash = "";
  });

  it("AIデザイン編集では通常ナビゲーションを隠し、一覧へ戻ると再表示する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    customDesign.deactivate();
    const { push } = await import("svelte-spa-router");
    await push("/settings/design");
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => {
        expect(document.querySelector('.route-viewport')?.closest('[data-hide-chrome]')?.getAttribute('data-hide-chrome')).toBe("true");
        expect(document.querySelector('.h-10[data-show-navigation="false"]')).not.toBeNull();
      });
      const { leaveDesignStudio } = await import("@/lib/extensionNavigation");
      await leaveDesignStudio();
      await vi.waitFor(() => {
        expect(window.location.hash).toBe("#/");
        expect(document.querySelector('.route-viewport')?.closest('[data-hide-chrome]')?.getAttribute('data-hide-chrome')).toBe("false");
        expect(document.querySelector('.h-10[data-show-navigation="true"]')).not.toBeNull();
      });
    } finally { app.$destroy(); }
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

  it("カスタム配色は通常画面だけで有効にし、ビッグピクチャーと画面破棄で解除する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    const { exampleDesignPack } = await import("@/lib/designPack");
    customDesign.preview({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, view: "workspace" } });
    const { default: App } = await import("./App.svelte");
    const { push } = await import("svelte-spa-router");
    const app = new App({ target: document.body });
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe("true"));
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("25, 22, 34");
    await push("/big-picture");
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBeUndefined());
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("");
    await push("/");
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe("true"));
    const { extensionNativeView } = await import("@/store/extensionView");
    extensionNativeView.set(true);
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBeUndefined());
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("");
    extensionNativeView.set(false);
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe("true"));
    await push("/settings/design");
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBeUndefined());
    app.$destroy();
    expect(document.documentElement.dataset.aiDesign).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("");
    customDesign.cancelPreview();
  });
  it("保存済みワークスペースを起動時に復元し、Big Pictureでは停止して戻ると復帰する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    const { exampleDesignPack } = await import("@/lib/designPack");
    customDesign.preview({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, view: "workspace" } });
    customDesign.savePreview(); customDesign.setRenderingEnabled(false);
    const { default: App } = await import("./App.svelte");
    const { push } = await import("svelte-spa-router");
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).not.toBeNull());
      await push("/big-picture");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).toBeNull());
      await push("/");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).not.toBeNull());
      await push("/settings/shortcut");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).toBeNull());
      expect(document.querySelector(".route-viewport")).not.toBeNull();
      expect(document.documentElement.dataset.aiDesign).toBeUndefined();
      await push("/stats");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).not.toBeNull());
    } finally { app.$destroy(); customDesign.deactivate(); }
  });
});
