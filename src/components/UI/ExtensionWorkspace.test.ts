import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { exampleExtensionPack } from "@/lib/extensionExample";
import type { CollectionElement } from "@/lib/types";
// @ts-expect-error Vitest runtime global used by the Vite build.
globalThis.__PUBLIC_DEMO_BUILD__ = false;
const mocks=vi.hoisted(()=>({mounts:[] as Array<()=>void|(()=>void)>,nativeMount:vi.fn(async (_name: string, _target: HTMLElement, _id: number, _signal: AbortSignal): Promise<{$destroy:()=>void}> => ({$destroy:vi.fn()}))}));
vi.mock("svelte",async()=>({...await vi.importActual("svelte"),onMount:(callback:()=>void|(()=>void))=>{mocks.mounts.push(callback);}}));
vi.mock("svelte-spa-router",()=>({location:writable("/demo"),push:vi.fn()}));
vi.mock("@/store/sidebarCollectionElements",()=>{const store=writable([]);return {sidebarCollectionElements:{...store,loading:writable(false),error:writable(null),load:vi.fn(),refetch:vi.fn()}};});
vi.mock("@/store/theme",()=>({theme:writable("dark")}));
vi.mock("@/store/startProcessMap",()=>({launchGame:vi.fn()}));
vi.mock("@/lib/command",()=>({commandGetAllCollectionElementDailyPlayTimes:vi.fn(),commandUpdateElementLike:vi.fn(),commandUpdateElementPlayStatus:vi.fn()}));
vi.mock("@/lib/extensionNavigation",()=>({editExtension:vi.fn(),showStandardWorkspace:vi.fn()}));
vi.mock("@/lib/extensionNativeViews",async()=>{
  const actual=await vi.importActual<typeof import("@/lib/extensionNativeViews")>("@/lib/extensionNativeViews");
  return {...actual,createNativeViews:(extension:any,_mount:unknown,onError:(message:string)=>void,trustedEditor:boolean)=>actual.createNativeViews(extension,mocks.nativeMount,onError,trustedEditor)};
});
import ExtensionWorkspace from "./ExtensionWorkspace.svelte";
import { location } from "svelte-spa-router";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import * as extensionApi from "@/lib/extensionApi";
import * as utils from "@/lib/utils";
const collection = sidebarCollectionElements as unknown as {set: (works: CollectionElement[]) => void; loading: ReturnType<typeof writable<boolean>>; error: ReturnType<typeof writable<string | null>>; load: ReturnType<typeof vi.fn>};
const registeredWork = {id:7,gamename:"作品",brandname:"ブランド",playStatus:0,totalPlayTimeSeconds:0,likeAt:null} as CollectionElement;
let component:ExtensionWorkspace|undefined, cleanup:(()=>void)|undefined;
afterEach(async()=>{cleanup?.();cleanup=undefined;component?.$destroy();component=undefined;mocks.mounts.length=0;vi.useRealTimers();vi.clearAllMocks();const {theme}=await import("@/store/theme");theme.set("dark");collection.set([]);collection.loading.set(false);collection.error.set(null);});

async function mountWorkspace(route: string) {
  (location as ReturnType<typeof writable<string>>).set(route);
  component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension}});
  await tick(); cleanup = mocks.mounts.shift()!() as () => void;
  const shadow = document.querySelector('.extension-output')!.shadowRoot!;
  const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
  const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
  send({type:'ready'}); await tick();
  return {shadow, frame, send};
}

describe("デザイン適用後のデータ読み込み", () => {
  it("AIデザインの使い方を外部ブラウザーで開く", async () => {
    const open = vi.spyOn(utils, "handleExternalLink").mockResolvedValue();
    const call = vi.spyOn(extensionApi, "callExtensionApi").mockImplementation(async (_extension, host) => { host.openHelp(); return null; });
    try {
      const {send} = await mountWorkspace('/demo');
      send({type:'call',id:1,method:'help.open',args:{},token:'click'});
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith('https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md'));
    } finally { call.mockRestore(); open.mockRestore(); }
  });
  it("一覧が未確定の作品画面を停止せず、Workerの再描画なしで最新の表示を再開する", async () => {
    collection.loading.set(true); collection.load.mockResolvedValueOnce([]);
    const {shadow, frame, send} = await mountWorkspace('/works/7');
    send({type:'view',route:'/works/7',html:'<header>最初</header><main data-native-view="work"></main>'}); await tick();
    send({type:'view',route:'/works/7',html:'<header>最新</header><main data-native-view="work"></main>'}); await tick();
    expect(mocks.nativeMount).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(frame.isConnected).toBe(true);
    expect(shadow.querySelector('[role="status"]')?.textContent).toContain('読み込んでいます');
    collection.set([registeredWork]); collection.loading.set(false); await tick();
    expect(mocks.nativeMount).toHaveBeenCalledOnce();
    expect(mocks.nativeMount.mock.calls[0][0]).toBe('work');
    expect(shadow.querySelector('header')?.textContent).toBe('最新');
    expect(shadow.querySelector('[role="status"]')).toBeNull();
    expect(document.querySelector('.extension-controls')).toBeNull();
  });
  it("一覧の取得失敗は生成コードを停止せず、再読み込み成功後に復旧する", async () => {
    collection.loading.set(true); collection.load.mockResolvedValueOnce([]);
    const {shadow, frame, send} = await mountWorkspace('/works/7');
    send({type:'view',route:'/works/7',html:'<main data-native-view="work"></main>'}); await tick();
    collection.error.set('ゲーム一覧を読み込めませんでした'); collection.loading.set(false); await tick();
    expect(frame.isConnected).toBe(true);
    expect(shadow.querySelector('[role="alert"]')?.textContent).toContain('ゲーム一覧');
    collection.load.mockResolvedValueOnce([]);
    shadow.querySelector<HTMLButtonElement>('button')!.click();
    expect(collection.load).toHaveBeenCalledTimes(2);
    collection.loading.set(true); collection.error.set(null); await tick();
    collection.set([registeredWork]); collection.loading.set(false); await tick();
    expect(mocks.nativeMount).toHaveBeenCalledOnce();
    expect(shadow.querySelector('[role="alert"]')).toBeNull();
  });
  it("IME中に一覧が取得できても最新の生成表示を古い保留表示で上書きしない", async () => {
    collection.loading.set(true); collection.load.mockResolvedValueOnce([]);
    const {shadow, send} = await mountWorkspace('/works/7');
    const html = (label:string) => `<header>${label}</header><main data-native-view="work"></main>`;
    send({type:'view',route:'/works/7',html:html('古い外枠')}); await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
    send({type:'view',route:'/works/7',html:html('最新の外枠')}); await tick();
    collection.set([registeredWork]); collection.loading.set(false); await tick();
    expect(mocks.nativeMount).not.toHaveBeenCalled();
    shadow.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,composed:true})); await tick();
    expect(shadow.querySelector('header')?.textContent).toBe('最新の外枠');
    expect(mocks.nativeMount).toHaveBeenCalledOnce();
  });
  it("取得完了後も未登録の作品なら検証を省略せず拒否する", async () => {
    collection.loading.set(true); collection.load.mockResolvedValueOnce([]);
    const {send} = await mountWorkspace('/works/7');
    send({type:'view',route:'/works/7',html:'<main data-native-view="work"></main>'}); await tick();
    collection.loading.set(false); await tick();
    expect(mocks.nativeMount).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('登録済み');
    expect(document.querySelector('iframe')).toBeNull();
  });
  it.each(['route', 'stop', 'destroy'])("保留中の表示は%s後の一覧更新で復活しない", async reason => {
    collection.loading.set(true); collection.load.mockResolvedValueOnce([]);
    const {send} = await mountWorkspace('/works/7');
    send({type:'view',route:'/works/7',html:'<main data-native-view="work"></main>'}); await tick();
    if (reason === 'route') (location as ReturnType<typeof writable<string>>).set('/stats');
    if (reason === 'stop') send({type:'error',message:'Worker停止'});
    if (reason === 'destroy') { cleanup?.(); cleanup = undefined; component!.$destroy(); component = undefined; }
    collection.set([registeredWork]); collection.loading.set(false); await tick();
    expect(mocks.nativeMount).not.toHaveBeenCalled();
    if (reason === 'route') {
      send({type:'view',route:'/stats',html:'<main data-native-view="stats"></main>'}); await tick();
      expect(mocks.nativeMount.mock.calls[0][0]).toBe('stats');
    }
  });
  it("Workerの新しいviewが届く前に、画面移動で遅いマウントを中断する", async () => {
    let rejectMount!: (error:Error) => void;
    mocks.nativeMount.mockImplementationOnce(() => new Promise((_resolve, reject) => rejectMount = reject));
    const {send} = await mountWorkspace('/demo');
    send({type:'view',route:'/demo',html:'<main data-native-view="library"></main>'}); await tick();
    const signal = mocks.nativeMount.mock.calls[0][3];
    (location as ReturnType<typeof writable<string>>).set('/stats');
    expect(signal.aborted).toBe(true);
    rejectMount(new Error('古いマウントの失敗')); await tick(); await tick();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    send({type:'view',route:'/stats',html:'<main data-native-view="stats"></main>'}); await tick();
    expect(mocks.nativeMount).toHaveBeenCalledTimes(2);
  });
});
describe("Worker描画の画面移動との競合",()=>{
  it("IME中の最新Worker viewをテーマ更新で古いviewに戻さない", async () => {
    (location as ReturnType<typeof writable<string>>).set('/settings/design');
    mocks.nativeMount.mockImplementationOnce(async (_name, target) => {
      target.textContent = 'design editor';
      return {$destroy:vi.fn()};
    });
    component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension,editor:true}});
    await tick(); cleanup = mocks.mounts.shift()!() as () => void;
    const shadow = document.querySelector('.extension-output')!.shadowRoot!;
    const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
    send({type:'ready'}); await tick();
    const view = (label:string) => `<header class="session-navigation">${label}</header><main data-native-view="library"></main>`;
    send({type:'view',route:'/settings/design',html:view('古いナビ')}); await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
    send({type:'view',route:'/settings/design',html:view('最新ナビ')}); await tick();
    const {theme}=await import("@/store/theme");
    theme.set('light');
    await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,composed:true}));
    await tick();
    expect(shadow.querySelector('.session-navigation')?.textContent).toBe('最新ナビ');
    theme.set('dark');
  });
  it("IME中の保留native viewはWorker停止後に描画・mountしない", async () => {
    (location as ReturnType<typeof writable<string>>).set('/demo');
    component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension}});
    await tick(); cleanup = mocks.mounts.shift()!() as () => void;
    const shadow = document.querySelector('.extension-output')!.shadowRoot!;
    const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
    send({type:'ready'}); await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
    send({type:'view',route:'/demo',html:'<main data-native-view="library"></main>'}); await tick();
    const before = shadow.innerHTML;
    send({type:'error',message:'Worker stopped'}); await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,composed:true})); await tick();
    expect(mocks.nativeMount).not.toHaveBeenCalled();
    expect(shadow.innerHTML).toBe(before);
    expect(document.querySelector('iframe')).toBeNull();
  });
  it("IME中に保留された不正viewは停止し、編集下書きを保つ", async () => {
    (location as ReturnType<typeof writable<string>>).set('/settings/design');
    const destroy = vi.fn();
    mocks.nativeMount.mockImplementationOnce(async (_name, target) => {
      target.innerHTML = '<textarea data-event="secret" data-live></textarea>';
      return {$destroy:destroy};
    });
    component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension,editor:true}});
    await tick(); cleanup = mocks.mounts.shift()!() as () => void;
    const shadow = document.querySelector('.extension-output')!.shadowRoot!;
    const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
    await vi.waitFor(() => expect(shadow.querySelector('main')?.shadowRoot?.querySelector('textarea')).toBeTruthy());
    const editorRoot = shadow.querySelector('main')!.shadowRoot!;
    const input = editorRoot.querySelector('textarea')!;
    input.value = '編集途中のJSON';
    send({type:'ready'}); await tick();
    shadow.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,composed:true}));
    send({type:'view',route:'/settings/design',html:'<main data-native-view="library"></main><aside data-native-view="stats"></aside>',css:''});
    await tick();
    expect(document.querySelector('iframe')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(() => shadow.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,composed:true}))).not.toThrow();
    await tick();
    expect(document.querySelector('iframe')).toBeNull();
    expect(shadow.querySelector('main')?.shadowRoot).toBe(editorRoot);
    expect(input.value).toBe('編集途中のJSON');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('編集画面の標準部品は1つだけ');
    expect(destroy).not.toHaveBeenCalled();
  });
  it("編集でも生成ナビを標準タブの外側に置き、再描画・実行エラー後も入力を保持する", async () => {
    (location as ReturnType<typeof writable<string>>).set('/settings/design');
    const destroy = vi.fn();
    mocks.nativeMount.mockImplementationOnce(async (_name, target) => {
      target.innerHTML = '<div class="tabs">AIデザイン</div><textarea data-event="secret" data-live></textarea>';
      return {$destroy:destroy};
    });
    const listeners = vi.spyOn(ShadowRoot.prototype, 'addEventListener');
    try {
      component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension,editor:true}});
      await tick(); cleanup = mocks.mounts.shift()!() as () => void;
      const shadow = document.querySelector('.extension-output')!.shadowRoot!;
      const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
      const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
      await vi.waitFor(() => expect(shadow.querySelector('main')?.shadowRoot?.querySelector('textarea')).toBeTruthy());
      const editorRoot = shadow.querySelector('main')!.shadowRoot!;
      const input = editorRoot.querySelector('textarea')!; input.value = '非公開のJSON下書き';
      const posted = vi.spyOn(frame.contentWindow!, 'postMessage');
      send({type:'broker-ready'}); send({type:'ready'}); await tick();
      expect(JSON.stringify(posted.mock.calls)).not.toContain(input.value);
      const html = '<div class="session-sample"><header class="session-navigation"><button data-event="route" data-id="/">ホーム</button><button>プレイ記録</button></header><main class="session-native" data-native-view="library"></main></div>';
      send({type:'view',route:'/settings/design',html}); await tick();
      const navigation = shadow.querySelector('.session-navigation')!;
      expect(navigation.textContent).toBe('ホームプレイ記録');
      expect(shadow.querySelector('.session-sample')?.children[0]).toBe(navigation);
      expect(shadow.querySelector('main')?.shadowRoot).toBe(editorRoot);
      expect(input.value).toBe('非公開のJSON下書き');
      expect(mocks.nativeMount).toHaveBeenCalledTimes(1);
      const handleInput = listeners.mock.calls.find(([type]) => type === 'input')![1] as EventListener;
      const before = posted.mock.calls.length;
      handleInput({isTrusted:true,target:input,composedPath:()=>[input,editorRoot,editorRoot.host]} as unknown as Event);
      expect(posted).toHaveBeenCalledTimes(before);
      const home = navigation.querySelector('button')!;
      const handleClick = listeners.mock.calls.find(([type]) => type === 'click')![1] as EventListener;
      handleClick({isTrusted:true,target:home,composedPath:()=>[home,navigation],preventDefault:vi.fn()} as unknown as Event);
      const event = posted.mock.calls.at(-1)![0].payload.event;
      expect(event).toMatchObject({name:'route',id:'/'});
      send({type:'call',id:1,method:'route.open',args:{route:'/'},token:event.token});
      const { push } = await import('svelte-spa-router');
      await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/'));
      send({type:'view',route:'/settings/design',html}); await tick();
      expect(shadow.querySelector('main')?.shadowRoot).toBe(editorRoot);
      send({type:'error',message:'Worker停止'}); await tick();
      expect(shadow.querySelector('main')?.shadowRoot).toBe(editorRoot);
      expect(input.value).toBe('非公開のJSON下書き');
      expect(destroy).not.toHaveBeenCalled();
      expect(document.querySelector('iframe')).toBeNull();
      expect(document.querySelector('.extension-controls')).toBeNull();
    } finally { listeners.mockRestore(); }
  });
  it("前のルートから届く描画を破棄し、同じルートの不正部品は停止する",async()=>{
    (location as ReturnType<typeof writable<string>>).set("/demo");
    component=new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension}});
    await tick();cleanup=mocks.mounts.shift()!() as ()=>void;
    const frame=document.querySelector("iframe")!, channel=JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send=(payload:unknown)=>window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,data:{channel,payload}}));
    send({type:"ready"});await tick();
    expect(document.querySelector(".extension-controls")).toBeNull();
    expect(document.body.textContent).not.toContain("AI拡張 ·");
    (location as ReturnType<typeof writable<string>>).set("/stats");await tick();
    send({type:"view",route:"/demo",html:'<div data-native-view="library"></div>',css:""});await tick();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    send({type:"view",route:"/stats",html:'<div data-native-view="stats"></div>',css:""});await tick();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    send({type:"view",route:"/stats",html:'<div data-native-view="library"></div>',css:""});await tick();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("対応する種類");
    expect(document.querySelector(".extension-controls")?.textContent).toContain("標準画面を表示");
  });
  it("適用後の標準画面の読み込み失敗でも編集・標準復帰を表示する", async () => {
    let rejectMount!: (error:Error) => void;
    mocks.nativeMount.mockImplementationOnce(() => new Promise((_resolve, reject) => rejectMount = reject));
    (location as ReturnType<typeof writable<string>>).set('/demo');
    component = new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension}});
    await tick(); cleanup = mocks.mounts.shift()!() as () => void;
    const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send = (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
    send({type:'view',route:'/demo',html:'<main data-native-view="library"></main>'});
    send({type:'ready'}); await tick();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    rejectMount(new Error('module failed'));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('module failed'));
    expect(document.querySelector('.extension-controls')?.textContent).toContain('デザインを編集');
    expect(document.querySelector('.extension-controls')?.textContent).toContain('標準画面を表示');
  });
  it("編集への移動後に古いAPIがタイムアウトしても、再開したデザインを停止しない", async () => {
    vi.useFakeTimers();
    (location as ReturnType<typeof writable<string>>).set('/demo');
    const { commandGetAllCollectionElementDailyPlayTimes } = await import('@/lib/command');
    vi.mocked(commandGetAllCollectionElementDailyPlayTimes).mockReturnValueOnce(new Promise(() => {}));
    const extension = {...exampleExtensionPack.extension,permissions:[...exampleExtensionPack.extension.permissions,'history.read'] as typeof exampleExtensionPack.extension.permissions};
    const mount = async () => {
      component = new ExtensionWorkspace({target:document.body,props:{extension}});
      await tick(); cleanup = mocks.mounts.shift()!() as () => void;
      const frame = document.querySelector('iframe')!, channel = JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
      return (payload:unknown) => window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,payload}}));
    };
    const old = await mount();
    old({type:'ready'}); old({type:'call',id:1,method:'history.read',args:{}}); await tick();
    expect(commandGetAllCollectionElementDailyPlayTimes).toHaveBeenCalledOnce();
    cleanup?.(); cleanup = undefined; component!.$destroy(); component = undefined;
    const current = await mount(); current({type:'ready'}); await tick();
    await vi.advanceTimersByTimeAsync(41000);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    current({type:'view',route:'/demo',html:'<p>再開した画面</p>'}); await tick();
    expect(document.querySelector('.extension-output')?.shadowRoot?.textContent).toContain('再開した画面');
  });
});
