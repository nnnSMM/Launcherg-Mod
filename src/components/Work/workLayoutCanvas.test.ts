import { describe, expect, it, vi } from "vitest";
import {
  WORK_LAYOUT_MAX_OFFSCREEN_DIMENSION,
  WORK_LAYOUT_MAX_OFFSCREEN_PIXELS,
  computeWorkLayoutCanvasPlan,
  createAnimationFrameScheduler,
  createLatestImageLoader,
  ensureCanvasBackingStore,
  releaseCanvasBackingStores,
  type AnimationFrameDriver,
} from "./workLayoutCanvas";

describe("computeWorkLayoutCanvasPlan", () => {
  it("keeps the existing backing dimensions unchanged through 1440p", () => {
    const fullHd = computeWorkLayoutCanvasPlan(1920, 612);
    const wideQuadHd = computeWorkLayoutCanvasPlan(2560, 818);

    expect(fullHd).toMatchObject({
      scale: 1,
      tileBackingWidth: 1920,
      tileBackingHeight: 612,
      mosaicBackingWidth: 5760,
      mosaicBackingHeight: 1836,
    });
    expect(wideQuadHd).toMatchObject({
      scale: 1,
      tileBackingWidth: 2560,
      tileBackingHeight: 818,
      mosaicBackingWidth: 7680,
      mosaicBackingHeight: 2454,
    });
  });

  it("uses the same integer conversion as canvas attributes at normal sizes", () => {
    const plan = computeWorkLayoutCanvasPlan(1920, 612.75);

    expect(plan).toMatchObject({
      scale: 1,
      tileBackingHeight: 612,
      mosaicBackingHeight: 1838,
    });
  });

  it("bounds dangerous offscreen dimensions and pixels without changing composition ratios", () => {
    const plan = computeWorkLayoutCanvasPlan(3840, 1250);

    expect(plan).not.toBeNull();
    expect(plan!.scale).toBeLessThan(1);
    expect(plan!.mosaicBackingWidth).toBeLessThanOrEqual(
      WORK_LAYOUT_MAX_OFFSCREEN_DIMENSION,
    );
    expect(plan!.mosaicBackingHeight).toBeLessThanOrEqual(
      WORK_LAYOUT_MAX_OFFSCREEN_DIMENSION,
    );
    expect(plan!.totalOffscreenPixels).toBeLessThanOrEqual(
      WORK_LAYOUT_MAX_OFFSCREEN_PIXELS,
    );
    expect(plan!.tileDrawWidth / plan!.tileDrawHeight).toBeCloseTo(
      3840 / 1250,
      10,
    );
  });

  it("does not produce a plan for invalid dimensions", () => {
    expect(computeWorkLayoutCanvasPlan(0, 612)).toBeNull();
    expect(computeWorkLayoutCanvasPlan(1920, Number.NaN)).toBeNull();
    expect(
      computeWorkLayoutCanvasPlan(Number.POSITIVE_INFINITY, 612),
    ).toBeNull();
  });
});

describe("canvas backing-store lifecycle", () => {
  const createTrackedCanvas = (initialWidth = 0, initialHeight = 0) => {
    let width = initialWidth;
    let height = initialHeight;
    const widthSetter = vi.fn((value: number) => {
      width = value;
    });
    const heightSetter = vi.fn((value: number) => {
      height = value;
    });
    const canvas = {
      get width() {
        return width;
      },
      set width(value: number) {
        widthSetter(value);
      },
      get height() {
        return height;
      },
      set height(value: number) {
        heightSetter(value);
      },
    };

    return { canvas, widthSetter, heightSetter };
  };

  it("does not reassign width or height when dimensions are unchanged", () => {
    const { canvas, widthSetter, heightSetter } = createTrackedCanvas();

    expect(ensureCanvasBackingStore(canvas, 1920, 1080)).toBe(true);
    expect(ensureCanvasBackingStore(canvas, 1920, 1080)).toBe(false);

    expect(widthSetter).toHaveBeenCalledOnce();
    expect(heightSetter).toHaveBeenCalledOnce();
  });

  it("releases every retained backing store", () => {
    const first = createTrackedCanvas(1920, 1080);
    const second = createTrackedCanvas(5760, 1836);

    releaseCanvasBackingStores([first.canvas, null, second.canvas]);

    expect(first.canvas).toMatchObject({ width: 0, height: 0 });
    expect(second.canvas).toMatchObject({ width: 0, height: 0 });
  });
});

describe("createAnimationFrameScheduler", () => {
  it("coalesces requests and cancels pending work when disposed", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const driver: AnimationFrameDriver = {
      request: vi.fn((callback) => {
        const frameId = nextFrameId++;
        callbacks.set(frameId, callback);
        return frameId;
      }),
      cancel: vi.fn((frameId) => {
        callbacks.delete(frameId);
      }),
    };
    const render = vi.fn();
    const scheduler = createAnimationFrameScheduler(render, driver);

    scheduler.request();
    scheduler.request();
    scheduler.request();

    expect(driver.request).toHaveBeenCalledOnce();
    callbacks.get(1)?.(0);
    expect(render).toHaveBeenCalledOnce();

    scheduler.request();
    expect(driver.request).toHaveBeenCalledTimes(2);
    scheduler.dispose();

    expect(driver.cancel).toHaveBeenCalledWith(2);
    expect(render).toHaveBeenCalledOnce();
  });
});

describe("createLatestImageLoader", () => {
  it("cancels old loads and ignores stale or post-dispose completion", () => {
    const images: HTMLImageElement[] = [];
    const createImage = () => {
      const image = {
        src: "",
        onload: null,
        onerror: null,
      } as unknown as HTMLImageElement;
      images.push(image);
      return image;
    };
    const onLoad = vi.fn();
    const loader = createLatestImageLoader({ createImage, onLoad });

    loader.load("first.png");
    const staleLoad = images[0].onload;
    loader.load("second.png");

    expect(images[0].src).toBe("");
    expect(images[0].onload).toBeNull();
    staleLoad?.call(images[0], new Event("load"));
    expect(onLoad).not.toHaveBeenCalled();

    images[1].onload?.call(images[1], new Event("load"));
    expect(onLoad).toHaveBeenCalledOnce();
    expect(onLoad).toHaveBeenCalledWith(images[1], "second.png");

    loader.load("third.png");
    const postDisposeLoad = images[2].onload;
    loader.dispose();

    expect(images[2].src).toBe("");
    postDisposeLoad?.call(images[2], new Event("load"));
    expect(onLoad).toHaveBeenCalledOnce();
  });
});
