import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
import { formatLocalDateKey, parseLocalDateKey } from "@/lib/playHeatmap";
import { addSeconds, byTime, type JournalGame } from "./playJournal";

// 同じ作品を一日に複数回遊んでも、日別の一覧・年別の順位では一つにまとめる。
export function playHistoryForYear(
  elements: CollectionElement[], rows: CollectionElementDailyPlayTime[], year: number, today: string,
) {
  const byId = new Map(elements.map(element => [element.id, element]));
  const annual = new Map<number, JournalGame>();
  const days = new Map<string, Map<number, JournalGame>>();
  const prefix = year + "-";
  for (const { playDate, collectionElementId, playTimeSeconds } of rows) {
    if (!playDate.startsWith(prefix) || playDate > today || !Number.isFinite(playTimeSeconds) || playTimeSeconds <= 0) continue;
    const element = byId.get(collectionElementId);
    if (!element) continue;
    let games = days.get(playDate);
    if (!games) {
      const date = parseLocalDateKey(playDate);
      if (!date || formatLocalDateKey(date) !== playDate) continue;
      games = new Map();
      days.set(playDate, games);
    }
    addSeconds(games, element, playTimeSeconds);
    addSeconds(annual, element, playTimeSeconds);
  }
  return {
    days: [...days.keys()].sort().reverse().map(key => ({
      key, games: [...days.get(key)!.values()].sort(byTime),
    })),
    ranking: [...annual.values()].sort(byTime),
  };
}
