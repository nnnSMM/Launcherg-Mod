import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { autoImportProgress, finishAutoImportProgress } from "@/store/autoImportProgress";
import ImportAutomatically from "./ImportAutomatically.svelte";

vi.mock("@/lib/command", () => ({
  commandGetStoreImportDirs: vi.fn().mockResolvedValue([]),
  commandGetDefaultImportDirs: vi.fn().mockResolvedValue([]),
}));

describe("ImportAutomatically", () => {
  let component: ImportAutomatically | undefined;

  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.removeItem("auto-import-dir-paths");
    vi.stubEnv("BASE_URL", "./");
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
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.removeItem("auto-import-dir-paths");
  });

  it("フォルダー選択では送信せず、行の追加・再利用・削除後は入力を続けられる", async () => {
    vi.stubEnv("BASE_URL", "/");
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
    vi.stubEnv("BASE_URL", "/");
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

  it("デモビルドの時も通常ビルドと同じUIが表示され、各入力やボタンが非活性になっていること", async () => {
    const target = document.body;
    component = new ImportAutomatically({
      target,
      props: {
        isOpen: true,
      },
    });

    // 警告メッセージが表示されず、通常フォームが表示されることを確認
    const heading = target.querySelector(".text-h4")?.textContent;
    expect(heading).toContain("自動追加するフォルダ");

    const inputPath = target.querySelector('input[placeholder*="Program Files"]') as HTMLInputElement;
    expect(inputPath).not.toBeNull();

    // 以下のテストは実装前（未実装）のため失敗するはず (Red)
    expect(inputPath.disabled).toBe(true);
    expect(inputPath.value).toBe("C:\\Program Files (x86)\\demo-games");
  });
});
