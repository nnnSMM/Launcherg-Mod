import { tick } from "svelte";
import { expect, it, vi } from "vitest";
import type { CollectionElement } from "@/lib/types";
import { commandDeleteCollectionElement } from "@/lib/command";
import DeleteElement from "./DeleteElement.svelte";

vi.mock("@/lib/command", () => ({
  commandDeleteCollectionElement: vi.fn(),
  commandDeleteCollectionElementLogical: vi.fn(),
}));

it("削除対象を示し、確認に進むとキャンセルを選択し、戻ると元の操作に復帰する", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const component = new DeleteElement({
    target: document.body,
    props: { isOpen: true, element: { id: 7, gamename: "確認用の作品" } as CollectionElement },
  });
  try {
    const byLabel = (label: string) =>
      Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === label)!;
    expect(document.body.textContent).toContain("確認用の作品");
    byLabel("完全削除").click();
    await tick();
    expect(document.body.textContent).toContain("確認用の作品");
    expect(document.activeElement).toBe(byLabel("キャンセル"));
    byLabel("キャンセル").click();
    await tick();
    expect(document.activeElement).toBe(byLabel("完全削除"));
    expect(commandDeleteCollectionElement).not.toHaveBeenCalled();
  } finally {
    component.$destroy();
    vi.unstubAllGlobals();
  }
});
