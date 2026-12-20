import { resizeCover } from "./mks2021";

self.onmessage = async ({ data: { bytes, width, height } }) => {
  try {
    const image = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(image, 0, 0);
    image.close();
    const source = ctx.getImageData(0, 0, canvas.width, canvas.height);
    canvas.width = width;
    canvas.height = height;
    ctx.putImageData(resizeCover(source, width, height), 0, 0);
    self.postMessage(await canvas.convertToBlob({ type: "image/png" }));
  } catch {
    self.postMessage(null);
  }
};
