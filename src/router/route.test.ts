import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reportError: vi.fn(),
  homeComponent: class HomeComponent {},
  routeError: new Error("home chunk failed"),
}));

vi.mock("@/lib/errors", () => ({
  reportError: mocks.reportError,
}));

type TestRoute = {
  component: () => Promise<{ default: unknown }>;
  props: Record<string, unknown>;
};

describe("recoverable routes", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.doUnmock("@/views/Home.svelte");
  });

  it("returns the original route component without adding normal-load props", async () => {
    vi.doMock("@/views/Home.svelte", () => ({
      default: mocks.homeComponent,
    }));
    const { routes } = await import("./route");
    const homeRoute = routes["/"] as unknown as TestRoute;

    await expect(homeRoute.component()).resolves.toEqual({
      default: mocks.homeComponent,
    });
    expect(homeRoute.props).toEqual({});
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("turns a route import rejection into a reported LoadFailure component", async () => {
    vi.doMock("@/views/Home.svelte", () => {
      throw mocks.routeError;
    });
    const [{ routes }, { default: LoadFailure }] = await Promise.all([
      import("./route"),
      import("@/components/UI/LoadFailure.svelte"),
    ]);
    const homeRoute = routes["/"] as unknown as TestRoute;

    const loaded = await homeRoute.component();

    expect(loaded.default).toBe(LoadFailure);
    expect(homeRoute.props).toEqual({
      error: expect.any(Error),
      scope: "route.home",
      reportOnMount: false,
    });
    expect(mocks.reportError).toHaveBeenCalledWith(
      "route.home",
      expect.any(Error),
    );
  });
});
