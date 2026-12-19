import { describe, expect, it } from "vitest";
import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
import { buildJournalMonth, latestJournalDate } from "./playJournal";

const games = [1, 2].map(id => ({id, gamename:`Game ${id}`} as CollectionElement));
const row = (id:number, date:string, seconds:number):CollectionElementDailyPlayTime => ({collectionElementId:id, playDate:date, playTimeSeconds:seconds});

describe("月ごとのプレイ記録", () => {
  it("同じ日の重複行を作品ごとに合算し、月別合計から日別の値を変更しない", () => {
    const result = buildJournalMonth(games, [row(1,"2024-02-01",60), row(1,"2024-02-01",120), row(2,"2024-02-01",600), row(1,"2024-02-29",420), row(1,"2024-03-01",999)], new Date(2024,1,15));
    expect(result.seconds).toBe(1200);
    expect(result.activeDays).toBe(2);
    expect(result.days[0].games.map(game=>game.seconds)).toEqual([600,180]);
    expect(result.games.map(game=>[game.element.id,game.seconds])).toEqual([[1,600],[2,600]]);
    expect(result.days[28].seconds).toBe(420);
  });
  it("うるう年と月初の曜日に合わせて7列のカレンダーを構成する", () => {
    const result = buildJournalMonth(games, [], new Date(2024,1,1));
    expect(result.days).toHaveLength(29);
    expect(result.cells).toHaveLength(35);
    expect(result.cells.slice(0,4)).toEqual([null,null,null,null]);
    expect(result.cells[4]?.key).toBe("2024-02-01");
    expect(result.cells[32]?.key).toBe("2024-02-29");
    expect(result.cells.slice(33)).toEqual([null,null]);
  });
  it("不正な日付・時間と未登録作品は月計にも最後の記録にも含めない", () => {
    const rows = [row(1,"2024-02-30",500), row(1,"2024-02-02",NaN), row(1,"2024-02-02",Infinity), row(1,"2024-02-02",-1), row(1,"2024-02-02",0), row(99,"2024-12-31",100),row(2,"2024-02-01",60)];
    expect(buildJournalMonth(games,rows,new Date(2024,1,1)).seconds).toBe(60);
    expect(latestJournalDate(games,rows)).toEqual(new Date(2024,1,1));
    expect(latestJournalDate(games,[])).toBeNull();
  });
  it("最新行が先頭でも不正な末日や時刻付きの行を除き、同時間は作品IDの順に並べる", () => {
    const rows = [row(2,"2024-02-29",2), row(1,"2024-02-29T00:00:00",30), row(2,"2024-02-30",40),
      row(1,"2024-02-29",3), row(2,"2024-02-29",1), row(1,"2024-02-01",20)];
    expect(latestJournalDate(games, rows)).toEqual(new Date(2024,1,29));
    const month = buildJournalMonth(games, rows, new Date(2024,1,1));
    expect(month.days[28].games.map(game => game.element.id)).toEqual([1,2]);
    expect(month.seconds).toBe(26);
  });
});
