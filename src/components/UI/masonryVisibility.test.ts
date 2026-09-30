import { describe, expect, it } from "vitest";
import { calculateVisibleMasonryCells } from "./masonryVisibility";

describe("calculateVisibleMasonryCells", () => {
  it("keeps the viewport boundary and nearby buffer cells in each column", () => {
    const columns = [0, 1].map((column) =>
      Array.from({ length: 10 }, (_, index) => ({
        id: `${column}-${index}`,
        top: index * 100,
        height: 100,
      })),
    );

    const visible = calculateVisibleMasonryCells(columns, 500, 100, 1);

    expect(visible.map((cell) => cell.id)).toEqual([
      "0-3", "0-4", "0-5", "0-6", "0-7",
      "1-3", "1-4", "1-5", "1-6", "1-7",
    ]);
    expect(visible[0]).toBe(columns[0][3]);
  });

  it("returns no cells when the viewport is past every column", () => {
    expect(calculateVisibleMasonryCells([[{ top: 0, height: 100 }]], 200, 100)).toEqual([]);
  });
});
