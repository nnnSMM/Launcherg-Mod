import { get, writable } from "svelte/store";
import { describe, expect, it } from "vitest";
import { createBigPictureSearch } from "./bigPicture";
import { collectionElementsToOptions, useFilter } from "./filter";
import type { CollectionElement } from "./types";

const games = [
  { id: 4529, gamename: "サクラノ詩 -櫻の森の上を舞う-", gamenameRuby: "サクラノウタサクラノモリノウエヲマウ", brandname: "枕", brandnameRuby: "マクラ" },
  { id: 26245, gamename: "さくら、もゆ。", gamenameRuby: "サクラモユアズザナイツレインカーネーション", brandname: "FAVORITE", brandnameRuby: "フェイバリット" },
  { id: 31597, gamename: "終のステラ", gamenameRuby: "ツイノステラ", brandname: "Key", brandnameRuby: "キー" },
] as CollectionElement[];

describe("作品・ブランドの読み検索", () => {
  it("一覧とBig Pictureで、表記と読みを同じ条件で検索できる", () => {
    const query = writable("");
    const options = writable(collectionElementsToOptions(games));
    const { filtered } = useFilter(query, options, () => get(options), 0);
    const stop = filtered.subscribe(() => {});
    const big = createBigPictureSearch(games, "all");
    for (const [text, ids] of [
      ["さくら", [4529, 26245]], ["サクラ", [4529, 26245]],
      ["サクラノ詩", [4529]], ["さくらの詩", [4529]], ["サクラノウタ", [4529]],
      ["枕", [4529]], ["まくら", [4529]], ["ﾏｸﾗ", [4529]],
      ["サクラモユ", [26245]], ["さくらもゆ", [26245]], ["サクラ、モユ。", [26245]],
      ["ﾌｪｲﾊﾞﾘｯﾄ", [26245]], [" ｆａｖｏｒｉｔｅ ", [26245]],
      ["終のステラ", [31597]], ["ツイノステラ", [31597]], ["ついのすてら", [31597]],
      ["キー", [31597]], ["きー", [31597]], ["該当なし", []],
    ] as const) {
      query.set(text);
      expect(get(filtered).map(o => o.value), text).toEqual(ids);
      expect(big(text).map(g => g.id).sort((a, b) => a - b), text).toEqual(ids);
    }
    query.set("sakuranouta");
    expect(get(filtered).map(o => o.value)).toEqual([4529]);
    stop();
  });

  it("読みが届く前も表示名で検索でき、取得後は入力中の条件で再検索する", () => {
    const query = writable("すてら");
    const options = writable(collectionElementsToOptions([{ ...games[2], gamenameRuby: "" }]));
    const { filtered } = useFilter(query, options, () => get(options), 0);
    const stop = filtered.subscribe(() => {});
    expect(get(filtered)).toHaveLength(1);
    query.set("ツイノステラ");
    expect(get(filtered)).toHaveLength(0);
    options.set(collectionElementsToOptions(games));
    expect(get(filtered).map(o => o.value)).toEqual([31597]);
    stop();
  });

  it("長音を展開する読みと英字からのかな変換も検索できる", () => {
    const options = writable(collectionElementsToOptions([
      { ...games[0], gamenameRuby: "ゲーム", brandnameRuby: "kuma" },
    ]));
    const query = writable("");
    const { filtered } = useFilter(query, options, () => get(options), 0);
    const stop = filtered.subscribe(() => {});
    for (const text of ["げえむ", "くま", "geemu", "ｹﾞｰﾑ"]) {
      query.set(text);
      expect(get(filtered), text).toHaveLength(1);
    }
    stop();
  });
});
