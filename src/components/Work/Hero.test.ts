import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { WORK_COVER, WORK_PALETTE, createCoverPreload, paletteFromPixels, type WorkPalette } from "./workPalette";
import { getCollectionElementSeed, getWorkById } from "@/mock/demoCatalog";
import Hero from "./Hero.svelte";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  convertFileSrc: (src: string) => src,
}));

vi.mock("@/store/seiya", () => ({ seiya: { getUrl: async () => "" } }));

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
  vi.restoreAllMocks();
  vi.useRealTimers();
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

it("表紙を右クリックしたときは親のクリック無効化を解除して画像選択を開く", async () => {
  const element = getCollectionElementSeed(39837)!;
  cover.open.mockClear().mockResolvedValueOnce(null);
  const hero = new Hero({ target: document.body, props: { element } });
  try {
    document.querySelector(".work-hero-cover")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await tick();
    const item = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(item.textContent).toContain("サムネイルを変更");
    const pointerOwner = item.closest(".pointer-events-auto, .pointer-events-none");
    expect(pointerOwner?.classList.contains("pointer-events-auto")).toBe(true);
    item.click();
    expect(cover.open).toHaveBeenCalledTimes(1);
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

function mockCoverSampling() {
  const requests: HTMLImageElement[] = [];
  vi.stubGlobal("Image", class {
    constructor() {
      const image = document.createElement("img");
      Object.defineProperties(image, { naturalWidth: { value: 720 }, naturalHeight: { value: 405 } });
      requests.push(image);
      return image;
    }
  });
  const pixels = vi.fn(() => ({ data: [190, 30, 84, 255] }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(), getImageData: pixels,
  } as unknown as CanvasRenderingContext2D);
  const palette = writable<WorkPalette | null | undefined>(null);
  return { requests, pixels, palette };
}

it.each([false, true])("初回は先読みした表紙から色を得てから操作部を表示する（待機をスキップ: %s）", async (skip) => {
  const { default: WorkLayout } = await import("./WorkLayout.svelte");
  const { requests, pixels } = mockCoverSampling();
  const work = getWorkById(20988)!;
  const element = { ...getCollectionElementSeed(work.id)!, thumbnail: "first-" + skip + ".png" };
  const preload = createCoverPreload();
  preload.start(element);
  expect(requests).toHaveLength(1);

  vi.useFakeTimers();
  const view = new WorkLayout({
    target: document.body,
    props: { work, element, sectioned: true },
    context: new Map([[WORK_COVER, preload]]),
  });
  try {
    await tick();
    const detail = document.querySelector<HTMLElement>(".session-work.w-full")!;
    const loading = document.querySelector('[aria-label="ゲーム画面を読み込み中"]')!;
    expect(requests).toHaveLength(1);
    expect(detail.style.display).toBe("none");
    expect(loading.querySelector("button")).toBeNull();
    await vi.advanceTimersByTimeAsync(3100);
    expect(detail.style.display).toBe("none");
    if (skip) {
      loading.querySelector("button")!.click();
      await tick();
      expect(detail.style.display).toBe("");
    }
    requests[0].dispatchEvent(new Event("load"));
    await tick();
    await tick();
    expect(loading.isConnected).toBe(false);
    expect(detail.style.display).toBe("");
    expect(pixels).toHaveBeenCalledOnce();
    expect(detail.style.getPropertyValue("--work-action")).toBe(paletteFromPixels(pixels.mock.results[0].value.data)!.action);
  } finally {
    view.$destroy();
  }
});

it("作品の配色を寸法測定から一度だけ取得し、遅れた結果と読めない表紙を無視する", async () => {
  const { requests, pixels, palette } = mockCoverSampling();
  const element = { ...getCollectionElementSeed(39837)!, thumbnail: "http://asset.localhost/test.png" };
  const hero = new Hero({
    target: document.body,
    props: { element, sessioned: true },
    context: new Map([[WORK_PALETTE, palette]]),
  });
  const finish = async (image: HTMLImageElement) => {
    image.dispatchEvent(new Event("load"));
    await tick();
    await tick();
  };
  try {
    expect(requests[0].crossOrigin).toBe("anonymous");
    hero.$set({ element: { ...element, updatedAt: "new" } });
    await tick();
    await finish(requests[1]);
    expect(get(palette)?.dark.r).toBeGreaterThan(get(palette)!.dark.g);
    await finish(requests[0]);
    hero.$set({ element: { ...element, updatedAt: "new", playStatus: 1 } });
    await tick();
    expect(pixels).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);

    const previous = get(palette);
    hero.$set({ element: { ...element, updatedAt: "unreadable" } });
    await tick();
    expect(get(palette)).toBe(previous);
    requests[2].dispatchEvent(new Event("error"));
    expect(requests[2].hasAttribute("crossorigin")).toBe(false);
    pixels.mockImplementationOnce(() => { throw new DOMException("tainted", "SecurityError"); });
    await finish(requests[2]);
    expect(get(palette)).toBeNull();
    expect(document.querySelector(".cover-wide [aria-label='カバー画像を拡大']")).not.toBeNull();

    hero.$set({ element: { ...element, thumbnail: "images/dummy_thumbnail.svg" } });
    await tick();
    await finish(requests[3]);
    expect(pixels).toHaveBeenCalledTimes(2);
    hero.$set({ element });
    await tick();
  } finally {
    hero.$destroy();
  }
  await finish(requests[4]);
  expect(pixels).toHaveBeenCalledTimes(2);
});

it("再訪時は最初から作品色を使い、同じパスの表紙も再確認して失敗時に色を残さない", async () => {
  const { requests, pixels, palette } = mockCoverSampling();
  const element = { ...getCollectionElementSeed(20988)!, thumbnail: "same.png" };
  const mount = () => new Hero({
    target: document.body,
    props: { element, sessioned: true },
    context: new Map([[WORK_PALETTE, palette]]),
  });
  const visit = async (initial: WorkPalette | undefined, event: "load" | "error") => {
    palette.set(null);
    const hero = mount();
    try {
      expect(get(palette)).toEqual(initial);
      requests.at(-1)!.dispatchEvent(new Event(event));
      await tick();
      await tick();
      return get(palette);
    } finally {
      hero.$destroy();
    }
  };

  const red = await visit(undefined, "load");
  expect(red!.dark.r).toBeGreaterThan(red!.dark.g);
  pixels.mockReturnValueOnce({ data: [30, 140, 70, 255] });
  const green = await visit(red!, "load");
  expect(green!.dark.g).toBeGreaterThan(green!.dark.r);
  expect(await visit(green!, "error")).toBeNull();
  expect(await visit(undefined, "error")).toBeNull();
});
