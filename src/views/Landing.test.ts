import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { existsSync } from "node:fs";
import Landing from "./Landing.svelte";

vi.mock("svelte", async () => ({
  ...await vi.importActual<typeof import("svelte")>("svelte"),
  onMount: (callback: () => void) => callback(),
}));
vi.mock("@/lib/command", () => ({ commandSetAppSetting: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("公開デモの画面例は手動で切り替え、選択した画面のローカル画像を表示する", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  const page = new Landing({ target: document.body });
  try {
    const group = document.querySelector('[aria-label="画面を選択"]')!;
    const buttons = group.querySelectorAll("button");
    expect([...buttons].map(button => button.textContent?.trim())).toEqual([
      "ライブラリ", "作品詳細", "プレイ記録", "画像一覧", "メモ",
    ]);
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

const latest = "https://github.com/nnnSMM/Launcherg-Mod/releases/latest";
const zip = "https://github.com/nnnSMM/Launcherg-Mod/releases/download/20260524/Launcherg_20260524_x64_ja-JP.msi.zip";

it.each([
  ["公開済み", [zip + ".sig", zip], zip],
  ["未公開", [], latest],
  ["異なる配布元", [zip.replace("github.com", "example.com")], latest],
] as const)("配布先が%sのときに最新版の案内と手順のリンクを揃える", async (_, urls, target) => {
  const json = vi.fn().mockResolvedValue({
    tag_name: "20260524",
    name: "0.4.0",
    assets: urls.map(browser_download_url => ({ browser_download_url })),
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json }));
  const page = new Landing({ target: document.body });
  try {
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
    await tick();
    expect([...document.querySelectorAll<HTMLAnchorElement>(".download, ol a")].map(a => a.href)).toEqual([target, target]);
  } finally {
    page.$destroy();
  }
});

it("通信失敗時も古いZIPを配布せず、最新のリリース一覧から入手できる", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const page = new Landing({ target: document.body });
  try {
    await tick();
    expect(document.querySelector(".download")?.getAttribute("href")).toBe(latest);
  } finally {
    page.$destroy();
  }
});

it("日付と作品で記録を切り替え、両テーマともアプリ全体の画面例だけを使う", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  const page = new Landing({ target: document.body });
  const buttons = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"] button`)];
  try {
    for (const mode of ["dark", "light"] as const) {
      if (mode === "light") {
        document.querySelector<HTMLButtonElement>('[aria-label="ライトモードに切り替え"]')!.click();
        await tick();
      }
      const seen = new Set<string>();
      const verifyScreens = () => {
        for (const image of document.images) {
          const path = image.getAttribute("src")!;
          expect(path).toMatch(/^\.\/demo-images\/screens\/(home|stats|work(-\d+)?|gallery|memo)(-light)?\.webp$/);
          expect(path.endsWith("-light.webp")).toBe(mode === "light");
          expect(existsSync("public/" + path)).toBe(true);
          seen.add(path);
        }
      };
      for (const screen of buttons("画面を選択")) {
        screen.click();
        await tick();
        verifyScreens();
      }
      const days = buttons("遊んだ日を選択");
      expect(days).toHaveLength(7);
      for (const day of days) {
        day.click();
        await tick();
        expect(day.getAttribute("aria-pressed")).toBe("true");
        for (const entry of buttons("作品を選択")) {
          entry.click();
          await tick();
          expect(entry.getAttribute("aria-pressed")).toBe("true");
          expect(document.querySelector<HTMLImageElement>(".art img")!.alt).toContain(entry.querySelector("span:not([aria-hidden])")!.textContent);
          verifyScreens();
        }
      }
      expect(seen.size).toBe(8);
    }
  } finally {
    page.$destroy();
  }
});
