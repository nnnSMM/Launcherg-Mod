import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let elements: unknown[] = [];
  const subscribers = new Set<(value: unknown[]) => void>();
  return {
    getAllDailyPlayTimes: vi.fn(),
    getDailyPlayTimes: vi.fn(),
    loadElements: vi.fn(),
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

vi.mock("svelte-spa-router", () => ({
  push: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandGetAllCollectionElementDailyPlayTimes: mocks.getAllDailyPlayTimes,
  commandGetCollectionElementDailyPlayTimes: mocks.getDailyPlayTimes,
}));

vi.mock("@/store/background", () => ({
  backgroundState: { set: mocks.setBackground },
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
    load: mocks.loadElements,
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
  afterEach(() => {
    document.body.innerHTML = "";
    mocks.elementsStore.reset();
    vi.clearAllMocks();
    vi.resetModules();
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
});
