import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionElement } from "@/lib/types";
import GameCard from "./GameCard.svelte";
import { tick } from "svelte";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("svelte-spa-router", () => ({
  link: () => ({ destroy() {} }),
}));

const element: CollectionElement = {
  id: 7,
  gamename: "テストゲーム",
  gamenameRuby: "てすとげーむ",
  brandname: "テストブランド",
  brandnameRuby: "てすとぶらんど",
  sellday: "2026-08-08",
  isNukige: false,
  installAt: null,
  firstPlayAt: null,
  lastPlayAt: null,
  likeAt: null,
  playStatus: 0,
  totalPlayTimeSeconds: 0,
  registeredAt: "2026-08-08T00:00:00Z",
  exePath: "C:\\Games\\test.exe",
  lnkPath: "",
  icon: "",
  thumbnail: "C:\\Games\\thumbnail.png",
  thumbnailWidth: 1280,
  thumbnailHeight: 720,
  updatedAt: "2026-08-08T00:00:00Z",
};

describe("GameCard", () => {
  let component: GameCard | undefined;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    component?.$destroy();
    component = undefined;
  });

  it("画像上の再生ボタンからゲームIDを通知する", () => {
    component = new GameCard({
      target: document.body,
      props: { collectionElement: element },
    });
    const play = vi.fn();
    component.$on("play", play);

    const button = document.querySelector(
      'button[aria-label="テストゲームを起動"]',
    ) as HTMLButtonElement | null;

    expect(button).not.toBeNull();
    expect(button?.className).toContain("group-hover:opacity-100");
    expect(button?.className).toContain("h-12");
    expect(button?.className).toContain("w-12");
    expect(button?.getAttribute("title")).toBeNull();
    expect(button?.querySelector(".i-material-symbols-play-arrow-rounded")).not.toBeNull();

    button?.click();

    expect(play).toHaveBeenCalledOnce();
    expect(play.mock.calls[0][0].detail).toEqual({ id: 7 });
  });

  it("起動中は再生ボタンを無効化して連打させない", () => {
    component = new GameCard({
      target: document.body,
      props: { collectionElement: element, isLaunching: true },
    });
    const play = vi.fn();
    component.$on("play", play);

    const button = document.querySelector(
      'button[aria-label="テストゲームを起動中"]',
    ) as HTMLButtonElement | null;

    expect(button?.disabled).toBe(true);
    expect(button?.querySelector(".i-material-symbols-progress-activity")).not.toBeNull();
    button?.click();
    expect(play).not.toHaveBeenCalled();
  });

  it("実行パスがないゲームには再生ボタンを表示しない", () => {
    component = new GameCard({
      target: document.body,
      props: {
        collectionElement: { ...element, exePath: "", lnkPath: "" },
      },
    });

    expect(document.querySelector("button")).toBeNull();
  });

  it("表示するプレイ記録がなければホバー背景の枠を作らず、記録更新にも追従する", async () => {
    component = new GameCard({ target: document.body, props: { collectionElement: element } });
    expect(document.querySelector(".game-card-meta")).toBeNull();
    expect(document.querySelector(".game-card-title")?.textContent).toContain(element.gamename);

    component.$set({ collectionElement: { ...element, lastPlayAt: "2026-10-01T12:00:00Z" } });
    await tick();
    expect(document.querySelector(".game-card-meta")?.textContent).toContain("最終プレイ:");
    expect(document.querySelector(".game-card-meta")?.textContent).not.toContain("プレイ時間:");

    component.$set({ collectionElement: { ...element, totalPlayTimeSeconds: 3600 } });
    await tick();
    expect(document.querySelector(".game-card-meta")?.textContent).toContain("プレイ時間:");
    expect(document.querySelector(".game-card-meta")?.textContent).not.toContain("最終プレイ:");

    component.$set({ collectionElement: element });
    await tick();
    expect(document.querySelector(".game-card-meta")).toBeNull();
  });
});
