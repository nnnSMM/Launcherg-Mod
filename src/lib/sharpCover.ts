import { readFile } from "@tauri-apps/plugin-fs";
import { animateCover } from "./coverMotion";
import type { CollectionElement } from "./types";

type Cover = Pick<CollectionElement, "thumbnail" | "updatedAt">;
const cache = new Map<string, Blob>();
const budget = 32 * 1024 * 1024;
let cachedBytes = 0;
let worker: Worker | undefined;
let queue = Promise.resolve();

async function render(path: string, width: number, height: number, motion?: number[]) {
  const bytes = await readFile(path);
  const renderer = worker ??= new Worker(new URL("./cover.worker.ts", import.meta.url), { type: "module" });
  return new Promise<{ still: Blob; moving: Blob | null } | null>((resolve) => {
    renderer.onmessage = event => resolve(event.data);
    renderer.onerror = () => {
      renderer.terminate();
      worker = undefined;
      resolve(null);
    };
    renderer.postMessage({ bytes, width, height, motion }, [bytes.buffer]);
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

  function schedule() {
    if (!sw || !sh) return;
    const { clientWidth, clientHeight } = img;
    const fit = getComputedStyle(img).objectFit;
    const dimensions = (scale: number) => coverSize(sw, sh, clientWidth, clientHeight,
      fit, window.devicePixelRatio * scale);
    const scale = zoomScale(zoom);
    const size = dimensions(scale);
    if (!size) return reset();
    const motion = dimensions(1.5);
    const motionKey = motion && JSON.stringify([source, version, ...motion]);
    if (moving) {
      const frame = motionKey && cache.get(motionKey);
      if (frame) display(frame);
      else showOriginal();
    }
    const next = JSON.stringify([source, version, ...size]);
    if (key === next) return;
    key = next;
    clearTimeout(timer);
    const cached = cache.get(next);
    if (cached) {
      if (!moving) display(cached);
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
          const result = await render(source, size[0], size[1], prepare ? motion : undefined);
          if (!result) {
            if (key === next) showOriginal();
            return;
          }
          if (motionKey && result.moving && !cache.has(motionKey)) remember(motionKey, result.moving);
          blob = result.still;
          remember(next, blob);
        }
        if (key !== next || moving) return;
        display(blob);
      }).catch(() => {
        // Keep the failed key so restoring src cannot start a load/retry loop.
        if (key === next) showOriginal();
      });
    }, 80);
  }

  function onZoom(event: TransitionEvent) {
    if (event.target !== zoom || event.propertyName !== "transform") return;
    endMotion();
    moving = event.type === "transitionrun";
    // Recheck the exact endpoint even if it was evicted during the animation.
    if (!moving) key = "";
    schedule();
  }

  function loaded() {
    if (moving && url && img.currentSrc === url && !stopMotion) {
      try {
        stopMotion = animateCover(img, zoom, sw, sh);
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
