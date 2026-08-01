import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkById } from "@/mock/demoCatalog";

const mocks = vi.hoisted(() => ({
  getSeiyaUrl: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/store/seiya", () => ({
  seiya: { getUrl: mocks.getSeiyaUrl },
}));

vi.mock("@/store/memo", async () => {
  const { writable } = await import("svelte/store");
  return { memo: writable([]) };
});

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

import Info from "./Info.svelte";

describe("Work Info optional links", () => {
  afterEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("keeps the work view usable when the optional Seiya link fails", async () => {
    const error = new Error("network unavailable");
    mocks.getSeiyaUrl.mockRejectedValue(error);
    const work = getWorkById(20988);
    expect(work).not.toBeNull();
    const component = new Info({
      target: document.body,
      props: {
        work: work!,
        element: {
          id: work!.id,
          gamename: work!.name,
          brandname: work!.brandName,
          sellday: work!.sellday,
          totalPlayTimeSeconds: 0,
          firstPlayAt: null,
          lastPlayAt: null,
          playStatus: 0,
        } as any,
      },
    });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith("work.seiyaUrl", error);
    });

    expect(
      document.querySelector(`a[href="${work!.officialHomePage}"]`),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("ErogameScape");
    component.$destroy();
  });
});
