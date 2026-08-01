import { afterEach, describe, expect, it, vi } from "vitest";
import { fetch } from "@tauri-apps/plugin-http";
import { EXTERNAL_REQUEST_TIMEOUT_MS } from "./requestTimeout";
import { getSeiyaDataPairs } from "./scrapeSeiya";

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: vi.fn(),
}));

describe("getSeiyaDataPairs", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("応答本文が停止しても有限時間で中断する", async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(
      async (_url, options) =>
        ({
          arrayBuffer: () =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener("abort", () => {
                reject(new DOMException("aborted", "AbortError"));
              });
            }),
        }) as any,
    );

    const request = getSeiyaDataPairs();
    const rejection = expect(request).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(EXTERNAL_REQUEST_TIMEOUT_MS);

    await rejection;
  });
});
