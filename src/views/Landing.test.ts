import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { existsSync, readFileSync } from "node:fs";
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
      const mode = document.querySelector("figcaption [aria-pressed=true]")?.textContent?.trim();
      expect(preview.getAttribute("alt")).toBe(button.textContent?.trim() + (mode ? "（" + mode + "）" : ""));
      expect(existsSync("public/" + preview.getAttribute("src"))).toBe(true);
    }
    expect(document.querySelector('a[href="#/demo"]')).toBeTruthy();
  } finally {
    page.$destroy();
  }
});

it("紹介ページとREADMEから同じYouTubeの紹介動画を開ける", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  const page = new Landing({ target: document.body });
  try {
    const video = document.querySelector<HTMLAnchorElement>('.hero a[href^="https://www.youtube.com/watch"]')!;
    expect(video.textContent).toContain("YouTube");
    expect(new URL(video.href).searchParams.get("v")).toBe("swsQemN2Lg0");
    expect(readFileSync("README.md", "utf8")).toContain(`](${video.href})`);
  } finally {
    page.$destroy();
  }
});

it("紹介ページの2つの使い方リンクがREADMEの基本操作を直接開く", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  const page = new Landing({ target: document.body });
  try {
    const guide = new URL("https://github.com/nnnSMM/Launcherg-Mod/blob/main/README.md#基本的な使い方");
    const links = document.querySelectorAll<HTMLAnchorElement>("a.manual, a.more");
    expect([...links].map(link => link.href)).toEqual([guide.href, guide.href]);
    expect(readFileSync("README.md", "utf8").split(/\r?\n/)).toContain("## " + decodeURIComponent(guide.hash.slice(1)));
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
          expect(path).toMatch(/^\.\/demo-images\/screens\/(home|stats|analysis|work(-\d+)?|gallery(-list)?|memo)(-light)?\.webp$/);
          expect(path.endsWith("-light.webp")).toBe(mode === "light");
          expect(existsSync("public/" + path)).toBe(true);
          seen.add(path);
        }
      };
      for (const screen of buttons("画面を選択")) {
        screen.click();
        await tick();
        verifyScreens();
        const category = screen.textContent?.trim();
        const modes = buttons(category + "の表示形式");
        const files = category === "プレイ記録" ? ["stats", "analysis"] : category === "画像一覧" ? ["gallery", "gallery-list"] : [];
        expect(modes).toHaveLength(files.length);
        for (const [i, option] of modes.entries()) {
          option.click();
          await tick();
          expect(screen.getAttribute("aria-pressed")).toBe("true");
          expect(option.getAttribute("aria-pressed")).toBe("true");
          const preview = document.querySelector<HTMLImageElement>("figure img")!;
          expect(preview.alt).toContain(option.textContent?.trim());
          expect(preview.src).toContain("/screens/" + files[i] + (mode === "light" ? "-light.webp" : ".webp"));
          verifyScreens();
        }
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
      expect(seen.size).toBe(10);
    }
  } finally {
    page.$destroy();
  }
});
