import { historyView, showLibraryAnalysis } from "@/store/pageSession";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let elements: unknown[] = [];
  const subscribers = new Set<(value: unknown[]) => void>();
  return {
    getAllDailyPlayTimes: vi.fn(),
    getDailyPlayTimes: vi.fn(),
    loadElements: vi.fn(),
    refetchElements: vi.fn(),
    listen: vi.fn(),
    listener: null as null | ((event: { payload: number }) => void),
    reportError: vi.fn(),
    mountCleanups: [] as Array<() => void>,
    setBackground: vi.fn(),
    elementsStore: {
      subscribe(run: (value: unknown[]) => void) {
        subscribers.add(run);
        run(elements);
        return () => subscribers.delete(run);
      },
      emit(nextElements: unknown[]) {
        elements = nextElements;
        subscribers.forEach((run) => run(elements));
      },
      reset() {
        elements = [];
        subscribers.clear();
      },
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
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
    onDestroy: (callback: () => void) => {
      mocks.mountCleanups.push(callback);
    },
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("svelte-spa-router", () => ({
  push: vi.fn(),
  link: () => ({destroy() {}}),
}));

vi.mock("@/lib/command", () => ({
  commandGetAllCollectionElementDailyPlayTimes: mocks.getAllDailyPlayTimes,
  commandGetCollectionElementDailyPlayTimes: mocks.getDailyPlayTimes,
}));

vi.mock("@/store/background", () => ({
  backgroundState: { set: mocks.setBackground },
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: {
    subscribe: mocks.elementsStore.subscribe,
    loading: {
      subscribe(run: (value: boolean) => void) {
        run(false);
        return () => {};
      },
    },
    error: {
      subscribe(run: (value: string | null) => void) {
        run(null);
        return () => {};
      },
    },
    load: mocks.loadElements,
    refetch: mocks.refetchElements,
  },
}));

const element = (id: number) =>
  ({
    id,
    name: `Game ${id}`,
    gamename: `Game ${id}`,
    totalPlayTimeSeconds: id * 60,
    playStatus: 0,
  }) as any;

describe("Stats daily play time loading", () => {
  beforeEach(() => {
    historyView.set({year:0, day:"", lifetime:true});
    showLibraryAnalysis.set(false);
    mocks.loadElements.mockResolvedValue([]);
    mocks.refetchElements.mockResolvedValue([]);
    mocks.listener = null;
    mocks.mountCleanups.length = 0;
    mocks.listen.mockImplementation(async (_event, listener) => {
      mocks.listener = listener;
      return vi.fn();
    });
  });

  afterEach(() => {
    mocks.mountCleanups
      .splice(0)
      .reverse()
      .forEach((cleanup) => cleanup());
    document.body.innerHTML = "";
    mocks.elementsStore.reset();
    vi.clearAllMocks();
  });

  it("日別データの待機中は取得済みの集計を残し、カレンダーと履歴の領域を確保する", async () => {
    let finish!: (rows: unknown[]) => void;
    mocks.getAllDailyPlayTimes.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { default: Stats } = await import("./Stats.svelte");
    mocks.elementsStore.emit([element(1)]);
    const component = new Stats({ target: document.body });
    try {
      await vi.waitFor(() => expect(document.querySelector(".pending-calendar")).not.toBeNull());
      expect(document.querySelector("#stats-summary")?.textContent).toContain("1本");
      expect(document.querySelector(".pending-records")?.textContent).toContain("プレイ履歴");
      finish([]);
      await vi.waitFor(() => expect(document.querySelector(".pending-calendar")).toBeNull());
      expect(document.querySelector(".pending-records")).toBeNull();
    } finally { component.$destroy(); }
  });

  it("loads all daily rows once per collection snapshot instead of once per game", async () => {
    mocks.getAllDailyPlayTimes.mockResolvedValue([]);
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });

    mocks.elementsStore.emit([element(1), element(2), element(3)]);
    await vi.waitFor(() => {
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledOnce();
    });
    expect(mocks.getDailyPlayTimes).not.toHaveBeenCalled();

    mocks.elementsStore.emit([
      element(1),
      element(2),
      element(3),
      element(4),
      element(5),
    ]);
    await vi.waitFor(() => {
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledTimes(2);
    });

    component.$destroy();
  });

  it("refreshes collection and daily rows while the stats screen is open", async () => {
    mocks.getAllDailyPlayTimes.mockResolvedValue([]);
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });
    mocks.elementsStore.emit([element(1)]);

    await vi.waitFor(() => {
      expect(mocks.listener).not.toBeNull();
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledOnce();
    });

    mocks.refetchElements.mockImplementationOnce(async () => {
      mocks.elementsStore.emit([element(2)]);
      return [element(2)];
    });
    mocks.listener?.({ payload: 1 });

    await vi.waitFor(() => {
      expect(mocks.refetchElements).toHaveBeenCalledOnce();
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledTimes(2);
    });
    component.$destroy();
  });

  it("keeps the aggregate heatmap focused on daily records", async () => {
    mocks.getAllDailyPlayTimes.mockResolvedValue([
      {
        collectionElementId: 1,
        playDate: "2026-08-01",
        playTimeSeconds: 300,
      },
      {
        collectionElementId: 2,
        playDate: "2026-08-01",
        playTimeSeconds: 600,
      },
    ]);
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });
    mocks.elementsStore.emit([
      { ...element(1), totalPlayTimeSeconds: 600 },
      { ...element(2), totalPlayTimeSeconds: 900 },
    ]);

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("総プレイ");
      expect(document.body.textContent).toContain("25分");
      expect(document.querySelector('[title*="15分"]')).not.toBeNull();
      expect(document.body.textContent).not.toContain("累計時間");
    });
    component.$destroy();
  });

  it("履歴と分析を切り替えても同日・欠損日の登録順、旧中断状態、連続日数を保つ", async () => {
    mocks.getAllDailyPlayTimes.mockResolvedValue(["2024-03-01", "2024-02-28", "2024-02-29", "2024-03-04"]
      .map(playDate => ({ collectionElementId: 1, playDate, playTimeSeconds: 60 })));
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });
    mocks.elementsStore.emit(["invalid", "2024-01-01", null, "2024-01-01", "1960-01-01"].map((date, index) =>
      ({ ...element(index + 1), playStatus: index, registeredAt: date, lastPlayAt: date })));
    await vi.waitFor(() => expect(document.querySelector("#stats-summary")?.textContent).toContain("直近 1日"));
    expect(document.querySelector("#stats-summary")?.textContent).toContain("3日");
    expect(document.querySelector(".stats-added-row")).toBeNull();
    showLibraryAnalysis.set(true);
    await tick();
    expect([...document.querySelectorAll(".stats-added-row")].map(row => row.getAttribute("title")))
      .toEqual(["Game 2", "Game 4", "Game 1", "Game 3", "Game 5"]);
    expect(document.querySelector(".stats-status-row:last-child")?.textContent).toMatch(/中断\s*2本/);
    component.$set({ sectioned: true });
    await tick();
    expect(document.querySelector('[aria-label^="最終プレイ:"]')?.getAttribute("title")).toBe("Game 2");
    component.$destroy();
  });

  it("カレンダーの選択と前後の移動、年ごとの時間順を履歴に反映する", async () => {
    mocks.getAllDailyPlayTimes.mockResolvedValue([
      { collectionElementId: 1, playDate: "2023-05-01", playTimeSeconds: 120 },
      { collectionElementId: 1, playDate: "2024-05-06", playTimeSeconds: 300 },
      { collectionElementId: 1, playDate: "2024-05-06", playTimeSeconds: 600 },
      { collectionElementId: 2, playDate: "2024-06-05", playTimeSeconds: 360 },
    ]);
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });
    mocks.elementsStore.emit([element(1), element(2)]);
    const active = () => document.querySelector(".session time")?.getAttribute("datetime");
    const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
    try {
      await vi.waitFor(() => expect(active()).toBe("2024-06-05"));
      expect(button(".ranking .game strong").textContent).toBe("Game 2");
      button(".ranking button[aria-pressed=false]").click();
      button(".heatmap-cell.active").click();
      await tick();
      expect(active()).toBe("2024-05-06");
      expect(button(".ranking .game strong").textContent).toBe("Game 1");
      expect(button(".session .day").textContent).toContain("15分");
      expect(document.querySelectorAll(".session .game")).toHaveLength(1);
      button('[aria-label="次の記録日"]').click();
      await tick();
      expect(active()).toBe("2024-06-05");
      button(".heatmap-cell.active").dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
      await tick();
      expect(active()).toBe("2024-05-06");
      button(".report-switch button:last-child").click();
      await tick();
      expect(document.querySelector("#stats-patterns")).not.toBeNull();
      button(".report-switch button").click();
      await tick();
      expect(active()).toBe("2024-05-06");
      const year = document.querySelector<HTMLSelectElement>('select[aria-label="表示期間"]')!;
      year.selectedIndex = Array.from(year.options).findIndex(option => option.textContent === "2023年");
      year.dispatchEvent(new Event("change"));
      await tick();
      expect(active()).toBe("2023-05-01");
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledOnce();
    } finally {
      component.$destroy();
    }
  });

  it("通常表示でも日別記録の取得失敗を0分と区別し、全体統計を残したまま再試行できる", async () => {
    mocks.getAllDailyPlayTimes.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
    const { default: Stats } = await import("./Stats.svelte");
    const component = new Stats({ target: document.body });
    mocks.elementsStore.emit([{ ...element(1), totalPlayTimeSeconds: 600 }]);
    try {
      await vi.waitFor(() => expect(document.querySelector(".stats-notice--warning button")).not.toBeNull());
      const metrics = () => Array.from(document.querySelectorAll("#stats-summary dd"), el => el.textContent);
      expect(metrics().slice(1, 4)).toEqual(["10分", "—", "—"]);
      expect(document.querySelector(".ranking .game")?.textContent).toContain("Game 1");
      document.querySelector<HTMLButtonElement>(".stats-notice--warning button")!.click();
      await vi.waitFor(() => expect(metrics().slice(1, 4)).toEqual(["10分", "0分", "0日"]));
      expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledTimes(2);
      expect(document.querySelector(".stats-notice--warning")).toBeNull();
    } finally {
      component.$destroy();
    }
  });

  it("Folioは日別記録の失敗を表示して再取得でき、全体統計も残す", async () => {
    mocks.getAllDailyPlayTimes.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([{collectionElementId:1,playDate:"2024-02-01",playTimeSeconds:3600}]);
    const {default:Stats} = await import("./Stats.svelte");
    const component = new Stats({target:document.body,props:{journal:true,sectioned:true}});
    mocks.elementsStore.emit([element(1)]);
    await vi.waitFor(()=>expect(document.querySelector('.journal-notice')?.textContent).toContain("日別の記録を読み込めませんでした"));
    (document.querySelector('.journal-notice button') as HTMLButtonElement).click();
    await vi.waitFor(()=>expect(document.querySelector('.journal-day-detail')?.textContent).toContain("Game 1"));
    expect(mocks.getAllDailyPlayTimes).toHaveBeenCalledTimes(2);
    expect((document.querySelector('.stats-analysis') as HTMLDetailsElement).open).toBe(false);
    expect(document.querySelector('.stats-analysis')?.textContent).toContain("総プレイ");
    component.$destroy();
  });
});
