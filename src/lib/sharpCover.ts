import { readFile } from "@tauri-apps/plugin-fs";
import type { CollectionElement } from "./types";

type Cover = Pick<CollectionElement, "thumbnail" | "updatedAt">;
const cache = new Map<string, Blob>();
const budget = 32 * 1024 * 1024;
let cachedBytes = 0;
let worker: Worker | undefined;
let queue = Promise.resolve();

async function render(path: string, width: number, height: number) {
  const bytes = await readFile(path);
  const renderer = worker ??= new Worker(new URL("./cover.worker.ts", import.meta.url), { type: "module" });
  return new Promise<Blob | null>((resolve) => {
    renderer.onmessage = event => resolve(event.data);
    renderer.onerror = () => {
      renderer.terminate();
      worker = undefined;
      resolve(null);
    };
    renderer.postMessage({ bytes, width, height }, [bytes.buffer]);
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

// Keep src as the original for lazy loading, fallback and existing error handlers.
export function sharpCover(img: HTMLImageElement, game: Cover) {
  if (typeof Worker === "undefined" || typeof ResizeObserver === "undefined") return;
  let source = game.thumbnail;
  let version = game.updatedAt;
  let sw = 0, sh = 0;
  let key = "";
  let url = "";
  let timer: ReturnType<typeof setTimeout>;

  function showOriginal() {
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

  function schedule() {
    const size = coverSize(sw, sh, img.clientWidth, img.clientHeight,
      getComputedStyle(img).objectFit, window.devicePixelRatio);
    if (!size) return reset();
    const next = JSON.stringify([source, version, ...size]);
    if (key === next) return;
    key = next;
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Serialize large decodes and discard work for recycled virtual-list cells.
      queue = queue.then(async () => {
        if (key !== next) return;
        let blob = cache.get(next);
        if (!blob) {
          const result = await render(source, size[0], size[1]);
          if (!result) {
            if (key === next) showOriginal();
            return;
          }
          blob = result;
          remember(next, blob);
        }
        if (key !== next) return;
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        img.srcset = url + " 1x";
      }).catch(() => {
        // Keep the failed key so restoring src cannot start a load/retry loop.
        if (key === next) showOriginal();
      });
    }, 80);
  }

  function loaded() {
    if (url || !source || !img.complete || img.src.endsWith("/dummy_thumbnail.svg")) return;
    sw = img.naturalWidth;
    sh = img.naturalHeight;
    schedule();
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(img);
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
      img.removeEventListener("load", loaded);
      window.removeEventListener("resize", schedule);
      source = "";
      sw = sh = 0;
      reset();
    },
  };
}
