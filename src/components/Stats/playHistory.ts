import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
import { formatLocalDateKey, parseLocalDateKey } from "@/lib/playHeatmap";
import type { JournalGame } from "./playJournal";

function addSeconds(games: Map<number, JournalGame>, element: CollectionElement, seconds: number) {
  const current = games.get(element.id);
  if (current) current.seconds += seconds;
  else games.set(element.id, { element, seconds });
}

const byTime = (a: JournalGame, b: JournalGame) => b.seconds - a.seconds || a.element.id - b.element.id;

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
    const date = parseLocalDateKey(playDate);
    if (!date || formatLocalDateKey(date) !== playDate) continue;
    const element = byId.get(collectionElementId);
    if (!element) continue;
    const games = days.get(playDate) ?? new Map<number, JournalGame>();
    addSeconds(games, element, playTimeSeconds);
    days.set(playDate, games);
    addSeconds(annual, element, playTimeSeconds);
  }
  return {
    days: [...days.keys()].sort().reverse().map(key => ({
      key, games: [...days.get(key)!.values()].sort(byTime),
    })),
    ranking: [...annual.values()].sort(byTime),
  };
}
