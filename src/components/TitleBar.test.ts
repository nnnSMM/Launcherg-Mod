import { describe, expect, it } from "vitest";
import titleBarSource from "./TitleBar.svelte?raw";

describe("TitleBar bulk edit action", () => {
  it("keeps the play-status bulk edit action icon-only", () => {
    const button = titleBarSource.match(
      /aria-label=\{navLabels\.bulkEdit\}[\s\S]*?<\/button>/,
    )?.[0];

    expect(button).toBeDefined();
    expect(button).toContain("class={titlebarIconButtonClass}");
    expect(button).not.toContain("<span");
  });

  it("does not expose native tooltips on window controls", () => {
    const controls = titleBarSource.match(
      /<!-- window controls -->[\s\S]*?<\/div>\s*<\/div>/,
    )?.[0];

    expect(controls).toBeDefined();
    expect(controls).toContain('aria-label="閉じる"');
    expect(controls).not.toContain('title="閉じる"');
    expect(controls).not.toContain('title="最小化"');
    expect(controls).not.toContain('title={isMaximized');
  });
});
