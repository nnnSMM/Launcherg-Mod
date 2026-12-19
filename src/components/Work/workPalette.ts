import { convertFileSrc } from "@tauri-apps/api/core";
import type { CollectionElement } from "@/lib/types";
import { getContext } from "svelte";
import { derived, writable, type Writable } from "svelte/store";
import { contrastRatio } from "@/lib/designPackCore";
import { calculateDominantColorFromImageData, type RgbColor } from "@/lib/playHeatmap";

export type WorkPalette = { tint: string; action: string; light: RgbColor; dark: RgbColor };

// Hand off only the image requested by this route, including its version.
export function coverUrl(element: CollectionElement) {
  const src = element.thumbnail?.trim() ? convertFileSrc(element.thumbnail) : "";
  if (!src) return "/images/dummy_thumbnail.svg";
  return /^(blob:|data:)/.test(src) ? src : `${src}?v=${element.updatedAt}`;
}

export const canSampleCover = (src: string) => !/(?:^|\/)images\/dummy_thumbnail\.svg(?:\?|$)/.test(src);

export function loadCover(src: string, sample: boolean) {
  return new Promise<HTMLImageElement | null>(resolve => {
    const img = new Image();
    if (sample && /^(?:asset:|https?:\/\/asset\.localhost\/)/i.test(src)) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => {
      // If the asset host disallows canvas reads, still measure it normally.
      if (!img.crossOrigin) return resolve(null);
      img.removeAttribute("crossorigin");
      img.src = src;
    };
    img.src = src;
    if (img.complete && img.naturalWidth) resolve(img);
  }).catch(() => null);
}

export const WORK_COVER = Symbol("work-cover");
export function createCoverPreload() {
  let pending: { src: string; image: ReturnType<typeof loadCover> } | undefined;
  return {
    start(game?: CollectionElement) {
      pending = undefined;
      if (!game?.thumbnail?.trim()) return;
      const src = coverUrl(game);
      if (canSampleCover(src)) pending = { src, image: loadCover(src, true) };
    },
    take(src: string) {
      const image = pending?.src === src ? pending.image : undefined;
      pending = undefined;
      return image;
    },
  };
}

// Native can replace a file in place without a new URL. Only use a previous
// result for the first paint, then verify it against the newly loaded pixels.
const recent = new Map<number, { src: string; palette: WorkPalette }>();

export function initialCoverPalette(id: number, src: string) {
  const entry = recent.get(id);
  return entry?.src === src ? entry.palette : undefined;
}

export function rememberCoverPalette(id: number, src: string, palette: WorkPalette | null) {
  recent.delete(id);
  if (!palette || src.startsWith("data:")) return;
  if (recent.size >= 64) recent.delete(recent.keys().next().value!);
  recent.set(id, { src, palette });
}

export const WORK_PALETTE = Symbol("work-palette");
export const getWorkPalette = () => getContext<Writable<WorkPalette | null | undefined> | undefined>(WORK_PALETTE);
export const channels = ({ r, g, b }: RgbColor) => `${r}, ${g}, ${b}`;

export const WORK_COLOR = Symbol("work-color");
const validColor = /^#[0-9a-f]{6}$/i;

export function createWorkColors() {
  const automatic = writable<WorkPalette | null | undefined>(null);
  const custom = writable<string | null>(null);
  const chosen = derived(custom, hex => hex && paletteFromRgb(
    [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)), true,
  ));
  const effective = derived([chosen, automatic], ([manual, auto]) => manual || auto);
  let key = "";
  return {
    palette: { ...automatic, subscribe: effective.subscribe },
    custom: { subscribe: custom.subscribe },
    cover: writable<HTMLImageElement | null>(null),
    select(id: number) {
      const next = "launcherg:work-color:" + id;
      if (key === next) return;
      key = next;
      let saved = null;
      try {
        saved = localStorage.getItem(key);
      } catch {
        // Automatic colors also work when local storage is unavailable.
      }
      custom.set(saved && validColor.test(saved) ? saved : null);
    },
    save(hex: string | null) {
      if (!key || (hex !== null && !validColor.test(hex))) return false;
      try {
        if (hex === null) localStorage.removeItem(key);
        else localStorage.setItem(key, hex);
      } catch {
        return false;
      }
      custom.set(hex);
      return true;
    },
  };
}

export function paletteFromPixels(pixels: ArrayLike<number>, width = 0): WorkPalette | null {
  const color = calculateDominantColorFromImageData(pixels, "cover", width);
  if (!color) return null;
  return paletteFromRgb([color.r, color.g, color.b]);
}

function paletteFromRgb(rgb: number[], manual = false): WorkPalette | null {
  const min = Math.min(...rgb);
  const range = Math.max(...rgb) - min;
  if (!range && !manual) return null;
  const hue = rgb.map(value => (value - min) / (range || 1));
  const saturation = manual
    ? range / Math.max(1, 255 - Math.abs(2 * min + range - 255))
    : Math.min(.75, .30 + range / 300);

  // Preserve the hue while adjusting lightness for white button text or a tinted page.
  const shade = (lightness: number) => {
    const spread = Math.min(lightness, 1 - lightness) * saturation;
    const [r, g, b] = hue.map(value => Math.round(255 * (lightness + spread * (2 * value - 1))));
    return { r, g, b };
  };
  function readable(background: string, ratio: number) {
    let safe = background === "#ffffff" ? 0 : 1;
    let other = 1 - safe;
    for (let i = 0; i < 8; i++) {
      const mid = (safe + other) / 2;
      const hex = Object.values(shade(mid)).map(v => v.toString(16).padStart(2, "0")).join("");
      if (contrastRatio("#" + hex, background) >= ratio) safe = mid;
      else other = mid;
    }
    return shade(safe);
  }

  return {
    tint: manual ? rgb.join(", ") : channels(shade(.55)),
    action: channels(readable("#ffffff", 4.8)),
    light: readable("#ffffff", 6.8),
    dark: readable("#000000", 10.6),
  };
}

export function sampleCover(image: HTMLImageElement) {
  try {
    const canvas = document.createElement("canvas");
    const size = 96;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    // Keep thin title strokes distinct from their background in the sample.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, size, size);
    return paletteFromPixels(ctx.getImageData(0, 0, size, size).data, size);
  } catch {
    // An unreadable canvas must never turn a valid cover into a missing one.
    return null;
  }
}
