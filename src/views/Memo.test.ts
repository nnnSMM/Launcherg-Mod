import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import Memo from "./Memo.svelte";
import { memo, receiveMemoStorage } from "@/store/memoState";
import memoSource from "./Memo.svelte?raw";

vi.mock("@/store/sidebarCollectionElements", async () => {
  const { readable } = await import("svelte/store");
  return { sidebarCollectionElements: readable([{ id: 1, gamename: "作品名" }]) };
});
const screenshots = vi.hoisted(() => vi.fn());
vi.mock("@/lib/command", () => ({ commandUploadImage: vi.fn(), commandGetAllScreenshots: screenshots }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => "tauri-src://" + path }));
vi.mock("@/store/skyway", () => ({ skyWay: { syncMemo: vi.fn() } }));
vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));

describe("Memo initial presentation", () => {
  it("プレイ後にこの作品と全作品を切り替え、選んだ原画像だけを挿入する", async ({ onTestFinished }) => {
    const createRange = document.createRange.bind(document);
    const measure = vi.spyOn(document, "createRange").mockImplementation(() =>
      Object.assign(createRange(), {
        getBoundingClientRect: () => new DOMRect(),
        getClientRects: () => document.body.getClientRects(),
      }),
    );
    const proto = HTMLDialogElement.prototype;
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const original = Object.getOwnPropertyDescriptor(proto, "showModal");
    Object.defineProperty(proto, "showModal", {
      configurable: true, value(this: HTMLDialogElement) { this.open = true; },
    });
    const key = "smde_memo-1";
    onTestFinished(() => {
      if (original) Object.defineProperty(proto, "showModal", original);
      else Reflect.deleteProperty(proto, "showModal");
      focus.mockRestore();
      measure.mockRestore();
      localStorage.removeItem(key);
      memo.set([]);
    });
    const shot = { id: 1, gameId: 1, filename: "C:/game-memos/1/a.png", createdAt: "2026-01-01" };
    const filename = "C:/My Games (PC)/game-memos/2/b.png";
    screenshots.mockResolvedValueOnce([]).mockResolvedValueOnce([
      shot, { ...shot, id: 2, gameId: 2, filename, thumbnailFilename: "thumb.jpg" },
    ]);
    localStorage.setItem(key, "感想");
    const view = new Memo({ target: document.body, props: { params: { id: "1" } } });
    const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
    const cards = () => document.querySelectorAll<HTMLButtonElement>("dialog .screenshot-card");
    try {
      button("スクリーンショットを挿入").click();
      await vi.waitFor(() => expect(document.querySelector("dialog[open]")?.textContent).toContain("スクリーンショットがありません"));
      button("閉じる").click();
      await tick();
      expect(localStorage.getItem(key)).toBe("感想");
      button("スクリーンショットを挿入").click();
      await vi.waitFor(() => expect(cards()).toHaveLength(1));
      expect(cards()[0].querySelector("img")?.alt).toBe(shot.filename);
      document.querySelectorAll<HTMLButtonElement>("dialog button[aria-pressed]")[1].click();
      await tick();
      expect(cards()).toHaveLength(2);
      cards()[1].click();
      await tick();
      expect(document.querySelector("dialog")).toBeNull();
      expect(localStorage.getItem(key)).toBe(`感想\n![](<${filename}>)\n`);
      button("プレビュー").click();
      await vi.waitFor(() => expect(document.querySelector(".editor-preview-active img")?.getAttribute("src")).toBe("tauri-src://" + filename));
    } finally {
      view.$destroy();
    }
  });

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

  it("プレイメモと通常編集を往復しても破棄した画面が追記を上書きしない", async () => {
    const key = "smde_memo-42";
    const createRange = document.createRange.bind(document);
    const measure = vi.spyOn(document, "createRange").mockImplementation(() =>
      Object.assign(createRange(), {
        getBoundingClientRect: () => new DOMRect(),
        getClientRects: () => document.body.getClientRects(),
      }),
    );
    const open = () => new Memo({ target: document.body, props: { params: { id: "42" } } });
    const editor = () => document.querySelector<HTMLElement & {
      CodeMirror: { getValue(): string; setValue(value: string): void };
    }>(".CodeMirror")!.CodeMirror;
    vi.useFakeTimers();
    let view: Memo | undefined = open();
    try {
      localStorage.setItem(key, "A");
      receiveMemoStorage(new StorageEvent("storage", { key, newValue: "A" }));
      expect(editor().getValue()).toBe("A");
      editor().setValue("B");
      view.$destroy();
      expect(localStorage.getItem(key)).toBe("B");
      view = open();
      expect(editor().getValue()).toBe("B");
      localStorage.setItem(key, "C");
      receiveMemoStorage(new StorageEvent("storage", { key, newValue: "C" }));
      view.$destroy();
      view = undefined;
      localStorage.setItem(key, "CD");
      await vi.advanceTimersByTimeAsync(1100);
      expect(localStorage.getItem(key)).toBe("CD");
    } finally {
      view?.$destroy();
      vi.useRealTimers();
      measure.mockRestore();
      memo.set([]);
      localStorage.removeItem(key);
    }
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
