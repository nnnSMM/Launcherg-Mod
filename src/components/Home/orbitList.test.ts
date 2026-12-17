import { describe, expect, it } from "vitest";
import { calculateOrbitList, ORBIT_ROW_HEIGHT } from "./orbitList";

describe("Orbitの作品リストの仮想化", () => {
  it("空のコレクションには行も余白も作らない", () => {
    expect(calculateOrbitList(0, 5000, 800)).toEqual({ totalHeight: 0, indices: [] });
  });
  it("大量の作品でも画面と周辺の行だけを描画する", () => {
    const plan = calculateOrbitList(10000, ORBIT_ROW_HEIGHT * 500, 720);
    expect(plan.totalHeight).toBe(ORBIT_ROW_HEIGHT * 10000);
    expect(plan.indices[0]).toBe(499);
    expect(plan.indices).toContain(507);
    expect(plan.indices.length).toBeLessThanOrEqual(10);
  });
  it("下部で検索を絞っても存在しない作品を参照しない", () => {
    expect(calculateOrbitList(2, 50000, 800)).toEqual({ totalHeight: 224, indices: [1] });
  });
  it("負のスクロールや未測定の画面でも先頭を表示する", () => {
    const plan = calculateOrbitList(10, -100, 0);
    expect(plan.indices[0]).toBe(0);
    expect(plan.indices.every((index) => index >= 0 && index < 10)).toBe(true);
  });
});
