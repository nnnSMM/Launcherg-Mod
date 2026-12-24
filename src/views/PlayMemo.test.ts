import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import PlayMemo from "./PlayMemo.svelte";
import { memo, receiveMemoStorage } from "@/store/memoState";

vi.mock("@/lib/command", () => ({ commandGetCollectionElement: async () => ({ gamename: "作品" }) }));
vi.mock("@/store/skyway", () => ({ skyWay: { syncMemo: vi.fn() } }));

it("作品ごとの本文を即時保存し、他のウィンドウの変更と削除を反映する", async () => {
  const key = "smde_memo-42";
  localStorage.setItem(key, "# 前回");
  const view = new PlayMemo({ target: document.body, props: { gameId: 42 } });
  try {
    const input = document.querySelector("textarea")!;
    expect(document.querySelector("header button")).toBeNull();
    expect(input.value).toBe("# 前回");
    input.value += "\n次の目標";
    input.dispatchEvent(new Event("input"));
    expect(localStorage.getItem(key)).toBe(input.value);
    receiveMemoStorage(new StorageEvent("storage", { key, newValue: input.value }));
    expect(get(memo)[0]).toEqual({ workId: 42, value: input.value, lastModified: "remote" });
    window.dispatchEvent(new StorageEvent("storage", { key: "smde_memo-43" }));
    await tick();
    expect(input.value).toBe("# 前回\n次の目標");
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    await tick();
    expect(input.value).toBe("");
  } finally {
    view.$destroy();
    memo.set([]);
    localStorage.removeItem(key);
  }
});
