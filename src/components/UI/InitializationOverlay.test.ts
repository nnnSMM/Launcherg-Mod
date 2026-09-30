import { describe, expect, it } from "vitest";
import overlaySource from "./InitializationOverlay.svelte?raw";

describe("InitializationOverlay completion", () => {
  it("stops blocking input immediately when initialization completes", () => {
    expect(overlaySource).toContain('out:fade={{ duration: 0 }}');
    expect(overlaySource).not.toContain('transition:fade={{ duration: 300 }}');
    expect(overlaySource).not.toContain("pointer-events: all");
  });
});
