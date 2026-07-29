import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showInfoToast } from "@/lib/toast";

describe("showInfoToast", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("クリック可能なトーストはクリック処理を実行する", () => {
    const onClick = vi.fn();

    showInfoToast("ゲームを登録しました。", 3000, onClick);

    const toast = document.querySelector(".toastify") as HTMLElement;
    expect(toast).not.toBeNull();
    expect(toast.style.cursor).toBe("pointer");

    toast.click();

    expect(onClick).toHaveBeenCalledOnce();
  });
});
