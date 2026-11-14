import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import TitleBar from "./TitleBar.svelte";
import { designSamples } from "@/lib/designSamples";
import { appUpdate } from "@/store/update";

const mocks = vi.hoisted(() => ({
  maximized:false, resized:null as (()=>void) | null,
  save:vi.fn(), minimize:vi.fn(), close:vi.fn(), toggle:vi.fn(), drag:vi.fn(),
  isMaximized:vi.fn(), onResized:vi.fn(), unlisten:vi.fn(), report:vi.fn(), open:vi.fn().mockResolvedValue(undefined), toggleUpdate:vi.fn(),
}));
vi.mock("@/store/update",async()=>{const {writable}=await import("svelte/store");const store=writable({status:"idle",update:null as object|null,isDialogOpen:false});return {appUpdate:{...store,toggleDialog:()=>{mocks.toggleUpdate();store.update(value=>({...value,isDialogOpen:!value.isDialogOpen}));},closeDialog:()=>store.update(value=>({...value,isDialogOpen:false}))}};});
vi.mock("@tauri-apps/plugin-shell",()=>({open:mocks.open}));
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
vi.mock("@/lib/command",()=>({commandSaveMainWindowState:mocks.save,commandUpsertCollectionElement:vi.fn()}));
vi.mock("@/lib/errors",()=>({reportError:mocks.report,getFriendlyErrorMessage:()=>"失敗"}));
vi.mock("@/components/Update/UpdateBadge.svelte",async()=>import("../test/LaunchModeLayout.svelte"));
vi.mock("@/components/Sidebar/ImportAutomatically.svelte",async()=>import("../test/LaunchModeLayout.svelte"));
vi.mock("@/components/Sidebar/ImportManually.svelte",async()=>import("../test/LaunchModeLayout.svelte"));
vi.mock("@/components/Work/QRCode.svelte",async()=>import("../test/LaunchModeLayout.svelte"));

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
let clickListener:ReturnType<typeof recordListeners>;
let windowListener: ReturnType<typeof recordListeners>;
beforeEach(()=>{
  vi.spyOn(console,"log").mockImplementation(()=>{});
  clickListener=recordListeners(ShadowRoot.prototype);
  windowListener=recordListeners(window);
  vi.stubGlobal("__PUBLIC_DEMO_BUILD__",false);
  mocks.maximized=false;mocks.resized=null;
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.minimize.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.drag.mockReset().mockResolvedValue(undefined);
  mocks.toggle.mockReset().mockImplementation(async()=>{mocks.maximized=!mocks.maximized;mocks.resized?.();});
  mocks.isMaximized.mockReset().mockImplementation(async()=>mocks.maximized);
  mocks.onResized.mockReset().mockImplementation(async(callback:()=>void)=>{mocks.resized=callback;return mocks.unlisten;});
  mocks.unlisten.mockReset();mocks.report.mockReset();
  mocks.open.mockClear();
});
afterEach(()=>{component?.$destroy();component=undefined;vi.restoreAllMocks();vi.unstubAllGlobals();(appUpdate as unknown as {set:(value:unknown)=>void}).set({status:"idle",update:null,isDialogOpen:false});mocks.toggleUpdate.mockClear();});

async function mount(design:typeof designSamples[number] | null) {
  component=new TitleBar({target:document.body,props:{design}});
  await vi.waitFor(()=>expect(mocks.onResized).toHaveBeenCalledOnce());
  await tick();
  return document.querySelector(".generated-titlebar")?.shadowRoot ?? document.querySelector<HTMLElement>(".titlebar")!;
}
function activate(root:HTMLElement | ShadowRoot, label:string) {
  const button=root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  expect(button).toBeTruthy();
  if(root instanceof ShadowRoot){
    // jsdom cannot create trusted input. Exercise the real registered handler
    // with the trusted flag supplied at the native/browser boundary only.
    const handler=clickListener(root,"click")!;
    expect(handler).toBeTypeOf("function");
    handler({isTrusted:true,target:button.firstElementChild??button} as unknown as Event);
  }else button.click();
}

describe("タイトルバーからの実際のウィンドウ操作",()=>{
  it.each([{name:"標準",pack:null},{name:"生成",pack:designSamples[0]}])(
    "$name の閉じるボタンはウィンドウを開き直してもポインターが動くまでホバー表示を解除する",
    async ({pack}) => {
      const root = await mount(pack);
      const close = root.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!;
      const hasHover = () => pack
        ? !close.closest("[data-titlebar-hover-suppressed]")
        : close.classList.contains("hover:text-accent-error");
      expect(hasHover()).toBe(true);
      close.focus();
      let finishClose = () => {};
      const closed = new Promise<void>(resolve => { finishClose = resolve; });
      mocks.close.mockImplementationOnce(() => closed);
      activate(root, "閉じる");
      await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
      expect(hasHover()).toBe(false);
      expect(root.ownerDocument.activeElement).not.toBe(close);
      expect(root instanceof ShadowRoot ? root.activeElement : null).not.toBe(close);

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

  it("標準右側は管理・外観・プレイ・ヘルプの順に並び、デザイン操作を重複させない", async () => {
    const root = await mount(null);
    expect([...root.querySelectorAll('.titlebar-right [data-titlebar-action]')].map(button => button.getAttribute('aria-label'))).toEqual([
      '統計', 'プレイ状態一括編集', 'ショートカット', 'デザインを変更', 'ダークモード', 'コントローラー', 'ビッグピクチャーモード', 'ヘルプ',
    ]);
    expect(root.querySelectorAll('[aria-label="デザインを変更"]')).toHaveLength(1);
  });
  it("標準タイトルバーでも外部からの追加要求を表示できる",async()=>{
    const root=await mount(null);
    const button=root.querySelector<HTMLElement>('[data-standard-add]')!;
    vi.spyOn(button,"getBoundingClientRect").mockReturnValue({left:120,right:152,top:8,bottom:40,width:32,height:32,x:120,y:8,toJSON(){}});
    window.dispatchEvent(new Event("launcherg-open-import"));
    await vi.waitFor(()=>expect(document.querySelector(".generated-import:not(.invisible)")).toBeTruthy());
    expect(document.querySelector<HTMLElement>(".generated-import")!.style.left).toBe("120px");
    button.click(); await tick();
    expect(document.querySelector(".generated-import")).toBeNull();
  });
  it.each(designSamples)("$name のゲーム追加メニューはボタンに追従する",async pack=>{
    const root=await mount(pack);
    const button=root.querySelector<HTMLElement>('[data-titlebar-action="add"]')!;
    let x=120;
    vi.spyOn(button,"getBoundingClientRect").mockImplementation(()=>({left:x,right:x+32,top:8,bottom:40,width:32,height:32,x,y:8,toJSON(){}}));
    activate(root,"ゲーム追加");
    await vi.waitFor(()=>expect(document.querySelector(".generated-import:not(.invisible)")).toBeTruthy());
    const menu=document.querySelector<HTMLElement>(".generated-import")!;
    expect(menu.style.left).toBe("120px"); expect(menu.style.top).toBe("48px");
    x=350; window.dispatchEvent(new Event("resize"));
    await vi.waitFor(()=>expect(menu.style.left).toBe("350px"));
  });
  it.each(designSamples)("$name の更新通知から更新画面を開く",async pack=>{
    (appUpdate as unknown as {set:(value:unknown)=>void}).set({status:"available",update:{canInstall:false},isDialogOpen:false});
    const root=await mount(pack);
    expect(root.querySelector<HTMLButtonElement>('[data-titlebar-action="update"]')?.hidden).toBe(false);
    activate(root,"更新があります");
    expect(mocks.toggleUpdate).toHaveBeenCalledOnce();
    await vi.waitFor(()=>expect(document.querySelector(".update-dialog:not(.invisible)")).toBeTruthy());
  });
  it.each(['標準', '生成'])('%sタイトルバーのヘルプを外部ブラウザーで開く', async kind => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const sample = designSamples[0];
    const design = kind === '標準' ? null : {...sample, titlebar:{...sample.titlebar!, html: sample.titlebar!.html.replace('</nav>', '<button data-titlebar-action="help" aria-label="ヘルプ">ヘルプ</button></nav>')}};
    const root = await mount(design);
    if (root instanceof ShadowRoot) activate(root, 'ヘルプ');
    else root.querySelector<HTMLAnchorElement>('a[aria-label="ヘルプ"]')!.click();
    expect(mocks.open).toHaveBeenCalledWith('https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md');
  });
  it.each([{name:"Default",pack:null},...designSamples.map(pack=>({name:pack.name,pack}))])("$name でも最大化→復元の絵が変わり、最小化・閉じる前に保存を完了する",async({pack})=>{
    const root=await mount(pack);
    const initialDrawing=root.querySelector('[aria-label="最大化"]')!.innerHTML;
    activate(root,"最大化");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="元のサイズに戻す"]')).toBeTruthy());
    expect(root.querySelector('[aria-label="元のサイズに戻す"]')!.innerHTML).not.toBe(initialDrawing);
    activate(root,"元のサイズに戻す");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="最大化"]')).toBeTruthy());
    expect(mocks.toggle).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('[aria-label="最大化"]')).toHaveLength(1);
    expect(document.querySelectorAll(".window-controls")).toHaveLength(pack?0:1);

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

  it("最大化したままデザインを交換しても復元操作が残り、listenerは増えない",async()=>{
    let root=await mount(null);
    activate(root,"最大化");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="元のサイズに戻す"]')).toBeTruthy());
    for(const design of designSamples){
      component!.$set({design});await tick();
      root=document.querySelector(".generated-titlebar")!.shadowRoot!;
      expect(root.querySelector('[aria-label="元のサイズに戻す"]')).toBeTruthy();
      expect(root.querySelector('[data-titlebar-state="maximized"]')?.hasAttribute("hidden")).toBe(false);
      expect(root.querySelectorAll('[data-titlebar-action="maximize"]')).toHaveLength(1);
    }
    activate(root,"元のサイズに戻す");
    await vi.waitFor(()=>expect(root.querySelector('[aria-label="最大化"]')).toBeTruthy());
    expect(mocks.onResized).toHaveBeenCalledOnce();
    component!.$destroy();component=undefined;
    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });

  it.each([{name:"Default",pack:null},...designSamples.map(pack=>({name:pack.name,pack}))])("$name の余白とロゴはウィンドウを移動でき、操作ボタンの子要素は移動しない",async({pack})=>{
    const listener=recordListeners(HTMLElement.prototype);
    const root=await mount(pack);
    const boundary=root instanceof ShadowRoot?root.host as HTMLElement:root;
    const handler=listener(boundary,"mousedown")!;
    expect(handler).toBeTypeOf("function");
    const dragFrom=(target:Element)=>{
      boundary.addEventListener("mousedown",event=>{
        handler({isTrusted:true,button:event.button,defaultPrevented:event.defaultPrevented,composedPath:()=>event.composedPath()} as unknown as MouseEvent);
      },{once:true});
      target.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,composed:true,button:0}));
    };
    dragFrom(boundary);
    if(root instanceof ShadowRoot)dragFrom(root.querySelector('[data-titlebar-drag]')!);
    const calls=mocks.drag.mock.calls.length;
    expect(calls).toBe(pack?2:1);
    const button=root.querySelector('[aria-label="最大化"]')!;
    dragFrom(button.firstElementChild??button);
    expect(mocks.drag).toHaveBeenCalledTimes(calls);
    expect(mocks.toggle).not.toHaveBeenCalled();
  });

  it("保存失敗でも閉じる操作を失わず、エラーを記録する",async()=>{
    const root=await mount(null);
    mocks.save.mockRejectedValueOnce(new Error("保存失敗"));
    activate(root,"閉じる");
    await vi.waitFor(()=>expect(mocks.close).toHaveBeenCalledOnce());
    expect(mocks.report).toHaveBeenCalledWith("window.saveState",expect.any(Error));
  });
  it("サイズ変更listenerの登録完了前に画面が破棄されても、遅れて返る解除処理を一度だけ実行する",async()=>{
    let finishListen!:(cleanup:()=>void)=>void;
    mocks.onResized.mockImplementationOnce(()=>new Promise<()=>void>(resolve=>{finishListen=resolve;}));
    await mount(null);
    component!.$destroy();component=undefined;
    expect(mocks.unlisten).not.toHaveBeenCalled();
    finishListen(mocks.unlisten);
    await vi.waitFor(()=>expect(mocks.unlisten).toHaveBeenCalledOnce());
  });
});
