import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionElement } from "@/lib/types";

// The mock-core tests exercise integration and state reset behavior, not catalog
// completeness. Keep their matching input small; demoGameMatching.test.ts retains
// the repository's real-catalog contract coverage.
vi.mock("../../script/all_games.json", () => ({
  default: [
    {
      id: 4529,
      gamename: "サクラノ詩 -櫻の森の上を舞う-",
      thumbnailUrl: "",
    },
    {
      id: 11396,
      gamename: "サクラノ詩 春ノ雪",
      thumbnailUrl: "",
    },
    { id: 20178, gamename: "すみれ", thumbnailUrl: "" },
    {
      id: 27123,
      gamename: "pieces/渡り鳥のソムニウム",
      thumbnailUrl: "",
    },
    {
      id: 29016,
      gamename: "Summer Pockets REFLECTION BLUE",
      thumbnailUrl: "https://example.test/summer-pockets.jpg",
    },
  ],
}));

const originalReadAsDataUrl = Object.getOwnPropertyDescriptor(
  FileReader.prototype,
  "readAsDataURL",
);

describe("demo tauri core", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    Object.defineProperty(FileReader.prototype, "readAsDataURL", {
      configurable: true,
      value: function () {
        Object.defineProperty(this, "result", {
          configurable: true,
          value: "data:image/x-icon;base64,ZGVtby1pY29u",
        });
        this.onload?.({} as ProgressEvent<FileReader>);
      },
    });
  });

  afterEach(() => {
    if (originalReadAsDataUrl) {
      Object.defineProperty(
        FileReader.prototype,
        "readAsDataURL",
        originalReadAsDataUrl,
      );
    } else {
      delete (FileReader.prototype as Partial<FileReader>).readAsDataURL;
    }
    delete (window as Window & { showDirectoryPicker?: unknown })
      .showDirectoryPicker;
  });

  it("accepts pause and screenshot channels without native window events", async () => {
    const { Channel, invoke } = await import("@/mock/tauri-core");
    const pause = new Channel<boolean>();
    const screenshot = new Channel<string>();
    pause.onmessage = vi.fn();
    screenshot.onmessage = vi.fn();
    await invoke("connect_pause_indicator", { channel: pause });
    await invoke("connect_screenshot_notification", { channel: screenshot });
    expect(pause.onmessage).not.toHaveBeenCalled();
    expect(screenshot.onmessage).not.toHaveBeenCalled();
  });

  it("simulates a completed minute of play without inventing a running process", async () => {
    const { invoke } = await import("@/mock/tauri-core");
    const idle = {
      sessions: [], isTracking: false, isPaused: false, activeGameId: null, activeProcessId: null,
    };
    const [game] = await invoke<CollectionElement[]>("get_all_elements", {});
    expect(await invoke("get_tracking_state", {})).toMatchObject(idle);
    await invoke("play_game", { elementId: game.id });
    const [played] = await invoke<CollectionElement[]>("get_all_elements", {});
    expect(played.totalPlayTimeSeconds).toBe(game.totalPlayTimeSeconds + 60);
    expect(await invoke("get_tracking_state", {})).toMatchObject(idle);
  });

  it("手動の加算は累計だけを補正し、プレイ日時を変更しない", async () => {
    const { invoke } = await import("@/mock/tauri-core");
    const [before] = await invoke<CollectionElement[]>("get_all_elements", {});
    const { id, totalPlayTimeSeconds, firstPlayAt, lastPlayAt } = before;
    await invoke("adjust_untracked_play_time_seconds", { id, seconds: 60 });
    const after = (await invoke<CollectionElement[]>("get_all_elements", {})).find(game => game.id === id);
    expect(after?.totalPlayTimeSeconds).toBe(totalPlayTimeSeconds + 60);
    expect(after?.firstPlayAt).toBe(firstPlayAt);
    expect(after?.lastPlayAt).toBe(lastPlayAt);
  });

  it("自動追加には検索を試せる数のサンプル候補を用意し、実際のインストール先を使わない", async () => {
    const { invoke } = await import("@/mock/tauri-core");
    const menu = await invoke<string[]>("get_default_import_dirs");
    const stores = await invoke<string[]>("get_store_import_dirs");
    expect(menu).toHaveLength(2);
    expect(new Set(stores).size).toBeGreaterThan(6);
    expect(stores.every(path => path.startsWith("D:\\Demo\\Games\\"))).toBe(true);
  });

  it("adds a matched game from a folder path through the automatic import command", async () => {
    const { invoke } = await import("@/mock/tauri-core");

    const added = await invoke<string[]>("create_elements_in_pc", {
      exploreDirPaths: [
        "E:\\VisualNovel\\key\\Summer Pockets REFLECTION BLUE",
      ],
      useCache: true,
    });
    const elements = await invoke<CollectionElement[]>("get_all_elements", {});
    const imported = elements.find((element) => element.id === 29016);

    expect(added).toEqual(["Summer Pockets REFLECTION BLUE"]);
    expect(imported).toBeTruthy();
    expect(imported?.icon).toBe(imported?.thumbnail);
    expect(imported?.icon).not.toBe("images/dummy_thumbnail.svg");
  });

  it("does not treat a direct file path as an automatic import root", async () => {
    const { invoke } = await import("@/mock/tauri-core");

    const added = await invoke<string[]>("create_elements_in_pc", {
      exploreDirPaths: [
        "E:\\VisualNovel\\key\\Summer Pockets REFLECTION BLUE\\SiglusEngine.exe",
      ],
      useCache: true,
    });

    expect(added).toEqual([]);
  });

  it("serves deterministic daily play times for the demo heatmap", async () => {
    const { invoke } = await import("@/mock/tauri-core");

    const rows = await invoke<
      Array<{
        collectionElementId: number;
        playDate: string;
        playTimeSeconds: number;
      }>
    >("get_collection_element_daily_play_times", {
      collectionElementId: 27059,
    });

    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((row) => row.collectionElementId === 27059)).toBe(true);
    expect(rows.reduce((sum, row) => sum + row.playTimeSeconds, 0)).toBe(117360);

    const allRows = await invoke<typeof rows>(
      "get_all_collection_element_daily_play_times",
      {},
    );
    expect(allRows.length).toBeGreaterThan(rows.length);
    expect(allRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ collectionElementId: 27059 }),
      ]),
    );
  });

  it("uses an icon from the selected real folder when the browser exposes file contents", async () => {
    const makeFile = (content: string, name: string, type = "") =>
      Object.assign(new Blob([content], { type }), { name }) as File;
    const selectedDirectory = {
      kind: "directory",
      name: "Summer Pockets REFLECTION BLUE",
      entries: async function* () {
        const exeHandle = {
          kind: "file",
          name: "SiglusEngine.exe",
          getFile: async () => makeFile("MZ", "SiglusEngine.exe"),
        };
        const icoHandle = {
          kind: "file",
          name: "game.ico",
          getFile: async () => makeFile("ico", "game.ico", "image/x-icon"),
        };
        yield [
          "SiglusEngine.exe",
          exeHandle,
        ];
        yield ["game.ico", icoHandle];
      },
    };
    const demoWindow = window as Window & {
      showDirectoryPicker?: () => Promise<typeof selectedDirectory>;
    };
    demoWindow.showDirectoryPicker = async () => selectedDirectory;

    const { pickDemoDirectory } = await import("@/mock/demoBrowserFiles");
    const selectedPath = await pickDemoDirectory();
    const { invoke } = await import("@/mock/tauri-core");

    const added = await invoke<string[]>("create_elements_in_pc", {
      exploreDirPaths: [selectedPath],
      useCache: true,
    });
    const elements = await invoke<CollectionElement[]>("get_all_elements", {});
    const imported = elements.find((element) => element.id === 29016);

    expect(added).toEqual(["Summer Pockets REFLECTION BLUE"]);
    expect(imported?.icon).toBe("data:image/x-icon;base64,ZGVtby1pY29u");
    expect(imported?.icon).not.toBe(imported?.thumbnail);
  });

  it("previews folder matching without adding games to the collection", async () => {
    const { invoke } = await import("@/mock/tauri-core");
    const { listen } = await import("@/mock/tauri-event");
    let max = 0;
    let processed = 0;
    const unlisten = await listen("progresslive", (event) => {
      const payload = event.payload as { max?: number } | undefined;
      if (typeof payload?.max === "number") {
        max = payload.max;
      } else {
        processed += 1;
      }
    });

    const preview = await invoke<{
      scannedFileCount: number;
      matchedCount: number;
      results: Array<{ path: string; matched: { id: number; gamename: string } | null }>;
    }>("preview_demo_game_matching", {
      exploreDirPaths: [
        "E:\\VisualNovel\\key\\Summer Pockets REFLECTION BLUE",
      ],
    });
    unlisten();
    const elements = await invoke<CollectionElement[]>("get_all_elements", {});

    expect(preview.scannedFileCount).toBeGreaterThan(0);
    expect(max).toBe(preview.scannedFileCount);
    expect(processed).toBe(preview.scannedFileCount);
    expect(preview.matchedCount).toBe(1);
    expect(preview.results.filter((result) => result.matched?.id === 29016)).toHaveLength(1);
    expect(preview.results.find((result) => result.matched?.id === 29016)?.path).toMatch(/BGI\.exe$/);
    expect(elements.some((element) => element.id === 29016)).toBe(false);
  });

  it("hides review-only files in a folder that already has a high-confidence match", async () => {
    const makeFile = (content: string, name: string) =>
      Object.assign(new Blob([content]), { name }) as File;
    const selectedDirectory = {
      kind: "directory",
      name: "nekoneko",
      entries: async function* () {
        const sumireDirectory = {
          kind: "directory",
          name: "すみれ",
          entries: async function* () {
            yield [
              "すみれ.exe",
              {
                kind: "file",
                name: "すみれ.exe",
                getFile: async () => makeFile("MZ", "すみれ.exe"),
              },
            ];
            yield [
              "config.exe",
              {
                kind: "file",
                name: "config.exe",
                getFile: async () => makeFile("MZ", "config.exe"),
              },
            ];
          },
        };
        yield ["すみれ", sumireDirectory];
      },
    };
    const demoWindow = window as Window & {
      showDirectoryPicker?: () => Promise<typeof selectedDirectory>;
    };
    demoWindow.showDirectoryPicker = async () => selectedDirectory;

    const { pickDemoDirectory } = await import("@/mock/demoBrowserFiles");
    const selectedPath = await pickDemoDirectory();
    const { invoke } = await import("@/mock/tauri-core");
    const preview = await invoke<{
      matchedCount: number;
      results: Array<{ path: string; matched: { id: number } | null }>;
    }>("preview_demo_game_matching", {
      exploreDirPaths: selectedPath ? [selectedPath] : [],
    });

    expect(preview.matchedCount).toBe(1);
    expect(preview.results).toHaveLength(1);
    expect(preview.results[0]?.matched?.id).toBe(20178);
    expect(preview.results.some((result) => result.path.endsWith("config.exe"))).toBe(false);
  });
});
