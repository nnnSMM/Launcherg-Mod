import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import ScreenshotFilmstrip from "./ScreenshotFilmstrip.svelte";

const convert = vi.hoisted(() => vi.fn((path: string) => path));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: convert }));
vi.mock("@/lib/command", () => ({ commandRepairScreenshotThumbnail: vi.fn() }));

it("1万枚でも全画面の画像列は見える範囲だけを読み、末尾や先頭へ移動できる", async () => {
  const screenshots = Array.from({ length: 10000 }, (_, id) => ({
    id, gameId: 1, filename: id + ".png", thumbnailFilename: id + ".jpg",
    createdAt: "", orderIndex: id,
  }));
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(960);
  const component = new ScreenshotFilmstrip({
    target: document.body, props: { screenshots, currentIndex: 9999, visible: false },
  });
  try {
    await tick();
    expect(convert).not.toHaveBeenCalled();
    component.$set({ visible: true });
    await tick();
    const selected = () => document.querySelector('[aria-current="true"] img')?.getAttribute("src");
    expect(selected()).toBe("9999.jpg");
    expect(convert.mock.calls.length).toBeLessThan(16);
    component.$set({ currentIndex: 0 });
    await tick();
    expect(selected()).toBe("0.jpg");
    const viewport = document.querySelector<HTMLDivElement>(".viewport")!;
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 6000, cancelable: true }));
    viewport.dispatchEvent(new Event("scroll"));
    await tick();
    expect(document.querySelector('[aria-label="51枚目を表示"]')).toBeTruthy();
    expect(document.querySelectorAll("button").length).toBeLessThan(16);
    component.$set({ visible: false });
    await tick();
    expect(document.querySelectorAll("img")).toHaveLength(0);
  } finally {
    component.$destroy();
    width.mockRestore();
  }
});
