import { expect, it } from "vitest";
import { contrastRatio } from "@/lib/designPackCore";
import { paletteFromPixels } from "./workPalette";

it("透明部分・白黒・ほぼ無彩色の表紙から差し色を作らない", () => {
  expect(paletteFromPixels([255, 0, 0, 0, 255, 255, 255, 255, 32, 36, 29, 255])).toBeNull();
  expect(paletteFromPixels([...new Uint8Array(4000).fill(255), 140, 50, 80, 255])).toBeNull();
});

it("広い黒帯の中の鮮やかな色を拾い、白文字のボタンと両テーマのリンクに十分な明暗差を残す", () => {
  const hex = (rgb: number[]) => "#" + rgb.map(v => v.toString(16).padStart(2, "0")).join("");
  for (const rgb of [[234, 40, 91], [6, 124, 242], [20, 210, 120], [255, 245, 15], [172, 90, 255]]) {
    const palette = paletteFromPixels([...Array(25).fill([0, 0, 0, 255]).flat(), ...rgb, 255])!;
    const action = palette.action.split(",").map(Number);
    expect(action.indexOf(Math.max(...action))).toBe(rgb.indexOf(Math.max(...rgb)));
    expect(contrastRatio(hex(action), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(hex(Object.values(palette.light)), "#dee0e4")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(hex(Object.values(palette.dark)), "#393c45")).toBeGreaterThanOrEqual(4.5);
  }
});
