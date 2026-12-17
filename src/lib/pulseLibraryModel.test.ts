import { describe, expect, it } from "vitest";
import type { CollectionElement } from "./types";
import { latestPlayed, libraryPage } from "./pulseLibraryModel";

const game = (id:number, date:string | null) => ({id,lastPlayAt:date} as CollectionElement);
describe("Pulseの作品表示", () => {
  it("登録順や不正な日付に影響されず最後に遊んだ作品を選び、元配列を並べ替えない", () => {
    const collection = [game(1,"2026-01-01"),game(2,"invalid"),game(3,"2026-03-01"),game(4,null)];
    expect(latestPlayed(collection)?.id).toBe(3);
    expect(collection.map(item => item.id)).toEqual([1,2,3,4]);
    expect(latestPlayed([game(1,null),game(2,"invalid")])).toBeNull();
    expect(latestPlayed([])).toBeNull();
  });
  it("検索で一覧が減ってもページを有効範囲へ戻し、作品を飛ばさない", () => {
    const collection = Array.from({length:50},(_,index) => game(index,null));
    expect(libraryPage(collection,2)).toMatchObject({page:2,pages:3,elements:collection.slice(48)});
    expect(libraryPage(collection.slice(0,2),2)).toMatchObject({page:0,pages:1,elements:collection.slice(0,2)});
    expect(libraryPage([],3)).toEqual({page:0,pages:1,elements:[]});
  });
});
