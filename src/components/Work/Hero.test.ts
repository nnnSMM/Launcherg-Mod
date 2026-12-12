import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { getCollectionElementSeed } from "@/mock/demoCatalog";
import Hero from "./Hero.svelte";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  convertFileSrc: (src: string) => src,
}));

const cover = vi.hoisted(() => ({
  open: vi.fn(),
  commandUpdateGameImage: vi.fn(),
  commandGetCollectionElement: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: cover.open }));
vi.mock("@/lib/command", async (original) => ({
  ...await original<typeof import("@/lib/command")>(),
  ...cover,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("表紙の差し替え後は実寸を使い、前の作品の遅い読み込みは無視する", async () => {
  const requests: HTMLImageElement[] = [];
  vi.stubGlobal("Image", class {
    constructor() {
      const img = document.createElement("img");
      requests.push(img);
      return img;
    }
  });
  const element = getCollectionElementSeed(39837)!;
  const hero = new Hero({ target: document.body, props: { element, sessioned: true } });
  try {
    const root = document.querySelector<HTMLElement>(".session-work-hero")!;
    expect(root.classList.contains("cover-framed")).toBe(false);
    expect(root.classList.contains("cover-wide")).toBe(true);
    const first = requests.at(-1)!;
    hero.$set({ element: { ...element, thumbnail: "new.png" } });
    await tick();
    const second = requests.at(-1)!;
    Object.defineProperties(second, { naturalWidth: { value: 400 }, naturalHeight: { value: 600 } });
    second.dispatchEvent(new Event("load"));
    await tick();
    await tick();
    expect(root.classList.contains("cover-framed")).toBe(true);
    expect(root.classList.contains("cover-wide")).toBe(false);
    expect(Number(root.style.getPropertyValue("--cover-ratio"))).toBeCloseTo(2 / 3);

    first.dispatchEvent(new Event("error"));
    await tick();
    await tick();
    expect(root.classList.contains("cover-missing")).toBe(false);
    expect(root.classList.contains("cover-framed")).toBe(true);

    hero.$set({ element: { ...element, thumbnail: "missing.png" } });
    await tick();
    requests.at(-1)!.dispatchEvent(new Event("error"));
    await tick();
    await tick();
    expect(root.classList.contains("cover-missing")).toBe(true);
    expect(root.classList.contains("cover-wide")).toBe(false);
    expect(root.querySelector('[aria-label="サムネイルを変更"]')).not.toBeNull();
    expect(root.querySelector('[aria-label="カバー画像を拡大"]')).toBeNull();
    expect(root.querySelector("h1")?.textContent?.trim()).toBe(element.gamename);
  } finally {
    hero.$destroy();
  }
});

it.each(["", "saved.png"])("画像の保存後は登録先を読み直し、同じパスでも再読み込みする (%s)", async (thumbnail) => {
  const measurement = document.createElement("img");
  vi.stubGlobal("Image", class {
    constructor() { return measurement; }
  });
  const element = { ...getCollectionElementSeed(39837)!, thumbnail, updatedAt: "old" };
  cover.open.mockResolvedValueOnce({ path: "source.png" });
  cover.commandGetCollectionElement.mockResolvedValueOnce({
    ...element, thumbnail: "saved.png", updatedAt: undefined,
  });
  const hero = new Hero({ target: document.body, props: { element, sessioned: true } });
  try {
    if (thumbnail) {
      measurement.dispatchEvent(new Event("error"));
    }
    await vi.waitFor(() => expect(document.querySelector('[aria-label="サムネイルを変更"]')).not.toBeNull());
    document.querySelector<HTMLElement>('[aria-label="サムネイルを変更"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".work-hero-cover img")?.getAttribute("src"))
      .toMatch(/^saved\.png\?v=\d{4}-/));
    expect(cover.commandUpdateGameImage).toHaveBeenCalledWith(element.id, "thumbnail", "source.png");
  } finally {
    hero.$destroy();
  }
});
