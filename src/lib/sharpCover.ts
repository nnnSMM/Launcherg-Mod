import { readFile } from "@tauri-apps/plugin-fs";
import { animateCover, coverCanvas } from "./coverMotion";
import type { CollectionElement } from "./types";

type Cover = Pick<CollectionElement, "thumbnail" | "updatedAt">;
const cache = new Map<string, Blob>();
const budget = 32 * 1024 * 1024;
let cachedBytes = 0;
let worker: Worker | undefined;
let queue = Promise.resolve();

async function render(path: string, width: number, height: number, motion?: number[], sourceStep?: number) {
  const bytes = await readFile(path);
  const renderer = worker ??= new Worker(new URL("./cover.worker.ts", import.meta.url), { type: "module" });
  return new Promise<{ still: Blob; moving: Blob | null } | null>((resolve) => {
    renderer.onmessage = event => resolve(event.data);
    renderer.onerror = () => {
      renderer.terminate();
      worker = undefined;
      resolve(null);
    };
    renderer.postMessage({ bytes, width, height, motion, sourceStep }, [bytes.buffer]);
  });
}

function remember(key: string, blob: Blob) {
  if (blob.size > budget) return;
  while (cachedBytes + blob.size > budget) {
    const oldest = cache.keys().next().value!;
    cachedBytes -= cache.get(oldest)!.size;
    cache.delete(oldest);
  }
  cache.set(key, blob);
  cachedBytes += blob.size;
}

export function coverSize(sw: number, sh: number, w: number, h: number, fit: string, dpr: number) {
  if (!sw || !sh || !w || !h || sw * sh > 24_000_000) return;
  const ratio = (fit === "cover" ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh)) * dpr;
  if (ratio >= 1) return;
  return [Math.max(1, Math.round(sw * ratio)), Math.max(1, Math.round(sh * ratio))];
}

// CSS transforms don't trigger ResizeObserver. Target the final scale once,
// instead of decoding and resampling for every intermediate frame.
function zoomScale(element: HTMLElement) {
  const transition = element.getAnimations?.().find(animation =>
    "transitionProperty" in animation && animation.transitionProperty === "transform");
  const effect = transition?.effect;
  const target = effect && "getKeyframes" in effect
    ? (effect as KeyframeEffect).getKeyframes().at(-1)?.transform : null;
  const transform = typeof target === "string" ? target : getComputedStyle(element).transform;
  if (!transform || transform === "none") return 1;
  try {
    const matrix = new DOMMatrixReadOnly(transform);
    return Math.max(1, Math.hypot(matrix.a, matrix.b));
  } catch {
    // Relative translations can only be resolved after the transition ends.
    return 1;
  }
}

// Keep src as the original for lazy loading, fallback and existing error handlers.
export function sharpCover(img: HTMLImageElement, game: Cover) {
  if (typeof Worker === "undefined" || typeof ResizeObserver === "undefined") return;
  const zoom = img.closest<HTMLElement>("[data-cover-zoom]") ?? img;
  let source = game.thumbnail;
  let version = game.updatedAt;
  let sw = 0, sh = 0;
  let key = "";
  let url = "";
  let moving = false;
  let stopMotion: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout>;

  function endMotion() {
    stopMotion?.();
    stopMotion = undefined;
  }

  function showOriginal() {
    endMotion();
    if (url) {
      img.removeAttribute("srcset");
      URL.revokeObjectURL(url);
      url = "";
    }
  }

  function reset() {
    clearTimeout(timer);
    key = "";
    showOriginal();
  }

  function display(blob: Blob) {
    endMotion();
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    img.srcset = url + " 1x";
  }

  async function displayZoomed(blob: Blob, expected: string) {
    const bitmap = await createImageBitmap(blob);
    try {
      if (key !== expected || moving || !img.isConnected) return;
      const canvas = coverCanvas(img);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(bitmap, 0, 0);
      endMotion();
      const opacity = img.style.opacity;
      img.after(canvas);
      img.style.opacity = "0";
      stopMotion = () => {
        canvas.remove();
        img.style.opacity = opacity;
      };
    } finally {
      bitmap.close();
    }
  }

  function schedule() {
    if (!sw || !sh) return;
    const { clientWidth, clientHeight } = img;
    const { objectFit: fit, objectPosition } = getComputedStyle(img);
    const dimensions = (scale: number) => coverSize(sw, sh, clientWidth, clientHeight,
      fit, window.devicePixelRatio * scale);
    const scale = zoomScale(zoom);
    const full = dimensions(scale);
    if (!full) return reset();
    // Resample the visible rectangle in one pass. Rounding the full artwork
    // first would shift the crop and let the browser interpolate it again.
    const dpr = window.devicePixelRatio * (zoom === img ? 1 : scale);
    const width = Math.round(clientWidth * dpr), height = Math.round(clientHeight * dpr);
    const zoomed = scale > 1;
    const viewport = objectPosition === "50% 50%" && (fit === "cover" || (zoomed && fit === "contain"))
      && width * height <= 1_000_000 && typeof createImageBitmap === "function";
    const size = viewport ? [width, height] : full;
    const step = viewport ? (fit === "cover" ? Math.min : Math.max)(sw / width, sh / height)
      / (zoom === img ? scale : 1) : undefined;
    const motion = dimensions(1.5);
    const motionKey = motion && JSON.stringify([source, version, ...motion]);
    if (moving) {
      const frame = motionKey && cache.get(motionKey);
      if (frame) display(frame);
      else showOriginal();
    }
    const next = JSON.stringify([source, version, ...size, step]);
    const present = (blob: Blob) => {
      if (viewport && zoomed) {
        void displayZoomed(blob, next).catch(() => {
          if (key === next && !moving) showOriginal();
        });
      } else display(blob);
    };
    if (key === next) return;
    key = next;
    clearTimeout(timer);
    const cached = cache.get(next);
    if (cached) {
      if (!moving) present(cached);
      return;
    }
    // Limit extra work to animated covers and small previews.
    const prepare = (scale === 1 || moving) && motion && motionKey && motionKey !== next && !cache.has(motionKey)
      && motion[0] * motion[1] <= 1_000_000
      && getComputedStyle(zoom).transitionDuration.split(",").some(t => parseFloat(t) > 0);
    timer = setTimeout(() => {
      // Serialize large decodes and discard work for recycled virtual-list cells.
      queue = queue.then(async () => {
        if (key !== next) return;
        let blob = cache.get(next);
        if (!blob) {
          const result = await render(source, size[0], size[1], prepare ? motion : undefined, step);
          if (!result) {
            if (key === next) showOriginal();
            return;
          }
          if (motionKey && result.moving && !cache.has(motionKey)) remember(motionKey, result.moving);
          blob = result.still;
          remember(next, blob);
        }
        if (key !== next || moving) return;
        present(blob);
      }).catch(() => {
        // Keep the failed key so restoring src cannot start a load/retry loop.
        if (key === next) showOriginal();
      });
    }, 80);
  }

  function onZoom(event: TransitionEvent) {
    if (event.target !== zoom || event.propertyName !== "transform") return;
    moving = event.type === "transitionrun";
    if (moving) endMotion();
    // Recheck the exact endpoint even if it was evicted during the animation.
    if (!moving) key = "";
    schedule();
  }

  function loaded() {
    if (moving && url && img.currentSrc === url && !stopMotion) {
      try {
        stopMotion = animateCover(img, zoom, sw, sh, () => moving);
      } catch { /* The 1.5x image remains visible without WebGL. */ }
    }
    if (url || !source || !img.complete || img.src.endsWith("/dummy_thumbnail.svg")) return;
    sw = img.naturalWidth;
    sh = img.naturalHeight;
    schedule();
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(img);
  zoom.addEventListener("transitionrun", onZoom);
  zoom.addEventListener("transitionend", onZoom);
  zoom.addEventListener("transitioncancel", onZoom);
  img.addEventListener("load", loaded);
  window.addEventListener("resize", schedule);
  loaded();
  return {
    update(next: Cover) {
      if (source === next.thumbnail && version === next.updatedAt) return;
      reset();
      source = next.thumbnail;
      version = next.updatedAt;
      sw = sh = 0;
      queueMicrotask(loaded);
    },
    destroy() {
      observer.disconnect();
      zoom.removeEventListener("transitionrun", onZoom);
      zoom.removeEventListener("transitionend", onZoom);
      zoom.removeEventListener("transitioncancel", onZoom);
      img.removeEventListener("load", loaded);
      window.removeEventListener("resize", schedule);
      source = "";
      sw = sh = 0;
      reset();
    },
  };
}
