import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { Writable } from "svelte/store";
import Pages from "./Pages.svelte";
import { location } from "svelte-spa-router";
import { loadComponentWithDeadline } from "@/lib/componentLoader";
import BrandMark from "@/components/UI/BrandMark.svelte";

vi.mock("svelte-spa-router", async () => ({
  location: (await import("svelte/store")).writable("/"),
}));
vi.mock("@/lib/componentLoader", () => ({ loadComponentWithDeadline: vi.fn() }));
vi.mock("@/lib/errors", () => ({ reportError: vi.fn() }));

it("デモ読込中や失敗後に紹介ページへ戻れて、起動後はアプリがナビゲーションを保持する", async () => {
  const load = vi.mocked(loadComponentWithDeadline);
  let finish!: (module: { default: typeof BrandMark }) => void;
  load.mockReturnValueOnce(new Promise(resolve => finish = resolve))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ default: BrandMark });
  const go = async (hash: string) => {
    (location as Writable<string>).set(hash);
    await tick();
  };
  const page = new Pages({ target: document.body });
  try {
    expect(document.querySelector(".landing")).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
    await go("/demo");
    await go("/landing");
    finish({ default: BrandMark });
    await tick();
    expect(document.querySelector(".landing")).toBeTruthy();
    await go("/stats");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
    await go("/");
    expect(document.querySelector(".landing")).toBeTruthy();
    await go("/demo");
    await vi.waitFor(() => expect(document.querySelector("body > svg")).toBeTruthy());
    const mounted = document.querySelector('body > svg');
    await go("/");
    expect(document.querySelector('body > svg')).toBe(mounted);
    expect(load).toHaveBeenCalledTimes(3);
  } finally {
    page.$destroy();
  }
});
