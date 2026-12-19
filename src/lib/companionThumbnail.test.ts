import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "@tauri-apps/plugin-fs";
import { readCompanionThumbnail } from "./companionThumbnail";

vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(readFile).mockReset();
});

it.each([
  [1200, 2400, 320, 640],
  [64, 64, 64, 64],
])("表紙がない場合はアイコンを使い、%i×%i を拡大せず長辺640px以内にする", async (width, height, w, h) => {
  vi.mocked(readFile).mockRejectedValueOnce(new Error("missing")).mockResolvedValueOnce(new Uint8Array([1]));
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(new Blob([], { type })));
  const blob = await readCompanionThumbnail("missing.png", "icon.png");
  expect(readFile).toHaveBeenLastCalledWith("icon.png");
  expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, w, h);
  expect(blob.type).toBe("image/webp");
  expect(bitmap.close).toHaveBeenCalledOnce();
});
