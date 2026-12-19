import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import Memo from "./Memo.svelte";
import memoSource from "./Memo.svelte?raw";

vi.mock("@/store/sidebarCollectionElements", async () => {
  const { readable } = await import("svelte/store");
  return { sidebarCollectionElements: readable([{ id: 1, gamename: "作品名" }]) };
});
vi.mock("@/lib/command", () => ({ commandUploadImage: vi.fn(), commandSaveScreenshotByPid: vi.fn() }));
vi.mock("@/store/skyway", () => ({ skyWay: { syncMemo: vi.fn() } }));
vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));

describe("Memo initial presentation", () => {
  it("waits for game metadata before changing the background", () => {
    expect(memoSource).toContain("$: bgImage = currentElement");
    expect(memoSource).toMatch(/: null;\s+\$: if \(bgImage\)/);
  });

  it("does not steal focus when the editor is opened", () => {
    expect(memoSource).toContain("autofocus: false");
    expect(memoSource).not.toContain("autofocus: true");
  });

  it("recreates the editor when the route changes to another game", () => {
    expect(memoSource).toContain("{#key id}");
    expect(memoSource).toContain("{/key}");
  });

  it("本文を保持して分割とプレビューを切り替え、編集に戻れる", async ({ onTestFinished }) => {
    // JSDOM の Range に CodeMirror が使う寸法取得 API を補う。
    const createRange = document.createRange.bind(document);
    const measure = vi.spyOn(document, "createRange").mockImplementation(() =>
      Object.assign(createRange(), {
        getBoundingClientRect: () => new DOMRect(),
        getClientRects: () => document.body.getClientRects(),
      }),
    );
    onTestFinished(() => { measure.mockRestore(); });
    const body = "## 見出し\n\n次の目標";
    localStorage.setItem("smde_memo-1", body);
    const view = new Memo({ target: document.body, props: { params: { id: "1" } } });
    try {
      const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
      expect(button("編集").getAttribute("aria-pressed")).toBe("true");
      button("元に戻す").focus();
      button("元に戻す").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      expect(document.activeElement).toBe(button("やり直す"));
      button("分割").click();
      await vi.waitFor(() => expect(document.querySelector(".editor-preview-active-side h2")?.textContent).toBe("見出し"));
      expect(button("分割").getAttribute("aria-pressed")).toBe("true");
      button("プレビュー").click();
      await vi.waitFor(() => expect(document.querySelector(".editor-preview-active p")?.textContent).toBe("次の目標"));
      expect(button("プレビュー").getAttribute("aria-pressed")).toBe("true");
      button("編集").click();
      await vi.waitFor(() => expect(button("編集").getAttribute("aria-pressed")).toBe("true"));
      expect(document.querySelector(".CodeMirror-sided, .editor-preview-active")).toBeNull();
      expect(localStorage.getItem("smde_memo-1")).toBe(body);
      view.$set({ params: { id: "2" } });
      await tick();
      expect(document.querySelectorAll(".CodeMirror")).toHaveLength(1);
    } finally {
      view.$destroy();
    }
  });
});
