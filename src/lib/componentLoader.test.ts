import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ComponentLoadTimeoutError,
  loadComponentWithDeadline,
} from "@/lib/componentLoader";

describe("loadComponentWithDeadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the component module unchanged on a normal load", async () => {
    const componentModule = { default: class TestComponent {} };

    await expect(
      loadComponentWithDeadline(
        () => Promise.resolve(componentModule),
        "component.test",
      ),
    ).resolves.toBe(componentModule);
  });

  it("rejects a pending component load after the finite deadline", async () => {
    vi.useFakeTimers();
    const result = loadComponentWithDeadline(
      () => new Promise<never>(() => {}),
      "component.pending",
      100,
    );
    const capturedError = result.catch((error) => error);

    await vi.advanceTimersByTimeAsync(100);

    const error = await capturedError;
    expect(error).toBeInstanceOf(ComponentLoadTimeoutError);
    expect(error.message).toBe(
      "Timed out loading component.pending after 100ms",
    );
  });
});
