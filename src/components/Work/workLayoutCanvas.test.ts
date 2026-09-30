import { describe, expect, it, vi } from "vitest";
import {
  computeWorkLayoutCanvasPlan,
  createAnimationFrameScheduler,
  createLatestImageLoader,
  ensureCanvasBackingStore,
  hasStableWorkLayoutMeasurements,
  releaseCanvasBackingStores,
  WORK_LAYOUT_CANVAS_FILTER,
  type AnimationFrameDriver,
} from "./workLayoutCanvas";

describe("hasStableWorkLayoutMeasurements", () => {
  it("keeps the foreground hidden until every positioning measurement is ready", () => {
    expect(hasStableWorkLayoutMeasurements(900, 0, 500)).toBe(false);
    expect(hasStableWorkLayoutMeasurements(900, 540, 0)).toBe(false);
    expect(
      hasStableWorkLayoutMeasurements(900, 540, Number.NaN),
    ).toBe(false);
    expect(hasStableWorkLayoutMeasurements(900, 540, 720)).toBe(true);
  });
});

describe("computeWorkLayoutCanvasPlan", () => {
  it.each([
    {
      name: "fractional Full HD",
      width: 1920,
      height: 1080,
      tileHeight: 612.75,
    },
    {
      name: "3440-wide",
      width: 3440,
      height: 1440,
      tileHeight: 818.25,
    },
    {
      name: "4K",
      width: 3840,
      height: 2160,
      tileHeight: 1250.5,
    },
  ])(
    "keeps legacy backing and draw coordinates for $name",
    ({ width, height, tileHeight }) => {
      const plan = computeWorkLayoutCanvasPlan(
        width,
        height,
        tileHeight,
      );

      expect(plan).toEqual({
        tileWidth: width,
        tileHeight,
        tileBackingSize: [Math.floor(width), Math.floor(tileHeight)],
        mosaicBackingSize: [
          Math.floor(width * 3),
          Math.floor(tileHeight * 3),
        ],
        outputSourceRect: [
          width,
          2 * tileHeight,
          width,
          tileHeight,
        ],
        outputDestinationRect: [
          0,
          tileHeight,
          width,
          height - tileHeight,
        ],
      });
    },
  );

  it("keeps the legacy SVG filter value", () => {
    expect(WORK_LAYOUT_CANVAS_FILTER).toBe("url(#ink-water)");
  });

  it("does not produce a plan for invalid dimensions", () => {
    expect(computeWorkLayoutCanvasPlan(0, 1080, 612)).toBeNull();
    expect(
      computeWorkLayoutCanvasPlan(1920, 1080, Number.NaN),
    ).toBeNull();
    expect(
      computeWorkLayoutCanvasPlan(
        Number.POSITIVE_INFINITY,
        1080,
        612,
      ),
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

  it("does not reallocate retained canvases across repeated renders", () => {
    const main = createTrackedCanvas();
    const tile = createTrackedCanvas();
    const firstMosaic = createTrackedCanvas();
    const secondMosaic = createTrackedCanvas();
    const plan = computeWorkLayoutCanvasPlan(3840, 2160, 1250.5)!;

    for (let render = 0; render < 5; render += 1) {
      ensureCanvasBackingStore(main.canvas, 3840, 2160);
      ensureCanvasBackingStore(
        tile.canvas,
        plan.tileBackingSize[0],
        plan.tileBackingSize[1],
      );
      ensureCanvasBackingStore(
        firstMosaic.canvas,
        plan.mosaicBackingSize[0],
        plan.mosaicBackingSize[1],
      );
      ensureCanvasBackingStore(
        secondMosaic.canvas,
        plan.mosaicBackingSize[0],
        plan.mosaicBackingSize[1],
      );
    }

    for (const tracked of [main, tile, firstMosaic, secondMosaic]) {
      expect(tracked.widthSetter).toHaveBeenCalledOnce();
      expect(tracked.heightSetter).toHaveBeenCalledOnce();
    }
  });

  it("uses canvas attribute integer conversion before comparing sizes", () => {
    const tracked = createTrackedCanvas();

    expect(
      ensureCanvasBackingStore(tracked.canvas, 1920.75, 612.75),
    ).toBe(true);
    expect(tracked.canvas).toMatchObject({
      width: 1920,
      height: 612,
    });

    expect(
      ensureCanvasBackingStore(tracked.canvas, 1920.99, 612.99),
    ).toBe(false);
    expect(tracked.widthSetter).toHaveBeenCalledOnce();
    expect(tracked.heightSetter).toHaveBeenCalledOnce();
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
