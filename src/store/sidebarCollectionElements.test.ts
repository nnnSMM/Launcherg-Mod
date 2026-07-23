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

  it("古い要求が後から完了しても新しい一覧を上書きしない", async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.commandGetAllElements
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const firstRefetch = sidebarCollectionElements.refetch();
    const secondRefetch = sidebarCollectionElements.refetch();

    second.resolve([element(2, "new")]);
    await secondRefetch;
    first.resolve([element(1, "stale")]);
    await firstRefetch;

    expect(get(sidebarCollectionElements)).toEqual([
      expect.objectContaining({ id: 2, gamename: "new" }),
    ]);
  });

  it("古い要求の完了時に新しい要求のloadingを解除しない", async () => {
    const first = deferred<any[]>();
    const second = deferred<any[]>();
    mocks.commandGetAllElements
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { sidebarCollectionElements } = await import(
      "./sidebarCollectionElements"
    );
    const firstRefetch = sidebarCollectionElements.refetch();
    const secondRefetch = sidebarCollectionElements.refetch();

    first.resolve([element(1, "stale")]);
    await firstRefetch;

    expect(get(sidebarCollectionElements.loading)).toBe(true);

    second.resolve([element(2, "new")]);
    await secondRefetch;
    expect(get(sidebarCollectionElements.loading)).toBe(false);
  });
});
