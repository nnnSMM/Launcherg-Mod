import { describe, expect, it } from "vitest";
import { calculateAtelierShelf } from "./atelierShelf";

describe("Atelierの作品棚", () => {
  it("未計測・空一覧では仮想領域をリセットする", () => {
    expect(calculateAtelierShelf(12, 0, 0, 600)).toEqual({ totalHeight: 0, cells: [] });
    expect(calculateAtelierShelf(0, 800, 100, 600)).toEqual({ totalHeight: 0, cells: [] });
  });
  it("狭い画面でも幅内に収まり、最後の作品まで辿れる", () => {
    const initial = calculateAtelierShelf(12, 190, 0, 300);
    const last = calculateAtelierShelf(12, 190, initial.totalHeight - 300, 300);
    expect(initial.cells.every(cell => cell.left >= 0 && cell.left + cell.width <= 190)).toBe(true);
    expect(last.cells.at(-1)?.index).toBe(11);
    expect(last.cells.at(-1)!.top + last.cells.at(-1)!.height).toBe(initial.totalHeight);
  });
  it("大量の作品も表示範囲の行だけ描画し、並びと高さを維持する", () => {
    const initial = calculateAtelierShelf(10000, 900, 0, 600);
    const middle = calculateAtelierShelf(10000, 900, 15000, 600);
    expect(middle.cells.length).toBeLessThan(30);
    expect(middle.cells[0].index).toBeGreaterThan(100);
    expect(middle.totalHeight).toBe(initial.totalHeight);
    expect(middle.cells.map(cell => cell.index)).toEqual(Array.from({ length: middle.cells.length }, (_, i) => middle.cells[0].index + i));
    expect(middle.cells.every(cell => cell.left + cell.width <= 900)).toBe(true);
    expect(initial.cells[0].top).toBe(0);
  });
  it("絞り込みで件数が減りスクロール位置が旧末尾でも範囲外IDを描画しない", () => {
    const reduced = calculateAtelierShelf(2, 900, 15000, 600);
    expect(reduced.totalHeight).toBeGreaterThan(0);
    expect(reduced.cells.every(cell => cell.index < 2)).toBe(true);
  });
});
