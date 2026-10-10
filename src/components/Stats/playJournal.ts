import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
import { formatLocalDateKey, parseLocalDateKey } from "@/lib/playHeatmap";

export type JournalGame = { element: CollectionElement; seconds: number };
export type JournalDay = { key: string; date: Date; seconds: number; games: JournalGame[] };
export function buildJournalMonth(elements: CollectionElement[], rows: CollectionElementDailyPlayTime[], month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const days: JournalDay[] = Array.from({length:count}, (_, index) => {
    const date = new Date(first.getFullYear(), first.getMonth(), index + 1);
    return {key:formatLocalDateKey(date), date, seconds:0, games:[]};
  });
  const byDate = new Map(days.map(day => [day.key, day]));
  const byId = new Map(elements.map(element => [element.id, element]));
  for (const row of rows) {
    const date = parseLocalDateKey(row.playDate);
    const day = date && formatLocalDateKey(date) === row.playDate ? byDate.get(row.playDate) : undefined;
    const element = byId.get(row.collectionElementId);
    if (!day || !element || !Number.isFinite(row.playTimeSeconds) || row.playTimeSeconds <= 0) continue;
    day.seconds += row.playTimeSeconds;
    const game = day.games.find(game => game.element.id === element.id);
    if (game) game.seconds += row.playTimeSeconds;
    else day.games.push({element, seconds:row.playTimeSeconds});
  }
  const totals = new Map<number, JournalGame>();
  for (const day of days) {
    day.games.sort((a,b) => b.seconds - a.seconds || a.element.id - b.element.id);
    for (const game of day.games) {
      const total = totals.get(game.element.id);
      if (total) total.seconds += game.seconds;
      else totals.set(game.element.id, {...game});
    }
  }
  const games = [...totals.values()].sort((a,b) => b.seconds - a.seconds || a.element.id - b.element.id);
  const cells: (JournalDay | null)[] = [...Array(first.getDay()).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  return {days, cells, games, seconds:days.reduce((sum,day) => sum + day.seconds,0), activeDays:days.filter(day => day.seconds > 0).length};
}

export function latestJournalDate(elements: CollectionElement[], rows: CollectionElementDailyPlayTime[]) {
  const ids = new Set(elements.map(element => element.id));
  return rows.filter(row => {
    const date = parseLocalDateKey(row.playDate);
    return date && formatLocalDateKey(date) === row.playDate && ids.has(row.collectionElementId) && Number.isFinite(row.playTimeSeconds) && row.playTimeSeconds > 0;
  })
    .map(row => parseLocalDateKey(row.playDate)).filter((date):date is Date => date !== null)
    .sort((a,b) => b.getTime() - a.getTime())[0] ?? null;
}
