import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import ZoomableImage from "./ZoomableImage.svelte";

class ControlledImage {
  static instances: ControlledImage[] = [];

  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  private currentSrc = "";

  constructor() {
    ControlledImage.instances.push(this);
  }

  get src() {
    return this.currentSrc;
  }

  set src(value: string) {
    this.currentSrc = value;
  }

  succeed(width = 1920, height = 1080) {
    this.naturalWidth = width;
    this.naturalHeight = height;
    this.onload?.();
  }

  fail() {
    this.onerror?.();
  }
}

const settleImageLoad = async () => {
  await Promise.resolve();
  await tick();
};

const loadDisplayedImage = async (width = 1920, height = 1080) => {
  const image = document.querySelector("img");
  expect(image).not.toBeNull();
  Object.defineProperty(image, "naturalWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(image, "naturalHeight", {
    configurable: true,
    value: height,
  });
  image!.dispatchEvent(new Event("load"));
  await settleImageLoad();
};

describe("ZoomableImage preload ownership", () => {
  const OriginalImage = globalThis.Image;

  beforeEach(() => {
    ControlledImage.instances = [];
    globalThis.Image = ControlledImage as unknown as typeof Image;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.Image = OriginalImage;
  });

  it("keeps at most one pending preload while sources change rapidly", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "capture-0.png", alt: "capture" },
    });

    expect(document.querySelector("img")?.getAttribute("src")).toBe(
      "capture-0.png",
    );
    expect(ControlledImage.instances).toHaveLength(0);

    for (let index = 1; index <= 100; index += 1) {
      component.$set({ src: `capture-${index}.png` });
      await tick();

      const activeLoaders = ControlledImage.instances.filter(
        (image) => image.onload !== null || image.onerror !== null,
      );
      expect(activeLoaders).toHaveLength(1);
    }

    for (const staleImage of ControlledImage.instances.slice(0, -1)) {
      expect(staleImage.src).toBe("");
      expect(staleImage.onload).toBeNull();
      expect(staleImage.onerror).toBeNull();
    }

    ControlledImage.instances.at(-1)!.succeed();
    await settleImageLoad();
    expect(document.querySelector("img")?.getAttribute("src")).toBe(
      "capture-100.png",
    );
    component.$destroy();
  });

  it("keeps the last valid image when a replacement fails", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "working.png", alt: "capture" },
    });
    await loadDisplayedImage();

    component.$set({ src: "broken.png" });
    await tick();
    ControlledImage.instances[0].fail();
    await settleImageLoad();

    expect(document.querySelector("img")?.getAttribute("src")).toBe(
      "working.png",
    );
    expect(document.body.textContent).not.toContain("画像を表示できません");
    component.$destroy();
  });

  it("ignores a canceled load even if its old callback runs later", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "old.png", alt: "capture" },
    });
    await loadDisplayedImage();

    component.$set({ src: "middle.png" });
    await tick();
    const oldImage = ControlledImage.instances[0];
    const staleOnload = oldImage.onload;

    component.$set({ src: "new.png" });
    await tick();
    ControlledImage.instances[1].succeed();
    await settleImageLoad();
    staleOnload?.();
    await settleImageLoad();

    expect(document.querySelector("img")?.getAttribute("src")).toBe("new.png");
    component.$destroy();
  });

  it("shows a small fallback after the initial preload deadline", async () => {
    vi.useFakeTimers();
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "never-finishes.png", alt: "capture" },
    });

    await vi.advanceTimersByTimeAsync(15_000);
    await tick();

    expect(document.body.textContent).toContain("画像を表示できません");
    expect(document.querySelector("img")).toBeNull();
    expect(ControlledImage.instances).toHaveLength(0);
    component.$destroy();
  });

  it("cancels the pending loader when the component is destroyed", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "initial.png", alt: "capture" },
    });
    await loadDisplayedImage();
    component.$set({ src: "pending.png" });
    await tick();

    const pendingImage = ControlledImage.instances[0];
    const staleOnload = pendingImage.onload;

    component.$destroy();

    expect(pendingImage.src).toBe("");
    expect(pendingImage.onload).toBeNull();
    expect(pendingImage.onerror).toBeNull();
    staleOnload?.();
    await settleImageLoad();
    expect(document.body.childElementCount).toBe(0);
  });

  it("emits ready only after the initial DOM image loads", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "initial.png", alt: "capture" },
    });
    const ready = vi.fn();
    component.$on("ready", ready);

    await tick();
    expect(ready).not.toHaveBeenCalled();

    await loadDisplayedImage();
    expect(ready).toHaveBeenCalledOnce();
    component.$destroy();
  });

  it("reveals the failure fallback when the initial DOM image errors", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "broken.png", alt: "capture" },
    });
    const ready = vi.fn();
    component.$on("ready", ready);

    document.querySelector("img")!.dispatchEvent(new Event("error"));
    await settleImageLoad();

    expect(document.body.textContent).toContain("画像を表示できません");
    expect(ready).toHaveBeenCalledOnce();
    component.$destroy();
  });
});
