import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
import { formatLocalDateKey, parseLocalDateKey } from "@/lib/playHeatmap";

export type JournalGame = { element: CollectionElement; seconds: number };
export type JournalDay = { key: string; date: Date; seconds: number; games: JournalGame[] };

export function addSeconds(games: Map<number, JournalGame>, element: CollectionElement, seconds: number) {
  const current = games.get(element.id);
  if (current) current.seconds += seconds;
  else games.set(element.id, { element, seconds });
}

export const byTime = (a: JournalGame, b: JournalGame) => b.seconds - a.seconds || a.element.id - b.element.id;

export function buildJournalMonth(elements: CollectionElement[], rows: CollectionElementDailyPlayTime[], month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const days: JournalDay[] = Array.from({length:count}, (_, index) => {
    const date = new Date(first.getFullYear(), first.getMonth(), index + 1);
    return {key:formatLocalDateKey(date), date, seconds:0, games:[]};
  });
  const byDate = new Map(days.map(day => [day.key, { day, games: new Map<number, JournalGame>() }]));
  const byId = new Map(elements.map(element => [element.id, element]));
  for (const { playDate, collectionElementId, playTimeSeconds } of rows) {
    // The calendar already contains every valid local YYYY-MM-DD key for this month.
    const entry = byDate.get(playDate);
    if (!entry || playDate.length !== 10 || !Number.isFinite(playTimeSeconds) || playTimeSeconds <= 0) continue;
    const element = byId.get(collectionElementId);
    if (!element) continue;
    entry.day.seconds += playTimeSeconds;
    addSeconds(entry.games, element, playTimeSeconds);
  }
  const totals = new Map<number, JournalGame>();
  for (const { day, games } of byDate.values()) {
    day.games = [...games.values()].sort(byTime);
    for (const game of day.games) addSeconds(totals, game.element, game.seconds);
  }
  const games = [...totals.values()].sort(byTime);
  const cells: (JournalDay | null)[] = [...Array(first.getDay()).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  return {days, cells, games, seconds:days.reduce((sum,day) => sum + day.seconds,0), activeDays:days.filter(day => day.seconds > 0).length};
}

export function latestJournalDate(elements: CollectionElement[], rows: CollectionElementDailyPlayTime[]) {
  const ids = new Set(elements.map(element => element.id));
  let latest = "";
  for (const { playDate, collectionElementId, playTimeSeconds } of rows) {
    if (playDate <= latest || !ids.has(collectionElementId) || !Number.isFinite(playTimeSeconds) || playTimeSeconds <= 0) continue;
    const date = parseLocalDateKey(playDate);
    if (date && formatLocalDateKey(date) === playDate) latest = playDate;
  }
  return parseLocalDateKey(latest);
}
