import { afterEach, describe, expect, it } from "vitest";
import { nativeComponentStyles } from "./nativeComponentStyles";

afterEach(() => document.body.replaceChildren());
describe("標準画面に同梱する部品CSS", () => {
  it.each(["svelte-production", "s-Development"])("外側のCSSがなくても%sの現在の構成を装飾できる", scope => {
    const target = document.createElement("div");
    target.innerHTML = `<div class="desktop-layout ${scope}"><div class="restored-home ${scope}"><section class="session-player ${scope}"></section></div><div class="stats-page ${scope}"><section class="play-journal ${scope}"></section></div><div class="bulk-editor ${scope}"></div></div>`;
    const css = nativeComponentStyles(target);
    for (const selector of [".folio-home-workspace", ".resume-player", ".journal-heading", ".journal-desk", ".folio-bulk", ".folio-state-choices", ".stats-panel"]) expect(css).toContain(selector);
    expect(css).toContain("." + scope);
    const scopes = [...css.matchAll(/\.(?:svelte-|s-)[\w-]+/g)].map(match => match[0]);
    expect(scopes.length).toBeGreaterThan(0);
    expect(new Set(scopes)).toEqual(new Set(["." + scope]));
    expect(css).toContain("@media");
  });
  it("標準部品の異なるscopeを混ぜず、表示していない部品は注入しない", () => {
    const target = document.createElement("div");
    target.innerHTML = '<div class="stats-page s-Stats"><section class="play-journal s-Journal"></section></div>';
    const css = nativeComponentStyles(target);
    expect(css).toMatch(/\.stats-panel\.s-Stats/);
    expect(css).toMatch(/\.journal-heading\.s-Journal/);
    expect(css).not.toContain(".folio-bulk");
    expect(css).not.toContain(".resume-player");
    expect(css).not.toContain("<script");
  });
  it("年間ヒートマップのセルと曜日の寸法を実部品のscopeで同梱する", () => {
    const target = document.createElement("div");
    target.innerHTML = '<section class="play-heatmap s-Heatmap"></section>';
    const css = nativeComponentStyles(target);
    expect(css).toContain(".heatmap-grid.s-Heatmap");
    expect(css).toContain(".heatmap-cell.s-Heatmap");
    expect(css).toContain(".weekday-labels.s-Heatmap");
    expect(css).toMatch(/--heatmap-cell:\s*11px/);
    expect(css).toMatch(/height:\s*var\(--heatmap-cell\)/);
    expect(css).not.toContain(".stats-panel");
  });
  it("AI編集・Session一覧・カルーセル・タブも外側のCSSに依存せず装飾する", () => {
    const target = document.createElement("div");
    target.innerHTML = '<div class="design-studio s-Studio"></div><div class="session-library s-Library"></div><div class="embla s-Carousel"></div><div class="tab-wrapper s-TabList"><div class="tab-container s-Tab"></div></div>';
    const css = nativeComponentStyles(target);
    expect(css).toContain(".design-list.s-Studio");
    expect(css).toContain(".design-card.s-Studio");
    expect(css).toContain(".studio-navigation.s-Studio");
    expect(css).toContain(".session-library.s-Library");
    expect(css).toContain(".embla__container.s-Carousel");
    expect(css).toContain(".tab-wrapper.s-TabList");
    expect(css).toContain(".tab-container.s-Tab");
    expect(css).not.toContain(".heatmap-cell");
  });
});
