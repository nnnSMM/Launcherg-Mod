import { expect, it, vi } from "vitest";
import type { CollectionElement } from "@/lib/types";
import { commandGetGameCacheById } from "@/lib/command";
import { showErrorToast, showInfoToast } from "@/lib/toast";
import OtherInformation from "./OtherInformation.svelte";

vi.mock("@/lib/command", () => ({ commandGetGameCacheById: vi.fn() }));
vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn(), showInfoToast: vi.fn() }));

it("情報を開いたときだけURLを取得し、取得失敗時にも登録済みの値だけをコピーできる", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(commandGetGameCacheById).mockRejectedValueOnce(new Error("offline"));
  const element = { id: 7, gamename: "対象作品", exePath: "D:\\ゲーム\\launch.exe" } as CollectionElement;
  const closed = new OtherInformation({ target: document.body, props: { isOpen: false, element } });
  closed.$destroy();
  expect(commandGetGameCacheById).not.toHaveBeenCalled();
  const modal = new OtherInformation({ target: document.body, props: { isOpen: true, element } });
  try {
    await vi.waitFor(() => expect(document.body.textContent).toContain("取得できませんでした"));
    expect(commandGetGameCacheById).toHaveBeenCalledWith(7);
    expect(document.querySelector('[aria-label="ショートカットの場所をコピー"]')).toBeNull();
    const copy = document.querySelector<HTMLButtonElement>('[aria-label="実行ファイルの場所をコピー"]')!;
    copy.click();
    await vi.waitFor(() => expect(showInfoToast).toHaveBeenCalledOnce());
    expect(writeText).toHaveBeenCalledWith(element.exePath);
    writeText.mockRejectedValueOnce(new Error("denied"));
    copy.click();
    await vi.waitFor(() => expect(showErrorToast).toHaveBeenCalledOnce());
  } finally {
    modal.$destroy();
    vi.unstubAllGlobals();
  }
});
