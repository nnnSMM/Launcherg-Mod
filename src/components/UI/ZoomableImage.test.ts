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

  it("centers toolbar zoom on the visible image and restores the fit scale", async () => {
    const component = new ZoomableImage({ target: document.body, props: { src: "cover.png" } });
    try {
      await loadDisplayedImage(800, 400);
      const image = document.querySelector("img")!;
      const fit = image.style.transform;
      component.zoomBy(1.5);
      await tick();
      expect(image.style.transform).toContain("translate(-200px, 0px) scale(1.5)");
      component.resetZoom();
      await tick();
      expect(image.style.transform).toBe(fit);
      component.zoomBy(0.8);
      await tick();
      expect(image.style.transform).toBe(fit);
    } finally {
      component.$destroy();
    }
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

  it("does not let stale DOM events affect the replacement image", async () => {
    vi.useFakeTimers();
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "old.png", alt: "capture" },
    });
    const ready = vi.fn();
    component.$on("ready", ready);
    const oldDisplayedImage = document.querySelector("img")!;

    component.$set({ src: "new.png" });
    await tick();
    ControlledImage.instances[0].succeed();
    await settleImageLoad();

    const newDisplayedImage = document.querySelector("img")!;
    expect(newDisplayedImage).not.toBe(oldDisplayedImage);
    expect(newDisplayedImage.getAttribute("src")).toBe("new.png");
    expect(ready).toHaveBeenCalledOnce();

    Object.defineProperty(oldDisplayedImage, "naturalWidth", {
      configurable: true,
      value: 1920,
    });
    Object.defineProperty(oldDisplayedImage, "naturalHeight", {
      configurable: true,
      value: 1080,
    });
    oldDisplayedImage.dispatchEvent(new Event("load"));
    oldDisplayedImage.dispatchEvent(new Event("error"));
    await settleImageLoad();

    expect(document.querySelector("img")).toBe(newDisplayedImage);
    expect(ready).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(15_000);
    await tick();
    expect(document.body.textContent).toContain("画像を表示できません");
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

  it("keeps the deadline armed when an initial load has zero dimensions", async () => {
    vi.useFakeTimers();
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "zero-dimensions.png", alt: "capture" },
    });
    const ready = vi.fn();
    component.$on("ready", ready);

    document.querySelector("img")!.dispatchEvent(new Event("load"));
    await settleImageLoad();

    expect(ready).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("画像を表示できません");

    await vi.advanceTimersByTimeAsync(15_000);
    await tick();
    expect(document.body.textContent).toContain("画像を表示できません");
    expect(ready).toHaveBeenCalledOnce();
    component.$destroy();
  });

  it("falls back when the replacement DOM image errors", async () => {
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "working.png", alt: "capture" },
    });
    await loadDisplayedImage();

    component.$set({ src: "replacement.png" });
    await tick();
    ControlledImage.instances[0].succeed();
    await settleImageLoad();
    expect(document.querySelector("img")?.getAttribute("src")).toBe(
      "replacement.png",
    );

    document.querySelector("img")!.dispatchEvent(new Event("error"));
    await settleImageLoad();
    expect(document.body.textContent).toContain("画像を表示できません");
    expect(document.querySelector("img")).toBeNull();
    component.$destroy();
  });

  it("ignores stale DOM events after the source is cleared", async () => {
    vi.useFakeTimers();
    const component = new ZoomableImage({
      target: document.body,
      props: { src: "cleared.png", alt: "capture" },
    });
    const ready = vi.fn();
    component.$on("ready", ready);
    const clearedImage = document.querySelector("img")!;

    component.$set({ src: "" });
    await tick();
    clearedImage.dispatchEvent(new Event("load"));
    clearedImage.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(15_000);
    await tick();

    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).not.toContain("画像を表示できません");
    expect(ready).not.toHaveBeenCalled();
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
