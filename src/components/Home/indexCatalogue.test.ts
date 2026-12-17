import { describe, expect, it } from "vitest";
import { calculateIndexCatalogue } from "./indexCatalogue";

describe("Indexの仮想目録", () => {
  it("空・未計測では高さをリセットする", () => {
    expect(calculateIndexCatalogue(0, 900, 0, 600)).toEqual({ totalHeight: 0, cells: [] });
    expect(calculateIndexCatalogue(10, 0, 0, 600)).toEqual({ totalHeight: 0, cells: [] });
  });
  it.each([288, 839, 840, 1200])("幅%sで全作品が領域内に収まり、奇数件の末尾まで辿れる", width => {
    const first = calculateIndexCatalogue(13, width, 0, 300);
    const last = calculateIndexCatalogue(13, width, first.totalHeight - 300, 300);
    expect(first.cells[1].top === 0).toBe(width >= 840);
    expect(last.cells.at(-1)?.index).toBe(12);
    expect(last.cells.at(-1)!.top + last.cells.at(-1)!.height).toBe(first.totalHeight);
    expect([...first.cells, ...last.cells].every(cell => cell.left >= 0 && cell.left + cell.width <= width)).toBe(true);
  });
  it("大量登録を可視範囲に制限し、絞り込み直後の旧スクロールでも件数内に戻す", () => {
    const middle = calculateIndexCatalogue(10000, 1200, 50000, 800);
    expect(middle.cells.length).toBeLessThan(20);
    expect(middle.cells[0].index).toBeGreaterThan(500);
    const reduced = calculateIndexCatalogue(3, 1200, 50000, 800);
    expect(reduced.cells.map(cell => cell.index)).toEqual([2]);
  });
});
