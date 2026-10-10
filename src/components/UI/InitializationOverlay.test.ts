import { describe, expect, it } from "vitest";
import overlaySource from "./InitializationOverlay.svelte?raw";

describe("InitializationOverlay completion", () => {
  it("keeps navigation available while initialization is running", () => {
    expect(overlaySource).toContain('pointer-events-none');
    expect(overlaySource).not.toContain('pointer-events-auto');
    expect(overlaySource).not.toContain('inset-0');
    expect(overlaySource).not.toContain('transition:fade={{ duration: 300 }}');
    expect(overlaySource).not.toContain("pointer-events: all");
  });
});
