import { describe, expect, it, vi } from "vitest";
import { createLaunchModeRouting, type LaunchRequest } from "./launchModeRouting";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const fixture = (read = vi.fn().mockResolvedValue({ mode: "normal", revision: 0 })) => {
  let path = "/";
  let send!: (request: LaunchRequest) => void;
  const stop = vi.fn();
  const initialize = vi.fn(async (mode) => { path = mode === "big-picture" ? "/big-picture" : "/works/7"; });
  const navigate = vi.fn(async (next: string) => { path = next; });
  const onError = vi.fn();
  const routing = createLaunchModeRouting({
    subscribe: async (receive) => { send = receive; return stop; },
    read, initialize, navigate, currentPath: () => path, onError,
  });
  return { routing, send: (request: LaunchRequest) => send(request), read, initialize, navigate, stop, onError, path: () => path };
};

describe("native launch routing", () => {
  it("starts cold remote launches directly in big picture", async () => {
    const f = fixture(vi.fn().mockResolvedValue({ mode: "big-picture", revision: 0 }));
    await f.routing.ready;
    expect(f.initialize).toHaveBeenCalledOnce();
    expect(f.initialize).toHaveBeenCalledWith("big-picture");
    expect(f.path()).toBe("/big-picture");
    f.routing.dispose();
  });
  it("switches an existing PC instance for remote and normal invocations", async () => {
    const f = fixture();
    await f.routing.ready;
    expect(f.initialize).toHaveBeenCalledOnce();
    expect(f.initialize).toHaveBeenCalledWith("normal");
    f.send({ mode: "big-picture", revision: 1 });
    await vi.waitFor(() => expect(f.path()).toBe("/big-picture"));
    f.send({ mode: "normal", revision: 2 });
    await vi.waitFor(() => expect(f.path()).toBe("/"));
    expect(f.initialize).toHaveBeenCalledOnce();
    f.routing.dispose();
  });
  it("keeps the current PC detail screen on another normal invocation", async () => {
    const f = fixture();
    await f.routing.ready;
    f.send({ mode: "normal", revision: 1 });
    await Promise.resolve();
    expect(f.path()).toBe("/works/7");
    expect(f.navigate).not.toHaveBeenCalled();
    f.routing.dispose();
  });
  it("ignores an older initial snapshot after an incoming request", async () => {
    const snapshot = deferred<LaunchRequest>();
    const f = fixture(vi.fn(() => snapshot.promise));
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce());
    f.send({ mode: "big-picture", revision: 1 });
    await vi.waitFor(() => expect(f.initialize).toHaveBeenCalledWith("big-picture"));
    snapshot.resolve({ mode: "normal", revision: 0 });
    await f.routing.ready;
    expect(f.initialize).toHaveBeenCalledOnce();
    expect(f.path()).toBe("/big-picture");
    f.routing.dispose();
  });
  it("unsubscribes if destroyed before registration finishes", async () => {
    const registration = deferred<() => void>();
    const stop = vi.fn();
    const read = vi.fn();
    const initialize = vi.fn();
    const routing = createLaunchModeRouting({ subscribe: () => registration.promise, read, initialize, navigate: vi.fn(), currentPath: () => "/", onError: vi.fn() });
    routing.dispose();
    registration.resolve(stop);
    await routing.ready;
    expect(stop).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
  });
  it("does not route after destruction during the native read", async () => {
    const snapshot = deferred<LaunchRequest>();
    const f = fixture(vi.fn(() => snapshot.promise));
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce());
    f.routing.dispose();
    snapshot.resolve({ mode: "big-picture", revision: 0 });
    await f.routing.ready;
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("reports read failure and falls back without blocking later requests", async () => {
    const error = new Error("native read failed");
    const f = fixture(vi.fn().mockRejectedValue(error));
    await f.routing.ready;
    expect(f.onError).toHaveBeenCalledWith(error);
    expect(f.initialize).toHaveBeenCalledWith("normal");
    f.send({ mode: "big-picture", revision: 1 });
    await vi.waitFor(() => expect(f.path()).toBe("/big-picture"));
    f.routing.dispose();
  });
});
