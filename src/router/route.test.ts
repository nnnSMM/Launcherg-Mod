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
  component: (() => Promise<{ default: unknown }>) & { loading?: unknown };
  userData?: { loadingComponent: unknown };
  props: Record<string, unknown>;
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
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

  it("shows a stable loading surface while a route chunk is loading", async () => {
    const [{ routes }, { default: RouteLoading }] = await Promise.all([
      import("./route"),
      import("@/components/UI/RouteLoading.svelte"),
    ]);
    const homeRoute = routes["/"] as unknown as TestRoute;

    expect(homeRoute.component.loading).toBeUndefined();
    expect(homeRoute.userData?.loadingComponent).toBe(RouteLoading);
  });

  it("uses a detail-shaped loading surface for individual game pages", async () => {
    const [{ routes }, { default: WorkLoading }] = await Promise.all([
      import("./route"),
      import("@/components/Work/WorkLoading.svelte"),
    ]);
    const workRoute = routes["/works/:id"] as unknown as TestRoute;

    expect(workRoute.component.loading).toBeUndefined();
    expect(workRoute.userData?.loadingComponent).toBe(WorkLoading);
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

  it("does not let a stale route failure attach fallback props to a newer load", async () => {
    const first = deferred<{ default: unknown }>();
    const second = deferred<{ default: unknown }>();
    const { recoverableRoute } = await import("./route");
    const loader = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const route = recoverableRoute(
      "route.concurrent",
      loader,
    ) as unknown as TestRoute;

    const staleLoad = route.component();
    const currentLoad = route.component();
    second.resolve({ default: mocks.homeComponent });
    await expect(currentLoad).resolves.toEqual({
      default: mocks.homeComponent,
    });
    first.reject(new Error("stale route failure"));
    await staleLoad;

    expect(route.props).toEqual({});
  });

  it("does not let a stale success clear the current route failure", async () => {
    const first = deferred<{ default: unknown }>();
    const second = deferred<{ default: unknown }>();
    const currentError = new Error("current route failure");
    const { recoverableRoute } = await import("./route");
    const route = recoverableRoute(
      "route.concurrent",
      vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    ) as unknown as TestRoute;

    const staleLoad = route.component();
    const currentLoad = route.component();
    second.reject(currentError);
    await currentLoad;
    first.resolve({ default: mocks.homeComponent });
    await staleLoad;

    expect(route.props).toEqual({
      error: currentError,
      scope: "route.concurrent",
      reportOnMount: false,
    });
  });

  it("keeps the current error when two concurrent route loads fail", async () => {
    const first = deferred<{ default: unknown }>();
    const second = deferred<{ default: unknown }>();
    const staleError = new Error("stale route failure");
    const currentError = new Error("current route failure");
    const { recoverableRoute } = await import("./route");
    const route = recoverableRoute(
      "route.concurrent",
      vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    ) as unknown as TestRoute;

    const staleLoad = route.component();
    const currentLoad = route.component();
    second.reject(currentError);
    await currentLoad;
    first.reject(staleError);
    await staleLoad;

    expect(route.props).toEqual({
      error: currentError,
      scope: "route.concurrent",
      reportOnMount: false,
    });
  });
});
