import { beforeEach, describe, expect, it, vi } from "vitest";
const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/command", () => ({ commandReadMemoImage: read }));
import { isManagedGameMemoImagePath, readManagedMemoImage } from "./memoImageSecurity";

describe("remote memo image authorization", () => {
  beforeEach(() => read.mockReset());
  it.each([
    "C:/private/image.png", "C:/save/game-memos/43/image.png",
    "C:/save/game-memos/42/../43/image.png", "//server/game-memos/42/image.png",
    "C:/save/game-memos/42/image.png:secret", "C:/save/game-memos/42/image.svg",
  ])("rejects %s before invoking native read", async (path) => {
    await expect(readManagedMemoImage(42, path)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it("uses the native boundary and never falls back after its refusal", async () => {
    const path = "C:\\save\\game-memos\\42\\image.png";
    expect(isManagedGameMemoImagePath(42, path)).toBe(true);
    read.mockResolvedValueOnce([1, 2]);
    expect(await readManagedMemoImage(42, path)).toEqual(new Uint8Array([1, 2]));
    expect(read).toHaveBeenCalledWith(42, path);
    read.mockRejectedValueOnce(new Error("outside resolved root"));
    await expect(readManagedMemoImage(42, path)).rejects.toThrow("outside resolved root");
    expect(read).toHaveBeenCalledTimes(2);
  });
});
