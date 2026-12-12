import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import WorkLoading from "./WorkLoading.svelte";

const getAll = vi.hoisted(() => vi.fn());
vi.mock("@/lib/command", () => ({ commandGetAllElements: getAll }));
vi.mock("svelte-spa-router", async () => ({
  location: (await import("svelte/store")).readable("/works/1"),
}));

it("登録済みの寸法と最後のタブを使い、取得中に別の作品を開いても前の表紙枠と題名を残さない", async () => {
  getAll.mockResolvedValue([
    { id: 1, gamename: "縦長", thumbnail: "1.png", thumbnailWidth: 400, thumbnailHeight: 600 },
    { id: 2, gamename: "横長", thumbnail: "2.png", thumbnailWidth: 1800, thumbnailHeight: 900 },
    { id: 3, gamename: "表紙なし", thumbnail: " " },
  ]);
  localStorage.setItem("last_active_detail_page", "memo");
  const view = new WorkLoading({ target: document.body });
  const hero = () => document.querySelector<HTMLElement>(".session-work-hero")!;
  try {
    expect(getAll).not.toHaveBeenCalled();
    expect(hero().classList.contains("cover-wide")).toBe(true);
    expect(document.querySelector(".pending-tabs .current")?.textContent).toBe("メモ");
    await sidebarCollectionElements.load();
    await tick();
    expect(hero().classList.contains("cover-framed")).toBe(true);
    expect(Number(hero().style.getPropertyValue("--cover-ratio"))).toBeCloseTo(2 / 3);
    expect(hero().style.getPropertyValue("--cover-limit")).toBe("600px");
    expect(hero().textContent).toContain("縦長");
    view.$set({ params: { id: "2" } });
    await tick();
    expect(hero().classList.contains("cover-wide")).toBe(true);
    expect(hero().textContent).toContain("横長");
    view.$set({ params: { id: "3" } });
    await tick();
    expect(hero().classList.contains("cover-missing")).toBe(true);
    expect(hero().textContent).not.toContain("横長");
    expect(document.querySelector("button, a, img, [tabindex]")).toBeNull();
    expect(getAll).toHaveBeenCalledOnce();
  } finally {
    view.$destroy();
    localStorage.removeItem("last_active_detail_page");
  }
});
