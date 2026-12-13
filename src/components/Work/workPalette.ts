import { getContext } from "svelte";
import type { Writable } from "svelte/store";
import { contrastRatio } from "@/lib/designPackCore";
import { calculateDominantColorFromImageData, type RgbColor } from "@/lib/playHeatmap";

export type WorkPalette = { tint: string; action: string; light: RgbColor; dark: RgbColor };

// Keep controls and the heatmap neutral until the cover supplies their hue.
export const pendingPalette: WorkPalette = {
  tint: "128, 128, 128",
  action: "94, 94, 94",
  light: { r: 76, g: 76, b: 76 },
  dark: { r: 198, g: 198, b: 198 },
};

// Native can replace a file in place without a new URL. Only use a previous
// result for the first paint, then verify it against the newly loaded pixels.
const recent = new Map<number, { src: string; palette: WorkPalette }>();

export function initialCoverPalette(id: number, src: string) {
  const entry = recent.get(id);
  return entry?.src === src ? entry.palette : pendingPalette;
}

export function rememberCoverPalette(id: number, src: string, palette: WorkPalette | null) {
  recent.delete(id);
  if (!palette || src.startsWith("data:")) return;
  if (recent.size >= 64) recent.delete(recent.keys().next().value!);
  recent.set(id, { src, palette });
}

export const WORK_PALETTE = Symbol("work-palette");
export const getWorkPalette = () => getContext<Writable<WorkPalette | null> | undefined>(WORK_PALETTE);
export const channels = ({ r, g, b }: RgbColor) => `${r}, ${g}, ${b}`;

export function paletteFromPixels(pixels: ArrayLike<number>): WorkPalette | null {
  const color = calculateDominantColorFromImageData(pixels, "cover");
  if (!color) return null;
  const rgb = [color.r, color.g, color.b];
  const min = Math.min(...rgb);
  const range = Math.max(...rgb) - min;
  if (!range) return null;
  const hue = rgb.map(value => (value - min) / range);
  const saturation = Math.min(.75, .38 + range / 240);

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
    tint: channels(shade(.55)),
    action: channels(readable("#ffffff", 4.8)),
    light: readable("#ffffff", 6.8),
    dark: readable("#000000", 10.6),
  };
}

export function sampleCover(image: HTMLImageElement) {
  try {
    const canvas = document.createElement("canvas");
    const size = 40;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, size, size);
    return paletteFromPixels(ctx.getImageData(0, 0, size, size).data);
  } catch {
    // An unreadable canvas must never turn a valid cover into a missing one.
    return null;
  }
}
