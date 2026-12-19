import {
  commandGetAllGameCacheLastUpdated,
  commandUpdateAllGameCache,
} from "@/lib/command";
import { scrapeSql } from "@/lib/scrapeSql";
import { withRequestTimeout } from "@/lib/requestTimeout";
import type { AllGameCacheOne } from "@/lib/types";
import { fetch } from "@tauri-apps/plugin-http";
import { reportError } from "@/lib/errors";
import { systemStatus } from "@/store/systemStatus";
import { readLocalStorageJson, writeLocalStorageJson } from "@/lib/utils";

const STEP = 5000;
const MAX_SCRAPE_COUNT = 20;
export const CACHE_STATUS_RETRY_DELAY_MS = 100;

const ALL_GAME_CACHE_BASE_QUERY = `SELECT id, gamename, CASE WHEN dmm_genre='digital' AND dmm_genre_2='pcgame' THEN 'https://pics.dmm.co.jp/digital/pcgame/' || dmm || '/' || dmm || 'pl.jpg'
WHEN dmm_genre='digital' AND dmm_genre_2='doujin' THEN 'https://doujin-assets.dmm.co.jp/digital/game/' || dmm || '/' || dmm || 'pr.jpg'
WHEN dmm_genre='mono' AND dmm_genre_2='pcgame' THEN 'https://pics.dmm.co.jp/mono/game/' || dmm || '/' || dmm || 'pl.jpg'
WHEN dlsite_id IS NOT NULL AND (dlsite_domain='pro' OR dlsite_domain='soft') THEN 'https://img.dlsite.jp/modpub/images2/work/professional/' || left(dlsite_id,2) || LPAD(CAST(CAST(RIGHT(LEFT(dlsite_id, LENGTH(dlsite_id)-3), LENGTH(dlsite_id)-5) AS INTEGER) + 1 AS TEXT), LENGTH(dlsite_id)-5, '0') || '000/' || dlsite_id || '_img_main.jpg'
WHEN dlsite_id IS NOT NULL THEN 'https://img.dlsite.jp/modpub/images2/work/doujin/' || left(dlsite_id,2) || LPAD(CAST(CAST(RIGHT(LEFT(dlsite_id, LENGTH(dlsite_id)-3), LENGTH(dlsite_id)-5) AS INTEGER) + 1 AS TEXT), LENGTH(dlsite_id)-5, '0') || '000/' || dlsite_id || '_img_main.jpg'
WHEN dmm IS NOT NULL THEN 'https://pics.dmm.co.jp/mono/game/' || dmm || '/' || dmm || 'pl.jpg'
WHEN surugaya_1 IS NOT NULL AND surugaya_1 <> '0' THEN 'https://www.suruga-ya.jp/database/pics/game/' || surugaya_1 || '.jpg'
ELSE '' END AS thumbnail_url FROM gamelist`;

export const scrapeAllGameCacheOnes = async (ids: number[]) => {
  const idGameNamePairs: AllGameCacheOne[] = [];
  for (let i = 0; i < ids.length; i += STEP) {
    const inQuery = ids.map((v) => `'${v}'`).join(",");
    const query = `${ALL_GAME_CACHE_BASE_QUERY} WHERE id IN (${inQuery});`;
    const rows = await scrapeSql(query, 3);
    idGameNamePairs.push(
      ...rows.map((v) => ({ id: +v[0], gamename: v[1], thumbnailUrl: v[2] }))
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  return idGameNamePairs;
};

export const scrapeAllGame = async (idCursor = 0, verifyEmpty = false) => {
  const idGameNamePairs: AllGameCacheOne[] = [];
  for (let i = 0; i < MAX_SCRAPE_COUNT; i++) {
    const query = `${ALL_GAME_CACHE_BASE_QUERY} WHERE id >= ${idCursor} AND id < ${idCursor + STEP
      } AND model = 'PC';`;
    const headers = verifyEmpty && i === 0 ? ["id", "gamename", "thumbnail_url"] : undefined;
    const rows = await scrapeSql(query, 3, headers);
    if (!rows.length) break;
    idGameNamePairs.push(
      ...rows.map((v) => ({ id: +v[0], gamename: v[1], thumbnailUrl: v[2] }))
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    idCursor += STEP;
  }

  return idGameNamePairs;
};

const readCacheStatus = async () => {
  try {
    return {
      ok: true as const,
      value: await commandGetAllGameCacheLastUpdated(),
    };
  } catch (firstError) {
    console.warn(
      "all_game_cache の状態確認に失敗したため、一度だけ再確認します。",
      firstError,
    );
    await new Promise((resolve) =>
      setTimeout(resolve, CACHE_STATUS_RETRY_DELAY_MS),
    );
    try {
      return {
        ok: true as const,
        value: await commandGetAllGameCacheLastUpdated(),
      };
    } catch (error) {
      return { ok: false as const, error };
    }
  }
};

const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const CHECK_KEY = "launcherg:game-cache-checked";
type CheckedCache = { id: number; updatedAt: number; checkedAt: number };

const updateExistingCache = async ({ id, date }: { id: number; date: Date }) => {
  const now = Date.now();
  const updatedAt = date.getTime();
  if (!Number.isFinite(updatedAt) || now - updatedAt <= CHECK_INTERVAL) return;

  // A successful empty delta does not change MAX(created_at). Match the exact
  // database snapshot so a restore or clock change cannot suppress a new check.
  const checked = readLocalStorageJson<CheckedCache | null>(CHECK_KEY, null);
  if (checked?.id === id && checked.updatedAt === updatedAt &&
      Number.isFinite(checked.checkedAt) && checked.checkedAt <= now &&
      now - checked.checkedAt <= CHECK_INTERVAL) return;

  const games = await scrapeAllGame(id + 1, true);
  if (games.length) {
    await commandUpdateAllGameCache(games);
  } else {
    writeLocalStorageJson(CHECK_KEY, { id, updatedAt, checkedAt: now });
  }
};

export const initializeAllGameCache = async () => {
  const cacheStatus = await readCacheStatus();
  if (!cacheStatus.ok) {
    reportError("startup.allGameCache.status", cacheStatus.error);
    return;
  }
  // Only an empty database needs visible initialization. An existing catalog
  // remains usable while we check for new games.
  if (cacheStatus.value) return updateExistingCache(cacheStatus.value);

  systemStatus.set({
    isInitializing: true,
    title: "ゲームデータベースを初期化しています",
    message: "ゲームデータベースを初期化しています（初回のみ数分かかります）...",
    detail: "",
  });
  try {
    const initValue = await withRequestTimeout<AllGameCacheOne[]>(
      async (signal) => {
        const response = await fetch(
          "https://raw.githubusercontent.com/nnnSMM/Launcherg-Mod/main/script/all_games.json",
          { method: "GET", signal },
        );
        return (await response.json()) as AllGameCacheOne[];
      },
    );
    const maxId = initValue.reduce((max, game) => Math.max(max, game.id), 0);
    systemStatus.update((s) => ({
      ...s,
      title: "ゲーム情報を同期しています",
      message: "最新のゲーム情報を同期しています...",
    }));
    const games = [...initValue, ...(await scrapeAllGame(maxId + 1))];
    if (games.length) {
      systemStatus.update((s) => ({
        ...s,
        title: "データベースを更新しています",
        message: "データベースを更新しています...",
      }));
      await commandUpdateAllGameCache(games);
    }
  } finally {
    systemStatus.set({ isInitializing: false, title: "", message: "", detail: "" });
  }
};
