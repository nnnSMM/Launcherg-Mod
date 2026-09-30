import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showErrorToast, showInfoToast } from "@/lib/toast";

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

  it("情報トーストを読み上げ可能なstatusとして表示する", () => {
    showInfoToast("保存しました");

    const toast = document.querySelector(".toastify") as HTMLElement;
    expect(toast.getAttribute("role")).toBe("status");
    expect(toast.getAttribute("aria-live")).toBe("polite");
    expect(toast.getAttribute("aria-atomic")).toBe("true");
  });

  it("エラートーストをalertとして表示する", () => {
    showErrorToast("保存に失敗しました");

    const toast = document.querySelector(".toastify") as HTMLElement;
    expect(toast.getAttribute("role")).toBe("alert");
    expect(toast.getAttribute("aria-live")).toBe("assertive");
  });
});
