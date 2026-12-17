import { beforeEach, describe, expect, it, vi } from "vitest";
import { repairGameImagesForStartup } from "./repairGameImages";
import { commandGetPendingGameImages, commandRepairGameImages } from "./command";
import { scrapeAllGameCacheOnes } from "./scrapeAllGame";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import { reportError } from "./errors";

vi.mock("./command", () => ({
  commandGetPendingGameImages: vi.fn(),
  commandRepairGameImages: vi.fn(),
}));
vi.mock("./scrapeAllGame", () => ({ scrapeAllGameCacheOnes: vi.fn() }));
vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: { refetchImages: vi.fn() },
}));
vi.mock("./errors", () => ({ reportError: vi.fn() }));

describe("起動時のゲーム画像再取得", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sidebarCollectionElements.refetchImages).mockResolvedValue([]);
  });

  it("正常なライブラリでは通信も再描画もしない", async () => {
    vi.mocked(commandGetPendingGameImages).mockResolvedValue([]);
    await repairGameImagesForStartup();
    expect(scrapeAllGameCacheOnes).not.toHaveBeenCalled();
    expect(commandRepairGameImages).not.toHaveBeenCalled();
    expect(sidebarCollectionElements.refetchImages).not.toHaveBeenCalled();
  });

  it("サムネイルが必要なIDだけを照会し、順不同でも対象を照合する", async () => {
    vi.mocked(commandGetPendingGameImages).mockResolvedValue([
      { id: 1, thumbnail: true }, { id: 2, thumbnail: false }, { id: 3, thumbnail: true },
    ]);
    vi.mocked(scrapeAllGameCacheOnes).mockResolvedValue([
      { id: 3, gamename: "三", thumbnailUrl: "three" },
      { id: 4, gamename: "四", thumbnailUrl: "other" },
    ]);
    vi.mocked(commandRepairGameImages).mockResolvedValue(true);
    await repairGameImagesForStartup();
    expect(scrapeAllGameCacheOnes).toHaveBeenCalledWith([1, 3]);
    expect(commandRepairGameImages).toHaveBeenCalledWith(1, undefined);
    expect(commandRepairGameImages).toHaveBeenCalledWith(2, undefined);
    expect(commandRepairGameImages).toHaveBeenCalledWith(3, "three");
    expect(sidebarCollectionElements.refetchImages).toHaveBeenCalledOnce();
    expect(sidebarCollectionElements.refetchImages).toHaveBeenCalledWith(expect.arrayContaining([1, 2, 3]));
  });

  it("作品情報が取れない時や1件失敗した時も他の作品を最大2件ずつ処理する", async () => {
    vi.mocked(commandGetPendingGameImages).mockResolvedValue(
      Array.from({ length: 501 }, (_, id) => ({ id: id + 1, thumbnail: true })),
    );
    vi.mocked(scrapeAllGameCacheOnes).mockRejectedValue(new Error("offline"));
    let active = 0, peak = 0;
    vi.mocked(commandRepairGameImages).mockImplementation(async (id) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (id === 1) throw new Error("write error");
      return false;
    });
    await repairGameImagesForStartup();
    expect(scrapeAllGameCacheOnes).toHaveBeenCalledTimes(2);
    expect(commandRepairGameImages).toHaveBeenCalledTimes(501);
    expect(commandRepairGameImages).toHaveBeenCalledWith(501, undefined);
    expect(peak).toBe(2);
    expect(reportError).toHaveBeenCalledWith("startup.gameImages.repair", expect.any(Error));
    expect(sidebarCollectionElements.refetchImages).not.toHaveBeenCalled();
  });
});
