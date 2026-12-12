import { tick } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import type { CollectionElement } from "@/lib/types";
import { commandDeleteCollectionElement, commandDeleteCollectionElementLogical } from "@/lib/command";
import { deleteTab } from "@/store/tabs";
import DeleteElement from "./DeleteElement.svelte";

vi.mock("@/lib/command", () => ({
  commandDeleteCollectionElement: vi.fn(),
  commandDeleteCollectionElementLogical: vi.fn(),
}));
vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: { refetch: vi.fn() },
}));
vi.mock("@/store/tabs", async () => ({
  tabs: (await import("svelte/store")).readable([
    { id: 11, type: "works", workId: 3 },
    { id: 12, type: "works", workId: 7 },
  ]),
  deleteTab: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

it("削除対象を示し、確認に進むとキャンセルを選択し、戻ると元の操作に復帰する", async () => {
  const component = new DeleteElement({
    target: document.body,
    props: { isOpen: true, element: { id: 7, gamename: "確認用の作品" } as CollectionElement },
  });
  try {
    const byLabel = (label: string) =>
      Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === label)!;
    expect(document.body.textContent).toContain("確認用の作品");
    const removeChoice = document.querySelector<HTMLButtonElement>('[aria-label="完全削除"]')!;
    expect(document.querySelector<HTMLButtonElement>('[aria-label="未インストール状態にする"]')?.disabled).toBe(true);
    removeChoice.click();
    await tick();
    expect(document.body.textContent).toContain("確認用の作品");
    expect(document.activeElement).toBe(byLabel("キャンセル"));
    byLabel("キャンセル").click();
    await tick();
    expect(document.activeElement).toBe(document.querySelector('[aria-label="完全削除"]'));
    expect(commandDeleteCollectionElement).not.toHaveBeenCalled();
  } finally {
    component.$destroy();
    vi.unstubAllGlobals();
  }
});

it("完全削除を連打しても確定せず、明示して確定すると対象の作品タブだけを閉じる", async () => {
  const component = new DeleteElement({
    target: document.body,
    props: { isOpen: true, element: { id: 7, gamename: "対象作品", exePath: "app.exe" } as CollectionElement },
  });
  try {
    const pointerClick = (timeStamp: number, detail = 1) =>
      Object.defineProperty(new MouseEvent("click", { detail }), "timeStamp", { value: timeStamp });
    document.querySelector<HTMLButtonElement>('[aria-label="完全削除"]')!
      .dispatchEvent(pointerClick(1000));
    await tick();
    const confirm = document.querySelector<HTMLButtonElement>('[data-variant="error"]')!;
    confirm.dispatchEvent(pointerClick(1150, 2));
    expect(commandDeleteCollectionElement).not.toHaveBeenCalled();
    confirm.dispatchEvent(pointerClick(1700));
    confirm.click();
    await vi.waitFor(() => expect(deleteTab).toHaveBeenCalledWith(12));
    expect(commandDeleteCollectionElement).toHaveBeenCalledOnce();
    expect(commandDeleteCollectionElement).toHaveBeenCalledWith(7);
    expect(commandDeleteCollectionElementLogical).not.toHaveBeenCalled();
  } finally {
    component.$destroy();
    vi.unstubAllGlobals();
  }
});
