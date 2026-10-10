import { beforeEach, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { createPlayNext, normalizePlayNext, PLAY_NEXT_KEY, resolvePlayNext } from "./playNext";
import type { CollectionElement } from "@/lib/types";

beforeEach(() => localStorage.clear());
describe("次に遊ぶリスト", () => {
  it("保存値を検証し、重複・無効ID・未知の形式を無視する", () => {
    expect(normalizePlayNext([1, 1, 2, "3", -1, 0, 1.5, null])).toEqual([1, 2]);
    expect(normalizePlayNext({ ids: [1] })).toEqual([]);
    localStorage.setItem(PLAY_NEXT_KEY, '[1,1,"2",3]');
    expect(get(createPlayNext())).toEqual([1, 3]);
  });
  it("追加・取り外し・並び替えを保存し、再作成で復元する", () => {
    const queue = createPlayNext();
    queue.toggle(1); queue.toggle(2); queue.toggle(3);
    queue.move(3, -1);
    expect(get(queue)).toEqual([1, 3, 2]);
    queue.move(1, -1); queue.move(2, 1); queue.move(999, -1);
    expect(get(queue)).toEqual([1, 3, 2]);
    queue.remove(3); queue.toggle(1); queue.toggle(Number.NaN);
    expect(get(createPlayNext())).toEqual([2]);
  });
  it("一覧の検索・一時的な空データ・削除済みIDで保存した順序を壊さない", () => {
    localStorage.setItem(PLAY_NEXT_KEY, "[1,99,2,3]");
    const queue = createPlayNext();
    const collection = [1, 2, 3].map(id => ({ id } as CollectionElement));
    expect(resolvePlayNext(get(queue), [])).toEqual([]);
    expect(resolvePlayNext(get(queue), collection).map(item => item.id)).toEqual([1, 2, 3]);
    queue.move(2, -1, [1, 2, 3]);
    expect(resolvePlayNext(get(queue), collection).map(item => item.id)).toEqual([2, 1, 3]);
    expect(get(queue)).toContain(99);
  });
});
