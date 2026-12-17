import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { autoImportProgress, finishAutoImportProgress } from "@/store/autoImportProgress";
import { commandCreateElementsInPc, commandGetDefaultImportDirs, commandGetStoreImportDirs } from "@/lib/command";
import { showInfoToast } from "@/lib/toast";
import ImportAutomatically from "./ImportAutomatically.svelte";

vi.mock("svelte", async () => ({
  ...await vi.importActual<typeof import("svelte")>("svelte"),
  onMount: (await import("svelte/internal")).onMount,
}));
vi.mock("@/lib/command", () => ({
  commandGetStoreImportDirs: vi.fn().mockResolvedValue([]),
  commandGetDefaultImportDirs: vi.fn().mockResolvedValue([]),
  commandCreateElementsInPc: vi.fn().mockResolvedValue([]),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/toast", () => ({ showInfoToast: vi.fn(), showErrorToast: vi.fn() }));
vi.mock("@/lib/registerCollectionElementDetails", () => ({ registerCollectionElementDetails: vi.fn() }));
vi.mock("@/store/sidebarCollectionElements", () => ({ sidebarCollectionElements: { refetch: vi.fn() } }));

describe("ImportAutomatically", () => {
  let component: ImportAutomatically | undefined;

  async function openDesktop() {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    component?.$destroy();
    component = new ImportAutomatically({ target: document.body, props: { isOpen: true } });
    await vi.waitFor(() => expect(group("Steam・DMM")).not.toBeNull());
  }

  const group = (label: string) => document.querySelector<HTMLElement>('.folder-group[aria-label="' + label + '"]')!;
  const start = () => document.querySelector<HTMLButtonElement>(".modal-actions button:last-child")!;

  beforeEach(() => {
    document.body.innerHTML = "";
    vi.mocked(commandGetDefaultImportDirs).mockReset().mockResolvedValue([]);
    vi.mocked(commandGetStoreImportDirs).mockReset().mockResolvedValue([]);
    localStorage.removeItem("auto-import-dir-paths");
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", true);
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  afterEach(() => {
    component?.$destroy();
    component = undefined;
    finishAutoImportProgress();
    vi.unstubAllGlobals();
    localStorage.removeItem("auto-import-dir-paths");
  });

  it("新しいストア候補は未選択にし、スタートメニューの解除を再表示後も維持する", async () => {
    for (let i = 0; i < 2; i++) {
      vi.mocked(commandGetDefaultImportDirs).mockResolvedValueOnce(["C:\\Users\\Programs", "C:\\Programs"]);
      vi.mocked(commandGetStoreImportDirs).mockResolvedValueOnce(["D:\\Game"]);
    }
    await openDesktop();
    await vi.waitFor(() => expect(document.body.textContent).toContain("指定済み 2件"));
    expect(group("Steam・DMM").textContent).toContain("0 / 1件");
    group("スタートメニュー").querySelector<HTMLButtonElement>(".actions button:last-child")!.click();
    await tick();
    expect(start().disabled).toBe(true);
    await openDesktop();
    expect(document.body.textContent).toContain("指定済み 0件");
    expect(start().disabled).toBe(true);
    group("スタートメニュー").querySelector<HTMLButtonElement>(".expand")!.click();
    await tick();
    group("スタートメニュー").querySelector("input")!.click();
    await tick();
    start().click();
    await vi.waitFor(() => expect(commandCreateElementsInPc).toHaveBeenCalledWith(["C:\\Users\\Programs"], true));
  });

  it("旧設定の多数の候補は折り畳み、検索結果とストア全体を手入力と別に解除できる", async () => {
    const dirs = Array.from({ length: 125 }, (_, i) => "D:\\Games\\Title" + i);
    const paths = ["E:\\Manual", ...dirs, "C:\\Programs"].map(path => ({ id: 1, path }));
    localStorage.setItem("auto-import-dir-paths", JSON.stringify(paths));
    localStorage.setItem("auto-import-presented-store-paths", JSON.stringify(dirs.map(path => path.toLowerCase())));
    for (let i = 0; i < 2; i++) {
      vi.mocked(commandGetDefaultImportDirs).mockResolvedValueOnce(["C:\\Programs"]);
      vi.mocked(commandGetStoreImportDirs).mockResolvedValueOnce([...dirs, "D:\\New", "\\\\?\\D:\\GAMES\\Title1"]);
    }
    await openDesktop();
    await vi.waitFor(() => expect(document.querySelectorAll("form input")).toHaveLength(1));
    expect(document.querySelector<HTMLInputElement>("form input")?.value).toBe("E:\\Manual");
    expect(document.body.textContent).toContain("指定済み 127件");
    const store = group("Steam・DMM");
    expect(store.textContent).toContain("125 / 126件");
    expect(store.querySelector("input")).toBeNull();
    store.querySelector<HTMLButtonElement>(".actions button:last-child")!.click();
    store.querySelector<HTMLButtonElement>(".expand")!.click();
    await tick();
    const search = store.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "title12";
    search.dispatchEvent(new Event("input"));
    await tick();
    expect(store.querySelectorAll("label")).toHaveLength(6);
    store.querySelector<HTMLButtonElement>(".actions button")!.click();
    await tick();
    expect(document.body.textContent).toContain("指定済み 8件");
    await openDesktop();
    await vi.waitFor(() => expect(group("Steam・DMM").textContent).toContain("6 / 126件"));
    group("Steam・DMM").querySelector<HTMLButtonElement>(".actions button:last-child")!.click();
    await tick();
    start().click();
    await vi.waitFor(() => expect(commandCreateElementsInPc).toHaveBeenCalledWith(["E:\\Manual", "C:\\Programs"], true));
  });

  it("同じフォルダーを重複スキャンせず、手入力と遅れて届く候補が競合しない", async () => {
    let finish!: (paths: string[]) => void;
    vi.mocked(commandGetDefaultImportDirs).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(commandGetStoreImportDirs).mockResolvedValueOnce(["\\\\?\\D:\\Steam\\Game"]);
    await openDesktop();
    const input = document.querySelector<HTMLInputElement>("form input")!;
    input.value = " D:/STEAM/game/ ";
    input.dispatchEvent(new Event("input"));
    finish(["C:\\Programs"]);
    await tick();
    await tick();
    group("Steam・DMM").querySelector<HTMLButtonElement>(".actions button")!.click();
    await tick();
    expect(document.body.textContent).toContain("指定済み 1件");
    start().click();
    await vi.waitFor(() => expect(commandCreateElementsInPc).toHaveBeenCalledWith(["D:/STEAM/game/"], true));
  });

  it("旧版のUNCの指定をストアに引き継ぎ、表示中の拡張パスでも絞り込める", async () => {
    const network = "\\\\?\\UNC\\server\\share\\game";
    const local = "\\\\?\\D:\\Games\\Title";
    localStorage.setItem("auto-import-dir-paths", JSON.stringify([{ id: 1, path: network }]));
    localStorage.setItem("auto-import-presented-store-paths", JSON.stringify(["unc\\server\\share\\game"]));
    vi.mocked(commandGetStoreImportDirs).mockResolvedValueOnce([
      network, local, ...Array.from({ length: 5 }, (_, i) => "D:\\Games\\" + i),
    ]);
    await openDesktop();
    const store = group("Steam・DMM");
    await vi.waitFor(() => expect(store.textContent).toContain("1 / 7件"));
    store.querySelector<HTMLButtonElement>(".expand")!.click();
    await tick();
    const search = store.querySelector<HTMLInputElement>("input[type=search]")!;
    for (const path of [network, local, "\\\\server\\share\\game"]) {
      search.value = path;
      search.dispatchEvent(new Event("input"));
      await tick();
      expect(store.querySelectorAll("label")).toHaveLength(1);
      expect(store.querySelector("label")?.textContent?.trim()).toBe(path === local ? local : network);
    }
    store.querySelector<HTMLButtonElement>(".actions button:last-child")!.click();
    await tick();
    expect(document.body.textContent).toContain("指定済み 0件");
    expect(start().disabled).toBe(true);
  });

  it("フォルダー選択では送信せず、行の追加・再利用・削除後は入力を続けられる", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    component = new ImportAutomatically({ target: document.body, props: { isOpen: true } });
    const form = document.querySelector("form")!;
    const add = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const first = form.querySelector("input")!;
    expect(first.getAttribute("aria-label")).toBe("フォルダーパス1");
    expect(form.querySelector<HTMLButtonElement>('[aria-label="フォルダー1を選択"]')?.type).toBe("button");
    first.value = "C:\\Games";
    first.dispatchEvent(new Event("input"));
    add.click();
    await tick();
    expect(form.querySelectorAll("input")).toHaveLength(2);
    expect(document.activeElement).toBe(form.querySelectorAll("input")[1]);
    add.focus();
    add.click();
    await tick();
    expect(form.querySelectorAll("input")).toHaveLength(2);
    expect(document.activeElement).toBe(form.querySelectorAll("input")[1]);
    form.querySelector<HTMLButtonElement>('[aria-label="フォルダーパス2を削除"]')!.click();
    await tick();
    expect(document.activeElement).toBe(first);
    form.querySelector<HTMLButtonElement>('[aria-label="フォルダーパス1を削除"]')!.click();
    await tick();
    expect(document.activeElement).toBe(add);
  });

  it("確認済みのスキップを切り替えられ、実行中は変更を止めて進捗を表示する", async () => {
    vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false);
    component = new ImportAutomatically({ target: document.body, props: { isOpen: true } });
    const skip = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(skip.labels?.[0].textContent).toContain("確認済みのファイルをスキップ");
    expect(skip.checked).toBe(true);
    skip.click();
    await tick();
    expect(skip.checked).toBe(false);
    autoImportProgress.set({ isRunning: true, message: "確認中", total: 10, processed: 4 });
    await tick();
    expect(skip.disabled).toBe(true);
    expect(document.querySelector("progress")?.position).toBe(0.4);
    finishAutoImportProgress();
    await tick();
    expect(skip.disabled).toBe(false);
    expect(document.querySelector("progress")).toBeNull();
  });

  it("デモはサンプルの検索と選択を記憶し、実ファイルと通常版の設定には触れない", async () => {
    const original = JSON.stringify([{ id: 0, path: "C:\\Private" }]);
    localStorage.setItem("auto-import-dir-paths", original);
    vi.mocked(commandGetDefaultImportDirs).mockResolvedValue(["C:\\Programs"]);
    vi.mocked(commandGetStoreImportDirs).mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => "D:\\Demo\\Title" + i),
    );
    const openDemo = async () => {
      component?.$destroy();
      component = new ImportAutomatically({ target: document.body, props: { isOpen: true } });
      await vi.waitFor(() => expect(group("Steam・DMM")?.textContent).toContain("/ 8件"));
    };
    await openDemo();
    expect(document.querySelector<HTMLInputElement>("form input")?.disabled).toBe(true);
    expect(document.querySelector<HTMLInputElement>("form input")?.value).toBe("");
    expect(document.querySelector<HTMLButtonElement>('[aria-label="フォルダー1を選択"]')?.disabled).toBe(true);
    group("スタートメニュー").querySelector<HTMLButtonElement>(".actions button:last-child")!.click();
    const store = group("Steam・DMM");
    store.querySelector<HTMLButtonElement>(".expand")!.click();
    await tick();
    expect(start().disabled).toBe(true);
    const search = store.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "Title7";
    search.dispatchEvent(new Event("input"));
    await tick();
    store.querySelector<HTMLButtonElement>(".actions button")!.click();
    await tick();
    start().click();
    expect(showInfoToast).toHaveBeenCalledWith(expect.stringContaining("1件"));
    expect(commandCreateElementsInPc).not.toHaveBeenCalled();
    await openDemo();
    expect(group("Steam・DMM").textContent).toContain("1 / 8件");
    expect(group("スタートメニュー").textContent).toContain("0 / 1件");
    expect(localStorage.getItem("auto-import-dir-paths")).toBe(original);
  });
});
