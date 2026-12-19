import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { getCollectionElementSeed, getWorkById } from "@/mock/demoCatalog";

const mocks = vi.hoisted(() => ({
  getSeiyaUrl: vi.fn(),
  adjustTime: vi.fn(),
  reportError: vi.fn(),
  open: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-shell", () => ({ open: mocks.open }));
vi.mock("@/lib/command", async () => ({
  ...await vi.importActual<typeof import("@/lib/command")>("@/lib/command"),
  commandAdjustUntrackedPlayTimeSeconds: mocks.adjustTime,
  commandGetCollectionElementDailyPlayTimes: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/store/seiya", () => ({
  seiya: { getUrl: mocks.getSeiyaUrl },
}));

vi.mock("@/store/memoState", async () => {
  const { writable } = await import("svelte/store");
  return { memo: writable([]) };
});

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

import Info from "./Info.svelte";
import GlassInfo from "./GlassInfo.svelte";
import WorkLayout from "./WorkLayout.svelte";

describe("Work Info optional links", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("プレイ時間の候補は調整後の総時間を表示し、入力の誤りでは調整できない", async () => {
    const work = getWorkById(20988)!;
    mocks.getSeiyaUrl.mockResolvedValue("");
    const component = new GlassInfo({ target: document.body, props: {
      work, element: { id: work.id, gamename: work.name, playStatus: 0, totalPlayTimeSeconds: 3600 } as any,
    } });
    try {
      document.querySelector<HTMLButtonElement>('[aria-label="プレイ時間の詳細と手動調整"]')!.click();
      await tick();
      const input = document.querySelector<HTMLInputElement>(".time-sheet input")!;
      const add = document.querySelector<HTMLButtonElement>('[aria-label="増やす"]')!;
      const reduce = document.querySelector<HTMLButtonElement>('[aria-label="減らす"]')!;
      expect(add.disabled).toBe(true);
      document.querySelector<HTMLButtonElement>(".presets button:last-child")!.click();
      await tick();
      expect(input.value).toBe("2:00");
      expect(add.textContent).toContain("3時間");
      expect(reduce.textContent).toContain("0分");
      for (const value of ["1.5", "999999:59", "0:00", "abc"]) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await tick();
        expect(input.getAttribute("aria-invalid")).toBe("true");
        expect(add.disabled && reduce.disabled).toBe(true);
      }
      input.value = "１：３０";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("blur"));
      await tick();
      expect(input.value).toBe("1:30");
      expect(add.disabled).toBe(false);
      expect(add.textContent).toContain("2時間30分");
      mocks.adjustTime.mockResolvedValueOnce(5400);
      const dates = document.querySelector(".time-sheet dl")?.textContent;
      add.click();
      await vi.waitFor(() => expect(document.querySelector(".time-sheet")).toBeNull());
      expect(mocks.adjustTime).toHaveBeenCalledWith(work.id, 5400);
      document.querySelector<HTMLButtonElement>('[aria-label="プレイ時間の詳細と手動調整"]')!.click();
      await tick();
      expect(document.querySelector(".time-summary strong")?.textContent).toBe("2時間30分");
      expect(document.querySelector(".time-sheet dl")?.textContent).toBe(dates);
    } finally { component.$destroy(); localStorage.removeItem("last_active_detail_page"); }
  });

  it("Folioの作品記録ではプレイ記録と同じヒートマップを使う", async () => {
    mocks.getSeiyaUrl.mockResolvedValue("");
    const work = getWorkById(20988)!;
    const component = new Info({target:document.body,props:{work, page:"record", journal:true, element:{id:work.id, gamename:work.name, brandname:work.brandName, totalPlayTimeSeconds:0, playStatus:0} as any}});
    try {
      await vi.waitFor(() => expect(document.querySelector('.journal-heatmap .heatmap-grid')).not.toBeNull());
      expect(document.querySelector('.play-heatmap')?.textContent).toContain('このゲームの日別記録');
      component.$set({journal:false});
      await vi.waitFor(() => expect(document.querySelector('.play-heatmap')?.classList.contains('journal-heatmap')).toBe(false));
    } finally { component.$destroy(); }
  });

  it.each([["folio", true], ["orbit", false]] as const)("%sの作品ページから記録タブへ設定が届く", async (presentation, expected) => {
    mocks.getSeiyaUrl.mockResolvedValue("");
    const work = getWorkById(20988)!;
    const component = new WorkLayout({target:document.body,props:{work, presentation, sectioned:presentation === "folio", element:{id:work.id,gamename:work.name,brandname:work.brandName,thumbnail:"",totalPlayTimeSeconds:0,playStatus:0} as any}});
    try {
      const record = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent?.trim() === '記録')!;
      record.click();
      await vi.waitFor(() => expect(document.querySelector('.play-heatmap .heatmap-grid')).not.toBeNull());
      expect(document.querySelector('.play-heatmap')!.classList.contains('journal-heatmap')).toBe(expected);
    } finally { component.$destroy(); localStorage.removeItem('last_active_detail_page'); }
  });

  it.each(["標準画面", "Orbit", "Folio"])("%sの作品詳細から外部リンクを1クリックにつき1度だけ開く", async (layout) => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    mocks.getSeiyaUrl.mockResolvedValue("https://example.com/seiya");
    const work = {...getWorkById(20988)!, officialHomePage:"https://example.com/official"};
    let target: HTMLElement | ShadowRoot = document.body;
    if (layout !== "標準画面") {
      const outer = document.createElement("div");
      document.body.append(outer);
      const workspace = outer.attachShadow({mode:"open"});
      const host = document.createElement("main");
      host.dataset.nativeView = "work";
      workspace.append(host);
      target = host.attachShadow({mode:"open"});
    }
    const component = new Info({target, props:{work, element:{id:work.id, gamename:work.name, brandname:work.brandName, sellday:work.sellday, totalPlayTimeSeconds:0, firstPlayAt:null, lastPlayAt:null, playStatus:0} as any}});
    // tauri-plugin-shell also opens _blank links at body, even after preventDefault().
    const shellClick = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[target="_blank"]');
      if (anchor) void mocks.open(anchor.href);
    };
    document.body.addEventListener("click", shellClick);
    try {
      await vi.waitFor(() => expect([...target.querySelectorAll("a")].some(link => link.textContent?.includes("誠也の部屋"))).toBe(true));
      for (const [label, url] of [
        ["公式サイト", "https://example.com/official"],
        ["エロゲー批評空間", `https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=${work.id}`],
        ["誠也の部屋", "https://example.com/seiya"],
      ]) {
        const anchor = [...target.querySelectorAll("a")].find(link => link.textContent?.includes(label))!;
        for (const target of [anchor, anchor.firstElementChild!]) {
          mocks.open.mockClear();
          const event = new MouseEvent("click", {bubbles:true, cancelable:true, composed:true});
          target.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(mocks.open).toHaveBeenCalledOnce();
          expect(mocks.open).toHaveBeenCalledWith(url);
        }
      }
    } finally {
      document.body.removeEventListener("click", shellClick);
      component.$destroy();
    }
  });

  it("keeps the work view usable when the optional Seiya link fails", async () => {
    const error = new Error("network unavailable");
    mocks.getSeiyaUrl.mockRejectedValue(error);
    const work = getWorkById(20988);
    expect(work).not.toBeNull();
    const component = new Info({
      target: document.body,
      props: {
        work: work!,
        element: {
          id: work!.id,
          gamename: work!.name,
          brandname: work!.brandName,
          sellday: work!.sellday,
          totalPlayTimeSeconds: 0,
          firstPlayAt: null,
          lastPlayAt: null,
          playStatus: 0,
        } as any,
      },
    });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith("work.seiyaUrl", error);
    });

    expect(
      document.querySelector(`a[href="${work!.officialHomePage}"]`),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("エロゲー批評空間");
    component.$destroy();
  });
});

it("作品詳細で選択中のタブだけをTab移動の対象にし、矢印とHome・Endで表示を切り替える", async () => {
  localStorage.removeItem("last_active_detail_page");
  mocks.getSeiyaUrl.mockResolvedValue("");
  const component = new WorkLayout({
    target: document.body,
    props: { sectioned: true, work: getWorkById(20988)!, element: { ...getCollectionElementSeed(20988)!, thumbnail: "" } },
  });
  try {
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[0].focus();
    for (const [key, index] of [["ArrowLeft", 3], ["ArrowRight", 0], ["End", 3], ["Home", 0]] as const) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      await tick();
      expect(document.activeElement).toBe(tabs[index]);
      expect(tabs.filter(tab => tab.tabIndex === 0)).toEqual([tabs[index]]);
      expect(tabs[index].getAttribute("aria-selected")).toBe("true");
      const panel = document.getElementById(tabs[index].getAttribute("aria-controls")!)!;
      expect(panel.getAttribute("aria-labelledby")).toBe(tabs[index].id);
      expect(panel.dataset.detailPage).toBe(index === 3 ? "screenshots" : "overview");
    }
  } finally {
    component.$destroy();
    localStorage.removeItem("last_active_detail_page");
  }
});
