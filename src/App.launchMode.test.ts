import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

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

vi.mock("@/store/theme", async () => ({
  theme: {
    ...(await import("svelte/store")).writable<"dark" | "light">("dark"),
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

vi.mock("@/layouts/Layout.svelte", async () => import("./test/LaunchModeNavigation.svelte"));
vi.mock("@/components/TitleBar.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/components/UI/ExtensionWorkspace.svelte", async () => import("./test/LaunchModeExtension.svelte"));
vi.mock("@/components/Home/ImportDropFiles.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/router/route", async () => {
  const { default: Route } = await import("@/components/UI/RouteLoading.svelte");
  const { default: Studio } = await import("@/views/DesignStudio.svelte");
  return { routes: { "/": Route, "/works/:id": Route, "/stats": Route, "/settings/design": Studio } };
});

describe("native startup route restoration", () => {
  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    localStorage.clear();
    window.location.hash = "";
  });

  it("実ルーターと通常タブで編集→統計→編集→ホーム→再開→閉じるが動き、下書きを保持する", async () => {
    const { customDesign, designStudioDraft } = await import("@/store/customDesign");
    customDesign.deactivate(); designStudioDraft.set(null);
    const store = await import("@/store/tabs");
    store.tabs.set([{id:-102,type:"stats",title:"統計",path:"/stats",scrollTo:0}]); store.selected.set(-1);
    const { push } = await import("svelte-spa-router"); await push("/");
    const { default: App } = await import("./App.svelte");
    const app = new App({target:document.body});
    const click = (label:string) => document.querySelector<HTMLElement>(`[aria-label='${label}']`)!.click();
    try {
      await vi.waitFor(() => expect(document.querySelector('[aria-label="AIデザイン・機能を作成・読み込み"]')).not.toBeNull());
      click("AIデザイン・機能を作成・読み込み");
      await vi.waitFor(() => expect(document.getElementById("design-request")).not.toBeNull());
      const request = document.getElementById("design-request") as HTMLTextAreaElement;
      request.value = "タイトルバーも変える"; request.dispatchEvent(new Event("input"));
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(b => b.textContent?.trim().startsWith("統計"))!.click();
      await vi.waitFor(() => expect(window.location.hash).toBe("#/stats"));
      expect(document.getElementById("design-request")).toBeNull();
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(b => b.textContent?.trim().startsWith("AIデザイン"))!.click();
      await vi.waitFor(() => expect((document.getElementById("design-request") as HTMLTextAreaElement)?.value).toBe("タイトルバーも変える"));
      click("ホーム"); await vi.waitFor(() => expect(window.location.hash).toBe("#/"));
      click("AIデザイン・機能を作成・読み込み");
      await vi.waitFor(() => expect(document.getElementById("design-request")).not.toBeNull());
      expect(JSON.parse(localStorage.getItem("tabs")!).filter((t:any) => t.path === "/settings/design")).toHaveLength(1);
      click('タブ「AIデザイン」を閉じる');
      await vi.waitFor(() => expect(window.location.hash).toBe("#/stats"));
      expect(document.getElementById("design-request")).toBeNull();
    } finally { app.$destroy(); store.tabs.set([]); designStudioDraft.set(null); }
  });

  it("AIデザイン編集でもホームと通常タブのナビゲーションを維持する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    customDesign.deactivate();
    const { push } = await import("svelte-spa-router");
    await push("/settings/design");
    const { default: App } = await import("./App.svelte");
    const app = new App({ target: document.body });
    try {
      await vi.waitFor(() => {
        expect(document.querySelector('.route-viewport')?.closest('[data-hide-chrome]')?.getAttribute('data-hide-chrome')).toBe("false");
        expect(document.querySelector('.h-10[data-show-navigation="true"]')).not.toBeNull();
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

  it("編集でも保存済みのバー・配色・CSSを維持し、同期を待たず開いて標準復旧後も下書きを残す", async () => {
    const { get } = await import("svelte/store");
    const { customDesign, customDesignState, designStudioDraft } = await import("@/store/customDesign");
    const { exampleExtensionPack } = await import("@/lib/extensionExample");
    const { editExtension, showStandardWorkspace } = await import("@/lib/extensionNavigation");
    const { push } = await import("svelte-spa-router");
    const { extensionNativeView } = await import("@/store/extensionView");
    const { theme } = await import("@/store/theme");
    const { default: App } = await import("./App.svelte");
    let finishSync!: () => void;
    mocks.registerCollectionElementDetails.mockReturnValueOnce(new Promise<void>(resolve => finishSync = resolve));
    designStudioDraft.set(null);
    customDesign.apply({...exampleExtensionPack, extension:{...exampleExtensionPack.extension,css:exampleExtensionPack.extension.css + '.design-studio{border-top:3px solid red}'}});
    await push("/stats");
    const app = new App({target:document.body});
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const editorRoot = () => document.querySelector('.design-editor-frame')?.shadowRoot?.querySelector('main')?.shadowRoot;
    try {
      await editExtension();
      await vi.waitFor(() => expect(editorRoot()?.getElementById('design-request')).not.toBeNull());
      const root = editorRoot()!;
      expect(root.querySelectorAll('style')[1].textContent).toContain('.design-studio{border-top:3px solid red}');
      expect(document.querySelector('.h-10[data-design="true"]')).not.toBeNull();
      expect(document.documentElement.style.getPropertyValue('--color-bg-primary')).toBe('18, 31, 35');
      expect(document.querySelector('iframe')).toBeNull();
      const request = root.getElementById('design-request') as HTMLTextAreaElement;
      request.value = '全画面で同じデザイン'; request.dispatchEvent(new Event('input')); await tick();
      await theme.set('light'); await tick();
      expect(editorRoot()).toBe(root);
      expect(root.host.getAttribute('data-theme')).toBe('light');
      expect(document.documentElement.style.getPropertyValue('--color-bg-primary')).toBe('247, 250, 247');
      expect(request.value).toBe('全画面で同じデザイン');
      window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyD',ctrlKey:true,shiftKey:true,cancelable:true}));
      await vi.waitFor(() => expect(document.getElementById('design-request')).not.toBeNull());
      expect((document.getElementById('design-request') as HTMLTextAreaElement).value).toBe('全画面で同じデザイン');
      expect(document.querySelector('.h-10[data-design="false"]')).not.toBeNull();
      expect(document.documentElement.dataset.aiDesign).toBeUndefined();
      expect(get(customDesignState).active).toBe(true);
      finishSync(); await push('/stats');
      await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe('true'));
      expect(get(extensionNativeView)).toBe(false);
      await editExtension();
      await vi.waitFor(() => expect((editorRoot()?.getElementById('design-request') as HTMLTextAreaElement)?.value).toBe('全画面で同じデザイン'));
      const definition = editorRoot()!.getElementById('design-definition') as HTMLTextAreaElement;
      const appliedPack = {...exampleExtensionPack, name:'直接適用したデザイン'};
      definition.value = JSON.stringify(appliedPack); definition.dispatchEvent(new Event('input')); await tick();
      [...editorRoot()!.querySelectorAll('button')].find(button => button.textContent === 'このデザインを適用')!.click();
      await vi.waitFor(() => expect(window.location.hash).toBe('#/extensions/current'));
      expect(get(customDesignState).pack).toEqual(appliedPack);
      expect(document.querySelector('.design-preview-bar')).toBeNull();
      await editExtension();
      await vi.waitFor(() => expect(JSON.parse((editorRoot()?.getElementById('design-definition') as HTMLTextAreaElement)?.value || '{}').name).toBe('直接適用したデザイン'));
      await showStandardWorkspace();
      await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBeUndefined());
      expect(window.location.hash).toBe('#/');
      expect(get(extensionNativeView)).toBe(true);
      expect(document.querySelector('[aria-label="AI拡張ワークスペース"]')).toBeNull();
      expect(get(customDesignState).active).toBe(true);
      await editExtension();
      await vi.waitFor(() => expect((editorRoot()?.getElementById('design-request') as HTMLTextAreaElement)?.value).toBe('全画面で同じデザイン'));
    } finally { finishSync(); app.$destroy(); customDesign.deactivate(); designStudioDraft.set(null); await theme.set('dark'); await tick(); HTMLElement.prototype.scrollIntoView = originalScroll; }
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
    customDesign.apply({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, view: "workspace" } });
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
    await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe("true"));
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("25, 22, 34");
    expect(document.querySelector('.h-10[data-design="true"]')).not.toBeNull();
    app.$destroy();
    expect(document.documentElement.dataset.aiDesign).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--color-bg-primary")).toBe("");
    customDesign.deactivate();
  });
  it("保存済みワークスペースを起動時に復元し、Big Pictureでは停止して戻ると復帰する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    const { exampleDesignPack } = await import("@/lib/designPack");
    customDesign.apply({ ...exampleDesignPack, extension: { ...exampleDesignPack.extension, view: "workspace" } });
    customDesign.setRenderingEnabled(false);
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
