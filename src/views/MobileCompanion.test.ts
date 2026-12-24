import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  createContext: vi.fn(),
  findRoom: vi.fn(),
  createStream: vi.fn(),
}));

vi.mock("svelte", async () => ({
  ...await vi.importActual<typeof import("svelte")>("svelte"),
  onMount: (callback: () => void) => callback(),
}));
vi.mock("@skyway-sdk/room", () => ({
  SkyWayContext: { Create: mocks.createContext },
  SkyWayRoom: { FindOrCreate: mocks.findRoom },
  SkyWayStreamFactory: { createDataStream: mocks.createStream },
}));
vi.mock("@/lib/imageCache", () => ({
  getAllCachedImages: vi.fn().mockResolvedValue([]),
  saveImageToCache: vi.fn(),
}));
vi.mock("@/lib/mobileCompanionInstall", () => ({
  configureMobileCompanionInstallManifest: vi.fn(),
}));

import MobileCompanion from "./MobileCompanion.svelte";

const event = () => {
  const listeners = new Set<(value: any) => void>();
  return {
    add: (listener: (value: any) => void) => {
      listeners.add(listener);
      return { removeListener: () => listeners.delete(listener) };
    },
    emit: (value: any) => [...listeners].forEach((listener) => listener(value)),
    listeners,
  };
};
const game = (id: number) => ({
  id, title: `Game ${id}`, brandName: "Brand", playStatus: 1,
  totalPlayTimeSeconds: 20, lastPlayAt: null, installed: true, liked: false,
});

describe("MobileCompanion connection and drafts", () => {
  let component: MobileCompanion;
  let destroyed: boolean;
  let onData: ReturnType<typeof event>;
  let room: any;
  let me: any;
  let write: ReturnType<typeof vi.fn>;
  let disposeContext: ReturnType<typeof vi.fn>;
  let restoreScroll: () => void;
  const flush = async () => {
    await vi.dynamicImportSettled();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await tick();
  };
  const receive = async (message: unknown) => {
    onData.emit(JSON.stringify(message));
    await tick();
  };
  const track = (id: number) => receive({
    type: "control_status", isPaused: false, isTracking: true,
    activeGameId: id, activeProcessId: 123,
  });
  const select = async (id: number) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".game-card")];
    buttons.find((button) => button.textContent?.includes(`Game ${id}`))!.click();
    await tick();
  };
  const edit = async (text: string) => {
    const textarea = document.querySelector<HTMLTextAreaElement>(".detail-panel textarea")!;
    textarea.value = text;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
  };
  const save = async () => {
    document.querySelector<HTMLButtonElement>(".detail-panel .detail-memo-editor button")!.click();
    await tick();
    return write.mock.calls.map(([data]) => JSON.parse(data)).filter((data) => data.type === "memo").at(-1);
  };
  const draftText = () => document.querySelector<HTMLTextAreaElement>(".detail-panel textarea")!.value;

  beforeEach(() => {
    destroyed = false;
    vi.useFakeTimers();
    localStorage.clear();
    window.history.replaceState(null, "", "/?roomId=test-room&authToken=test-token");
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    const scrollSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    restoreScroll = () => scrollSpy.mockRestore();
    onData = event();
    write = vi.fn();
    disposeContext = vi.fn();
    const publication = { id: "pc-publication", publisher: { id: "pc" }, contentType: "data" };
    me = {
      id: "mobile", publish: vi.fn().mockResolvedValue({ id: "mobile-publication" }),
      subscribe: vi.fn().mockResolvedValue({ stream: { contentType: "data", onData } }),
      leave: vi.fn().mockResolvedValue(undefined), onFatalError: event(),
    };
    room = {
      publications: [publication], join: vi.fn().mockResolvedValue(me),
      dispose: vi.fn().mockResolvedValue(undefined), onStreamPublished: event(),
      onStreamUnpublished: event(), onMemberLeft: event(), onClosed: event(),
    };
    mocks.createContext.mockResolvedValue({ dispose: disposeContext });
    mocks.findRoom.mockResolvedValue(room);
    mocks.createStream.mockResolvedValue({ write });
  });
  afterEach(() => {
    if (!destroyed) component?.$destroy();
    vi.unstubAllGlobals();
    restoreScroll();
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });
  const mount = async () => {
    component = new MobileCompanion({ target: document.body });
    await flush();
    await receive({ type: "library_response", games: [game(1), game(2)] });
  };

  const stubImageUrls = () => {
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = vi.fn(() => "blob:cover");
      static revokeObjectURL = vi.fn();
    });
  };

  it("表紙は同時に6枚まで要求し、受信時に一覧と開いている詳細を更新する", async () => {
    stubImageUrls();
    await mount();
    const games = Array.from({ length: 8 }, (_, i) => ({
      ...game(i + 1), thumbnailPath: `cover${i}.png`,
    }));
    const requests = () => write.mock.calls.map(([data]) => JSON.parse(data))
      .filter(message => message.type === "thumbnail_request").flatMap(message => message.paths);
    await receive({ type: "library_response", games });
    expect(requests()).toEqual(games.slice(0, 6).map(g => g.thumbnailPath));
    await select(1);
    await receive({ type: "image_metadata", key: 1, path: "cover0.png", mimeType: "image/webp", totalChunkLength: 2 });
    onData.emit(new Uint8Array([1, 1, 7]).buffer);
    await tick();
    expect(document.querySelector(".detail-thumb img")).toBeNull();
    onData.emit(new Uint8Array([1, 0, 8]).buffer);
    await tick();
    expect(document.querySelector(".game-thumb img")?.getAttribute("src")).toBe("blob:cover");
    expect(document.querySelector(".detail-panel img")?.getAttribute("src")).toBe("blob:cover");
    document.querySelector<HTMLButtonElement>(".back-button")!.click();
    await tick();
    expect(requests()).toEqual(games.slice(0, 7).map(g => g.thumbnailPath));
    await receive({ type: "thumbnail_unavailable", path: "cover1.png" });
    expect(requests()).toEqual(games.map(g => g.thumbnailPath));
  });

  it("詳細とプレイ画面は表紙の実寸を優先し、縦長の表紙はタイトルの横に配置する", async () => {
    stubImageUrls();
    await mount();
    await receive({ type: "library_response", games: [
      { ...game(1), thumbnailPath: "a.png", thumbnailWidth: 1280, thumbnailHeight: 720 },
    ] });
    await select(1);
    await receive({ type: "image_metadata", key: 1, path: "a.png", mimeType: "image/webp", totalChunkLength: 1 });
    onData.emit(new Uint8Array([1, 0, 8]).buffer);
    await tick();
    expect(document.querySelector(".detail-overview.wide")).not.toBeNull();
    const img = document.querySelector<HTMLImageElement>(".detail-overview .detail-thumb img")!;
    Object.defineProperties(img, {
      currentSrc: {value: "blob:cover"}, naturalWidth: {value: 400}, naturalHeight: {value: 600},
    });
    img.dispatchEvent(new Event("load"));
    await tick();
    expect(document.querySelector(".detail-overview.wide")).toBeNull();
    await track(1);
    document.querySelector<HTMLButtonElement>(".bottom-nav button[aria-label='操作']")!.click();
    await tick();
    const header = document.querySelector<HTMLElement>(".controller-header.with-art")!;
    expect(header.classList.contains("wide")).toBe(false);
    expect(Number(header.style.getPropertyValue("--cover-ratio"))).toBeCloseTo(2 / 3);
  });

  it("PCで修復中の表紙は次の周期で再取得し、成功済みの表紙は再要求しない", async () => {
    stubImageUrls();
    await mount();
    await receive({ type: "library_response", games: [
      { ...game(1), thumbnailPath: "a.png" }, { ...game(2), thumbnailPath: "b.png" },
    ] });
    await receive({ type: "thumbnail_unavailable", path: "a.png" });
    await receive({ type: "image_metadata", key: 1, path: "b.png", mimeType: "image/webp", totalChunkLength: 1 });
    onData.emit(new Uint8Array([1, 0, 8]).buffer);
    await vi.advanceTimersByTimeAsync(8000);
    expect(write.mock.calls.map(([data]) => JSON.parse(data))
      .filter(message => message.type === "thumbnail_request").map(message => message.paths))
      .toEqual([["a.png", "b.png"], ["a.png"]]);
  });

  it("表紙の受信では詳細のスクロール位置を保ち、別作品を開くと先頭に戻す", async () => {
    stubImageUrls();
    await mount();
    await receive({ type: "library_response", games: [{ ...game(1), thumbnailPath: "a.png" }, game(2)] });
    await select(1);
    await tick();
    const detail = document.querySelector<HTMLElement>(".detail-content")!;
    detail.scrollTop = 180;
    await receive({ type: "image_metadata", key: 1, path: "a.png", mimeType: "image/webp", totalChunkLength: 1 });
    onData.emit(new Uint8Array([1, 0, 8]).buffer);
    await tick();
    expect(detail.scrollTop).toBe(180);
    document.querySelector<HTMLButtonElement>(".bottom-nav button")!.click();
    await tick();
    await select(2);
    await tick();
    expect(detail.scrollTop).toBe(0);
  });

  it("PCの配色で開始し、スマホで選んだ配色とリスト表示を同じ接続先で復元する", async () => {
    window.history.replaceState(null, "", "/?roomId=test-room&authToken=test-token&theme=light");
    await mount();
    expect(document.documentElement.dataset.theme).toBe("light");
    document.querySelector<HTMLButtonElement>('[aria-label="ダークモードに切り替え"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="リストで表示"]')!.click();
    await tick();
    expect(document.documentElement.dataset.theme).toBe("dark");
    component.$destroy();
    await mount();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.querySelector(".game-card-list.list")).toBeTruthy();
    document.querySelector<HTMLButtonElement>('[aria-label="ライトモードに切り替え"]')!.click();
    await tick();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("最近のプレイを表示し、並べ替えやお気に入りの絞り込みを一覧に適用する", async () => {
    await mount();
    await receive({ type: "library_response", games: [
      { ...game(1), lastPlayAt: "2026-10-01", liked: true },
      { ...game(2), totalPlayTimeSeconds: 1800 },
    ] });
    expect(document.querySelector(".recent-game .game-title")?.textContent).toBe("Game 1");
    const sort = document.querySelector<HTMLSelectElement>(".sort select")!;
    sort.value = "time";
    sort.dispatchEvent(new Event("change"));
    await tick();
    expect(document.querySelector(".game-card .game-title")?.textContent).toBe("Game 2");
    document.querySelector<HTMLButtonElement>('.library-actions [aria-label="お気に入り"]')!.click();
    await tick();
    expect(document.querySelector(".recent-section")).toBeNull();
    expect(document.querySelectorAll(".game-card")).toHaveLength(1);
    expect(document.querySelector(".game-card .game-title")?.textContent).toBe("Game 1");
  });

  it("検索結果が空のときは検索と絞り込みをまとめて解除できる", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>(".search-input")!;
    input.value = "missing";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const toggle = document.querySelector<HTMLButtonElement>(".filter-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await tick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const filters = document.querySelectorAll<HTMLButtonElement>(".filter-strip button");
    filters[4].click();
    await tick();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".current-filter")?.textContent).toContain(filters[4].textContent?.trim());
    expect(document.querySelectorAll(".game-card")).toHaveLength(0);
    document.querySelector<HTMLButtonElement>(".clear-filters")!.click();
    await tick();
    expect(input.value).toBe("");
    expect(filters[0].getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll(".game-card")).toHaveLength(2);
    expect(document.activeElement).toBe(document.querySelector(".library-toolbar h2"));
  });

  it("下部のアイコンに操作名を付け、プレイ中の操作バーをスクロール領域の外に表示する", async () => {
    await mount();
    const nav = document.querySelector(".bottom-nav")!;
    expect([...nav.querySelectorAll("button")].map(button => button.getAttribute("aria-label")))
      .toEqual(["一覧", "操作", "接続"]);
    await track(1);
    const bar = document.querySelector<HTMLButtonElement>(".now-playing-bar")!;
    expect(bar.closest(".content")).toBeNull();
    expect(bar.nextElementSibling).toBe(nav);
    expect(bar.textContent).toContain("Game 1");
    bar.click();
    await tick();
    expect(document.querySelector(".now-playing-bar")).toBeNull();
    expect(nav.querySelector('[aria-label="操作"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("0本の同期完了を読み込み中と区別し、操作タブから待機画面を開ける", async () => {
    await mount();
    await receive({ type: "library_response", games: [] });
    expect(document.querySelector(".library-view .empty-state")?.textContent).toContain("ゲームがありません");
    expect(document.querySelector(".clear-filters")).toBeNull();
    document.querySelectorAll<HTMLButtonElement>(".bottom-nav button")[1].click();
    await tick();
    expect(document.querySelector(".controller-content:not(.hidden) .controller-waiting")?.textContent)
      .toContain("起動中のゲームを待っています");
  });

  it("PC未接続の操作タブから接続画面に移れる", async () => {
    await mount();
    room.onMemberLeft.emit({ member: { id: "pc" } });
    await flush();
    document.querySelectorAll<HTMLButtonElement>(".bottom-nav button")[1].click();
    await tick();
    const button = document.querySelector<HTMLButtonElement>(".controller-waiting button")!;
    expect(button.textContent).toContain("接続画面を開く");
    button.click();
    await tick();
    expect(document.querySelector(".connect-content:not(.hidden) .connect-card.offline")).not.toBeNull();
  });

  it("LANで起動を検知してから操作画面を開き、撮影したPNGだけを保存できる", async () => {
    let source!: { onopen(): void; onmessage(event: {data: string}): void; onerror(): void };
    vi.stubGlobal("EventSource", class {
      constructor() { source = this as unknown as typeof source; }
      close() {}
    });
    const request = vi.fn().mockResolvedValue({ok: true});
    vi.stubGlobal("fetch", request);
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:preview";
      static revokeObjectURL = revoke;
    });
    window.history.replaceState(null, "", "/companion.html#/companion?lanToken=secret&mode=library");
    component = new MobileCompanion({ target: document.body });
    await flush();
    source.onopen();
    const emit = async (message: unknown) => {
      source.onmessage({data: JSON.stringify({text: JSON.stringify(message)})});
      await flush();
    };
    const last = () => JSON.parse(request.mock.calls.at(-1)![1].body);
    await emit({type: "library_response", games: [game(1), {...game(2), lastPlayAt: "2026-12-01"}]});
    const button = document.querySelector<HTMLButtonElement>(".recent-card .launch-button")!;
    button.click();
    await tick();
    expect(button.disabled).toBe(true);
    const launch = last();
    expect(launch).toMatchObject({type: "launch_game", gameId: 2});
    await emit({...launch, type: "launch_result", error: "起動失敗"});
    expect(button.disabled).toBe(false);
    expect(document.querySelector(".toast-line")?.textContent).toContain("起動失敗");
    await select(1);
    document.querySelector<HTMLButtonElement>(".detail-panel .launch-button")!.click();
    await emit({...last(), type: "launch_result"});
    expect(document.querySelector(".controller-game")).toBeNull();
    await emit({type: "control_status", isTracking: true, isPaused: false, activeGameId: 1});
    expect(document.querySelector(".controller-content:not(.hidden) .controller-game")?.textContent).toBe("Game 1");
    document.querySelector<HTMLButtonElement>(".shutter-button")!.click();
    const capture = last();
    expect(capture.type).toBe("take_screenshot");
    request.mockResolvedValueOnce({ok: true, blob: async () => new Blob(["png"], {type: "image/png"})});
    await emit({type: "screenshot_result", gameId: 1, ok: true, requestId: capture.requestId});
    expect(request).toHaveBeenCalledWith("/screenshot", expect.objectContaining({
      headers: {Authorization: "Bearer secret", "X-Capture-Id": capture.requestId},
    }));
    const link = document.querySelector<HTMLAnchorElement>(".capture-preview a")!;
    expect(link.href).toBe("blob:preview");
    expect(link.download).toMatch(/\.png$/);
    const syncCount = () => request.mock.calls.filter(([, options]) =>
      options.body && JSON.parse(options.body).type === "library_request").length;
    const before = syncCount();
    await emit({type: "control_status", isTracking: false, isPaused: false, activeGameId: null});
    await emit({type: "control_status", isTracking: false, isPaused: false, activeGameId: null});
    expect(syncCount()).toBe(before + 1);
    await emit({type: "library_response", games: [{...game(2), lastPlayAt: "2026-12-01"}, {...game(1), lastPlayAt: "2026-12-24"}]});
    expect(document.querySelector(".recent-game .game-title")?.textContent).toBe("Game 1");
    source.onerror();
    expect(revoke).toHaveBeenCalledWith("blob:preview");
  });

  it("LAN HTTPでは外部認証なしで接続し、メモを保存できる", async () => {
    class LanEvents {
      onopen: (()=>void) | null = null;
      onmessage: ((event:{data:string})=>void) | null = null;
      onerror: (()=>void) | null = null;
      close = vi.fn();
      constructor() { source=this; }
    }
    let source!: LanEvents;
    const request = vi.fn().mockResolvedValue({ok:true});
    vi.stubGlobal("EventSource", LanEvents); vi.stubGlobal("fetch",request);
    const random = vi.spyOn(crypto,"randomUUID").mockImplementation(()=>{throw new Error("secure context required");});
    mocks.createContext.mockClear();
    Object.defineProperty(window,"isSecureContext",{configurable:true,value:false});
    window.history.replaceState(null,"","/companion.html#/companion?lanToken=secret&mode=library");
    try {
      component=new MobileCompanion({target:document.body}); await flush();
      source.onopen?.(); await tick();
      source.onmessage?.({data:JSON.stringify({text:JSON.stringify({type:"library_response",games:[game(1)]})})}); await tick();
      await select(1); await edit("LAN memo");
      document.querySelector<HTMLButtonElement>(".detail-panel .detail-memo-editor button")!.click(); await tick();
      const messages=request.mock.calls.map(([,options])=>JSON.parse(options.body));
      expect(messages).toContainEqual(expect.objectContaining({type:"memo",text:"LAN memo",requestId:expect.any(String)}));
      expect(request.mock.calls.every(([,options])=>options.headers.Authorization === "Bearer secret")).toBe(true);
      expect(mocks.createContext).not.toHaveBeenCalled();
      source.onerror?.(); expect(source.close).toHaveBeenCalled();
    } finally { random.mockRestore(); vi.unstubAllGlobals(); }
  });

  it("旧PCから送信されたスタイルを適用しない", async () => {
    await mount();
    await receive({type:"library_response", games:[game(1)], companionCss:".mobile-shell{color:red}"});
    await receive({type:"design_surface", companionCss:".game-card{color:blue}"});
    expect(document.getElementById("launcherg-ai-surface")).toBeNull();
  });

  it("手動で開いたゲームと未同期メモを追跡対象の切替から守る", async () => {
    await mount();
    expect(write.mock.calls.some(([data]) => JSON.parse(data).type === "library_request")).toBe(true);
    await select(1);
    await edit("local draft");
    await track(2);
    expect(document.querySelector(".detail-title")?.textContent).toBe("Game 1");
    await receive({ type: "init_response", gameId: 1, initialMemo: { type: "memo", gameId: 1, text: "server old" } });
    expect(draftText()).toBe("local draft");
    await select(2);
    await edit("second draft");
    await select(1);
    expect(draftText()).toBe("local draft");
    document.querySelectorAll<HTMLButtonElement>(".bottom-nav button")[1].click();
    await tick();
    expect(document.querySelector(".controller-game")?.textContent).toBe("Game 2");
    expect(document.querySelector<HTMLTextAreaElement>(".controller-panel textarea")?.value).toBe("second draft");
  });

  it("一致した保存ackだけで同期済みとし、送信後の編集を保持する", async () => {
    await mount();
    await select(1);
    await edit("sent text");
    const request = await save();
    expect(document.body.textContent).toContain("メモを同期中です");
    expect(document.querySelector(".detail-panel .detail-memo-editor button")?.textContent).toContain("同期中…");
    expect(document.body.textContent).not.toContain("メモを同期しました");
    await receive({ type: "memo_ack", gameId: 1, requestId: "other", ok: true });
    expect(document.body.textContent).toContain("メモを同期中です");
    await edit("new draft");
    await receive({ type: "memo_ack", gameId: 1, requestId: request.requestId, ok: true });
    expect(document.body.textContent).toContain("その後の編集は未同期です");
    expect(document.querySelector(".detail-panel .detail-memo-editor button")?.textContent).toContain("メモを同期");
    await receive({ type: "memo", gameId: 1, text: "sent text" });
    expect(draftText()).toBe("new draft");
    const secondRequest = await save();
    await receive({ type: "memo_ack", gameId: 1, requestId: secondRequest.requestId, ok: true });
    expect(document.body.textContent).toContain("メモを同期しました");
    await receive({ type: "memo", gameId: 1, text: "PC new text" });
    expect(draftText()).toBe("PC new text");
  });

  it("保存ack期限超過で下書きを保持し、遅いackを無視する", async () => {
    await mount();
    await select(1);
    await edit("unsaved");
    const request = await save();
    await vi.advanceTimersByTimeAsync(12000);
    await receive({ type: "memo_ack", gameId: 1, requestId: request.requestId, ok: true });
    expect(document.body.textContent).toContain("下書きは保持しています");
    expect(draftText()).toBe("unsaved");
    await receive({ type: "memo", gameId: 1, text: "stale" });
    expect(draftText()).toBe("unsaved");
  });

  it("保存失敗ackでは同期成功を表示せず下書きを保持する", async () => {
    await mount();
    await select(1);
    await edit("retry draft");
    const request = await save();
    await receive({ type: "memo_ack", gameId: 1, requestId: request.requestId, ok: false, error: "保存失敗" });
    expect(document.body.textContent).toContain("保存失敗");
    expect(document.body.textContent).not.toContain("メモを同期しました");
    await receive({ type: "memo", gameId: 1, text: "server old" });
    expect(draftText()).toBe("retry draft");
    expect(document.querySelector<HTMLButtonElement>(".detail-panel .detail-memo-editor button")?.disabled).toBe(false);
  });

  it("追跡状態の応答が続く間は接続を維持し、別端末の退出を無視する", async () => {
    await mount();
    room.onMemberLeft.emit({ member: { id: "another-mobile" } });
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10000);
      await track(1);
    }
    expect(document.querySelector(".status-pill")?.classList.contains("connected")).toBe(true);
    expect(disposeContext).not.toHaveBeenCalled();
  });

  it("購読setup中のPC退出後に届く古いstreamを採用しない", async () => {
    let resolve!: (result: { stream: unknown }) => void;
    me.subscribe.mockReturnValue(new Promise((next) => { resolve = next; }));
    component = new MobileCompanion({ target: document.body });
    await flush();
    expect(me.subscribe).toHaveBeenCalledTimes(1);
    room.onMemberLeft.emit({ member: { id: "pc" } });
    resolve({ stream: { contentType: "data", onData } });
    await flush();
    expect(onData.listeners.size).toBe(0);
    expect(write).not.toHaveBeenCalled();
    expect(document.querySelector(".status-pill")?.classList.contains("offline")).toBe(true);
  });

  it.each(["member", "publication", "response"])("PC切断(%s)でcleanupし、draftと操作不能状態を保持する", async (reason) => {
    await mount();
    await select(1);
    await edit("retained");
    await save();
    if (reason === "member") room.onMemberLeft.emit({ member: { id: "pc" } });
    if (reason === "publication") room.onStreamUnpublished.emit({ publication: { id: "pc-publication" } });
    if (reason === "response") await vi.advanceTimersByTimeAsync(15000);
    await flush();
    expect(document.querySelector(".status-pill")?.classList.contains("offline")).toBe(true);
    expect(document.querySelector<HTMLButtonElement>(".detail-panel .detail-memo-editor button")?.disabled).toBe(true);
    expect(draftText()).toBe("retained");
    expect(onData.listeners.size).toBe(0);
    expect(disposeContext).toHaveBeenCalledTimes(1);
    expect(room.dispose).toHaveBeenCalledTimes(1);
    expect(me.leave).toHaveBeenCalledTimes(1);
    const count = write.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(write.mock.calls.length).toBe(count);
  });

  it("画面破棄後に届く接続setup結果を解放し、room接続を続行しない", async () => {
    let resolve!: (context: { dispose: typeof disposeContext }) => void;
    mocks.createContext.mockReturnValue(new Promise((next) => { resolve = next; }));
    component = new MobileCompanion({ target: document.body });
    await flush();
    component.$destroy();
    destroyed = true;
    resolve({ dispose: disposeContext });
    await flush();
    expect(disposeContext).toHaveBeenCalledTimes(1);
    expect(mocks.findRoom).not.toHaveBeenCalled();
  });
});
