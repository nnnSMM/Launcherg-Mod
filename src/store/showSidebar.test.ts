import { expect, it, vi } from "vitest";
import { get } from "svelte/store";

it("通常画面のサイドバー設定だけを復元して保存する", async () => {
  vi.resetModules();
  localStorage.setItem("show-sidebar", "false");
  localStorage.setItem("pulse-show-sidebar", "true");
  const { showSidebar } = await import("./showSidebar");
  expect(get(showSidebar)).toBe(false);
  showSidebar.update(value => !value);
  expect(localStorage.getItem("show-sidebar")).toBe("true");
  localStorage.clear();
});
