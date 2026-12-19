import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDailyPlayTimes: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
}));

vi.mock("@/lib/command", () => ({
  commandGetCollectionElementDailyPlayTimes: mocks.getDailyPlayTimes,
}));
vi.mock("@/store/theme", async () => ({ theme: (await import("svelte/store")).writable("dark") }));

import PlayHeatmap from "./PlayHeatmap.svelte";
import { formatLocalDateKey } from "@/lib/playHeatmap";
import { theme } from "@/store/theme";
import { tick } from "svelte";

const element = (totalPlayTimeSeconds: number, updatedAt: string) =>
  ({
    id: 1,
    gamename: "Game 1",
    thumbnail: "",
    totalPlayTimeSeconds,
    updatedAt,
  }) as any;

describe("PlayHeatmap daily play time refresh", () => {
  afterEach(() => {
    vi.clearAllMocks();
    (theme as unknown as {set: (value: string) => void}).set("dark");
    document.body.replaceChildren();
  });

  it("今日と履歴の表示日を文字で示し、短い記録を0分と区別する", () => {
    const today = formatLocalDateKey(new Date());
    const component = new PlayHeatmap({ target: document.body, props: {
      isTotalHeatmap: true, selectedDate: today, onPickDate: vi.fn(),
      totalPlayTimes: [{ collectionElementId: 1, playDate: today, playTimeSeconds: 15 }],
    } });
    try {
      const cell = document.querySelector('[role="gridcell"][aria-current="date"]');
      expect(cell?.getAttribute("aria-selected")).toBe("true");
      expect(cell?.getAttribute("aria-label")).toContain("今日");
      expect(document.querySelector(".day-info")?.textContent).toMatch(/履歴を表示中.*1分未満/);
      expect(cell?.closest(".heatmap-month")?.querySelector(".month-time")?.textContent).toBe("1分未満");
    } finally { component.$destroy(); }
  });

  it("日別記録ではタブ移動先を1つに保ち、矢印で日・週を移動できる", async () => {
    const component = new PlayHeatmap({target: document.body, props: {isTotalHeatmap: true}});
    const entries = () => [...document.querySelectorAll<HTMLElement>('[role="gridcell"][tabindex="0"]')];
    const move = async (key: string) => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
      await tick();
      expect(entries()).toEqual([document.activeElement]);
    };
    try {
      expect(entries()).toHaveLength(1);
      const initial = entries()[0];
      document.querySelector<HTMLElement>('[role="grid"]')!.focus();
      await tick();
      expect(entries()).toEqual([initial]);
      expect(document.querySelector(".heatmap-cell.outside[tabindex]")).toBeNull();
      initial.focus();
      await move("Home");
      const first = Number(entries()[0].dataset.dayIndex);
      await move("ArrowUp");
      expect(Number(entries()[0].dataset.dayIndex)).toBe(first);
      await move("ArrowRight");
      expect(Number(entries()[0].dataset.dayIndex)).toBe(first + 7);
      await move("ArrowDown");
      expect(Number(entries()[0].dataset.dayIndex)).toBe(first + 8);
      expect(document.querySelector(".heatmap-footer")?.textContent).toContain(entries()[0].getAttribute("aria-label"));
      await move("End");
      expect(entries()[0].classList.contains("outside")).toBe(false);
    } finally { component.$destroy(); }
  });

  it("作品別と全体のヒートマップにデザイン用の記録レベルを公開する", async () => {
    const today = formatLocalDateKey(new Date());
    const rows = [{collectionElementId:1, playDate:today, playTimeSeconds:600}];
    mocks.getDailyPlayTimes.mockResolvedValue(rows);
    const first = document.createElement('div'), second = document.createElement('div'); document.body.append(first, second);
    const work = new PlayHeatmap({target:first,props:{element:element(600,'2026-08-01')}});
    const total = new PlayHeatmap({target:second,props:{isTotalHeatmap:true,totalPlayTimes:rows}});
    try {
      await vi.waitFor(() => expect(first.querySelector('.heatmap-cell.active')).not.toBeNull());
      const level = first.querySelector('.heatmap-cell.active')!.getAttribute('data-heatmap-level');
      expect(Number(level)).toBeGreaterThan(0);
      expect(second.querySelector('.heatmap-cell.active')!.getAttribute('data-heatmap-level')).toBe(level);
      for (const target of [first,second]) expect(target.querySelector(`.legend-cell[data-heatmap-level="${level}"]`)).not.toBeNull();
    } finally { work.$destroy(); total.$destroy(); }
  });

  it("Folioの作品別と全体のヒートマップは明暗テーマで同じ見た目と色を使う", async () => {
    const today = formatLocalDateKey(new Date());
    const rows = [{ collectionElementId: 1, playDate: today, playTimeSeconds: 600 }];
    mocks.getDailyPlayTimes.mockResolvedValue(rows);
    const workTarget = document.createElement("div"), totalTarget = document.createElement("div");
    document.body.append(workTarget, totalTarget);
    const work = new PlayHeatmap({target:workTarget,props:{element:element(600,"2026-08-01T00:00:00Z"),journal:true}});
    const total = new PlayHeatmap({target:totalTarget,props:{isTotalHeatmap:true,totalPlayTimes:rows,journal:true}});
    try {
      await vi.waitFor(() => expect(workTarget.querySelector('.heatmap-cell.active')).not.toBeNull());
      for (const mode of ["dark", "light"]) {
        (theme as unknown as {set: (value: string) => void}).set(mode); await tick();
        const workMap = workTarget.querySelector<HTMLElement>('.play-heatmap')!;
        const totalMap = totalTarget.querySelector<HTMLElement>('.play-heatmap')!;
        expect(workMap.classList.contains('journal-heatmap')).toBe(true);
        expect(workMap.style.getPropertyValue('--heatmap-rgb')).toBe(totalMap.style.getPropertyValue('--heatmap-rgb'));
        expect(workMap.style.getPropertyValue('--heatmap-rgb')).toBe(mode === 'dark' ? '156, 205, 232' : '36, 87, 124');
        expect(workTarget.querySelector<HTMLElement>('.heatmap-cell.active')!.style.backgroundColor).toBe(totalTarget.querySelector<HTMLElement>('.heatmap-cell.active')!.style.backgroundColor);
      }
    } finally { work.$destroy(); total.$destroy(); }
  });

  it("reloads daily rows when the same game's recorded time changes", async () => {
    const today = formatLocalDateKey(new Date());
    mocks.getDailyPlayTimes
      .mockResolvedValueOnce([
        { collectionElementId: 1, playDate: today, playTimeSeconds: 600 },
      ])
      .mockResolvedValueOnce([
        { collectionElementId: 1, playDate: today, playTimeSeconds: 900 },
      ]);
    const component = new PlayHeatmap({
      target: document.body,
      props: { element: element(600, "2026-08-01T00:00:00Z") },
    });

    await vi.waitFor(() => {
      expect(mocks.getDailyPlayTimes).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[title*="10分"]')).not.toBeNull();
    });

    component.$set({
      element: element(900, "2026-08-01T00:00:10Z"),
    });

    await vi.waitFor(() => {
      expect(mocks.getDailyPlayTimes).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[title*="15分"]')).not.toBeNull();
    });
    component.$destroy();
  });

  it("keeps daily cells independent from the cumulative value", async () => {
    const today = formatLocalDateKey(new Date());
    mocks.getDailyPlayTimes.mockResolvedValue([
      { collectionElementId: 1, playDate: today, playTimeSeconds: 600 },
    ]);
    const component = new PlayHeatmap({
      target: document.body,
      props: { element: element(900, "2026-08-01T00:00:00Z") },
    });

    await vi.waitFor(() => {
      expect(document.querySelector('[title*="10分"]')).not.toBeNull();
      expect(document.querySelector('[title*="15分"]')).toBeNull();
      expect(document.body.textContent).not.toContain("累計時間");
    });
    component.$destroy();
  });

  it("uses the same empty appearance for unplayed and future days", async () => {
    mocks.getDailyPlayTimes.mockResolvedValue([]);
    const component = new PlayHeatmap({
      target: document.body,
      props: { element: element(0, "2026-08-04T00:00:00Z") },
    });

    await vi.waitFor(() => {
      const unplayedCell = document.querySelector<HTMLElement>(
        '[title$="記録なし"]',
      );
      const futureCell = document.querySelector<HTMLElement>('[title$="未到来"]');

      expect(unplayedCell).not.toBeNull();
      expect(futureCell).not.toBeNull();
      expect(futureCell?.style.backgroundColor).toBe(
        unplayedCell?.style.backgroundColor,
      );
      expect(getComputedStyle(futureCell!).opacity).toBe(
        getComputedStyle(unplayedCell!).opacity,
      );
    });
    component.$destroy();
  });

  it("全体の記録だけに選択年の合計と記録日平均を表示する", async () => {
    const component = new PlayHeatmap({
      target: document.body,
      props: { isTotalHeatmap: true, totalPlayTimes: [
        { collectionElementId: 1, playDate: "2000-01-01", playTimeSeconds: 120 },
        { collectionElementId: 1, playDate: "2000-02-01", playTimeSeconds: 240 },
      ] },
    });
    try {
      const select = document.querySelector<HTMLSelectElement>('select[aria-label="表示期間"]')!;
      select.value = "2000";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await tick();
      const summary = document.querySelector(".heatmap-footer")?.textContent;
      expect(summary).toContain("合計 6分");
      expect(summary).toContain("記録日平均 3分");
    } finally { component.$destroy(); }
  });

  it("うるう年の月ごとに記録を集計し、月をまたいで日付を選べる", async () => {
    const onPickDate = vi.fn();
    const component = new PlayHeatmap({ target: document.body, props: {
      isTotalHeatmap: true, selectedYear: 2000, onPickDate,
      totalPlayTimes: [
        { collectionElementId: 1, playDate: "2000-02-01", playTimeSeconds: 60 },
        { collectionElementId: 1, playDate: "2000-02-29", playTimeSeconds: 120 },
        { collectionElementId: 1, playDate: "2000-03-01", playTimeSeconds: 240 },
        { collectionElementId: 1, playDate: "2001-01-01", playTimeSeconds: 600 },
      ],
    } });
    try {
      const months = document.querySelectorAll(".heatmap-month");
      expect(months).toHaveLength(12);
      expect(document.querySelectorAll(".heatmap-cell")).toHaveLength(366);
      expect(months[1].querySelectorAll(".heatmap-cell")).toHaveLength(29);
      expect(months[1].querySelector(".month-time")?.textContent).toBe("3分");
      expect(months[2].querySelector(".month-time")?.textContent).toBe("4分");

      const leapDay = months[1].querySelector<HTMLElement>(".heatmap-cell:last-child")!;
      const march = months[2].querySelector<HTMLElement>(".heatmap-cell:first-child")!;
      leapDay.dispatchEvent(new Event("pointerover", { bubbles: true }));
      await tick();
      expect(document.querySelector(".heatmap-footer")?.textContent).toContain("2月29日");
      leapDay.focus();
      leapDay.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await tick();
      expect(document.activeElement).toBe(march);
      expect(document.querySelector(".heatmap-footer")?.textContent).toContain("3月1日");
      march.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      expect(onPickDate).toHaveBeenCalledWith("2000-03-01");
    } finally { component.$destroy(); }
  });

  it("作品の初回表示は記録のある直近の年を開き、同じ作品の再取得では選択を保つ", async () => {
    vi.setSystemTime(new Date(2002, 3, 1));
    const rows = [1999, 2001, 2000].map(year => ({
      collectionElementId: 1, playDate: year + "-01-01", playTimeSeconds: 600,
    }));
    rows.push({ collectionElementId: 1, playDate: "2002-12-31", playTimeSeconds: 600 });
    mocks.getDailyPlayTimes.mockResolvedValue(rows);
    const component = new PlayHeatmap({ target: document.body, props: { element: element(1800, "v1") } });
    try {
      const year = document.querySelector<HTMLSelectElement>('select[aria-label="表示期間"]')!;
      await vi.waitFor(() => expect(year.value).toBe("2001"));
      year.value = "1999";
      year.dispatchEvent(new Event("change", { bubbles: true }));
      await tick();
      component.$set({ element: element(2100, "v2") });
      await vi.waitFor(() => expect(mocks.getDailyPlayTimes).toHaveBeenCalledTimes(2));
      expect(year.value).toBe("1999");
    } finally {
      component.$destroy();
      vi.useRealTimers();
    }
  });

  it("allows every recorded year to be selected", async () => {
    const today = formatLocalDateKey(new Date());
    mocks.getDailyPlayTimes.mockResolvedValue([
      { collectionElementId: 1, playDate: "2000-01-01", playTimeSeconds: 120 },
      { collectionElementId: 1, playDate: "2000-02-01", playTimeSeconds: 240 },
      { collectionElementId: 1, playDate: today, playTimeSeconds: 600 },
    ]);
    const component = new PlayHeatmap({
      target: document.body,
      props: { element: element(720, "2026-08-01T00:00:00Z") },
    });

    await vi.waitFor(() => {
      expect(document.querySelector('[title*="10分"]')).not.toBeNull();
      expect(document.querySelector('option[value="recent"]')).toBeNull();
      expect(
        document.querySelector<HTMLSelectElement>('select[aria-label="表示期間"]')
          ?.value,
      ).toBe(`${new Date().getFullYear()}`);
      expect(document.querySelector('option[value="2000"]')).not.toBeNull();
    });

    const periodSelect = document.querySelector<HTMLSelectElement>(
      'select[aria-label="表示期間"]',
    )!;
    periodSelect.value = "2000";
    periodSelect.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => {
      expect(periodSelect.value).toBe("2000");
      expect(document.querySelector(".heatmap-footer")?.textContent).toContain("2日の記録");
      expect(document.querySelector('[title*="2分"]')).not.toBeNull();
    });
    component.$destroy();
  });
});
