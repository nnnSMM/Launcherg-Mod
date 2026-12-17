import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
  getWork: vi.fn(),
  getElement: vi.fn(),
  refetchSidebar: vi.fn(),
  listen: vi.fn(),
  reportError: vi.fn(),
  listener: null as null | ((event: { payload: number }) => void),
  mountCleanups: [] as Array<() => void>,
  workMounts: 0,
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

vi.mock("@/store/works", () => ({
  works: { get: mocks.getWork },
}));

vi.mock("@/lib/command", () => ({
  commandGetCollectionElement: mocks.getElement,
}));

vi.mock("@/store/sidebarCollectionElements", async () => ({
  sidebarCollectionElements: { ...(await import("svelte/store")).writable([]), load: mocks.refetchSidebar, refetch: mocks.refetchSidebar },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("@/components/Work/Work.svelte", async () => {
  const { SvelteComponent, init, safe_not_equal } =
    await import("svelte/internal");
  const instance = (
    $$self: any,
    $$props: { work: unknown; element: unknown },
    $$invalidate: (index: number, value: unknown) => void,
  ) => {
    let { work } = $$props;
    let { element } = $$props;
    $$self.$$set = (nextProps: typeof $$props) => {
      if ("work" in nextProps) $$invalidate(0, (work = nextProps.work));
      if ("element" in nextProps) {
        $$invalidate(1, (element = nextProps.element));
      }
    };
    return [work, element];
  };

  return {
    default: class MockWork extends SvelteComponent {
      constructor(options: any) {
        super();
        mocks.workMounts++;
        init(this, options, instance, null, safe_not_equal, {
          work: 0,
          element: 1,
        }, null);
      }
    },
  };
});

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

const getCurrentElement = (component: WorkView) =>
  (component as any).$capture_state().currentElement as
    | { id: number; marker?: string }
    | null;

const getErrorMessage = (component: WorkView) =>
  (component as any).$capture_state().errorMsg as string | null;

const ELEMENT_REFRESH_DEADLINE_MS = 30_000;

describe("Work view loading", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.resetAllMocks();
    mocks.listener = null;
    mocks.workMounts = 0;
    mocks.mountCleanups.length = 0;
    mocks.getWork.mockImplementation(async (id: number) => ({ id }));
    mocks.getElement.mockImplementation(async (id: number) => ({
      id,
      marker: "initial",
    }));
    mocks.refetchSidebar.mockResolvedValue(undefined);
    mocks.listen.mockImplementation(async (_event, listener) => {
      mocks.listener = listener;
      return vi.fn();
    });
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.useRealTimers();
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

  it("起動時に再取得した表紙を表示中の作品に反映する", async () => {
    const { sidebarCollectionElements } = await import("@/store/sidebarCollectionElements");
    const library = sidebarCollectionElements as unknown as { set: (games: unknown[]) => void };
    mocks.getElement.mockResolvedValueOnce({ id: 1, marker: "keep", updatedAt: "2026-01-01" });
    const component = new WorkView({ target: document.body, props: { params: { id: "1" } } });
    try {
      await vi.waitFor(() => expect(getCurrentElement(component)?.id).toBe(1));
      library.set([
        { id: 2, updatedAt: "2026-02-01", thumbnail: "other.png" },
        { id: 1, updatedAt: "2026-02-01", thumbnail: "cover.png", thumbnailWidth: 240 },
      ]);
      await tick();
      expect(getCurrentElement(component)).toMatchObject({
        marker: "keep", updatedAt: "2026-02-01", thumbnail: "cover.png", thumbnailWidth: 240,
      });
      expect(mocks.workMounts).toBe(1);
    } finally {
      library.set([]);
      component.$destroy();
    }
  });

  it("説明文の更新を表示中の作品だけに反映する", async () => {
    const component = new WorkView({ target: document.body, props: { params: { id: "1" } } });
    try {
      await vi.waitFor(() => expect(getCurrentElement(component)?.id).toBe(1));
      const update = mocks.getWork.mock.calls[0][1];
      update({ id: 1, description: "更新された本文" });
      await tick();
      expect((component as any).$capture_state().currentWork.description).toBe("更新された本文");
      component.$set({ params: { id: "2" } });
      await vi.waitFor(() => expect(getCurrentElement(component)?.id).toBe(2));
      update({ id: 1, description: "前の作品" });
      await tick();
      expect((component as any).$capture_state().currentWork).toEqual({ id: 2 });
    } finally { component.$destroy(); }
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

  it("初期要素取得の失敗は従来どおり読み込みエラーとして表示する", async () => {
    const failure = new Error("element backend unavailable");
    mocks.getElement.mockRejectedValue(failure);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "ゲーム情報の読み込みに失敗しました",
      );
    });
    expect(mocks.reportError).toHaveBeenCalledWith("work.load", failure);

    component.$destroy();
  });

  it("initial element request retries once after the deadline", async () => {
    vi.useFakeTimers();
    const stalled = createDeferred<{ id: number; marker: string }>();
    const recovered = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(recovered.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    recovered.resolve({ id: 1, marker: "recovered-initial" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("recovered-initial");
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("initial element retry accepts retry success after the first attempt fails", async () => {
    vi.useFakeTimers();
    const stalled = createDeferred<{ id: number; marker: string }>();
    const recovered = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(recovered.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    stalled.reject(new Error("first attempt failed late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).not.toHaveBeenCalled();

    recovered.resolve({ id: 1, marker: "retry-success" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("retry-success");
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("initial element retry accepts first-attempt success after retry failure", async () => {
    vi.useFakeTimers();
    const stalled = createDeferred<{ id: number; marker: string }>();
    const retry = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(retry.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    retry.reject(new Error("retry failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).not.toHaveBeenCalled();

    stalled.resolve({ id: 1, marker: "first-attempt-success" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe(
      "first-attempt-success",
    );
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("initial element retry reports the first attempt error when both fail", async () => {
    vi.useFakeTimers();
    const firstFailure = new Error("first attempt failed late");
    const retryFailure = new Error("retry failed");
    const stalled = createDeferred<{ id: number; marker: string }>();
    const retry = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(retry.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    retry.reject(retryFailure);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).not.toHaveBeenCalled();

    stalled.reject(firstFailure);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).toHaveBeenCalledWith("work.load", firstFailure);

    component.$destroy();
  });

  it("initial element request never starts a third attempt", async () => {
    vi.useFakeTimers();
    const stalled = createDeferred<{ id: number; marker: string }>();
    const stalledRetry = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalled.promise)
      .mockReturnValueOnce(stalledRetry.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS * 3);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);
    expect(getCurrentElement(component)).toBeNull();

    component.$destroy();
  });

  it("initial and event refresh requests share the two-request ceiling", async () => {
    vi.useFakeTimers();
    const stalledInitial = createDeferred<{ id: number; marker: string }>();
    const recoveredInitial = createDeferred<{ id: number; marker: string }>();
    const stalledEvent = createDeferred<{ id: number; marker: string }>();
    const trailingEvent = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalledInitial.promise)
      .mockReturnValueOnce(recoveredInitial.promise)
      .mockReturnValueOnce(stalledEvent.promise)
      .mockReturnValueOnce(trailingEvent.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    recoveredInitial.resolve({ id: 1, marker: "recovered-initial" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("recovered-initial");

    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);

    stalledInitial.resolve({ id: 1, marker: "late-initial" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(4);

    trailingEvent.resolve({ id: 1, marker: "latest-event" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("latest-event");

    component.$destroy();
  });

  it("starts a queued initial retry when its first attempt frees a slot", async () => {
    vi.useFakeTimers();
    const retiredRoute = createDeferred<{ id: number; marker: string }>();
    const currentInitial = createDeferred<{ id: number; marker: string }>();
    const currentRetry = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(retiredRoute.promise)
      .mockReturnValueOnce(currentInitial.promise)
      .mockReturnValueOnce(currentRetry.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(0);
    component.$set({ params: { id: "2" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    currentInitial.reject(new Error("current initial failed after deadline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);
    expect(mocks.getElement).toHaveBeenLastCalledWith(2);
    expect(mocks.reportError).not.toHaveBeenCalled();

    currentRetry.resolve({ id: 2, marker: "current-retry" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("current-retry");

    retiredRoute.resolve({ id: 1, marker: "retired-route" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("current-retry");

    component.$destroy();
  });

  it("handles retired initial promise and late IPC rejection after destroy", async () => {
    vi.useFakeTimers();
    const stalledInitial = createDeferred<{ id: number; marker: string }>();
    const stalledRetry = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stalledInitial.promise)
      .mockReturnValueOnce(stalledRetry.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);
    component.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());

    stalledRetry.reject(new Error("retry rejected after destroy"));
    stalledInitial.reject(new Error("initial rejected after destroy"));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("retired initial attempts cannot overwrite a replacement route", async () => {
    vi.useFakeTimers();
    const staleInitial = createDeferred<{ id: number; marker: string }>();
    const staleRetry = createDeferred<{ id: number; marker: string }>();
    const replacement = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(staleInitial.promise)
      .mockReturnValueOnce(staleRetry.promise)
      .mockReturnValueOnce(replacement.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });

    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    component.$set({ params: { id: "2" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(2);

    staleRetry.resolve({ id: 1, marker: "stale-retry" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);
    expect(mocks.getElement).toHaveBeenLastCalledWith(2);

    replacement.resolve({ id: 2, marker: "replacement" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)).toEqual({
      id: 2,
      marker: "replacement",
    });

    staleInitial.resolve({ id: 1, marker: "stale-initial" });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("replacement");
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("更新イベントを実行中1件と最新の末尾1件に集約する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    const active = createDeferred<{ id: number; marker: string }>();
    const trailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(active.promise)
      .mockReturnValueOnce(trailing.promise);

    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });

    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });
    active.resolve({ id: 1, marker: "stale" });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(3);
    });
    expect(getCurrentElement(component)?.marker).toBe("initial");

    trailing.resolve({ id: 1, marker: "latest" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("latest");
    });
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("初期要素取得中の更新を末尾再取得し初期結果を表示しない", async () => {
    const initial = createDeferred<{ id: number; marker: string }>();
    const trailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(trailing.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledOnce();
      expect(mocks.listener).not.toBeNull();
    });

    mocks.listener?.({ payload: 1 });
    initial.resolve({ id: 1, marker: "stale-initial" });

    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });
    expect(getCurrentElement(component)).toBeNull();

    trailing.resolve({ id: 1, marker: "latest" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("latest");
    });

    component.$destroy();
  });

  it("初期要素取得の失敗後も新しい更新要求を回収する", async () => {
    const initial = createDeferred<{ id: number; marker: string }>();
    const trailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(trailing.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledOnce();
      expect(mocks.listener).not.toBeNull();
    });

    mocks.listener?.({ payload: 1 });
    initial.reject(new Error("stale initial failure"));
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });
    expect(mocks.reportError).not.toHaveBeenCalled();

    trailing.resolve({ id: 1, marker: "recovered" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("recovered");
    });

    component.$destroy();
  });

  it("読み込みエラー後は古い成功で解除せず最新の成功で表示を回復する", async () => {
    const initial = createDeferred<{ id: number; marker: string }>();
    const failedTrailing = createDeferred<{ id: number; marker: string }>();
    const staleRecovery = createDeferred<{ id: number; marker: string }>();
    const latestRecovery = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(failedTrailing.promise)
      .mockReturnValueOnce(staleRecovery.promise)
      .mockReturnValueOnce(latestRecovery.promise);
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledOnce();
      expect(mocks.listener).not.toBeNull();
    });

    mocks.listener?.({ payload: 1 });
    initial.resolve({ id: 1, marker: "stale-initial" });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });
    failedTrailing.reject(new Error("temporary refresh failure"));
    await vi.waitFor(() => {
      expect(getErrorMessage(component)).not.toBeNull();
    });

    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    staleRecovery.resolve({ id: 1, marker: "stale-recovery" });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(4);
    });
    expect(getErrorMessage(component)).not.toBeNull();
    expect(getCurrentElement(component)).toBeNull();

    latestRecovery.resolve({ id: 1, marker: "recovered" });
    await vi.waitFor(() => {
      expect(getErrorMessage(component)).toBeNull();
      expect(getCurrentElement(component)?.marker).toBe("recovered");
    });
    expect(document.body.textContent).not.toContain(
      "ゲーム情報の読み込みに失敗しました",
    );

    component.$destroy();
  });

  it("実行中の更新失敗を古いものとして捨て末尾の成功を適用する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    const active = createDeferred<{ id: number; marker: string }>();
    const trailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(active.promise)
      .mockReturnValueOnce(trailing.promise);
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });

    active.reject(new Error("stale refresh failure"));
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(3);
    });
    expect(mocks.reportError).not.toHaveBeenCalled();

    trailing.resolve({ id: 1, marker: "latest" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("latest");
    });

    component.$destroy();
  });

  it("停止した先頭取得を期限後に追い越して最新の更新を適用する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    vi.useFakeTimers();
    const stopped = createDeferred<{ id: number; marker: string }>();
    const latest = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(stopped.promise)
      .mockReturnValueOnce(latest.promise);
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });

    expect(mocks.getElement).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);

    latest.resolve({ id: 1, marker: "latest-after-deadline" });
    await latest.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe(
      "latest-after-deadline",
    );
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("停止中の実IPCを2件までに抑え空き次第最新要求だけを開始する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    vi.useFakeTimers();
    const firstStopped = createDeferred<{ id: number; marker: string }>();
    const secondStopped = createDeferred<{ id: number; marker: string }>();
    const latest = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(firstStopped.promise)
      .mockReturnValueOnce(secondStopped.promise)
      .mockReturnValueOnce(latest.promise);

    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);

    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);
    expect(mocks.getElement).toHaveBeenCalledTimes(3);

    firstStopped.reject(new Error("late stale failure"));
    await firstStopped.promise.catch(() => {});
    await Promise.resolve();
    expect(mocks.getElement).toHaveBeenCalledTimes(4);
    expect(mocks.reportError).not.toHaveBeenCalled();

    latest.resolve({ id: 1, marker: "latest-after-slot" });
    await latest.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("latest-after-slot");

    secondStopped.resolve({ id: 1, marker: "late-stale-success" });
    await secondStopped.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe("latest-after-slot");
    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });

  it("最新更新の期限超過を報告し遅延成功が依然最新なら適用する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    vi.useFakeTimers();
    const delayed = createDeferred<{ id: number; marker: string }>();
    mocks.getElement.mockReturnValueOnce(delayed.promise);
    mocks.listener?.({ payload: 1 });
    await vi.advanceTimersByTimeAsync(ELEMENT_REFRESH_DEADLINE_MS);

    expect(mocks.reportError).toHaveBeenCalledWith(
      "work.collection.refresh",
      expect.objectContaining({
        message: expect.stringContaining("deadline exceeded"),
      }),
    );
    expect(getCurrentElement(component)?.marker).toBe("initial");
    expect(getErrorMessage(component)).toBeNull();

    delayed.resolve({ id: 1, marker: "late-current-success" });
    await delayed.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentElement(component)?.marker).toBe(
      "late-current-success",
    );
    expect(getErrorMessage(component)).toBeNull();

    component.$destroy();
  });

  it("最新の静かな更新失敗は表示を維持して従来の分類で報告する", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("initial");
      expect(mocks.listener).not.toBeNull();
    });

    const failure = new Error("refresh unavailable");
    mocks.getElement.mockRejectedValueOnce(failure);
    mocks.listener?.({ payload: 1 });
    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith(
        "work.collection.refresh",
        failure,
      );
    });

    expect(getCurrentElement(component)?.marker).toBe("initial");
    expect(getErrorMessage(component)).toBeNull();

    component.$destroy();
  });

  it.each(["old-first", "new-first"] as const)(
    "ルート切替時に要素取得が%sで完了しても新しいゲームだけを適用する",
    async (completionOrder) => {
      const oldElement = createDeferred<{ id: number; marker: string }>();
      const newElement = createDeferred<{ id: number; marker: string }>();
      mocks.getElement.mockImplementation((id: number) =>
        id === 1 ? oldElement.promise : newElement.promise,
      );
      const component = new WorkView({
        target: document.body,
        props: { params: { id: "1" } },
      });
      await vi.waitFor(() => {
        expect(mocks.getElement).toHaveBeenCalledWith(1);
      });

      component.$set({ params: { id: "2" } });
      await tick();
      await vi.waitFor(() => {
        expect(mocks.getElement).toHaveBeenCalledWith(2);
      });

      if (completionOrder === "old-first") {
        oldElement.resolve({ id: 1, marker: "old" });
        await oldElement.promise;
        await Promise.resolve();
        expect(getCurrentElement(component)).toBeNull();
        newElement.resolve({ id: 2, marker: "new" });
      } else {
        newElement.resolve({ id: 2, marker: "new" });
        await vi.waitFor(() => {
          expect(getCurrentElement(component)?.id).toBe(2);
        });
        oldElement.resolve({ id: 1, marker: "old" });
      }

      await vi.waitFor(() => {
        expect(getCurrentElement(component)?.id).toBe(2);
      });
      expect(getCurrentElement(component)?.marker).toBe("new");

      component.$destroy();
    },
  );

  it("ゲーム切替前の更新応答を切替後の表示へ適用しない", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.id).toBe(1);
      expect(mocks.listener).not.toBeNull();
    });

    const oldRefresh = createDeferred<{ id: number; marker: string }>();
    const newInitial = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(oldRefresh.promise)
      .mockReturnValueOnce(newInitial.promise);
    mocks.listener?.({ payload: 1 });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });

    component.$set({ params: { id: "2" } });
    await tick();
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledWith(2);
    });
    oldRefresh.resolve({ id: 1, marker: "stale-refresh" });
    await oldRefresh.promise;
    await Promise.resolve();
    expect(getCurrentElement(component)?.id).toBe(1);

    newInitial.resolve({ id: 2, marker: "new-initial" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("new-initial");
    });

    component.$destroy();
  });

  it("前ゲームの更新が停止しても新ゲームの末尾更新を妨げない", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.id).toBe(1);
      expect(mocks.listener).not.toBeNull();
    });

    const oldRefresh = createDeferred<{ id: number; marker: string }>();
    const newInitial = createDeferred<{ id: number; marker: string }>();
    const newTrailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(oldRefresh.promise)
      .mockReturnValueOnce(newInitial.promise)
      .mockReturnValueOnce(newTrailing.promise);
    mocks.listener?.({ payload: 1 });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });

    component.$set({ params: { id: "2" } });
    await tick();
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledWith(2);
    });
    mocks.listener?.({ payload: 2 });
    newInitial.resolve({ id: 2, marker: "stale-new-initial" });

    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(4);
    });
    expect(getCurrentElement(component)?.id).toBe(1);

    newTrailing.resolve({ id: 2, marker: "new-latest" });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.marker).toBe("new-latest");
    });

    oldRefresh.resolve({ id: 1, marker: "old-late" });
    await oldRefresh.promise;
    await Promise.resolve();
    expect(getCurrentElement(component)?.marker).toBe("new-latest");

    component.$destroy();
  });

  it.each(["resolve", "reject"] as const)(
    "A→B途中のBイベントで初期取得が%sしても同IDペアを維持し最新取得まで操作を止める",
    async (completion) => {
      const component = new WorkView({
        target: document.body,
        props: { params: { id: "1" } },
      });
      await vi.waitFor(() => expect(getCurrentElement(component)?.id).toBe(1));
      const initial = createDeferred<{ id: number; marker: string }>();
      const stale = createDeferred<{ id: number; marker: string }>();
      const latest = createDeferred<{ id: number; marker: string }>();
      mocks.getElement.mockReturnValueOnce(initial.promise)
        .mockReturnValueOnce(stale.promise).mockReturnValueOnce(latest.promise);
      component.$set({ params: { id: "2" } });
      await vi.waitFor(() => expect(mocks.getElement).toHaveBeenCalledWith(2));
      mocks.listener?.({ payload: 2 });
      if (completion === "resolve") initial.resolve({ id: 2, marker: "initial-B" });
      else initial.reject(new Error("stale initial-B"));
      await vi.waitFor(() => expect(mocks.getElement).toHaveBeenCalledTimes(3));
      await tick();
      const state = () => (component as any).$capture_state();
      expect(state().currentWork.id).toBe(1);
      expect(state().currentElement.id).toBe(1);
      expect(state().isRouteLoading).toBe(true);
      const loadingPanel = document.querySelector('[aria-busy="true"]') as HTMLElement;
      expect(loadingPanel).not.toBeNull();
      expect(loadingPanel.inert).toBe(true);
      mocks.listener?.({ payload: 2 });
      stale.resolve({ id: 2, marker: "stale-B" });
      await vi.waitFor(() => expect(mocks.getElement).toHaveBeenCalledTimes(4));
      expect(state().isRouteLoading).toBe(true);
      expect(state().currentWork.id).toBe(state().currentElement.id);
      latest.resolve({ id: 2, marker: "latest-B" });
      await vi.waitFor(() => expect(getCurrentElement(component)?.marker).toBe("latest-B"));
      await tick();
      expect(state().currentWork.id).toBe(2);
      expect(state().isRouteLoading).toBe(false);
      expect(mocks.workMounts).toBe(1);
      expect(mocks.reportError).not.toHaveBeenCalled();
      component.$destroy();
    },
  );

  it("破棄後は実行中の更新結果と末尾要求を処理しない", async () => {
    const component = new WorkView({
      target: document.body,
      props: { params: { id: "1" } },
    });
    await vi.waitFor(() => {
      expect(getCurrentElement(component)?.id).toBe(1);
      expect(mocks.listener).not.toBeNull();
    });

    const active = createDeferred<{ id: number; marker: string }>();
    const trailing = createDeferred<{ id: number; marker: string }>();
    mocks.getElement
      .mockReturnValueOnce(active.promise)
      .mockReturnValueOnce(trailing.promise);
    mocks.listener?.({ payload: 1 });
    mocks.listener?.({ payload: 1 });
    await vi.waitFor(() => {
      expect(mocks.getElement).toHaveBeenCalledTimes(2);
    });

    component.$destroy();
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    active.resolve({ id: 1, marker: "after-destroy" });
    await active.promise;
    await Promise.resolve();

    expect(mocks.getElement).toHaveBeenCalledTimes(2);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });
});
