import { describe, expect, it, vi } from "vitest";
import { mks2021, resizeCover } from "./mks2021";
import { coverSize, sharpCover } from "./sharpCover";
import { animateCover, coverCanvas } from "./coverMotion";
import { readFile } from "@tauri-apps/plugin-fs";

vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn() }));
vi.mock("./coverMotion", () => ({ animateCover: vi.fn(), coverCanvas: vi.fn() }));

describe("MKS2021", () => {
  it("uses the symmetric nine-tap kernel including its negative lobes", () => {
    for (const sign of [-1, 1]) {
      [577, 0, 0, 0, -0.5].forEach((v, i) => expect(mks2021(i * sign)).toBeCloseTo(v / 576, 10));
      [338, -58, 10, -2, 0].forEach((v, i) =>
        expect(mks2021((i + 0.5) * sign)).toBeCloseTo(v / 576, 10));
    }
  });

  function stubImageData() {
    vi.stubGlobal("ImageData", class {
      data: Uint8ClampedArray;
      constructor(public width: number, public height: number) {
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    });
  }

  it("resamples the centred crop at the requested fractional zoom", () => {
    stubImageData();
    const source = new ImageData(100, 60);
    for (let i = 0; i < 6000; i++) source.data.set([i % 100 * 2, 0, 0, 255], i * 4);
    const crop = resizeCover(source, 20, 20, 3).data;
    const zoomed = resizeCover(source, 20, 20, 3 / 1.1).data;
    // Zoom narrows the sampled range while preserving the centre of the ramp.
    expect([crop[0], crop[19 * 4]]).toEqual([42, 156]);
    expect([zoomed[0], zoomed[19 * 4]]).toEqual([47, 151]);
    const contained = resizeCover(source, 20, 20, 5).data;
    expect(contained[3]).toBe(0);
    expect(contained[4 * 20 * 10 + 3]).toBe(255);
  });

  it("displays the final crop without the image transform and releases it on leave", async () => {
    vi.resetModules();
    const { sharpCover: mount } = await import("./sharpCover");
    vi.useFakeTimers();
    const requests: number[] = [];
    vi.stubGlobal("Worker", class {
      onmessage!: (event: { data: { still: Blob } }) => void;
      postMessage({ sourceStep }: { sourceStep: number }) {
        requests.push(sourceStep);
        this.onmessage({ data: { still: new Blob() } });
      }
    });
    vi.mocked(readFile).mockResolvedValue(new Uint8Array(1));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL() { return "blob:crop"; }
      static revokeObjectURL() {}
    });
    vi.stubGlobal("DOMMatrixReadOnly", class { a = 1.02; b = 0; });
    const bitmap = { width: 200, height: 150, close: vi.fn() };
    vi.stubGlobal("createImageBitmap", async () => bitmap);
    const canvas = document.createElement("canvas");
    const drawImage = vi.fn();
    Object.defineProperty(canvas, "getContext", { value: () => ({ drawImage }) });
    vi.mocked(coverCanvas).mockReturnValue(canvas);
    const img = document.createElement("img");
    document.body.append(img);
    img.style.cssText = "object-fit:cover;object-position:50% 50%";
    Object.defineProperties(img, {
      naturalWidth: { value: 822 }, naturalHeight: { value: 500 },
      clientWidth: { value: 200 }, clientHeight: { value: 150 }, complete: { value: true },
    });
    const action = mount(img, { thumbnail: "test.png", updatedAt: "1" });
    const settle = (transform: string) => {
      img.style.transform = transform;
      img.dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "transform" }));
    };
    await vi.advanceTimersByTimeAsync(100);
    settle("scale(1.02)");
    await vi.advanceTimersByTimeAsync(100);
    expect(requests).toEqual([500 / 150, 500 / 150 / 1.02]);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(img.nextSibling).toBe(canvas);
    expect(img.style.opacity).toBe("0");
    settle("none");
    expect(canvas.isConnected).toBe(false);
    expect(img.style.opacity).toBe("");
    action?.destroy();
  });

  it("preserves flat colour at boundaries and ignores transparent RGB", () => {
    stubImageData();
    const source = new ImageData(9, 7);
    for (let i = 0; i < source.data.length; i += 4) source.data.set([28, 101, 231, 180], i);
    expect([...resizeCover(source, 3, 2).data]).toEqual(Array(6).fill([28, 101, 231, 180]).flat());
    source.data.set([255, 0, 0, 0], 4 * 31);
    expect([...resizeCover(source, 1, 1).data.slice(0, 3)]).toEqual([28, 101, 231]);
  });

  it("accounts for crop, letterboxing and physical pixels without upscaling", () => {
    expect(coverSize(800, 400, 100, 100, "cover", 1.25)).toEqual([250, 125]);
    expect(coverSize(800, 400, 100, 100, "contain", 2)).toEqual([200, 100]);
    expect(coverSize(800, 400, 200, 200, "cover", 2)).toBeUndefined();
    expect(coverSize(800, 400, 0, 200, "contain", 1)).toBeUndefined();
  });

  it("keeps a supersampled cover throughout both transitions and restores exact endpoints", async () => {
    vi.useFakeTimers();
    const sizes: number[] = [];
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("Worker", class {
      onmessage!: (event: { data: { still: Blob; moving: Blob | null } }) => void;
      postMessage({ width, motion }: { width: number; motion?: number[] }) {
        sizes.push(width);
        const png = (w: number) => new Blob([new Uint8Array(w)]);
        this.onmessage({ data: { still: png(width), moving: motion ? png(motion[0]) : null } });
      }
    });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL(blob: Blob) { return "blob:" + blob.size; }
      static revokeObjectURL() {}
    });
    vi.mocked(readFile).mockResolvedValueOnce(new Uint8Array(1))
      .mockResolvedValueOnce(new Uint8Array(1)).mockRejectedValueOnce(new Error());
    const img = document.createElement("img");
    const button = document.createElement("button");
    button.dataset.coverZoom = "";
    button.style.transitionDuration = "180ms";
    button.append(img);
    let scale = 1;
    vi.stubGlobal("DOMMatrixReadOnly", class {
      a: number;
      b = 0;
      constructor(transform: string) { this.a = Number(transform.slice(6, -1)); }
    });
    Object.defineProperty(button, "getAnimations", { value: () => [{
      transitionProperty: "transform",
      effect: { getKeyframes: () => [{ transform: "scale(1)" }, { transform: `scale(${scale})` }] },
    }] });
    const hover = (value: number) => {
      scale = value;
      button.dispatchEvent(Object.assign(new Event("transitionrun"), { propertyName: "transform" }));
    };
    let width = 100;
    const stop = vi.fn();
    vi.mocked(animateCover).mockReturnValueOnce(stop).mockImplementationOnce(() => {
      throw new Error("WebGL unavailable");
    });
    Object.defineProperties(img, {
      currentSrc: { get: () => img.srcset.split(" ")[0] },
      naturalWidth: { value: 800 }, naturalHeight: { value: 400 },
      clientWidth: { get: () => width }, clientHeight: { value: 200 },
      complete: { value: true },
    });
    const action = sharpCover(img, { thumbnail: "cover.png", updatedAt: "1" });
    await vi.advanceTimersByTimeAsync(100);
    expect(img.srcset).toBe("blob:100 1x");
    hover(1.02);
    expect(img.srcset).toBe("blob:150 1x");
    img.dispatchEvent(new Event("load"));
    expect(animateCover).toHaveBeenCalledWith(img, button, 800, 400, expect.any(Function));
    const isMoving = vi.mocked(animateCover).mock.calls[0][4];
    expect(isMoving()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(sizes).toEqual([100, 102]);
    expect(img.srcset).toBe("blob:150 1x");
    button.dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "transform" }));
    expect(img.srcset).toBe("blob:102 1x");
    expect(isMoving()).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
    hover(1);
    img.dispatchEvent(new Event("load"));
    expect(animateCover).toHaveBeenCalledTimes(2);
    expect(img.srcset).toBe("blob:150 1x");
    button.dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "transform" }));
    expect(img.srcset).toBe("blob:100 1x");
    await vi.advanceTimersByTimeAsync(100);
    expect(readFile).toHaveBeenCalledTimes(2);
    width = 200;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(100);
    expect(img.srcset).toBe("");
    img.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(100);
    expect(readFile).toHaveBeenCalledTimes(3);
    action?.destroy();
  });
});
