import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const mocks = vi.hoisted(() => ({
  getAllElements: vi.fn(),
  updatePlayStatus: vi.fn(),
  showErrorToast: vi.fn(),
  sidebarRefetch: vi.fn().mockResolvedValue(undefined),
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

vi.mock("@/lib/command", () => ({
  commandGetAllElements: mocks.getAllElements,
  commandUpdatePlayStatusBatch: mocks.updatePlayStatus,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
  showInfoToast: vi.fn(),
}));
vi.mock("@/store/sidebarCollectionElements", async () => {
  const { writable } = await import("svelte/store");
  return { sidebarCollectionElements: { refetch: mocks.sidebarRefetch, shown: writable([]) } };
});

import { bulkEditorSelection } from "@/store/pageSession";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import type { CollectionElement } from "@/lib/types";
import PlayStatusBulkEditor from "./PlayStatusBulkEditor.svelte";
import bulkEditorSource from "./PlayStatusBulkEditor.svelte?raw";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("PlayStatusBulkEditor lifecycle", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    document.body.innerHTML = "";
    localStorage.clear();
    bulkEditorSelection.set(new Set());
    mocks.mountCleanups.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("画面破棄後にゲーム一覧の遅い応答を適用しない", async () => {
    const games = deferred<unknown[]>();
    mocks.getAllElements.mockReturnValueOnce(games.promise);
    const component = new PlayStatusBulkEditor({ target: document.body });
    expect(document.body.textContent).toContain("読み込み中");
    expect(document.querySelector(".bulk-controls h2 span")?.textContent).toBe("—");
    expect(document.querySelectorAll(".pending-tiles > div")).toHaveLength(16);
    expect(
      document.querySelector('[aria-label="ゲーム一覧を読み込み中"]'),
    ).not.toBeNull();

    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    games.resolve([{ id: 1, gamename: "stale game" }]);
    await games.promise;
    await Promise.resolve();

    expect(document.body.textContent).toContain("読み込み中");
    expect(document.body.textContent).not.toContain("stale game");
    expect(mocks.showErrorToast).not.toHaveBeenCalled();
    component.$destroy();
  });

  it("取得前は表示順の先頭16件の寸法だけを使い、作品を選択できない", async () => {
    const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(248);
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(5000);
    const elements = Array.from({ length: 20 }, (_, id) =>
      ({ id, thumbnailWidth: 2, thumbnailHeight: id ? 2 : 1 }) as CollectionElement);
    sidebarCollectionElements.shown.set([{ label: "A", elements: elements.slice(0, 2) }, { label: "B", elements: elements.slice(2) }]);
    mocks.getAllElements.mockReturnValueOnce(deferred<unknown[]>().promise);
    const component = new PlayStatusBulkEditor({ target: document.body });
    try {
      const cards = () => document.querySelectorAll<HTMLElement>(".pending-tiles > div");
      await vi.waitFor(() => expect(cards()).toHaveLength(16));
      expect(cards()[1].style.top).toBe("198px");
      expect(cards()[2].style.top).toBe("512px");
      expect(document.querySelector(".bulk-game-tile")).toBeNull();
    } finally {
      component.$destroy();
      sidebarCollectionElements.shown.set([]);
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("クリックは修飾キーにかかわらず押した作品だけを切り替える", async () => {
    mocks.getAllElements.mockResolvedValue([3, 1, 2].map(id => ({
      id, gamename: "作品" + id, gamenameRuby: "", brandname: "", brandnameRuby: "", playStatus: 0,
    })));
    localStorage.setItem("playStatusEditorViewMode", JSON.stringify("list"));
    const component = new PlayStatusBulkEditor({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelectorAll(".bulk-game-row")).toHaveLength(3));
      const buttons = document.querySelectorAll<HTMLButtonElement>(".bulk-game-row");
      for (const count of [2, 0]) {
        buttons[0].click();
        buttons[2].dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
        await vi.waitFor(() => expect(document.querySelectorAll('.bulk-game-row[aria-pressed="true"]')).toHaveLength(count));
        expect(buttons[1].getAttribute("aria-pressed")).toBe("false");
      }
      expect(document.body.textContent).not.toContain("Shift");
      expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    } finally {
      component.$destroy();
    }
  });

  it("ドラッグは通過した行を始点と同じ状態にし、往復や混在で反転しない", async () => {
    mocks.getAllElements.mockResolvedValue([3, 1, 2].map(id => ({
      id, gamename: "作品" + id, gamenameRuby: "", brandname: "", brandnameRuby: "", playStatus: 0,
    })));
    localStorage.setItem("playStatusEditorViewMode", JSON.stringify("list"));
    const component = new PlayStatusBulkEditor({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelectorAll(".bulk-game-row")).toHaveLength(3));
      const rows = document.querySelectorAll<HTMLButtonElement>(".bulk-game-row");
      const container = document.querySelector<HTMLElement>(".bulk-results > .select-none")!;
      container.setPointerCapture = vi.fn();
      container.hasPointerCapture = () => true;
      container.releasePointerCapture = vi.fn();
      Object.defineProperty(document, "elementFromPoint", { configurable: true,
        value: (_x: number, y: number) => rows[Math.floor(y / 72)]?.querySelector("p") ?? null });
      const pointer = (type: string, index: number, pointerType = "mouse", button = 0) => {
        const event = new MouseEvent(type, { bubbles: true, clientY: 72 * index + 32, button, buttons: 1 });
        Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
        rows[index].dispatchEvent(event);
      };
      const selection = () => Array.from(rows, row => row.getAttribute("aria-pressed") === "true");
      rows[1].click();
      for (const [type, button] of [["touch", 0], ["mouse", 2]] as const) {
        pointer("pointerdown", 0, type, button);
        pointer("pointermove", 2, type, button);
        pointer("pointerup", 2, type, button);
      }
      await vi.waitFor(() => expect(selection()).toEqual([false, true, false]));
      pointer("pointerdown", 0);
      pointer("pointermove", 2);
      pointer("pointermove", 0);
      pointer("pointerup", 0);
      await vi.waitFor(() => expect(selection()).toEqual([true, true, true]));
      pointer("pointerdown", 2);
      pointer("pointermove", 1);
      pointer("pointercancel", 1);
      pointer("pointermove", 0);
      await vi.waitFor(() => expect(selection()).toEqual([true, false, false]));
      pointer("pointerdown", 2);
      pointer("pointermove", 0);
      await vi.waitFor(() => expect(selection()).toEqual([true, true, true]));
      window.dispatchEvent(new Event("blur"));
      expect(container.releasePointerCapture).toHaveBeenCalledTimes(3);
      expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
      component.$destroy();
    }
  });

  it("検索を解除しても選択と変更前の状態を保持する", async () => {
    const { query } = await import("@/store/query");
    mocks.getAllElements.mockResolvedValue([{ id: 1, gamename: "作品名", gamenameRuby: "", brandname: "", brandnameRuby: "", playStatus: 2 }]);
    localStorage.setItem("playStatusEditorViewMode", JSON.stringify("list"));
    const component = new PlayStatusBulkEditor({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelector(".bulk-game-row")).not.toBeNull());
      document.querySelector<HTMLButtonElement>(".bulk-game-row")!.click();
      query.set("該当なし");
      await vi.waitFor(() => expect(document.querySelector(".session-bulk-empty")?.textContent).toContain("非表示の1件"));
      document.querySelector<HTMLButtonElement>(".session-bulk-empty button")!.click();
      await vi.waitFor(() => expect(document.querySelector(".bulk-game-row")?.getAttribute("aria-pressed")).toBe("true"));
      expect(document.querySelector(".bulk-game-row")?.getAttribute("title")).toBe("作品名\n現在の状態: クリア済み\n変更先: 未プレイ");
      expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    } finally {
      query.set("");
      component.$destroy();
    }
  });

  it("非表示になった選択件数を明示し、適用前にまとめて解除できる", async () => {
    const { query } = await import("@/store/query");
    mocks.getAllElements.mockResolvedValue([1, 2].map(id => ({
      id, gamename: "作品" + id, gamenameRuby: "", brandname: "", brandnameRuby: "", playStatus: 0,
    })));
    const component = new PlayStatusBulkEditor({ target: document.body });
    try {
      const selectAll = document.querySelector<HTMLButtonElement>('[aria-label="表示中のすべてを選択"]')!;
      await vi.waitFor(() => expect(selectAll.disabled).toBe(false));
      selectAll.click();
      query.set("作品2");
      await vi.waitFor(() => expect(document.querySelector(".bulk-apply")?.textContent).toContain("うち非表示 1件"));
      document.querySelector<HTMLButtonElement>(".bulk-apply span button")!.click();
      await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".bulk-apply .apply")?.disabled).toBe(true));
      expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    } finally {
      query.set("");
      component.$destroy();
    }
  });

  it("別画面から戻ると選択していた作品を保持する", async () => {
    mocks.getAllElements.mockResolvedValue([{id:1,gamename:"A",playStatus:"unplayed"}]);
    let component = new PlayStatusBulkEditor({target:document.body});
    await vi.waitFor(() => expect((component as any).$capture_state().isLoading).toBe(false));
    (component as any).$capture_state().toggleGameSelection(1);
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup=>cleanup());component.$destroy();
    document.body.innerHTML="";
    component = new PlayStatusBulkEditor({target:document.body});
    await vi.waitFor(() => expect((component as any).$capture_state().isLoading).toBe(false));
    expect(document.body.textContent).toContain("選択中 (1)");
    component.$destroy();
  });

  it("更新開始時の目標状態を保存し、更新中の操作を無効にする", () => {
    expect(bulkEditorSource).toContain(
      "const targetPlayStatus = $targetPlayStatusStore",
    );
    expect(bulkEditorSource).toContain("disabled={isControlDisabled}");
    expect(bulkEditorSource).toContain("disabled={isSaving}");
  });

  it("複数回に分けて保存しても一覧の再計算は一度だけ行う", async () => {
    const games = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, gamename: "ゲーム" + i, playStatus: 0 }));
    mocks.getAllElements.mockResolvedValueOnce(games);
    mocks.updatePlayStatus.mockResolvedValue(undefined);
    const component = new PlayStatusBulkEditor({ target: document.body });
    const state = () => (component as any).$capture_state();
    await vi.waitFor(() => expect(state().isLoading).toBe(false));
    const changed = vi.fn();
    const unsubscribe = state().allGamesFromApi.subscribe(changed);
    changed.mockClear();
    state().selectedGameIdsStore.set(new Set(games.slice(0, 129).map(game => game.id)));
    state().targetPlayStatusStore.set(2);
    await state().handleBulkUpdate();
    expect(mocks.updatePlayStatus.mock.calls.map(([ids]) => ids.length)).toEqual([64, 64, 1]);
    expect(changed).toHaveBeenCalledOnce();
    const rows = changed.mock.calls[0][0] as CollectionElement[];
    expect(rows.slice(0, 129).every(game => game.playStatus === 2)).toBe(true);
    expect(rows[129].playStatus).toBe(0);
    unsubscribe();
    component.$destroy();
  });

  it("途中失敗では更新済み状態を保持し未完了の選択だけを残す", async () => {
    const games = Array.from({ length: 66 }, (_, i) => ({ id: i + 1, gamename: "ゲーム" + i, playStatus: 0 }));
    mocks.getAllElements.mockResolvedValueOnce(games)
      .mockResolvedValueOnce(games.slice(0, 65).map(game => game.id <= 64 ? { ...game, playStatus: 2 } : game));
    mocks.updatePlayStatus.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("DB busy"));
    const component = new PlayStatusBulkEditor({ target: document.body });
    const state = () => (component as any).$capture_state();
    await vi.waitFor(() => expect(state().isLoading).toBe(false));
    state().selectedGameIdsStore.set(new Set(games.map(game => game.id)));
    state().targetPlayStatusStore.set(2);
    await Promise.resolve();
    await state().handleBulkUpdate();
    let rows: any[] = [];
    const unsubscribe = state().allGamesFromApi.subscribe((value: any[]) => { rows = value; });
    expect(rows.map((game) => game.playStatus)).toEqual([...Array(64).fill(2), 0]);
    let selected = new Set<number>();
    const unsubscribeSelection = state().selectedGameIdsStore.subscribe((value: Set<number>) => { selected = value; });
    expect([...selected]).toEqual([65]);
    expect(mocks.updatePlayStatus).toHaveBeenCalledTimes(2);
    expect(mocks.sidebarRefetch).toHaveBeenCalled();
    expect(mocks.showErrorToast).toHaveBeenCalledWith(expect.stringContaining("64件は更新済み"));
    unsubscribe();
    unsubscribeSelection();
    component.$destroy();
  });

  it("不正な保存済みの変更先を一括適用しない", async () => {
    localStorage.setItem("bulkEditorTargetPlayStatus", "99");
    mocks.getAllElements.mockResolvedValueOnce([{ id: 1, gamename: "A", playStatus: 2 }]);
    const component = new PlayStatusBulkEditor({ target: document.body });
    const state = () => (component as any).$capture_state();
    await vi.waitFor(() => expect(state().isLoading).toBe(false));
    state().toggleGameSelection(1);
    await state().handleBulkUpdate();
    expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    expect(mocks.showErrorToast).toHaveBeenCalledWith(expect.stringContaining("選び直し"));
    expect([...get(bulkEditorSelection)]).toEqual([1]);
    component.$destroy();
  });

  it("保存中に離脱しても確定分だけ選択を解除し、次の組を送らず一覧を更新する", async () => {
    const update = deferred<void>();
    const games = Array.from({ length: 65 }, (_, i) => ({ id: i + 1, gamename: "ゲーム" + i, playStatus: 0 }));
    mocks.getAllElements.mockResolvedValueOnce(games)
      .mockResolvedValueOnce(games.map(game => game.id <= 64 ? { ...game, playStatus: 2 } : game));
    mocks.updatePlayStatus.mockReturnValueOnce(update.promise);
    const previous = new PlayStatusBulkEditor({ target: document.body });
    const state = () => (previous as any).$capture_state();
    await vi.waitFor(() => expect(state().isLoading).toBe(false));
    bulkEditorSelection.set(new Set(games.map(game => game.id)));
    state().targetPlayStatusStore.set(2);
    const saving = state().handleBulkUpdate();
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup => cleanup());
    previous.$destroy();
    update.resolve();
    await saving;
    expect(mocks.updatePlayStatus).toHaveBeenCalledOnce();
    expect(mocks.sidebarRefetch).toHaveBeenCalledOnce();
    const current = new PlayStatusBulkEditor({ target: document.body });
    await vi.waitFor(() => expect((current as any).$capture_state().isLoading).toBe(false));
    expect([...get(bulkEditorSelection)]).toEqual([65]);
    current.$destroy();
  });

  it("離脱前の更新が完了しても再訪後の選択を変更しない", async () => {
    const update = deferred<void>();
    mocks.getAllElements.mockResolvedValue([{id:1,gamename:"A",playStatus:"unplayed"}]);
    mocks.updatePlayStatus.mockReturnValueOnce(update.promise);
    const previous = new PlayStatusBulkEditor({target:document.body});
    const state = () => (previous as any).$capture_state();
    await vi.waitFor(()=>expect(state().isLoading).toBe(false));
    state().toggleGameSelection(1);
    const saving = state().handleBulkUpdate();
    mocks.mountCleanups.splice(0).reverse().forEach(cleanup=>cleanup());previous.$destroy();
    document.body.innerHTML="";
    bulkEditorSelection.set(new Set());
    const current = new PlayStatusBulkEditor({target:document.body});
    await vi.waitFor(()=>expect((current as any).$capture_state().isLoading).toBe(false));
    (current as any).$capture_state().toggleGameSelection(1);
    update.resolve();await saving;
    expect(document.body.textContent).toContain("選択中 (1)");
    current.$destroy();
  });

  it("Folioの変更先と選択を操作しても適用するまで保存しない", async () => {
    const games = [{id:1,gamename:"A",brandname:"Brand",playStatus:"unplayed"}];
    mocks.getAllElements.mockResolvedValue(games);
    mocks.updatePlayStatus.mockResolvedValue(undefined);
    const component = new PlayStatusBulkEditor({target:document.body,props:{journal:true,sectioned:true}});
    await vi.waitFor(()=>expect((document.querySelector('[aria-label="表示中のすべてを選択"]') as HTMLButtonElement).disabled).toBe(false));
    (document.querySelector('.folio-state-choices button:nth-child(3)') as HTMLButtonElement).click();
    (document.querySelector('[aria-label="表示中のすべてを選択"]') as HTMLButtonElement).click();
    await vi.waitFor(()=>expect(document.querySelector('.folio-bulk-footer')?.textContent).toContain("1"));
    expect(document.querySelector('.folio-state-choices button:nth-child(3)')?.getAttribute('aria-pressed')).toBe("true");
    expect(mocks.updatePlayStatus).not.toHaveBeenCalled();
    (document.querySelector('.folio-bulk-footer button') as HTMLButtonElement).click();
    await vi.waitFor(()=>expect(mocks.updatePlayStatus).toHaveBeenCalledWith([1],2));
    component.$destroy();
  });
});
