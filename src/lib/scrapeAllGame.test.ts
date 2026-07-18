import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { fetch } from "@tauri-apps/plugin-http";
import {
  commandGetAllGameCacheLastUpdated,
  commandUpdateAllGameCache,
} from "@/lib/command";
import { scrapeSql } from "@/lib/scrapeSql";
import { systemStatus } from "@/store/systemStatus";
import { EXTERNAL_REQUEST_TIMEOUT_MS } from "@/lib/requestTimeout";
import { initializeAllGameCache } from "./scrapeAllGame";

vi.mock("@/lib/command", () => ({
  commandGetAllGameCacheLastUpdated: vi.fn(),
  commandUpdateAllGameCache: vi.fn(),
}));

vi.mock("@/lib/scrapeSql", () => ({
  scrapeSql: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(),
}));

describe("initializeAllGameCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    systemStatus.set({
      isInitializing: false,
      title: "",
      message: "",
      detail: "",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("データベース更新に失敗しても初期化オーバーレイを解除する", async () => {
    vi.mocked(commandGetAllGameCacheLastUpdated).mockRejectedValue(
      new Error("cache is not initialized"),
    );
    vi.mocked(fetch).mockResolvedValue({
      json: vi.fn().mockResolvedValue([
        { id: 42, gamename: "game", thumbnailUrl: "thumbnail" },
      ]),
    } as unknown as Response);
    vi.mocked(scrapeSql).mockResolvedValue([]);
    vi.mocked(commandUpdateAllGameCache).mockRejectedValue(
      new Error("database update failed"),
    );

    await expect(initializeAllGameCache()).rejects.toThrow(
      "database update failed",
    );

    expect(commandUpdateAllGameCache).toHaveBeenCalledOnce();
    expect(get(systemStatus).isInitializing).toBe(false);
  });

  it("初期データ取得が応答しなくてもオーバーレイを解除する", async () => {
    vi.useFakeTimers();
    vi.mocked(commandGetAllGameCacheLastUpdated).mockRejectedValue(
      new Error("cache is not initialized"),
    );
    vi.mocked(fetch).mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("request aborted"));
          });
        }),
    );

    const result = initializeAllGameCache();
    const rejection = expect(result).rejects.toThrow("request aborted");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(EXTERNAL_REQUEST_TIMEOUT_MS);
    await rejection;

    expect(get(systemStatus).isInitializing).toBe(false);
  });
});
