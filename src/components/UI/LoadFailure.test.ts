import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reportError: vi.fn(),
}));

vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {
    ...actual,
    onMount: (callback: () => void) => callback(),
  };
});

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

describe("LoadFailure", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("reports the load failure and reloads from the recovery button", async () => {
    const reload = vi.fn();
    const error = new Error("load failed");
    const { default: LoadFailure } = await import("./LoadFailure.svelte");
    const component = new LoadFailure({
      target: document.body,
      props: { error, scope: "component.test", reload },
    });
    const { tick } = await import("svelte");
    await tick();

    expect(mocks.reportError).toHaveBeenCalledWith("component.test", error);
    const button = document.querySelector("button");
    expect(button?.textContent).toContain("再読み込み");
    expect(button?.classList.contains("bg-accent-primary")).toBe(true);
    button?.click();
    expect(reload).toHaveBeenCalledOnce();

    component.$destroy();
  });

  it("does not duplicate a failure already reported by the route loader", async () => {
    const { default: LoadFailure } = await import("./LoadFailure.svelte");
    const component = new LoadFailure({
      target: document.body,
      props: {
        error: new Error("reported"),
        scope: "route.test",
        reportOnMount: false,
      },
    });
    const { tick } = await import("svelte");
    await tick();

    expect(mocks.reportError).not.toHaveBeenCalled();

    component.$destroy();
  });
});
