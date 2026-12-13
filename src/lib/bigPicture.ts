import type { CollectionElement } from "@/lib/types";

export const BIG_PICTURE_PATH = "/big-picture";
export const BIG_PICTURE_SIZE_KEY = "big-picture-size";
export type BigPictureSize = "small" | "standard" | "large";
export const getBigPictureSize = (value: unknown): BigPictureSize =>
  value === "small" || value === "standard" ? value : "large";
export type BigPictureFilter = "installed" | "recent" | "liked" | "all";

export const canPlayInBigPicture = (game: CollectionElement) =>
  Boolean(game.exePath?.trim() || game.lnkPath?.trim());

const normalizeSearch = (value: string) => value.normalize("NFKC").toLowerCase();
const lastPlayedTime = (game: CollectionElement) => {
  const time = game.lastPlayAt ? Date.parse(game.lastPlayAt) : 0;
  return Number.isFinite(time) ? time : 0;
};

// The view rebuilds this snapshot on library or filter changes, including in-place updates.
export function createBigPictureSearch(games: CollectionElement[], filter: BigPictureFilter) {
  const compare = new Intl.Collator("ja").compare;
  const sorted = games
    .filter(game => {
      if (filter === "installed") return canPlayInBigPicture(game);
      if (filter === "recent") return !!game.lastPlayAt;
      if (filter === "liked") return !!game.likeAt;
      return true;
    })
    .map(game => ({ game, time: lastPlayedTime(game) }))
    .sort((a, b) => b.time - a.time || compare(a.game.gamename, b.game.gamename) || a.game.id - b.game.id)
    .map(item => item.game);

  let terms: string[] | undefined;
  return (search: string) => {
    const query = normalizeSearch(search.trim());
    if (!query) return sorted;
    const index = terms ??= sorted.map(game => normalizeSearch([
      game.gamename, game.gamenameRuby, game.brandname, game.brandnameRuby,
    ].join(" ")));
    return sorted.filter((_, i) => index[i].includes(query));
  };
}

export const getBigPictureGames = (games: CollectionElement[], filter: BigPictureFilter, search: string) =>
  createBigPictureSearch(games, filter)(search);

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
  // An empty hash is already the library. Pushing "/" would send a second
  // navigation while the initial route is still loading.
  return previousPath === "/" || previousPath === BIG_PICTURE_PATH ? null : previousPath;
};
