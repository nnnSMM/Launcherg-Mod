import {
  commandGetAllGameCacheLastUpdated,
  commandUpdateAllGameCache,
} from "@/lib/command";
import { scrapeSql } from "@/lib/scrapeSql";
import { withRequestTimeout } from "@/lib/requestTimeout";
import type { AllGameCacheOne } from "@/lib/types";
import { fetch } from "@tauri-apps/plugin-http";
import { reportError } from "@/lib/errors";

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

export const scrapeAllGame = async (idCursor = 0) => {
  const idGameNamePairs: AllGameCacheOne[] = [];
  for (let i = 0; i < MAX_SCRAPE_COUNT; i++) {
    const query = `${ALL_GAME_CACHE_BASE_QUERY} WHERE id >= ${idCursor} AND id < ${idCursor + STEP
      } AND model = 'PC';`;
    const rows = await scrapeSql(query, 3);
    if (!rows.length) {
      console.log(
        `end within ${i + 1} loop. games.length: ${idGameNamePairs.length}`
      );
      break;
    }
    idGameNamePairs.push(
      ...rows.map((v) => ({ id: +v[0], gamename: v[1], thumbnailUrl: v[2] }))
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    idCursor += STEP;
  }

  return idGameNamePairs;
};

import { systemStatus } from "@/store/systemStatus";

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

export const initializeAllGameCache = async () => {
  systemStatus.set({
    isInitializing: true,
    title: "ゲームデータベースを確認しています",
    message: "ゲームデータベースの状態を確認しています...",
    detail: "確認が完了するまで、アプリケーションの操作を制限しています。",
  });
  try {
    let objValue: AllGameCacheOne[] = [];
    const cacheStatus = await readCacheStatus();
    if (!cacheStatus.ok) {
      reportError("startup.allGameCache.status", cacheStatus.error);
      return;
    }

    const lastUpdated = cacheStatus.value;
    if (lastUpdated) {
      const now = new Date();
      if (
        now.getTime() - lastUpdated.date.getTime() >
        1000 * 60 * 60 * 24 * 1
      ) {
        systemStatus.update((s) => ({
          ...s,
          title: "ゲーム情報を同期しています",
          message: "不足しているゲーム情報を取得しています...",
          detail: "同期が完了するまで、アプリケーションの操作を制限しています。",
        }));
        objValue = await scrapeAllGame(lastUpdated.id + 1);
      }
    } else {
      systemStatus.update((s) => ({
        ...s,
        title: "ゲームデータベースを初期化しています",
        message: "ゲームデータベースを初期化しています（初回のみ数分かかります）...",
        detail:
          "ゲームデータベースの準備が完了するまで、アプリケーションの操作を制限しています。",
      }));
      const initValue = await withRequestTimeout<AllGameCacheOne[]>(
        async (signal) => {
          const response = await fetch(
            "https://raw.githubusercontent.com/nnnSMM/Launcherg-Mod/main/script/all_games.json",
            { method: "GET", signal },
          );
          return (await response.json()) as AllGameCacheOne[];
        },
      );
      const maxId = initValue.reduce(
        (acc, cur) => (acc > cur.id ? acc : cur.id),
        0
      );
      systemStatus.update((s) => ({
        ...s,
        title: "ゲーム情報を同期しています",
        message: "最新のゲーム情報を同期しています...",
        detail: "同期が完了するまで、アプリケーションの操作を制限しています。",
      }));
      objValue = [...initValue, ...(await scrapeAllGame(maxId + 1))];
    }

    if (objValue.length > 0) {
      systemStatus.update((s) => ({
        ...s,
        title: "データベースを更新しています",
        message: "データベースを更新しています...",
        detail: "更新が完了するまで、アプリケーションの操作を制限しています。",
      }));
      await commandUpdateAllGameCache(objValue);
    }
  } finally {
    systemStatus.set({
      isInitializing: false,
      title: "",
      message: "",
      detail: "",
    });
  }
};
