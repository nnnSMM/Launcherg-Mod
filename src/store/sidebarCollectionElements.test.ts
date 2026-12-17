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
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("同じ内容の再取得は通知せず、作品の変更や並べ替えは反映する", async () => {
    const { sidebarCollectionElements: list } = await import("./sidebarCollectionElements");
    const notify = vi.fn();
    const stop = list.subscribe(notify);
    const rows = [element(1, "A"), element(2, "B")];
    mocks.commandGetAllElements
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce(rows.map((row) => ({ ...row })))
      .mockResolvedValueOnce([...rows].reverse())
      .mockResolvedValueOnce([{ ...rows[1], gamename: "C" }, rows[0]]);
    await list.load();
    notify.mockClear();
    await list.refetch();
    expect(notify).not.toHaveBeenCalled();
    await list.refetch();
    await list.refetch();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(list.value().map(row => row.gamename)).toEqual(["C", "A"]);
    stop();
  });

  it("同じ秒の画像修復は対象だけ再表示し、次のDB更新まで画像の版を保持する", async () => {
    const { sidebarCollectionElements: list } = await import("./sidebarCollectionElements");
    vi.useFakeTimers();
    const updatedAt = "2026-12-17T12:00:00Z";
    vi.setSystemTime(new Date(updatedAt));
    const rows = [1, 2].map((id) => ({ id, updatedAt, registeredAt: "2025-12-01" }));
    mocks.commandGetAllElements.mockResolvedValue(rows);
    await list.load();
    await list.refetchImages([1]);
    const [repaired, original] = list.value();
    expect(Date.parse(repaired.updatedAt)).toBeGreaterThan(Date.parse(updatedAt));
    expect(repaired.registeredAt).toBe(rows[0].registeredAt);
    expect(original).toEqual(rows[1]);
    await list.refetch();
    expect(list.value()[0]).toEqual(repaired);
    const later = { ...rows[0], updatedAt: "2026-12-17T12:00:01Z" };
    mocks.commandGetAllElements.mockResolvedValueOnce([later, rows[1]]);
    await list.refetch();
    expect(list.value()[0]).toEqual(later);
  });

  it("画面より先に届いた一覧を起動中だけ共有し、変更時と画面再訪時は再取得する", async () => {
    const { sidebarCollectionElements: list } = await import("./sidebarCollectionElements");
    const updated = [element(2, "new")];
    mocks.commandGetAllElements.mockResolvedValueOnce([]).mockResolvedValue(updated);
    const release = list.preload();
    await list.load();
    expect(await list.load()).toEqual([]);
    expect(mocks.commandGetAllElements).toHaveBeenCalledOnce();
    await list.refetch();
    expect(await list.load()).toEqual(updated);
    release();
    expect(await list.snapshot()).toEqual(updated);
    expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(2);
    await list.load();
    expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(3);
  });

  it("先読み失敗を保存せず次の要求で再試行する", async () => {
    const { sidebarCollectionElements: list } = await import("./sidebarCollectionElements");
    mocks.commandGetAllElements.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([]);
    const release = list.preload();
    await expect(list.load()).rejects.toThrow("unavailable");
    expect(await list.snapshot()).toEqual([]);
    expect(get(list.error)).toBeNull();
    release();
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

  it("停止した要求を期限で解放し予約済みの後続要求で回復する", async () => {
    vi.useFakeTimers();
    const never = new Promise<any[]>(() => {});
    mocks.commandGetAllElements
      .mockReturnValueOnce(never)
      .mockResolvedValueOnce([element(4, "recovered after timeout")]);

    const {
      COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
      sidebarCollectionElements,
    } = await import("./sidebarCollectionElements");
    const stoppedLoad = sidebarCollectionElements.load();
    await Promise.resolve();
    const recoveryRefresh = sidebarCollectionElements.refetch();
    const stoppedRejection = expect(stoppedLoad).rejects.toThrow(
      "Collection elements request timed out",
    );

    await vi.advanceTimersByTimeAsync(
      COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
    );
    await stoppedRejection;
    await expect(recoveryRefresh).resolves.toEqual([
      expect.objectContaining({ id: 4 }),
    ]);

    expect(mocks.commandGetAllElements).toHaveBeenCalledTimes(2);
    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({
        id: 4,
        gamename: "recovered after timeout",
      }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });

  it("単発loadはstore反映とloading解除を終えてから解決する", async () => {
    mocks.commandGetAllElements.mockResolvedValueOnce([
      element(5, "settled"),
    ]);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    await sidebarCollectionElements.load();

    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 5, gamename: "settled" }),
    ]);
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });

  it("store反映の例外を呼び出し元へ返してcoordinatorを解放する", async () => {
    const subscriberError = new Error("subscriber failed");
    mocks.commandGetAllElements.mockResolvedValueOnce([
      element(6, "subscriber error"),
    ]);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const unsubscribe = sidebarCollectionElements.subscribe((elements) => {
      if (elements.length > 0) {
        throw subscriberError;
      }
    });

    await expect(sidebarCollectionElements.load()).rejects.toBe(
      subscriberError,
    );
    expect(get(sidebarCollectionElements.loading)).toBe(false);
    expect(get(sidebarCollectionElements.error)).toContain("ゲーム一覧");
    unsubscribe();
  });

  it("未使用のdeadline拒否とIPC拒否をglobal未処理拒否にしない", async () => {
    vi.useFakeTimers();
    const never = new Promise<any[]>(() => {});
    const invokeError = new Error("invoke failed");
    mocks.commandGetAllElements
      .mockReturnValueOnce(never)
      .mockRejectedValueOnce(invokeError);
    const unhandledReasons: unknown[] = [];
    const handleUnhandledRejection = (reason: unknown) => {
      unhandledReasons.push(reason);
    };
    process.on("unhandledRejection", handleUnhandledRejection);

    try {
      const {
        COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
        sidebarCollectionElements,
      } = await import("./sidebarCollectionElements");

      void sidebarCollectionElements.load();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(
        COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
      );

      void sidebarCollectionElements.load();
      await Promise.resolve();
      await Promise.resolve();

      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandledReasons).toEqual([]);
    } finally {
      process.off("unhandledRejection", handleUnhandledRejection);
    }
  });

  it("内部handler登録後もdeadline拒否とIPC拒否をcallerへ返す", async () => {
    vi.useFakeTimers();
    const never = new Promise<any[]>(() => {});
    const invokeError = new Error("invoke failed");
    mocks.commandGetAllElements
      .mockReturnValueOnce(never)
      .mockRejectedValueOnce(invokeError);

    const {
      COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
      sidebarCollectionElements,
    } = await import("./sidebarCollectionElements");
    const timedOutLoad = sidebarCollectionElements.load();
    const timeoutRejection = expect(timedOutLoad).rejects.toThrow(
      "Collection elements request timed out",
    );

    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(
      COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS,
    );
    await timeoutRejection;

    await expect(sidebarCollectionElements.load()).rejects.toBe(invokeError);
  });
});
