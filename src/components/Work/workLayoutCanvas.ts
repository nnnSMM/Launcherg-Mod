// 1440pの従来描画は維持し、4K時だけ巨大な3x3バッファーを縮小する。
export const WORK_LAYOUT_MAX_OFFSCREEN_DIMENSION = 8192;
export const WORK_LAYOUT_MAX_OFFSCREEN_PIXELS = 40_000_000;

const MOSAIC_SCALE = 3;
const OFFSCREEN_PIXEL_MULTIPLIER =
  1 + MOSAIC_SCALE * MOSAIC_SCALE * 2;

export type WorkLayoutCanvasPlan = {
  scale: number;
  tileDrawWidth: number;
  tileDrawHeight: number;
  tileBackingWidth: number;
  tileBackingHeight: number;
  mosaicBackingWidth: number;
  mosaicBackingHeight: number;
  totalOffscreenPixels: number;
};

type WorkLayoutCanvasLimits = {
  maxDimension: number;
  maxPixels: number;
};

const defaultLimits: WorkLayoutCanvasLimits = {
  maxDimension: WORK_LAYOUT_MAX_OFFSCREEN_DIMENSION,
  maxPixels: WORK_LAYOUT_MAX_OFFSCREEN_PIXELS,
};

const toBackingDimension = (value: number) =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

export const computeWorkLayoutCanvasPlan = (
  width: number,
  tileHeight: number,
  limits: WorkLayoutCanvasLimits = defaultLimits,
): WorkLayoutCanvasPlan | null => {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(tileHeight) ||
    !Number.isFinite(limits.maxDimension) ||
    !Number.isFinite(limits.maxPixels) ||
    width <= 0 ||
    tileHeight <= 0 ||
    limits.maxDimension <= 0 ||
    limits.maxPixels <= 0
  ) {
    return null;
  }

  const requestedMosaicWidth = width * MOSAIC_SCALE;
  const requestedMosaicHeight = tileHeight * MOSAIC_SCALE;
  const requestedOffscreenPixels =
    OFFSCREEN_PIXEL_MULTIPLIER * width * tileHeight;

  if (
    !Number.isFinite(requestedMosaicWidth) ||
    !Number.isFinite(requestedMosaicHeight) ||
    !Number.isFinite(requestedOffscreenPixels)
  ) {
    return null;
  }

  const dimensionScale = Math.min(
    1,
    limits.maxDimension /
      Math.max(requestedMosaicWidth, requestedMosaicHeight),
  );
  const pixelScale = Math.min(
    1,
    Math.sqrt(limits.maxPixels / requestedOffscreenPixels),
  );
  const scale = Math.min(dimensionScale, pixelScale);

  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }

  const tileDrawWidth = width * scale;
  const tileDrawHeight = tileHeight * scale;
  const tileBackingWidth = toBackingDimension(tileDrawWidth);
  const tileBackingHeight = toBackingDimension(tileDrawHeight);
  const mosaicBackingWidth = toBackingDimension(
    tileDrawWidth * MOSAIC_SCALE,
  );
  const mosaicBackingHeight = toBackingDimension(
    tileDrawHeight * MOSAIC_SCALE,
  );

  if (
    tileBackingWidth === 0 ||
    tileBackingHeight === 0 ||
    mosaicBackingWidth === 0 ||
    mosaicBackingHeight === 0
  ) {
    return null;
  }

  const totalOffscreenPixels =
    tileBackingWidth * tileBackingHeight +
    mosaicBackingWidth * mosaicBackingHeight * 2;

  return {
    scale,
    tileDrawWidth,
    tileDrawHeight,
    tileBackingWidth,
    tileBackingHeight,
    mosaicBackingWidth,
    mosaicBackingHeight,
    totalOffscreenPixels,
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
