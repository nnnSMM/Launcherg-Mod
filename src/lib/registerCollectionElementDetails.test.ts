import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  commandCreateElementDetails,
  commandGetNotRegisterdDetailElementIds,
  commandRenewCollectionElementReplacement,
} from "@/lib/command";
import { scrapeSql } from "@/lib/scrapeSql";
import { reportError } from "@/lib/errors";
import {
  __resetRegisterCollectionElementDetailsForTest,
  mapRowToElementDetail,
  REPLACEMENT_DETAIL_HEARTBEAT_INTERVAL_MS,
  registerCollectionElementDetails,
  registerCollectionElementDetailsForStartup,
} from "./registerCollectionElementDetails";

vi.mock("@/lib/command", () => ({
  commandCreateElementDetails: vi.fn(),
  commandGetNotRegisterdDetailElementIds: vi.fn(),
  commandRenewCollectionElementReplacement: vi.fn(),
}));

vi.mock("@/lib/scrapeSql", () => ({
  scrapeSql: vi.fn(),
}));

vi.mock("@/lib/errors", () => ({
  reportError: vi.fn(),
}));

describe("registerCollectionElementDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRegisterCollectionElementDetailsForTest();
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockResolvedValue([]);
    vi.mocked(scrapeSql).mockResolvedValue([]);
    vi.mocked(commandCreateElementDetails).mockResolvedValue(undefined);
    vi.mocked(commandRenewCollectionElementReplacement).mockResolvedValue(undefined);
  });

  it("maps rows to element details", () => {
    const row = [
      "12345",
      "test game ruby",
      "2023-10-27",
      "t",
      "Test Brand",
      "test brand ruby",
    ];

    const result = mapRowToElementDetail(row);

    expect(result).toEqual({
      collectionElementId: 12345,
      gamenameRuby: "test game ruby",
      sellday: "2023-10-27",
      isNukige: true,
      brandname: "Test Brand",
      brandnameRuby: "test brand ruby",
    });
  });

  it("handles non-nukige flag correctly", () => {
    const row = ["123", "ruby", "2023-01-01", "f", "Brand", "Ruby"];
    const result = mapRowToElementDetail(row);
    expect(result.isNukige).toBe(false);

    const rowEmpty = ["124", "ruby", "2023-01-01", "", "Brand", "Ruby"];
    const resultEmpty = mapRowToElementDetail(rowEmpty);
    expect(resultEmpty.isNukige).toBe(false);
  });

  it("handles numeric string conversion for ID", () => {
    const row = ["007", "ruby", "2023-01-01", "t", "Brand", "Ruby"];
    const result = mapRowToElementDetail(row);
    expect(result.collectionElementId).toBe(7);
  });

  it("deduplicates concurrent registration runs", async () => {
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockResolvedValue([
      123,
      124,
    ]);
    vi.mocked(scrapeSql).mockResolvedValue([
      ["123", "ruby1", "2023-01-01", "t", "Brand1", "BrandRuby1"],
      ["124", "ruby2", "2023-01-02", "f", "Brand2", "BrandRuby2"],
    ]);

    await Promise.all([
      registerCollectionElementDetails(),
      registerCollectionElementDetails(),
      registerCollectionElementDetails(),
    ]);

    expect(commandGetNotRegisterdDetailElementIds).toHaveBeenCalledTimes(1);
    expect(scrapeSql).toHaveBeenCalledTimes(1);
    expect(scrapeSql).toHaveBeenCalledWith(
      expect.stringContaining("123, 124"),
      6,
    );
    expect(commandCreateElementDetails).toHaveBeenCalledTimes(1);
    expect(commandCreateElementDetails).toHaveBeenCalledWith([
      {
        collectionElementId: 123,
        gamenameRuby: "ruby1",
        sellday: "2023-01-01",
        isNukige: true,
        brandname: "Brand1",
        brandnameRuby: "BrandRuby1",
      },
      {
        collectionElementId: 124,
        gamenameRuby: "ruby2",
        sellday: "2023-01-02",
        isNukige: false,
        brandname: "Brand2",
        brandnameRuby: "BrandRuby2",
      },
    ]);
  });

  it("does not scrape when there are no missing detail IDs", async () => {
    await expect(registerCollectionElementDetailsForStartup()).resolves.toBe(false);

    expect(commandGetNotRegisterdDetailElementIds).toHaveBeenCalledTimes(1);
    expect(scrapeSql).not.toHaveBeenCalled();
    expect(commandCreateElementDetails).not.toHaveBeenCalled();
  });

  it("keeps replacement detail writes under the replacement owner", async () => {
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockResolvedValue([
      123,
      124,
    ]);
    vi.mocked(scrapeSql).mockResolvedValue([
      ["123", "ruby", "2023-01-01", "f", "Brand", "BrandRuby"],
    ]);

    await registerCollectionElementDetails({
      operationId: "replacement-operation",
      targetId: 123,
    });

    expect(scrapeSql).toHaveBeenCalledWith(
      expect.stringContaining("IN (123)"),
      6,
    );
    expect(scrapeSql).not.toHaveBeenCalledWith(
      expect.stringContaining("124"),
      6,
    );
    expect(commandCreateElementDetails).toHaveBeenCalledWith(
      [
        {
          collectionElementId: 123,
          gamenameRuby: "ruby",
          sellday: "2023-01-01",
          isNukige: false,
          brandname: "Brand",
          brandnameRuby: "BrandRuby",
        },
      ],
      "replacement-operation",
    );
  });

  it("does not share a normal in-flight scrape with a replacement owner", async () => {
    const row = ["123", "ruby", "2023-01-01", "f", "Brand", "BrandRuby"];
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockResolvedValue([123]);
    let resolveNormal!: (rows: string[][]) => void;
    vi.mocked(scrapeSql)
      .mockImplementationOnce(
        () =>
          new Promise<string[][]>((resolve) => {
            resolveNormal = resolve;
          }),
      )
      .mockResolvedValueOnce([row]);

    const normal = registerCollectionElementDetails();
    await vi.waitFor(() => expect(scrapeSql).toHaveBeenCalledTimes(1));
    const replacement = registerCollectionElementDetails({
      operationId: "replacement-operation",
      targetId: 123,
    });

    await replacement;
    expect(commandCreateElementDetails).toHaveBeenCalledWith(
      [mapRowToElementDetail(row)],
      "replacement-operation",
    );

    resolveNormal([row]);
    await normal;
    expect(commandCreateElementDetails).toHaveBeenCalledWith([
      mapRowToElementDetail(row),
    ]);
    expect(commandCreateElementDetails).toHaveBeenCalledTimes(2);
  });

  it("renews the replacement lease while detail scraping is still pending", async () => {
    vi.useFakeTimers();
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockResolvedValue([123]);
    let resolveScrape!: (rows: string[][]) => void;
    vi.mocked(scrapeSql).mockImplementation(
      () =>
        new Promise<string[][]>((resolve) => {
          resolveScrape = resolve;
        }),
    );

    const registration = registerCollectionElementDetails({
      operationId: "replacement-operation",
      targetId: 123,
    });
    await vi.waitFor(() => expect(scrapeSql).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(REPLACEMENT_DETAIL_HEARTBEAT_INTERVAL_MS);

    expect(commandRenewCollectionElementReplacement).toHaveBeenCalledWith(
      "replacement-operation",
      123,
    );

    resolveScrape([
      ["123", "ruby", "2023-01-01", "f", "Brand", "BrandRuby"],
    ]);
    await registration;
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("allows a later retry after a failed run", async () => {
    vi.mocked(commandGetNotRegisterdDetailElementIds)
      .mockRejectedValueOnce(new Error("load failed"))
      .mockResolvedValueOnce([]);

    await expect(registerCollectionElementDetails()).rejects.toThrow(
      "load failed",
    );
    await registerCollectionElementDetails();

    expect(commandGetNotRegisterdDetailElementIds).toHaveBeenCalledTimes(2);
  });

  it("起動時の詳細補完失敗を非致命として報告する", async () => {
    const error = new Error("load failed");
    vi.mocked(commandGetNotRegisterdDetailElementIds).mockRejectedValue(error);

    await expect(
      registerCollectionElementDetailsForStartup(),
    ).resolves.toBeUndefined();

    expect(reportError).toHaveBeenCalledWith(
      "startup.collectionElementDetails",
      error,
    );
  });
});
