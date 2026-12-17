import { describe, expect, it } from "vitest";
import { getGameCandidatesByFilePath } from "@/mock/demoGameMatching";

describe("demo game matching", () => {
  it.each([
    ["サクラノ詩", 4529],
    ["サクラノ詩 春ノ雪", 11396],
  ])("matches the shortcut %s outside the install folder", (title, id) => {
    const [candidate] = getGameCandidatesByFilePath(
      `C:/Novel/${title}.lnk`,
      0.8,
      1,
    );
    expect(candidate?.id).toBe(id);
  });

  it("lists the main game first and only once for the short title", () => {
    const ids = getGameCandidatesByFilePath("C:/Novel/サクラノ詩.lnk").map(
      (game) => game.id,
    );
    expect(ids[0]).toBe(4529);
    expect(ids.filter((id) => id === 4529)).toHaveLength(1);
  });

  it.each([
    ["C:/Novel/サクラノ詩 春ノ雪/サクラノ詩.lnk", 11396],
    [
      "C:/サクラノ詩 -櫻の森の上を舞う- 10th Anniversary Edition/bin/サクラノ詩.exe",
      39075,
    ],
    ["C:/Novel/サクラノ詩 春ノ雪/サクラノ詩.url", 4529],
  ])("uses the explicit edition folder except for URLs in %s", (path, id) => {
    expect(getGameCandidatesByFilePath(path, 0.8, 1)[0]?.id).toBe(id);
  });

  it("matches a real game from its parent folder when the exe is a shared engine", () => {
    const [candidate] = getGameCandidatesByFilePath(
      "E:\\VisualNovel\\key\\Summer Pockets REFLECTION BLUE\\SiglusEngine.exe",
      0.8,
      1,
    );

    expect(candidate?.id).toBe(29016);
  });

  it("matches a short Japanese parent folder when the exe name is generic", () => {
    const [candidate] = getGameCandidatesByFilePath(
      "E:\\VisualNovel\\枕\\サクラノ詩\\BGI.exe",
      0.8,
      1,
    );

    expect(candidate?.id).toBe(4529);
  });

  it("keeps a derived title match when the parent folder names it exactly", () => {
    const [candidate] = getGameCandidatesByFilePath(
      "E:\\VisualNovel\\枕\\サクラノ詩 春ノ雪\\BGI.exe",
      0.8,
      1,
    );

    expect(candidate?.id).toBe(11396);
  });

  it("uses a path-specific correction for nekoneko Sumire", () => {
    const [candidate] = getGameCandidatesByFilePath(
      "E:\\VisualNovel\\nekoneko\\すみれ\\すみれ.exe",
      0.8,
      1,
    );

    expect(candidate?.id).toBe(20178);
  });

  it("filters installer-like files before automatic linking", () => {
    const candidates = getGameCandidatesByFilePath(
      "E:\\VisualNovel\\枕\\サクラノ詩\\Uninstaller.exe",
      0.8,
      1,
    );

    expect(candidates).toEqual([]);
  });
});
