import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  showInfoToast: vi.fn(),
}));

vi.mock("svelte-spa-router", () => ({
  push: mocks.push,
}));

vi.mock("@/lib/toast", () => ({
  showInfoToast: mocks.showInfoToast,
}));

import { showGameRegistrationToast } from "@/lib/gameRegistrationToast";

describe("showGameRegistrationToast", () => {
  beforeEach(() => {
    mocks.push.mockReset();
    mocks.showInfoToast.mockReset();
  });

  it("登録完了トーストをクリックすると追加したゲームの詳細へ移動する", () => {
    showGameRegistrationToast({
      id: 4529,
      gamename: "サクラノ詩 & 向日葵",
    });

    expect(mocks.showInfoToast).toHaveBeenCalledWith(
      "サクラノ詩 & 向日葵を登録しました。",
      3000,
      expect.any(Function),
    );

    const onClick = mocks.showInfoToast.mock.calls[0][2];
    onClick();

    expect(mocks.push).toHaveBeenCalledWith(
      "/works/4529?gamename=%E3%82%B5%E3%82%AF%E3%83%A9%E3%83%8E%E8%A9%A9%20%26%20%E5%90%91%E6%97%A5%E8%91%B5",
    );
  });
});
