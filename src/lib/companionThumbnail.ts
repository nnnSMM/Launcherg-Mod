import { readFile } from "@tauri-apps/plugin-fs";

// The companion only needs a screen-sized preview, even for full-size custom artwork.
export async function readCompanionThumbnail(path: string, icon?: string): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([await readFile(path)]));
  } catch (error) {
    if (!icon || icon === path) throw error;
    bitmap = await createImageBitmap(new Blob([await readFile(icon)]));
  }
  try {
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("表紙を縮小できませんでした");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("表紙を変換できませんでした")), "image/webp", 0.84));
  } finally {
    bitmap.close();
  }
}
