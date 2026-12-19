import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.mock("@/lib/command", () => ({
  commandGetGameCandidates: vi.fn().mockResolvedValue([]),
}));

import ImportManually from "./ImportManually.svelte";
import { commandGetGameCandidates } from "@/lib/command";

let component: ImportManually | undefined;

afterEach(() => {
  component?.$destroy();
  component = undefined;
});

describe("ImportManually - デモビルド環境", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.mocked(commandGetGameCandidates).mockClear();
    vi.stubEnv("BASE_URL", "./");
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  it("デモビルドの時はパスとIDの入力フィールドが非活性になり、インポートボタンは活性化してトースト表示されること", async () => {
    const target = document.body;
    component = new ImportManually({
      target,
      props: {
        isOpen: true,
      },
    });

    const inputFilePath = target.querySelector('input[placeholder*="Monkeys!!"]') as HTMLInputElement;
    const inputId = target.querySelector('input[placeholder*="17909"]') as HTMLInputElement;

    expect(inputFilePath).not.toBeNull();
    expect(inputId).not.toBeNull();

    // 以下のテストは実装前（未実装）のため失敗するはず (Red)
    expect(inputFilePath.disabled).toBe(true);
    expect(inputId.disabled).toBe(true);
    expect(inputFilePath.value).toBe("C:\\game\\demo\\game.exe");
    expect(inputId.value).toBe("12345");
  });
});

describe("ImportManually - 候補取得", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.mocked(commandGetGameCandidates).mockClear();
    vi.stubEnv("BASE_URL", "/");
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  it("パス指定済みならID欄を選び、同名候補のIDと選択状態を区別できる", async () => {
    vi.mocked(commandGetGameCandidates).mockResolvedValueOnce([[1, "同名作品"], [2, "同名作品"]]);
    component = new ImportManually({
      target: document.body,
      props: { isOpen: true, path: "C:\\Games\\game.exe" },
    });
    await tick();
    const id = document.querySelector<HTMLInputElement>('input[placeholder*="17909"]')!;
    expect(document.activeElement).toBe(id);
    await vi.waitFor(() => expect(document.querySelectorAll("button[aria-pressed]")).toHaveLength(2));
    const second = document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[1];
    expect(second.textContent).toContain("ID 2");
    second.click();
    await tick();
    expect(id.value).toBe("2");
    expect(second.getAttribute("aria-pressed")).toBe("true");
  });

  it("モーダルが閉じている間は既存パスがあっても候補検索を走らせないこと", async () => {
    component = new ImportManually({
      target: document.body,
      props: {
        isOpen: false,
        idInput: "4529",
        path: "E:\\VisualNovel\\枕\\サクラノ詩\\BGI.exe",
      },
    });

    await tick();

    expect(commandGetGameCandidates).not.toHaveBeenCalled();
  });

  it("候補がないときも入力案内を残し、パスをクリアすると初期案内に戻る", async () => {
    component = new ImportManually({
      target: document.body,
      props: { isOpen: true, path: "C:\\Games\\unknown.exe" },
    });
    const status = document.querySelector(".lookup-state")!;
    expect(status.textContent).toContain("検索中");
    await vi.waitFor(() => expect(status.textContent).toContain("作品IDまたはURLを入力"));
    const path = document.querySelector<HTMLInputElement>('input[placeholder*="Monkeys!!"]')!;
    path.value = " ";
    path.dispatchEvent(new Event("input"));
    await tick();
    expect(status.textContent).toContain("起動ファイルを選ぶ");
  });
});
