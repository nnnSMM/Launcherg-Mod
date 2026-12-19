import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkByScrape } from "@/lib/scrapeWork";
import type { CollectionElement, Work } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  loadCollectionElements: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppLocalData: 15 },
  readFile: mocks.readFile,
}));

vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: {
    snapshot: mocks.loadCollectionElements,
  },
}));

vi.mock("@/lib/scrapeWork", () => ({
  getWorkByScrape: vi.fn(),
}));

const work = (id: number, description?: string): Work => ({
  id,
  name: `work-${id}`,
  brandId: 1,
  brandName: "brand",
  description,
  officialHomePage: "",
  sellday: "2026-01-01",
  imgUrl: "",
  statistics: {
    median: 0,
    average: 0,
    count: 0,
    playTime: "0",
  },
  creators: {
    illustrators: [],
    writers: [],
    voiceActors: [],
  },
  musics: [],
});

const collectionElement = (id: number): CollectionElement => ({
  id,
  gamename: `game-${id}`,
  gamenameRuby: "",
  brandname: "brand",
  brandnameRuby: "",
  sellday: "2026-01-01",
  isNukige: false,
  installAt: null,
  firstPlayAt: null,
  lastPlayAt: null,
  likeAt: null,
  playStatus: 0,
  totalPlayTimeSeconds: 0,
  registeredAt: "2026-01-01",
  exePath: "",
  lnkPath: "",
  icon: "",
  thumbnail: "",
  thumbnailWidth: null,
  thumbnailHeight: null,
  updatedAt: "2026-01-01",
});

const loadWorks = async () => (await import("./works")).works;

describe("works.ensureRegisteredStories", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.readFile.mockReset();
    localStorage.clear();
  });

  it("保存済みの説明文が揃っていれば起動時に再取得も全件書き戻しもしない", async () => {
    localStorage.setItem("works-cache", JSON.stringify({
      1: { value: work(1, "保存済み"), version: 8, createdAt: 1 },
    }));
    mocks.loadCollectionElements.mockResolvedValueOnce([collectionElement(1)]);
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const writes = vi.spyOn(Storage.prototype, "setItem");
    try {
      const works = await loadWorks();
      await works.ensureRegisteredStories();
      expect(getWorkByScrape).not.toHaveBeenCalled();
      expect(mocks.readFile).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalledWith("works-cache", expect.any(String));
    } finally {
      writes.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("起動後の20作品の補完はすぐに参照でき、全件の保存は5秒ごとにまとめる", async () => {
    vi.useFakeTimers();
    const writes = vi.spyOn(Storage.prototype, "setItem");
    const scrape = vi.mocked(getWorkByScrape);
    try {
      mocks.loadCollectionElements.mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, i) => collectionElement(i + 1)),
      );
      scrape.mockImplementation(async id => work(id, "補完済み"));
      const works = await loadWorks();
      const pending = works.ensureRegisteredStories();
      await vi.advanceTimersByTimeAsync(4_999);
      expect((await works.get(1)).description).toBe("補完済み");
      expect(scrape).toHaveBeenCalledTimes(10);
      expect(localStorage.getItem("works-cache")).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(Object.keys(JSON.parse(localStorage.getItem("works-cache")!))).toHaveLength(10);
      await vi.advanceTimersByTimeAsync(5_000);
      await pending;
      expect(scrape).toHaveBeenCalledTimes(20);
      expect(writes.mock.calls.filter(([key]) => key === "works-cache")).toHaveLength(2);
      expect(Object.keys(JSON.parse(localStorage.getItem("works-cache")!))).toHaveLength(20);
    } finally {
      scrape.mockReset();
      writes.mockRestore();
      vi.useRealTimers();
    }
  });

  it("ページ離脱・詳細取得の合流・補完完了時に未保存分だけを書き出す", async () => {
    vi.useFakeTimers();
    const writes = vi.spyOn(Storage.prototype, "setItem");
    try {
      mocks.loadCollectionElements.mockResolvedValueOnce([1, 2, 3].map(collectionElement));
      let resolve!: (w: Work) => void;
      vi.mocked(getWorkByScrape)
        .mockResolvedValueOnce(work(1, "補完"))
        .mockReturnValueOnce(new Promise(done => { resolve = done; }))
        .mockResolvedValueOnce(work(3, "最後"));
      const works = await loadWorks();
      const pending = works.ensureRegisteredStories();
      await vi.advanceTimersByTimeAsync(500);
      window.dispatchEvent(new Event("pagehide"));
      expect(JSON.parse(localStorage.getItem("works-cache")!)[1].value.description).toBe("補完");
      const detail = works.get(2);
      resolve(work(2, "詳細"));
      await detail;
      expect(JSON.parse(localStorage.getItem("works-cache")!)[2].value.description).toBe("詳細");
      await vi.advanceTimersByTimeAsync(1_000);
      await pending;
      expect(JSON.parse(localStorage.getItem("works-cache")!)[3].value.description).toBe("最後");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getWorkByScrape).toHaveBeenCalledTimes(3);
      expect(writes.mock.calls.filter(([key]) => key === "works-cache")).toHaveLength(3);
    } finally {
      writes.mockRestore();
      vi.useRealTimers();
    }
  });

  it("再取得で作品名が変わったときは新しい作品名に一致する本文を復元する", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    try {
      localStorage.setItem("works-cache", JSON.stringify({
        1: { version: 8, createdAt: 0, value: { ...work(1, "古い本文"), name: "旧作品名" } },
      }));
      mocks.readFile.mockResolvedValueOnce(new TextEncoder().encode(JSON.stringify({
        1: work(1, "復元した本文"),
      })));
      vi.mocked(getWorkByScrape).mockResolvedValueOnce(work(1));
      const works = await loadWorks();
      expect((await works.get(1)).description).toBe("復元した本文");
      expect(JSON.parse(localStorage.getItem("works-cache")!)[1].value.description).toBe("復元した本文");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("同じID・作品名・ブランドの説明文だけを復元し、既存の本文と更新時刻を保つ", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const createdAt = Date.now() - 500;
    const saved = (value: Work) => ({ version: 8, createdAt, value });
    localStorage.setItem("works-cache", JSON.stringify({
      1: saved(work(1, " ")), 2: saved(work(2, "現在の本文")),
      3: saved(work(3)), 4: saved(work(4)),
    }));
    mocks.readFile.mockResolvedValueOnce(new TextEncoder().encode(JSON.stringify({
      1: work(1, "以前の本文"), 2: work(2, "古い本文"),
      3: { ...work(3, "別の作品"), name: "別タイトル" },
      4: { ...work(4, "別の作品"), brandName: "別ブランド" },
    })));
    const works = await loadWorks();
    expect((await works.get(1)).description).toBe("以前の本文");
    expect(mocks.readFile).toHaveBeenCalledWith("work-stories-v8.json", {baseDir: 15});
    expect(getWorkByScrape).not.toHaveBeenCalled();
    const cache = JSON.parse(localStorage.getItem("works-cache")!);
    expect(cache[1].createdAt).toBe(createdAt);
    expect(cache[2].value.description).toBe("現在の本文");
    expect(cache[3].value.description).toBeUndefined();
    expect(cache[4].value.description).toBeUndefined();
  });

  it("更新が空や通信失敗でも別作品を含む前回の説明文を失わない", async () => {
    const saved = (id: number) => ({version: 8, createdAt: 0, value: work(id, "前回の本文")});
    localStorage.setItem("works-cache", JSON.stringify({1: saved(1), 2: saved(2), 3: saved(3), 4: saved(4)}));
    vi.mocked(getWorkByScrape)
      .mockResolvedValueOnce({...work(1), imgUrl: "updated"})
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({...work(3), name: ""})
      .mockResolvedValueOnce({...work(4), brandName: ""});
    const works = await loadWorks();
    expect(await works.get(1)).toMatchObject({description: "前回の本文", imgUrl: "updated"});
    expect((await works.get(2)).description).toBe("前回の本文");
    expect((await works.get(3)).description).toBe("前回の本文");
    expect((await works.get(4)).description).toBe("前回の本文");
  });

  it("期限内でも本文がなければ取得し直し、同時に開いた場合の通信をまとめる", async () => {
    localStorage.setItem("works-cache", JSON.stringify({
      1: {version: 8, createdAt: Date.now(), value: work(1)},
    }));
    vi.mocked(getWorkByScrape).mockResolvedValueOnce(work(1, "新しい本文"));
    const works = await loadWorks();
    const results = await Promise.all([works.get(1), works.get(1)]);
    expect(results.map(w => w.description)).toEqual(["新しい本文", "新しい本文"]);
    expect(getWorkByScrape).toHaveBeenCalledOnce();
  });

  it("初めて開く登録作品も外部取得を待たずに表示し、後から詳細を受け取る", async () => {
    let resolve!: (work: Work) => void;
    vi.mocked(getWorkByScrape).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const works = await loadWorks();
    const update = vi.fn();
    const first = await works.get(7, update, collectionElement(7));
    expect(first).toMatchObject({ id: 7, name: "game-7", detailStatus: "loading" });
    expect(localStorage.getItem("works-cache")).toBeNull();
    expect(update).not.toHaveBeenCalled();
    resolve(work(7, "story"));
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(work(7, "story")));
    expect(await works.get(7)).toEqual(work(7, "story"));
    expect(getWorkByScrape).toHaveBeenCalledOnce();
  });

  it.each(["通信失敗", "作品名が空のページ"])("%sでも登録情報を保ち、次の訪問で再取得する", async (failure) => {
    const scrape = vi.mocked(getWorkByScrape);
    if (failure === "通信失敗") scrape.mockRejectedValueOnce(new Error("offline"));
    else scrape.mockResolvedValueOnce({ ...work(7), name: "  ", sellday: "2030-01-01" });
    scrape.mockResolvedValueOnce(work(7, "story"));
    const works = await loadWorks();
    const update = vi.fn();
    await works.get(7, update, collectionElement(7));
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({
      name: "game-7", detailStatus: "unavailable",
    })));
    expect(localStorage.getItem("works-cache")).toBeNull();
    expect(await works.get(7)).toEqual(work(7, "story"));
  });

  it("本文の再取得を待たずに作品を開き、取得できた本文を後で通知する", async () => {
    localStorage.setItem("works-cache", JSON.stringify({
      1: {version: 8, createdAt: Date.now(), value: work(1)},
    }));
    let resolve!: (w: Work) => void;
    const response = new Promise<Work>(done => { resolve = done; });
    vi.mocked(getWorkByScrape).mockReturnValueOnce(response);
    const works = await loadWorks();
    const update = vi.fn();
    expect(await works.get(1, update)).toEqual(work(1));
    expect(update).not.toHaveBeenCalled();
    resolve(work(1, "復元した本文"));
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(work(1, "復元した本文")));
    expect((await works.get(1)).description).toBe("復元した本文");
    expect(getWorkByScrape).toHaveBeenCalledOnce();
  });

  it("fetches stories only for registered works missing a cached description", async () => {
    localStorage.setItem(
      "works-cache",
      JSON.stringify({
        1: { value: work(1, "cached story"), createdAt: Date.now(), version: 8 },
        2: { value: work(2), createdAt: Date.now(), version: 8 },
        3: { value: work(3), createdAt: Date.now(), version: 8 },
      })
    );
    mocks.loadCollectionElements.mockResolvedValue([
      collectionElement(1),
      collectionElement(2),
    ]);
    vi.mocked(getWorkByScrape).mockResolvedValue(work(2, "fetched story"));

    const works = await loadWorks();
    await works.ensureRegisteredStories();

    expect(mocks.loadCollectionElements).toHaveBeenCalledOnce();
    expect(getWorkByScrape).toHaveBeenCalledTimes(1);
    expect(getWorkByScrape).toHaveBeenCalledWith(2);
    expect(await works.get(2)).toMatchObject({ description: "fetched story" });
  });
});
