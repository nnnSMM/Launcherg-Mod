import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
}));

vi.mock("@/lib/replaceCollectionElementRegistration", () => ({
  replaceCollectionElementRegistration: mocks.replace,
}));

import { completeCollectionElementReplacement } from "./completeCollectionElementReplacement";

const replacement = {
  exePath: "C:\\games\\new.exe",
  lnkPath: null,
  gameCache: {
    id: 2,
    gamename: "new game",
    thumbnailUrl: "https://example.invalid/new.png",
  },
};

describe("completeCollectionElementReplacement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.replace.mockResolvedValue(undefined);
  });

  it("closes the tab captured at the start even if selection changes while refreshing", async () => {
    const closeTab = vi.fn();
    let finishRefresh = () => {};
    const refetch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    const operation = completeCollectionElementReplacement({
      currentId: 1,
      replacement,
      currentTabId: 101,
      refetch,
      closeTab,
    });

    await vi.waitFor(() => expect(refetch).toHaveBeenCalledOnce());
    expect(closeTab).not.toHaveBeenCalled();
    finishRefresh();
    await operation;

    expect(closeTab).toHaveBeenCalledWith(101);
  });

  it("still closes the committed old tab when refresh fails", async () => {
    const refreshError = new Error("refresh failed");
    const closeTab = vi.fn();

    const result = await completeCollectionElementReplacement({
      currentId: 1,
      replacement,
      currentTabId: 101,
      refetch: () => Promise.reject(refreshError),
      closeTab,
    });

    expect(result.refreshError).toBe(refreshError);
    expect(closeTab).toHaveBeenCalledWith(101);
  });

  it("does not perform UI cleanup when the server replacement fails", async () => {
    const serverError = new Error("replacement failed");
    mocks.replace.mockRejectedValue(serverError);
    const refetch = vi.fn();
    const closeTab = vi.fn();

    await expect(
      completeCollectionElementReplacement({
        currentId: 1,
        replacement,
        currentTabId: 101,
        refetch,
        closeTab,
      }),
    ).rejects.toBe(serverError);

    expect(refetch).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });
});
