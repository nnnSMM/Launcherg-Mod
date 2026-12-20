import { resizeCover } from "./mks2021";

self.onmessage = async ({ data: { bytes, width, height, motion, sourceStep } }) => {
  try {
    const image = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(image, 0, 0);
    image.close();
    const source = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const encode = async (w: number, h: number, step?: number) => {
      canvas.width = w;
      canvas.height = h;
      ctx.putImageData(resizeCover(source, w, h, step), 0, 0);
      return canvas.convertToBlob({ type: "image/png" });
    };
    const still = await encode(width, height, sourceStep);
    // Reuse the decoded original, never resize the small still a second time.
    const moving = motion ? await encode(motion[0], motion[1]).catch(() => null) : null;
    self.postMessage({ still, moving });
  } catch {
    self.postMessage(null);
  }
};
