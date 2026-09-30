import { describe, expect, it } from "vitest";
import memoSource from "./Memo.svelte?raw";

describe("Memo initial presentation", () => {
  it("waits for game metadata before changing the background", () => {
    expect(memoSource).toContain("$: bgImage = currentElement");
    expect(memoSource).toMatch(/: null;\s+\$: if \(bgImage\)/);
  });

  it("does not steal focus when the editor is opened", () => {
    expect(memoSource).toContain("autofocus: false");
    expect(memoSource).not.toContain("autofocus: true");
  });

  it("recreates the editor when the route changes to another game", () => {
    expect(memoSource).toContain("{#key id}");
    expect(memoSource).toContain("{/key}");
  });
});
