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

const solid = (count: number, ...rgb: number[]) => Array(count).fill([...rgb, 255]).flat();

it("広い淡い青を小さな赤いロゴより優先する", () => {
  const pixels = [...solid(93, 178, 208, 240), ...solid(7, 255, 0, 0)];
  const [r, , b] = paletteFromPixels(pixels)!.tint.split(",").map(Number);
  expect(b).toBeGreaterThan(r);
});

it("赤の両側にまたがる色をまとめ、青と混ぜずに選ぶ", () => {
  const pixels = [...solid(30, 240, 40, 75), ...solid(30, 240, 75, 40), ...solid(40, 40, 40, 240)];
  const [r, g, b] = paletteFromPixels(pixels)!.tint.split(",").map(Number);
  expect(r).toBeGreaterThan(b);
  expect(Math.abs(g - b)).toBeLessThan(3);
});

it("画像のごく一部だけの原色はテーマにしない", () => {
  expect(paletteFromPixels([...solid(995, 225, 225, 225), ...solid(5, 0, 0, 255)])).toBeNull();
});

it("空のような広い淡色より白地に浮かぶ細い文字の色を拾い、色相に依存しない", () => {
  const sky = solid(32 * 7, 160, 185, 230);
  for (const [accent, channel] of [[[255, 52, 122], 0], [[30, 218, 132], 1]] as const) {
    const pixels = [...sky, ...solid(32 * 25, 255, 255, 255)];
    for (let x = 3; x < 29; x++) pixels.splice((26 * 32 + x) * 4, 3, ...accent);
    const tint = paletteFromPixels(pixels, 32)!.tint.split(",").map(Number);
    expect(tint.indexOf(Math.max(...tint))).toBe(channel);
    if (channel === 0) expect(tint[2]).toBeGreaterThan(tint[1]);
  }
});

it("同じ面積でもまとまった小さな印や孤立したノイズは過大評価しない", () => {
  const pixels = [...solid(32 * 7, 160, 185, 230), ...solid(32 * 25, 255, 255, 255)];
  for (let i = 0; i < 25; i++) pixels.splice(((24 + Math.floor(i / 5)) * 32 + i % 5) * 4, 3, 255, 52, 122);
  const [r, , b] = paletteFromPixels(pixels, 32)!.tint.split(",").map(Number);
  expect(b).toBeGreaterThan(r);
  expect(paletteFromPixels([...solid(995, 255, 255, 255), ...solid(5, 255, 0, 0)], 40)).toBeNull();
});
