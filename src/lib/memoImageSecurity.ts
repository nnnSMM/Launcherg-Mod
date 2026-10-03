import { commandReadMemoImage } from "@/lib/command";

// この照合は早期拒否用。許可の根拠はnative側の管理ルート/canonical検証であり、
// メモ本文・localStorage・この文字列検査だけでファイルの読込を許可してはいけない。
export const isManagedGameMemoImagePath = (gameId: number, path: string): boolean => {
  if (!Number.isSafeInteger(gameId) || gameId <= 0 ||
      Array.from(path).some((character) => character.charCodeAt(0) < 32)) return false;
  const normalized = path.replace(/\\/g, "/");
  if (!/^(?:[a-z]:\/|\/)/i.test(normalized) || normalized.startsWith("//")) return false;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return false;
  // 管理ディレクトリの画像以外は本文に含まれていても読み込まない。
  return new RegExp(
    `(?:^|/)game-memos/${gameId}/[^/:]+\\.(?:png|jpe?g|gif|webp)$`,
    "i",
  ).test(normalized) && !normalized.slice(/^[a-z]:/i.test(normalized) ? 2 : 0).includes(":");
};

export const readManagedMemoImage = async (gameId: number, path: string): Promise<Uint8Array> => {
  if (!isManagedGameMemoImagePath(gameId, path)) {
    throw new Error("管理対象外のメモ画像はリモートへ送信できません");
  }
  // canonical逸脱/symlink/他gameの検証と読込は同じnative境界で実施する。
  // nativeが拒否した場合、汎用readFileへのfallbackは行わない。
  return new Uint8Array(await commandReadMemoImage(gameId, path));
};
