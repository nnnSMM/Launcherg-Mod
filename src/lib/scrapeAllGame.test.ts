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
import {
  CACHE_STATUS_RETRY_DELAY_MS,
  initializeAllGameCache,
} from "./scrapeAllGame";

const mocks = vi.hoisted(() => ({
  reportError: vi.fn(),
}));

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

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

describe("initializeAllGameCache", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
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
    vi.mocked(commandGetAllGameCacheLastUpdated).mockResolvedValue(null);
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
    vi.mocked(commandGetAllGameCacheLastUpdated).mockResolvedValue(null);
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

  it("一時的な状態確認失敗は一度再確認し、既存キャッシュを全量置換しない", async () => {
    vi.useFakeTimers();
    vi.mocked(commandGetAllGameCacheLastUpdated)
      .mockRejectedValueOnce(new Error("database busy"))
      .mockResolvedValueOnce({ id: 100, date: new Date() });

    const initialization = initializeAllGameCache();
    await vi.advanceTimersByTimeAsync(CACHE_STATUS_RETRY_DELAY_MS);
    await initialization;

    expect(commandGetAllGameCacheLastUpdated).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(commandUpdateAllGameCache).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
    expect(get(systemStatus).isInitializing).toBe(false);
  });

  it("状態確認が繰り返し失敗した場合は同期を見送り、既存キャッシュを守る", async () => {
    vi.useFakeTimers();
    const error = new Error("database unavailable");
    vi.mocked(commandGetAllGameCacheLastUpdated).mockRejectedValue(error);

    const initialization = initializeAllGameCache();
    await vi.advanceTimersByTimeAsync(CACHE_STATUS_RETRY_DELAY_MS);
    await initialization;

    expect(commandGetAllGameCacheLastUpdated).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(scrapeSql).not.toHaveBeenCalled();
    expect(commandUpdateAllGameCache).not.toHaveBeenCalled();
    expect(mocks.reportError).toHaveBeenCalledWith(
      "startup.allGameCache.status",
      error,
    );
    expect(get(systemStatus).isInitializing).toBe(false);
  });

  it("新着なしの確認は同一のDBだけ24時間有効になり、時計を戻しても再確認する", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
    const state = { id: 55, date: new Date(0) };
    vi.mocked(commandGetAllGameCacheLastUpdated).mockResolvedValue(state);
    vi.mocked(scrapeSql).mockResolvedValue([]);
    await initializeAllGameCache();
    await initializeAllGameCache();
    expect(scrapeSql).toHaveBeenCalledOnce();
    expect(scrapeSql).toHaveBeenCalledWith(expect.stringContaining("id >= 56"), 3, ["id", "gamename", "thumbnail_url"]);
    vi.setSystemTime(Date.now() + 86400001);
    await initializeAllGameCache();
    vi.setSystemTime(Date.now() - 1000);
    await initializeAllGameCache();
    state.date = new Date(1000);
    await initializeAllGameCache();
    state.id++;
    await initializeAllGameCache();
    expect(scrapeSql).toHaveBeenCalledTimes(5);
    expect(commandUpdateAllGameCache).not.toHaveBeenCalled();
  });

  it("通信失敗を新着なしとせず次回に再試行し、新着を保存する", async () => {
    vi.useFakeTimers();
    vi.mocked(commandGetAllGameCacheLastUpdated).mockResolvedValue({ id: 55, date: new Date(0) });
    vi.mocked(scrapeSql).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([["56", "ゲーム", "image.png"]]).mockResolvedValue([]);
    await expect(initializeAllGameCache()).rejects.toThrow("offline");
    const sync = initializeAllGameCache();
    await vi.advanceTimersByTimeAsync(2100);
    await sync;
    expect(commandUpdateAllGameCache).toHaveBeenCalledWith([
      { id: 56, gamename: "ゲーム", thumbnailUrl: "image.png" },
    ]);
  });

  it("既存キャッシュが古い場合は従来どおり次のIDから増分同期する", async () => {
    vi.mocked(commandGetAllGameCacheLastUpdated).mockResolvedValue({
      id: 200,
      date: new Date(0),
    });
    vi.mocked(scrapeSql).mockResolvedValue([]);

    await initializeAllGameCache();

    expect(scrapeSql).toHaveBeenCalledOnce();
    expect(vi.mocked(scrapeSql).mock.calls[0][0]).toContain(
      "id >= 201 AND id < 5201",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(commandUpdateAllGameCache).not.toHaveBeenCalled();
    expect(get(systemStatus).isInitializing).toBe(false);
  });
});
