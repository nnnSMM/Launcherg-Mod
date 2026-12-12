import { tick } from "svelte";
import { expect, it } from "vitest";
import PlayPopover from "./PlayPopover.svelte";
import SettingPopover from "./SettingPopover.svelte";

const options = () => [...document.querySelectorAll("button")];

it("起動メニューの先頭は現在のユーザーで、管理者としての起動は明示したときだけ実行する", () => {
  const menu = new PlayPopover({ target: document.body });
  const events: string[] = [];
  menu.$on("play", () => events.push("play"));
  menu.$on("playAdmin", () => events.push("admin"));
  menu.$on("close", () => events.push("close"));
  try {
    const [normal, admin] = options();
    expect(normal.textContent).toContain("現在のユーザー");
    normal.click();
    expect(events).toEqual(["close", "play"]);
    admin.click();
    expect(events).toEqual(["close", "play", "close", "admin"]);
  } finally {
    menu.$destroy();
  }
});

it("登録内容の変更先を一つにまとめ、起動先があるときだけフォルダーを開ける", async () => {
  const menu = new SettingPopover({ target: document.body, props: { canOpenFolder: false } });
  const events: string[] = [];
  menu.$on("selectChange", () => events.push("change"));
  menu.$on("selectDelete", () => events.push("delete"));
  menu.$on("selectOpen", () => events.push("open"));
  try {
    expect(options().some(b => b.textContent?.includes("フォルダー"))).toBe(false);
    const changes = options().filter(b => b.textContent?.includes("変更"));
    expect(changes).toHaveLength(1);
    changes[0].click();
    menu.$set({ canOpenFolder: true });
    await tick();
    options().find(b => b.textContent?.includes("フォルダー"))!.click();
    const last = options().at(-1)!;
    expect(last.textContent).toContain("削除");
    last.click();
    expect(events).toEqual(["change", "open", "delete"]);
  } finally {
    menu.$destroy();
  }
});
