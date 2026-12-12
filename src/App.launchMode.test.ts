import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;

const mocks = vi.hoisted(() => ({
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
vi.mock("@/components/UI/ExtensionWorkspace.svelte", async () => {
  const { default: Actual } = await vi.importActual<typeof import("@/components/UI/ExtensionWorkspace.svelte")>("@/components/UI/ExtensionWorkspace.svelte");
  const { default: Fixture } = await import("./test/LaunchModeExtension.svelte");
  return { default: class { constructor(options: any) { return new (options.props?.editor ? Actual : Fixture)(options); } } };
});
vi.mock("@/components/Home/ImportDropFiles.svelte", async () => import("./test/LaunchModeLayout.svelte"));
vi.mock("@/views/MobileCompanion.svelte", async () => import("@/components/UI/RouteLoading.svelte"));
vi.mock("@/router/route", async () => {
  const { default: Route } = await import("@/components/UI/RouteLoading.svelte");
  const { default: Studio } = await import("@/views/DesignStudio.svelte");
  return { routes: { "/": Route, "/works/:id": Route, "/stats": Route, "/settings/design": Studio } };
});

describe("native startup route restoration", () => {
  beforeAll(async () => { await import('./App.svelte'); }, 20000);
  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
    localStorage.clear();
    window.location.hash = "";
  });

  it("Big Pictureへの移動で専用CSSを適用し、通常画面へ戻ると解除する", async () => {
    const {customDesign} = await import("@/store/customDesign");
    const {exampleDesignPack} = await import("@/lib/designPack");
    const {push} = await import("svelte-spa-router");
    const {default:App} = await import("./App.svelte");
    await push("/");
    customDesign.apply({...exampleDesignPack,surfaces:{bigPicture:".big-picture{color:red}"}});
    const app = new App({target:document.body});
    try {
      await push("/big-picture");
      await vi.waitFor(() => expect(document.documentElement.dataset.aiSurface).toBe("bigPicture"));
      expect(document.getElementById("launcherg-ai-surface")?.textContent).toContain(".big-picture");
      await push("/");
      await vi.waitFor(() => expect(document.getElementById("launcherg-ai-surface")).toBeNull());
    } finally { app.$destroy(); customDesign.deactivate(); }
  });

  it("Pulseのhost装飾はBig Pictureでも保持し、編集した同ID・Default・標準復旧・破棄では解除する", async () => {
    const { customDesign, effectiveCustomDesign } = await import("@/store/customDesign");
    const { pulseDesignPack } = await import("@/lib/pulseDesign");
    const { extensionNativeView } = await import("@/store/extensionView");
    const { get } = await import("svelte/store");
    const { push } = await import("svelte-spa-router");
    const { default: App } = await import("./App.svelte");
    await push("/");
    customDesign.apply(pulseDesignPack);
    const app = new App({target:document.body});
    const applied = () => document.documentElement.dataset.builtinDesign;
    try {
      await vi.waitFor(() => expect(applied()).toBe("pulse"));
      await push("/big-picture");
      await vi.waitFor(() => expect(get(effectiveCustomDesign)).toBeNull());
      expect(applied()).toBe("pulse");
      expect(document.querySelector('[aria-label="デザインワークスペース"]')).toBeNull();
      await push("/memos/7");
      await vi.waitFor(() => expect(document.querySelector('.h-10[data-design="true"]')).toBeTruthy());
      expect(applied()).toBe("pulse");
      await push("/companion");
      await vi.waitFor(() => expect(applied()).toBeUndefined());
      await push("/memos/7");
      await vi.waitFor(() => expect(applied()).toBe("pulse"));
      extensionNativeView.set(true);
      await vi.waitFor(() => expect(applied()).toBeUndefined());
      extensionNativeView.set(false);
      await vi.waitFor(() => expect(applied()).toBe("pulse"));
      customDesign.apply({...pulseDesignPack,extension:{...pulseDesignPack.extension,css:pulseDesignPack.extension.css.replace("font-family", "font-family ")}});
      await vi.waitFor(() => expect(applied()).toBeUndefined());
      expect(document.getElementById("launcherg-pulse-portals")).toBeNull();
      customDesign.apply(pulseDesignPack);
      await vi.waitFor(() => expect(applied()).toBe("pulse"));
      customDesign.useDefault();
      await vi.waitFor(() => expect(applied()).toBeUndefined());
      customDesign.apply(pulseDesignPack);
      await vi.waitFor(() => expect(applied()).toBe("pulse"));
    } finally { app.$destroy(); customDesign.deactivate(); extensionNativeView.set(false); }
    expect(applied()).toBeUndefined();
    expect(document.getElementById("launcherg-pulse-portals")).toBeNull();
  }, 15000);

  it("同梱デザインの説明スタイルを適用し、標準画面へ戻ると解除する", async () => {
    const { customDesign } = await import("@/store/customDesign");
    const { designSamples } = await import("@/lib/designSamples");
    const { extensionNativeView } = await import("@/store/extensionView");
    const { push } = await import("svelte-spa-router");
    customDesign.deactivate(); extensionNativeView.set(false); await push('/');
    const { default: App } = await import("./App.svelte");
    const app = new App({target:document.body});
    const style = () => document.getElementById('launcherg-design-tooltip');
    try {
      expect(style()).toBeNull();
      const backgrounds = new Map([['folio', 'rgb(27, 43, 58)'], ['orbit', 'rgb(32, 42, 39)'], ['nagi', 'rgb(28, 39, 61)']]);
      for (const sample of designSamples) {
        customDesign.apply(sample);
        await vi.waitFor(() => expect(style()?.textContent).toContain(backgrounds.get(sample.extension.id)));
      }
      extensionNativeView.set(true);
      await vi.waitFor(() => expect(style()).toBeNull());
      extensionNativeView.set(false);
      await vi.waitFor(() => expect(style()).not.toBeNull());
      customDesign.deactivate();
      await vi.waitFor(() => expect(style()).toBeNull());
    } finally { app.$destroy(); customDesign.deactivate(); extensionNativeView.set(false); }
    expect(style()).toBeNull();
  });

  it("実ルーターでタブを作らず編集→統計→編集→ホーム→再開でき、下書きを保持する", async () => {
    const { customDesign, designStudioDraft } = await import("@/store/customDesign");
    customDesign.deactivate(); designStudioDraft.set(null);
    const store = await import("@/store/tabs");
    store.tabs.set([{id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7",scrollTo:0}]); store.selected.set(-1);
    const { push } = await import("svelte-spa-router"); await push("/");
    const { default: App } = await import("./App.svelte");
    const app = new App({target:document.body});
    const click = (label:string) => document.querySelector<HTMLElement>(`[aria-label='${label}']`)!.click();
    try {
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインを変更"]')).not.toBeNull());
      click("デザインを変更");
      await vi.waitFor(() => expect(document.getElementById("design-request")).not.toBeNull());
      const request = document.getElementById("design-request") as HTMLTextAreaElement;
      request.value = "タイトルバーも変える"; request.dispatchEvent(new Event("input"));
      await store.openStatsTab();
      await vi.waitFor(() => expect(window.location.hash).toBe("#/stats"));
      await vi.waitFor(() => expect(document.getElementById("design-request")).toBeNull());
      click("デザインを変更");
      await vi.waitFor(() => expect((document.getElementById("design-request") as HTMLTextAreaElement)?.value).toBe("タイトルバーも変える"));
      click("ホーム"); await vi.waitFor(() => expect(window.location.hash).toBe("#/"));
      click("デザインを変更");
      await vi.waitFor(() => expect(document.getElementById("design-request")).not.toBeNull());
      window.history.back();
      await vi.waitFor(() => expect(window.location.hash).toBe('#/'));
      expect(document.getElementById('design-request')).toBeNull();
      window.history.forward();
      await vi.waitFor(() => expect(window.location.hash).toBe('#/settings/design'));
      await vi.waitFor(() => expect(document.getElementById('design-request')).not.toBeNull());
      expect(JSON.parse(localStorage.getItem("tabs")!).map((t:any) => t.path)).toEqual(["/works/7"]);
      expect(document.querySelector('[aria-label="タブ「デザイン」を閉じる"]')).toBeNull();
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(b => b.textContent?.trim().startsWith("ゲーム"))!.click();
      await vi.waitFor(() => expect(window.location.hash).toBe("#/works/7"));
      expect(document.getElementById("design-request")).toBeNull();
    } finally { app.$destroy(); store.tabs.set([]); designStudioDraft.set(null); }
  });

  it("デザイン編集でもホームと通常タブのナビゲーションを維持する", async () => {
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
    const { exampleDesignPack } = await import("@/lib/designPack");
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
    const editorRoot = () => document.querySelector('.design-editor-frame .extension-output')?.shadowRoot?.querySelector('main')?.shadowRoot;
    try {
      await editExtension();
      await vi.waitFor(() => expect(editorRoot()?.getElementById('design-request')).toBeTruthy());
      const root = editorRoot()!;
      expect(root.querySelectorAll('style')[1].textContent).toContain('.design-studio{border-top:3px solid red}');
      expect(document.querySelector('.h-10[data-design="true"]')).not.toBeNull();
      expect(document.documentElement.style.getPropertyValue('--color-bg-primary')).toBe('18, 31, 35');
      expect(document.querySelector('iframe')?.hidden).toBe(true);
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
      await push('/stats');
      await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBe('true'));
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).not.toBeNull());
      expect(editorRoot()).toBeUndefined();
      expect(get(extensionNativeView)).toBe(false);
      await editExtension();
      await vi.waitFor(() => expect((editorRoot()?.getElementById('design-request') as HTMLTextAreaElement)?.value).toBe('全画面で同じデザイン'));
      const definition = editorRoot()!.getElementById('design-definition') as HTMLTextAreaElement;
      const appliedPack = {...exampleDesignPack, name:'直接適用したデザイン', titlebar:exampleExtensionPack.titlebar, extension:{...exampleDesignPack.extension, view:'workspace' as const}};
      definition.value = JSON.stringify(appliedPack); definition.dispatchEvent(new Event('input')); await tick();
      [...editorRoot()!.querySelectorAll('button')].find(button => button.textContent === '一覧に追加')!.click();
      await tick();
      expect(get(customDesignState).pack?.name).not.toBe(appliedPack.name);
      await vi.waitFor(() => expect(editorRoot()?.querySelector('[aria-label="直接適用したデザイン"]')).toBeTruthy());
      editorRoot()!.querySelector<HTMLButtonElement>('[aria-label="直接適用したデザイン"]')!.click();
      await vi.waitFor(() => expect(get(customDesignState).pack).toEqual(appliedPack));
      expect(window.location.hash).toBe('#/settings/design');
      await vi.waitFor(() => expect(editorRoot()?.querySelector('[aria-label="直接適用したデザイン"][aria-pressed="true"]')).toBeTruthy());
      expect(get(customDesignState).pack).toEqual(appliedPack);
      expect(document.querySelector('.h-10[data-design-name="直接適用したデザイン"]')).not.toBeNull();
      expect(document.documentElement.style.getPropertyValue('--color-bg-primary')).toBe('250, 247, 255');
      expect(document.querySelector('.design-preview-bar')).toBeNull();
      expect([...editorRoot()!.querySelectorAll('button')].find(button => button.textContent === 'このデザインを適用')).toBeUndefined();
      editorRoot()!.querySelector<HTMLButtonElement>('[aria-label="Default"]')!.click();
      await vi.waitFor(() => expect(document.querySelector('.route-viewport .design-studio')).toBeTruthy());
      expect(document.querySelector('.design-editor-frame')).toBeNull();
      expect(document.querySelector('[aria-label="Default"][aria-pressed="true"]')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('[aria-label="直接適用したデザイン"]')!.click();
      await vi.waitFor(() => expect(editorRoot()?.querySelector('[aria-label="直接適用したデザイン"][aria-pressed="true"]')).toBeTruthy());
      expect(document.querySelector('.route-viewport .design-studio')).toBeNull();
      expect(document.querySelectorAll('.design-editor-frame')).toHaveLength(1);
      expect(editorRoot()!.querySelector('[aria-label="ライブラリを開く"]')).toBeNull();
      await push('/');
      await vi.waitFor(() => expect(window.location.hash).toBe('#/'));
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')?.textContent).toBe('lavender-studio'));
      await editExtension();
      await vi.waitFor(() => expect(editorRoot()?.getElementById('design-request')).toBeTruthy());
      await showStandardWorkspace();
      await vi.waitFor(() => expect(document.documentElement.dataset.aiDesign).toBeUndefined());
      expect(window.location.hash).toBe('#/');
      expect(get(extensionNativeView)).toBe(true);
      expect(document.querySelector('[aria-label="デザインワークスペース"]')).toBeNull();
      expect(get(customDesignState).active).toBe(true);
      await editExtension();
      await vi.waitFor(() => expect((editorRoot()?.getElementById('design-request') as HTMLTextAreaElement)?.value).toBe('全画面で同じデザイン'));
      editorRoot()!.querySelector<HTMLButtonElement>('[aria-label="デザイン「直接適用したデザイン」を削除"]')!.click();
      await tick();
      expect(get(customDesignState).active).toBe(true);
      [...editorRoot()!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '削除する')!.click();
      await vi.waitFor(() => expect(document.querySelector('.route-viewport [aria-label="Default"][aria-pressed="true"]')).not.toBeNull());
      expect(window.location.hash).toBe('#/settings/design');
      expect(document.querySelector('.design-editor-frame')).toBeNull();
      expect(document.querySelector('.h-10[data-design="false"]')).not.toBeNull();
      expect(get(customDesignState)).toEqual({active:false,pack:null,previous:expect.anything()});
      expect((document.getElementById('design-request') as HTMLTextAreaElement).value).toBe('全画面で同じデザイン');
    } finally { finishSync(); app.$destroy(); customDesign.deactivate(); designStudioDraft.set(null); await theme.set('dark'); await tick(); HTMLElement.prototype.scrollIntoView = originalScroll; }
  });

  it("同期前に一覧読込が失敗しても、背景同期の完了後に一覧とエラー表示が復旧する", async () => {
    const { get } = await import("svelte/store");
    const { sidebarCollectionElements } = await import("@/store/sidebarCollectionElements");
    const { customDesign } = await import("@/store/customDesign");
    const { push } = await import("svelte-spa-router");
    const { default: App } = await import("./App.svelte");
    customDesign.deactivate();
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
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).not.toBeNull());
      await push("/big-picture");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).toBeNull());
      await push("/");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).not.toBeNull());
      await push("/settings/shortcut");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).toBeNull());
      expect(document.querySelector(".route-viewport")).not.toBeNull();
      expect(document.documentElement.dataset.aiDesign).toBeUndefined();
      await push("/stats");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="デザインワークスペース"]')).not.toBeNull());
    } finally { app.$destroy(); customDesign.deactivate(); }
  });
});
