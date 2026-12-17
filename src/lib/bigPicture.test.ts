import { describe, expect, it } from "vitest";
import type { CollectionElement } from "@/lib/types";
import { BIG_PICTURE_PATH, canPlayInBigPicture, createBigPictureSearch, getBigPictureGames, getBigPictureSize, getPreferredStartupPath } from "./bigPicture";

const game = (id: number, changes: Partial<CollectionElement> = {}) => ({
  id, gamename: `作品${id}`, gamenameRuby: "さくひん", brandname: "ブランド", brandnameRuby: "ぶらんど",
  exePath: "", lnkPath: "", lastPlayAt: null, likeAt: null, ...changes,
} as CollectionElement);

describe("big picture library", () => {
  it("accepts the smaller size and maps removed or invalid sizes to large", () => {
    expect(getBigPictureSize("small")).toBe("small");
    expect(getBigPictureSize("standard")).toBe("standard");
    for (const value of ["large", "extra-large", undefined, null, "invalid"]) {
      expect(getBigPictureSize(value)).toBe("large");
    }
  });
  it("uses launch paths rather than stale installation dates", () => {
    const games = [game(1, { installAt: "2026-01-01" }), game(2, { exePath: "E:\\game.exe" }), game(3, { lnkPath: "E:\\game.lnk" }), game(4, { exePath: "  " })];
    expect(getBigPictureGames(games, "installed", "").map((item) => item.id)).toEqual([2, 3]);
    expect(canPlayInBigPicture(games[0])).toBe(false);
  });
  it("sorts recent games first without mutating the shared library", () => {
    const games = [game(1), game(2, { lastPlayAt: "2026-10-06" }), game(3, { lastPlayAt: "2026-10-07" })];
    expect(getBigPictureGames(games, "recent", "").map((item) => item.id)).toEqual([3, 2]);
    expect(games.map((item) => item.id)).toEqual([1, 2, 3]);
  });
  it("keeps date, title and ID order when typing, clearing and refreshing", () => {
    const games = [
      game(3, { gamename: "Ａbc", lastPlayAt: "invalid" }),
      game(2, { gamename: "Ａbc" }),
      game(1, { gamename: "続編", lastPlayAt: "2026-10-07", brandname: "ABC" }),
    ];
    const search = createBigPictureSearch(games, "all");
    for (const text of ["a", " ＡＢＣ ", "続編", "abc", ""]) {
      expect(search(text)).toEqual(text === "続編" ? [games[2]] : [games[2], games[1], games[0]]);
    }
    games[0].gamename = "変更";
    expect(createBigPictureSearch(games, "all")("abc")).toEqual([games[2], games[1]]);
  });
  it("searches normalized titles and brands within the selected filter", () => {
    const games = [game(1, { gamename: "ＡＢＣ", likeAt: "2026-01-01" }), game(2, { brandname: "ABC", exePath: "game.exe" })];
    expect(getBigPictureGames(games, "liked", " abc ").map((item) => item.id)).toEqual([1]);
    expect(getBigPictureGames(games, "all", "ぶらんど")).toHaveLength(2);
  });
});

describe("big picture explicit launch mode", () => {
  const defaults = { currentPath: "/", previousPath: "/works/7", startInBigPicture: true, isDemo: false };
  it("opens the dedicated mode only for the explicit launch request", () => {
    expect(getPreferredStartupPath(defaults)).toBe(BIG_PICTURE_PATH);
    expect(getPreferredStartupPath({ ...defaults, startInBigPicture: false })).toBe("/works/7");
    expect(getPreferredStartupPath({ ...defaults, startInBigPicture: "true" })).toBe("/works/7");
  });
  it("preserves explicit routes and public demo startup", () => {
    expect(getPreferredStartupPath({ ...defaults, currentPath: "/memos/7" })).toBeNull();
    expect(getPreferredStartupPath({ ...defaults, isDemo: true })).toBeNull();
  });
  it("does not restore a previous dedicated mode on a normal launch", () => {
    expect(getPreferredStartupPath({ ...defaults, previousPath: BIG_PICTURE_PATH, startInBigPicture: false })).toBeNull();
  });
});
