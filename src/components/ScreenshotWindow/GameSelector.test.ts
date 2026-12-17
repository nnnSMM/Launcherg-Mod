import { tick } from "svelte";
import { expect, it } from "vitest";
import type { CollectionElement } from "@/lib/types";
import GameSelector from "./GameSelector.svelte";

it.each(["作品2", "さくひんに"])("スクリーンショットの作品検索「%s」で該当する作品だけを表示する", async (query) => {
  const target = document.createElement("div");
  const games = [
    { id: 1, gamename: "作品1" },
    { id: 2, gamename: "作品2", gamenameRuby: "サクヒンニ" },
  ] as CollectionElement[];
  const selector = new GameSelector({
    target,
    props: { games, selectedGameId: null, selectedGameName: "すべてのゲーム" },
  });
  try {
    target.querySelector("button")!.click();
    await tick();
    const input = target.querySelector("input")!;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    const results = Array.from(target.querySelectorAll("button[title]"), b => b.textContent?.trim());
    expect(results).toEqual(["作品2"]);
  } finally {
    selector.$destroy();
  }
});
