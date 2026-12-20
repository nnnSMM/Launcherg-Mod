import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { open } from "@tauri-apps/plugin-dialog";
import { commandDmmShortcut } from "@/lib/command";
import DmmShortcutGuide from "./DmmShortcutGuide.svelte";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/command", () => ({ commandDmmShortcut: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("対象作品の作成手順を表示し、検索失敗後も手動指定で保存して閉じられる", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const guide = new DmmShortcutGuide({
    target: document.body,
    props: { gameId: 7, gameName: "テスト作品" },
  });
  const close = vi.fn();
  guide.$on("close", close);
  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find(node => node.textContent?.trim() === label)!;
  try {
    expect(document.body.textContent).toContain("テスト作品");
    expect(document.body.textContent).toContain("ショートカット作成");
    vi.mocked(commandDmmShortcut).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    button("再検索").click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("特定できませんでした"));
    vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce({ path: "D:/game.url", size: 142 });
    button("手動で指定").click();
    await tick();
    await vi.waitFor(() => expect(button("手動で指定").disabled).toBe(false));
    expect(commandDmmShortcut).toHaveBeenCalledTimes(1);
    button("手動で指定").click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("保存しました"));
    expect(vi.mocked(commandDmmShortcut).mock.calls).toEqual([[7, "search"], [7, { select: "D:/game.url" }]]);
    expect(close).not.toHaveBeenCalled();
    await tick();
    expect(document.activeElement).toBe(button("完了"));
    button("完了").click();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    guide.$destroy();
  }
});
