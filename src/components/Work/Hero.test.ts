import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { getCollectionElementSeed } from "@/mock/demoCatalog";
import Hero from "./Hero.svelte";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  convertFileSrc: (src: string) => src,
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
    const first = requests.at(-1)!;
    hero.$set({ element: { ...element, thumbnail: "new.png" } });
    await tick();
    const second = requests.at(-1)!;
    Object.defineProperties(second, { naturalWidth: { value: 400 }, naturalHeight: { value: 600 } });
    second.dispatchEvent(new Event("load"));
    await tick();
    await tick();
    expect(root.classList.contains("cover-framed")).toBe(true);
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
    expect(root.querySelector("h1")?.textContent?.trim()).toBe(element.gamename);
  } finally {
    hero.$destroy();
  }
});
