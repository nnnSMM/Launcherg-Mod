import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getWork: vi.fn(),
  getElement: vi.fn(),
  refetchSidebar: vi.fn(),
  listen: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/store/works", () => ({
  works: { get: mocks.getWork },
}));

vi.mock("@/lib/command", () => ({
  commandGetCollectionElement: mocks.getElement,
}));

vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: { refetch: mocks.refetchSidebar },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("@/components/Work/Work.svelte", () => ({
  default: class MockWork {},
}));

vi.mock("@/lib/errors", async () => {
  const actual = await vi.importActual<typeof import("@/lib/errors")>(
    "@/lib/errors",
  );
  return { ...actual, reportError: mocks.reportError };
});

import WorkView from "./Work.svelte";

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

describe("Work view loading", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    mocks.refetchSidebar.mockResolvedValue(undefined);
    mocks.listen.mockResolvedValue(vi.fn());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("文字列で拒否されても空白画面にせずエラーを表示する", async () => {
    mocks.getWork.mockRejectedValue("backend unavailable");
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "ゲーム情報の読み込みに失敗しました",
      );
    });
    expect(document.body.textContent).not.toContain("undefined");
    expect(mocks.reportError).toHaveBeenCalledWith(
      "work.load",
      "backend unavailable",
    );

    component.$destroy();
  });

  it("古いルートの応答を新しいルートへ適用しない", async () => {
    const first = createDeferred<{ id: number }>();
    const second = createDeferred<{ id: number }>();
    const secondElement = createDeferred<{ id: number }>();
    mocks.getWork.mockImplementation((id: number) =>
      id === 1 ? first.promise : second.promise,
    );
    mocks.getElement.mockReturnValue(secondElement.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    component.$set({ params: { id: "2" } });
    await tick();
    second.resolve({ id: 2 });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledWith(2);
    });

    first.resolve({ id: 1 });
    await first.promise;
    await Promise.resolve();

    expect(mocks.getElement).toHaveBeenCalledOnce();
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });
});
