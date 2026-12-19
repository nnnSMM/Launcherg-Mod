import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import TitleBar from "./TitleBar.svelte";
import { appUpdate } from "@/store/update";

const mocks = vi.hoisted(() => ({
  maximized:false, resized:null as (()=>void) | null,
  discordStatus:vi.fn(),setDiscord:vi.fn(),
  save:vi.fn(), minimize:vi.fn(), close:vi.fn(), toggle:vi.fn(), drag:vi.fn(),
  isMaximized:vi.fn(), onResized:vi.fn(), unlisten:vi.fn(), report:vi.fn(), toggleUpdate:vi.fn(),
  loadDialog: vi.fn(),
}));
vi.mock("@/store/update",async()=>{const {writable}=await import("svelte/store");const store=writable({status:"idle",update:null as object|null,isDialogOpen:false});return {appUpdate:{...store,toggleDialog:()=>{mocks.toggleUpdate();store.update(value=>({...value,isDialogOpen:!value.isDialogOpen}));},closeDialog:()=>store.update(value=>({...value,isDialogOpen:false}))}};});
vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {...actual,onMount:(callback:()=>void | (()=>void))=>{
    let cleanup:void | (()=>void), disposed=false;
    actual.onDestroy(()=>{disposed=true;cleanup?.();});
    queueMicrotask(()=>{if(!disposed)cleanup=callback();});
  }};
});
vi.mock("@tauri-apps/api/window",()=>({getCurrentWindow:()=>({
  isMaximized:mocks.isMaximized,onResized:mocks.onResized,
  minimize:mocks.minimize,close:mocks.close,toggleMaximize:mocks.toggle,startDragging:mocks.drag,
})}));
vi.mock("tippy.js",async()=>({...await vi.importActual<typeof import("tippy.js")>("tippy.js"),default:()=>({setProps:vi.fn(),destroy:vi.fn()})}));
vi.mock("svelte-spa-router",async()=>({push:vi.fn(),link:()=>({destroy:vi.fn()}),location:(await import("svelte/store")).writable("/")}));
vi.mock("@/store/theme",async()=>({theme:(await import("svelte/store")).writable("dark")}));
vi.mock("@/lib/command",()=>({commandDiscordPresenceStatus:mocks.discordStatus,commandSetDiscordPresenceEnabled:mocks.setDiscord,commandSaveMainWindowState:mocks.save,commandUpsertCollectionElement:vi.fn()}));
vi.mock("@/lib/errors",()=>({reportError:mocks.report,getFriendlyErrorMessage:()=>"失敗"}));
vi.mock("@/components/Sidebar/ImportAutomatically.svelte",async()=>{
  mocks.loadDialog("auto");
  return import("../test/TitleBarDialog.svelte");
});
vi.mock("@/components/Sidebar/ImportManually.svelte",async()=>{
  mocks.loadDialog("manual");
  return import("../test/TitleBarDialog.svelte");
});
vi.mock("@/components/Work/QRCode.svelte",async()=>{
  mocks.loadDialog("qr");
  return import("../test/TitleBarDialog.svelte");
});

let component:TitleBar | undefined;
function recordListeners(prototype:EventTarget) {
  const handlers=new Map<EventTarget,Map<string,EventListener>>();
  const add=prototype.addEventListener;
  vi.spyOn(prototype,"addEventListener").mockImplementation(function(this:EventTarget,type,listener,options){
    if(typeof listener==="function"){
      if(!handlers.has(this))handlers.set(this,new Map());
      handlers.get(this)!.set(type,listener);
    }
    add.call(this,type,listener,options);
  });
  return (target:EventTarget,type:string)=>handlers.get(target)?.get(type);
}
let windowListener: ReturnType<typeof recordListeners>;
beforeEach(()=>{
  vi.spyOn(console,"log").mockImplementation(()=>{});
  windowListener=recordListeners(window);
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__",false);
  mocks.maximized=false;mocks.resized=null;
  const status = { available: true, enabled: false, connection: "idle", revision: 1 };
  mocks.discordStatus.mockReset().mockImplementation(async () => ({ ...status }));
  mocks.setDiscord.mockReset().mockImplementation(async (enabled: boolean) => { status.enabled = enabled; });
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.minimize.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.drag.mockReset().mockResolvedValue(undefined);
  mocks.toggle.mockReset().mockImplementation(async()=>{mocks.maximized=!mocks.maximized;mocks.resized?.();});
  mocks.isMaximized.mockReset().mockImplementation(async()=>mocks.maximized);
  mocks.onResized.mockReset().mockImplementation(async(callback:()=>void)=>{mocks.resized=callback;return mocks.unlisten;});
  mocks.unlisten.mockReset();mocks.report.mockReset();
});
afterEach(()=>{component?.$destroy();component=undefined;vi.restoreAllMocks();vi.unstubAllGlobals();(appUpdate as unknown as {set:(value:unknown)=>void}).set({status:"idle",update:null,isDialogOpen:false});mocks.toggleUpdate.mockClear();});

async function mount() {
  component=new TitleBar({target:document.body});
  await vi.waitFor(()=>expect(mocks.onResized).toHaveBeenCalledOnce());
  await tick();
  return document.querySelector<HTMLElement>(".titlebar")!;
}
function activate(root:HTMLElement, label:string) {
  const button=root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  expect(button).toBeTruthy();
  button.click();
}

describe("タイトルバーからの実際のウィンドウ操作",()=>{
  it("リサイズ中の問い合わせをまとめ、後から確定した最大化状態を表示する", async () => {
    const root = await mount();
    let resolve!: (maximized: boolean) => void;
    mocks.isMaximized.mockClear()
      .mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done; }))
      .mockResolvedValueOnce(true);
    for (let i = 0; i < 50; i++) mocks.resized?.();
    expect(mocks.isMaximized).toHaveBeenCalledOnce();
    resolve(false);
    await vi.waitFor(() => expect(root.querySelector('[aria-label="元のサイズに戻す"]')).toBeTruthy());
    expect(mocks.isMaximized).toHaveBeenCalledTimes(2);
  });

  it("起動時は追加画面とQRコードを読み込まず、選択した画面だけを開く", async () => {
    const root = await mount();
    expect(mocks.loadDialog).not.toHaveBeenCalled();
    activate(root, "ゲーム追加");
    await vi.waitFor(() => expect(document.querySelector(".import-methods button")).toBeTruthy());
    expect(mocks.loadDialog).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>(".import-methods button:last-child")!.click();
    await vi.waitFor(() => expect(document.querySelector("[data-test-dialog]")).toBeTruthy());
    expect(mocks.loadDialog.mock.calls).toEqual([["manual"]]);
    document.querySelector<HTMLButtonElement>("[data-test-dialog]")!.click();
    await tick();
    expect(document.querySelector("[data-test-dialog]")).toBeNull();
    activate(root, "コントローラー");
    await vi.waitFor(() => expect(document.querySelector("[data-test-dialog]")).toBeTruthy());
    expect(mocks.loadDialog.mock.calls).toEqual([["manual"], ["qr"]]);
  });

  it("閉じた後はポインターが動くまでホバー表示を解除する",
    async () => {
      const root = await mount();
      const close = root.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!;
      const hasHover = () => close.classList.contains("hover:text-accent-error");
      expect(hasHover()).toBe(true);
      close.focus();
      let finishClose = () => {};
      const closed = new Promise<void>(resolve => { finishClose = resolve; });
      mocks.close.mockImplementationOnce(() => closed);
      activate(root, "閉じる");
      await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
      expect(hasHover()).toBe(false);
      expect(root.ownerDocument.activeElement).not.toBe(close);

      const pointerMove = windowListener(window, "pointermove")!;
      pointerMove({isTrusted: true} as PointerEvent);
      await tick();
      expect(hasHover()).toBe(false);
      finishClose();
      await closed;
      await tick();
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new MouseEvent("pointermove"));
      await tick();
      expect(hasHover()).toBe(false);

      pointerMove({isTrusted: true} as PointerEvent);
      await tick();
      expect(hasHover()).toBe(true);
    },
  );

  it("狭い画面で検索結果に移動するときだけ、重なったサイドバーを閉じる", async () => {
    const { showSidebar } = await import("@/store/showSidebar");
    const { get } = await import("svelte/store");
    showSidebar.set(true);
    const root = await mount();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const page = document.createElement("div");
    page.className = "library-page";
    page.innerHTML = '<div class="shelf"><a href="#game">作品</a></div>';
    document.body.append(page);
    const result = page.querySelector("a")!;
    vi.spyOn(result, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const input = root.querySelector("input")!;
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", isComposing: true }));
      expect(get(showSidebar)).toBe(true);
      expect(document.activeElement).toBe(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
      expect(get(showSidebar)).toBe(false);
      expect(document.activeElement).toBe(result);
    } finally {
      page.remove();
      showSidebar.set(true);
    }
  });
  it("上部バーのDiscordを開くだけでは共有せず、切り替え後は状態を表示する", async () => {
    const root = await mount();
    const button = root.querySelector<HTMLButtonElement>("[data-discord]")!;
    expect(button.textContent?.trim()).toBe("");
    expect(button.getAttribute("aria-label")).toBe("Discord連携");
    expect(button.querySelector(".i-iconoir-discord:only-child")).not.toBeNull();
    button.click();
    await vi.waitFor(() => expect(document.querySelector(".discord-panel [role=switch]")).not.toBeNull());
    const toggle = document.querySelector<HTMLButtonElement>(".discord-panel [role=switch]")!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(mocks.setDiscord).not.toHaveBeenCalled();
    toggle.click();
    await vi.waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(mocks.setDiscord).toHaveBeenCalledWith(true, 1, false);
    expect(document.querySelector(".discord-panel")?.textContent).toContain("ゲームの起動待ち");
    button.click();
    await tick();
    expect(document.querySelector(".discord-panel")).toBeNull();
  });

  it("公開デモではDiscordの設定を読まず、ボタンも表示しない", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", true);
    const root = await mount();
    expect(root.querySelector("[data-discord]")).toBeNull();
    expect(mocks.discordStatus).not.toHaveBeenCalled();
  });

  it("サイドバーの開閉でタイトルバーの操作を移動させない", async () => {
    const { showSidebar } = await import("@/store/showSidebar");
    showSidebar.set(true);
    const root = await mount();
    const toggle = root.querySelector<HTMLButtonElement>('[aria-label="サイドバーの切り替え"]')!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const buttons = root.querySelectorAll('.titlebar-right [data-titlebar-action]');
    toggle.click();
    await tick();
    expect([...root.querySelectorAll('.titlebar-right [data-titlebar-action]')].map(button => button.getAttribute('aria-label'))).toEqual([
      'ゲーム追加', 'Discord連携', 'ライトモードに切り替え', 'コントローラー', 'ビッグピクチャーモード',
    ]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect([...root.querySelectorAll('.titlebar-right [data-titlebar-action]')]).toEqual([...buttons]);
    expect(root.querySelectorAll('[aria-label="デザインを変更"]')).toHaveLength(0);
    showSidebar.set(true);
  });
  it("ホームからの追加要求もタイトルバーのメニューを開き、Escとボタンで閉じられる", async () => {
    const root = await mount();
    const button = root.querySelector<HTMLButtonElement>("[data-standard-add]")!;
    for (const method of ["Escape", "click"]) {
      window.dispatchEvent(new Event("launcherg-open-import"));
      await vi.waitFor(() => expect(document.querySelector(".import-panel:not(.invisible)")).toBeTruthy());
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(document.querySelector(".import-panel button"));
      if (method === "Escape") {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      } else {
        button.click();
      }
      await tick();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector(".import-panel")).toBeNull();
    }
  });
  it("ゲーム追加メニューの右端はリサイズ時もボタンに追従する", async () => {
    const root = await mount();
    const button = root.querySelector<HTMLButtonElement>("[data-standard-add]")!;
    let x = 420;
    vi.spyOn(button.parentElement!, "getBoundingClientRect").mockImplementation(() => ({
      left: x, right: x + 32, top: 8, bottom: 40, width: 32, height: 32, x, y: 8, toJSON() {},
    }));
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(274);
    window.dispatchEvent(new Event("launcherg-open-import"));
    await vi.waitFor(() => expect(document.querySelector(".import-panel:not(.invisible)")).toBeTruthy());
    const menu = document.querySelector<HTMLElement>(".import-panel")!;
    expect(menu.style.left).toBe("178px");
    expect(menu.style.top).toBe("48px");
    x = 650;
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(menu.style.left).toBe("408px"));
  });
  it("更新通知は新旧のバージョンを表示し、更新内容の一覧は出さない",async()=>{
    const update = {
      canInstall: false, currentVersion: "26.12.19", currentDisplayVersion: "0.7.1",
      version: "26.12.20", displayVersion: "0.7.2", highlights: ["変更点のテスト"],
    };
    (appUpdate as unknown as {set:(value:unknown)=>void}).set({status:"available",update,isDialogOpen:false});
    const root=await mount();
    expect(root.querySelector('[data-update-badge]')).toBeTruthy();
    activate(root,"更新があります");
    expect(mocks.toggleUpdate).toHaveBeenCalledOnce();
    await vi.waitFor(()=>expect(document.querySelector(".update-dialog:not(.invisible)")).toBeTruthy());
    const dialog = document.querySelector(".update-dialog")!;
    expect(dialog.querySelector(".version > span")?.textContent).toBe("0.7.1");
    expect(dialog.querySelector(".version > strong")?.textContent).toBe("0.7.2");
    expect(dialog.textContent).not.toContain(update.highlights[0]);
    expect(dialog.querySelector(".update-install:disabled")).toBeTruthy();
  });
  it("更新中も通知から進捗を開き直せて、インストールを重複実行できない", async () => {
    const state = { status: "installing", update: { canInstall: true }, installProgress: 0.425, installMessage: "ダウンロード中", isDialogOpen: false };
    (appUpdate as unknown as {set:(value:unknown)=>void}).set(state);
    const root = await mount();
    const badge = root.querySelector<HTMLButtonElement>("[data-update-badge]")!;
    expect(badge.textContent).toContain("43%");
    for (const open of [true, false, true]) {
      badge.click();
      await tick();
      expect(badge.getAttribute("aria-expanded")).toBe(String(open));
      expect(Boolean(document.querySelector(".update-dialog"))).toBe(open);
    }
    expect(document.querySelector('.update-dialog [role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("43");
    expect(document.querySelector(".update-install:disabled")).toBeTruthy();
  });
  it("最大化→復元の絵が変わり、最小化・閉じる前に保存を完了する",async()=>{
    const root=await mount();
    const initialDrawing=root.querySelector('[aria-label="最大化"]')!.innerHTML;
    activate(root,"最大化");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="元のサイズに戻す"]')).toBeTruthy());
    expect(root.querySelector('[aria-label="元のサイズに戻す"]')!.innerHTML).not.toBe(initialDrawing);
    activate(root,"元のサイズに戻す");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="最大化"]')).toBeTruthy());
    expect(mocks.toggle).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('[aria-label="最大化"]')).toHaveLength(1);
    expect(document.querySelectorAll(".window-controls")).toHaveLength(1);

    let finishSave!:()=>void;
    mocks.save.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishSave=resolve;}));
    activate(root,"最小化");
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.minimize).not.toHaveBeenCalled();
    finishSave();
    await vi.waitFor(()=>expect(mocks.minimize).toHaveBeenCalledOnce());
    expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(mocks.minimize.mock.invocationCallOrder[0]);
    let finishCloseSave!:()=>void;
    mocks.save.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishCloseSave=resolve;}));
    activate(root,"閉じる");
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.close).not.toHaveBeenCalled();
    finishCloseSave();
    await vi.waitFor(()=>expect(mocks.close).toHaveBeenCalledOnce());
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.invocationCallOrder[1]).toBeLessThan(mocks.close.mock.invocationCallOrder[0]);
  });

  it("余白でウィンドウを移動でき、操作ボタンの子要素では移動しない",async()=>{
    const listener=recordListeners(HTMLElement.prototype);
    const root=await mount();
    const boundary=root;
    const handler=listener(boundary,"mousedown")!;
    expect(handler).toBeTypeOf("function");
    const dragFrom=(target:Element)=>{
      boundary.addEventListener("mousedown",event=>{
        handler({isTrusted:true,button:event.button,defaultPrevented:event.defaultPrevented,composedPath:()=>event.composedPath()} as unknown as MouseEvent);
      },{once:true});
      target.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,composed:true,button:0}));
    };
    dragFrom(boundary);
    const calls=mocks.drag.mock.calls.length;
    expect(calls).toBe(1);
    const button=root.querySelector('[aria-label="最大化"]')!;
    dragFrom(button.firstElementChild??button);
    expect(mocks.drag).toHaveBeenCalledTimes(calls);
    expect(mocks.toggle).not.toHaveBeenCalled();
  });

  it("保存失敗でも閉じる操作を失わず、エラーを記録する",async()=>{
    const root=await mount();
    mocks.save.mockRejectedValueOnce(new Error("保存失敗"));
    activate(root,"閉じる");
    await vi.waitFor(()=>expect(mocks.close).toHaveBeenCalledOnce());
    expect(mocks.report).toHaveBeenCalledWith("window.saveState",expect.any(Error));
  });
  it("サイズ変更listenerの登録完了前に画面が破棄されても、遅れて返る解除処理を一度だけ実行する",async()=>{
    let finishListen!:(cleanup:()=>void)=>void;
    mocks.onResized.mockImplementationOnce(()=>new Promise<()=>void>(resolve=>{finishListen=resolve;}));
    await mount();
    component!.$destroy();component=undefined;
    expect(mocks.unlisten).not.toHaveBeenCalled();
    finishListen(mocks.unlisten);
    await vi.waitFor(()=>expect(mocks.unlisten).toHaveBeenCalledOnce());
  });
});
