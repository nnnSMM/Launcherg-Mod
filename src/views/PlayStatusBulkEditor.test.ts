import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAllElements: vi.fn(),
  updatePlayStatus: vi.fn(),
  showErrorToast: vi.fn(),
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
  commandUpdateElementPlayStatus: mocks.updatePlayStatus,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
  showInfoToast: vi.fn(),
}));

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
    document.body.innerHTML = "";
    localStorage.clear();
    mocks.mountCleanups.length = 0;
  });

  afterEach(() => {
    mocks.mountCleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("画面破棄後にゲーム一覧の遅い応答を適用しない", async () => {
    const games = deferred<unknown[]>();
    mocks.getAllElements.mockReturnValueOnce(games.promise);
    const component = new PlayStatusBulkEditor({ target: document.body });
    expect(document.body.textContent).toContain("読み込み中");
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

  it("更新開始時の目標状態を保存し、更新中の操作を無効にする", () => {
    expect(bulkEditorSource).toContain(
      "const targetPlayStatus = $targetPlayStatusStore",
    );
    expect(bulkEditorSource).toContain("disabled={isControlDisabled}");
    expect(bulkEditorSource).toContain("disabled={isSaving}");
  });
});
