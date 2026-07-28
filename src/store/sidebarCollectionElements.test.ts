import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const mocks = vi.hoisted(() => ({
  commandGetAllElements: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandGetAllElements: mocks.commandGetAllElements,
}));

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const element = (id: number, gamename: string) =>
  ({ id, gamename }) as any;

describe("sidebarCollectionElements.refetch", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("起動時の複数loadを単一のIPC要求へまとめる", async () => {
    const first = deferred<any[]>();
    mocks.commandGetAllElements.mockReturnValueOnce(first.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const firstLoad = sidebarCollectionElements.load();
    const secondLoad = sidebarCollectionElements.load();
    const thirdLoad = sidebarCollectionElements.load();

    await Promise.resolve();
    expect(mocks.commandGetAllElements).toHaveBeenCalledOnce();

    first.resolve([element(1, "shared")]);
    await expect(Promise.all([firstLoad, secondLoad, thirdLoad])).resolves.toEqual([
      [expect.objectContaining({ id: 1 })],
      [expect.objectContaining({ id: 1 })],
      [expect.objectContaining({ id: 1 })],
    ]);
    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 1, gamename: "shared" }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });

  it("進行中の要求に対する複数refetchを一度だけ後続実行する", async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.commandGetAllElements
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const firstRefetch = sidebarCollectionElements.refetch();
    await Promise.resolve();
    const secondRefetch = sidebarCollectionElements.refetch();
    const sharedSecondRefetch = sidebarCollectionElements.refetch();

    first.resolve([element(1, "stale")]);
    await firstRefetch;

    expect(get(sidebarCollectionElements.loading)).toBe(true);
    expect(get(sidebarCollectionElements)).toEqual([]);
    await vi.waitFor(() => {
      expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(2);
    });

    second.resolve([element(2, "new")]);
    await Promise.all([secondRefetch, sharedSecondRefetch]);

    expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(2);
    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 2, gamename: "new" }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });

  it("後続要求が失敗した場合は確定済み一覧を保持し先行成功も捨てる", async () => {
    const stale = deferred<any[]>();
    const latest = deferred<any[]>();
    const error = new Error("latest request failed");
    mocks.commandGetAllElements
      .mockResolvedValueOnce([element(1, "confirmed")])
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(latest.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    await sidebarCollectionElements.refetch();
    const staleRefetch = sidebarCollectionElements.refetch();
    await Promise.resolve();
    const latestRefetch = sidebarCollectionElements.refetch();

    stale.resolve([element(2, "stale success")]);
    await staleRefetch;
    await Promise.resolve();
    latest.reject(error);
    await expect(latestRefetch).rejects.toBe(error);

    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 1, gamename: "confirmed" }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });

  it("先行要求が失敗しても予約済みの後続要求を実行する", async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    const firstError = new Error("first request failed");
    mocks.commandGetAllElements
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const firstRefetch = sidebarCollectionElements.refetch();
    await Promise.resolve();
    const secondRefetch = sidebarCollectionElements.refetch();

    first.reject(firstError);
    await expect(firstRefetch).rejects.toBe(firstError);
    await Promise.resolve();

    second.resolve([element(3, "recovered")]);
    await secondRefetch;

    expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(2);
    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 3, gamename: "recovered" }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });
});
