import type { CollectionElement } from "@/lib/types";

export const BIG_PICTURE_PATH = "/big-picture";
export const BIG_PICTURE_STARTUP_KEY = "big-picture-startup";
export const BIG_PICTURE_SIZE_KEY = "big-picture-size";
export type BigPictureSize = "standard" | "large" | "extra-large";
export const getBigPictureSize = (value: unknown): BigPictureSize =>
  value === "standard" || value === "extra-large" ? value : "large";
export type BigPictureFilter = "installed" | "recent" | "liked" | "all";

export const canPlayInBigPicture = (game: CollectionElement) =>
  Boolean(game.exePath?.trim() || game.lnkPath?.trim());

const normalizeSearch = (value: string) => value.normalize("NFKC").toLowerCase();
const lastPlayedTime = (game: CollectionElement) => {
  const time = game.lastPlayAt ? Date.parse(game.lastPlayAt) : 0;
  return Number.isFinite(time) ? time : 0;
};

export const getBigPictureGames = (
  games: CollectionElement[],
  filter: BigPictureFilter,
  search: string,
) => {
  const query = normalizeSearch(search.trim());
  return games
    .filter((game) => {
      if (filter === "installed" && !canPlayInBigPicture(game)) return false;
      if (filter === "recent" && !game.lastPlayAt) return false;
      if (filter === "liked" && !game.likeAt) return false;
      return !query || normalizeSearch([
        game.gamename, game.gamenameRuby, game.brandname, game.brandnameRuby,
      ].join(" ")).includes(query);
    })
    .sort((a, b) =>
      lastPlayedTime(b) - lastPlayedTime(a) ||
      a.gamename.localeCompare(b.gamename, "ja") || a.id - b.id,
    );
};

export const getPreferredStartupPath = ({
  currentPath, previousPath, startInBigPicture, isDemo,
}: {
  currentPath: string;
  previousPath: string | null;
  startInBigPicture: unknown;
  isDemo: boolean;
}) => {
  if (isDemo || (currentPath !== "" && currentPath !== "/")) return null;
  if (startInBigPicture === true) return BIG_PICTURE_PATH;
  return previousPath === BIG_PICTURE_PATH ? null : previousPath;
};
