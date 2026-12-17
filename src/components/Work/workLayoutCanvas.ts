const MOSAIC_SCALE = 3;
export const WORK_LAYOUT_CANVAS_FILTER = "url(#ink-water)";

export const hasStableWorkLayoutMeasurements = (
  viewportHeight: number,
  heroHeight: number,
  renderedImageHeight: number,
) =>
  [viewportHeight, heroHeight, renderedImageHeight].every(
    (value) => Number.isFinite(value) && value > 0,
  );

export type WorkLayoutCanvasPlan = {
  tileWidth: number;
  tileHeight: number;
  tileBackingSize: [number, number];
  mosaicBackingSize: [number, number];
  outputSourceRect: [number, number, number, number];
  outputDestinationRect: [number, number, number, number];
};

const toBackingDimension = (value: number) =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

export const computeWorkLayoutCanvasPlan = (
  width: number,
  height: number,
  tileHeight: number,
): WorkLayoutCanvasPlan | null => {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(tileHeight) ||
    width <= 0 ||
    height <= 0 ||
    tileHeight <= 0 ||
    height <= tileHeight
  ) {
    return null;
  }

  const tileBackingWidth = toBackingDimension(width);
  const tileBackingHeight = toBackingDimension(tileHeight);
  const mosaicBackingWidth = toBackingDimension(width * MOSAIC_SCALE);
  const mosaicBackingHeight = toBackingDimension(
    tileHeight * MOSAIC_SCALE,
  );

  if (
    tileBackingWidth === 0 ||
    tileBackingHeight === 0 ||
    mosaicBackingWidth === 0 ||
    mosaicBackingHeight === 0
  ) {
    return null;
  }

  return {
    tileWidth: width,
    tileHeight,
    tileBackingSize: [tileBackingWidth, tileBackingHeight],
    mosaicBackingSize: [mosaicBackingWidth, mosaicBackingHeight],
    outputSourceRect: [width, 2 * tileHeight, width, tileHeight],
    outputDestinationRect: [0, tileHeight, width, height - tileHeight],
  };
};

type CanvasBackingStore = Pick<HTMLCanvasElement, "width" | "height">;

export const ensureCanvasBackingStore = (
  canvas: CanvasBackingStore,
  width: number,
  height: number,
) => {
  const nextWidth = toBackingDimension(width);
  const nextHeight = toBackingDimension(height);
  let changed = false;

  if (canvas.width !== nextWidth) {
    canvas.width = nextWidth;
    changed = true;
  }
  if (canvas.height !== nextHeight) {
    canvas.height = nextHeight;
    changed = true;
  }

  return changed;
};

export const releaseCanvasBackingStores = (
  canvases: Array<CanvasBackingStore | null | undefined>,
) => {
  for (const canvas of canvases) {
    if (canvas) {
      ensureCanvasBackingStore(canvas, 0, 0);
    }
  }
};

export type AnimationFrameDriver = {
  request: (callback: FrameRequestCallback) => number;
  cancel: (frameId: number) => void;
};

const browserAnimationFrameDriver: AnimationFrameDriver = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (frameId) => cancelAnimationFrame(frameId),
};

export const createAnimationFrameScheduler = (
  render: () => void,
  driver: AnimationFrameDriver = browserAnimationFrameDriver,
) => {
  let frameId: number | null = null;
  let disposed = false;

  return {
    request() {
      if (disposed || frameId !== null) {
        return;
      }

      frameId = driver.request(() => {
        frameId = null;
        if (!disposed) {
          render();
        }
      });
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      if (frameId !== null) {
        driver.cancel(frameId);
        frameId = null;
      }
    },
  };
};

type ManagedImage = Pick<HTMLImageElement, "src" | "onload" | "onerror">;

type LatestImageLoaderOptions<TImage extends ManagedImage> = {
  createImage: () => TImage;
  onLoad: (image: TImage, src: string) => void;
  onError?: (error: unknown, src: string) => void;
};

export const createLatestImageLoader = <TImage extends ManagedImage>(
  options: LatestImageLoaderOptions<TImage>,
) => {
  let generation = 0;
  let pendingImage: TImage | null = null;
  let disposed = false;

  const detachPendingImage = (cancelLoad: boolean) => {
    const image = pendingImage;
    pendingImage = null;
    if (!image) {
      return;
    }

    image.onload = null;
    image.onerror = null;
    if (cancelLoad) {
      image.src = "";
    }
  };

  return {
    load(src: string) {
      if (disposed) {
        return;
      }

      generation += 1;
      const loadGeneration = generation;
      detachPendingImage(true);

      const image = options.createImage();
      pendingImage = image;

      image.onload = () => {
        if (
          disposed ||
          loadGeneration !== generation ||
          pendingImage !== image
        ) {
          return;
        }

        detachPendingImage(false);
        options.onLoad(image, src);
      };
      image.onerror = (error) => {
        if (
          disposed ||
          loadGeneration !== generation ||
          pendingImage !== image
        ) {
          return;
        }

        detachPendingImage(false);
        options.onError?.(error, src);
      };

      try {
        image.src = src;
      } catch (error) {
        if (
          !disposed &&
          loadGeneration === generation &&
          pendingImage === image
        ) {
          detachPendingImage(false);
          options.onError?.(error, src);
        }
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      generation += 1;
      detachPendingImage(true);
    },
  };
};
