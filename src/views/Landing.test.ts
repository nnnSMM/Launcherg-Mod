import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { existsSync } from "node:fs";
import Landing from "./Landing.svelte";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("公開デモの画面例は手動で切り替え、選択した画面のローカル画像を表示する", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  const page = new Landing({ target: document.body });
  try {
    const group = document.querySelector('[aria-label="画面を選択"]')!;
    const buttons = group.querySelectorAll("button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      button.click();
      await tick();
      expect(group.querySelector('[aria-pressed="true"]')).toBe(button);
      const preview = document.querySelector("figure img")!;
      expect(preview.getAttribute("alt")).toBe(button.textContent?.trim());
      expect(existsSync("public/" + preview.getAttribute("src"))).toBe(true);
    }
    expect(document.querySelector('a[href="#/demo"]')).toBeTruthy();
  } finally {
    page.$destroy();
  }
});
