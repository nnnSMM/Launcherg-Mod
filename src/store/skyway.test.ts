import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  contextCreate: vi.fn(),
  roomFindOrCreate: vi.fn(),
  createDataStream: vi.fn(),
  httpFetch: vi.fn(),
  reportError: vi.fn(),
  showErrorToast: vi.fn(),
  createMobileCompanionUrl: vi.fn(() => "https://companion.test/"),
  getRoomId: vi.fn(() => "room-id"),
  createChunks: vi.fn(),
  sidebarRefetch: vi.fn(),
  sidebarValue: vi.fn(() => []),
}));

vi.mock("@skyway-sdk/room", () => ({
  SkyWayContext: { Create: mocks.contextCreate },
  SkyWayRoom: { FindOrCreate: mocks.roomFindOrCreate },
  SkyWayStreamFactory: { createDataStream: mocks.createDataStream },
  uuidV4: () => "uuid",
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: mocks.httpFetch,
}));

vi.mock("../store/memo", () => ({
  memo: { update: vi.fn() },
}));

vi.mock("@/lib/command", () => ({
  commandSaveFullscreenScreenshot: vi.fn(),
  commandSendRightClick: vi.fn(),
  commandTogglePauseTracking: vi.fn(),
  commandGetTrackingState: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: mocks.showErrorToast,
}));

vi.mock("@/lib/errors", () => ({
  getFriendlyErrorMessage: (_error: unknown, fallback: string) => fallback,
  reportError: mocks.reportError,
}));

vi.mock("@/lib/chunk", () => ({
  useChunk: () => ({ createChunks: mocks.createChunks }),
}));

vi.mock("@/store/sidebarCollectionElements", () => ({
  sidebarCollectionElements: {
    refetch: mocks.sidebarRefetch,
    value: mocks.sidebarValue,
  },
}));

vi.mock("@/lib/mobileCompanionUrl", () => ({
  SKYWAY_CONNECT_ENDPOINT: "https://auth.test/",
  createMobileCompanionUrl: mocks.createMobileCompanionUrl,
}));

vi.mock("@/lib/mobileCompanionRoom", () => ({
  getOrCreateMobileCompanionRoomId: mocks.getRoomId,
}));

type Listener<T> = (value: T) => void;

const createEvent = <T>() => {
  const listeners = new Set<Listener<T>>();
  const removers: Array<ReturnType<typeof vi.fn<any[], any>>> = [];
  return {
    add: vi.fn((listener: Listener<T>) => {
      listeners.add(listener);
      const removeListener = vi.fn(() => {
        listeners.delete(listener);
      });
      removers.push(removeListener);
      return { removeListener, disposer: vi.fn() };
    }),
    emit(value: T) {
      [...listeners].forEach((listener) => listener(value));
    },
    removers,
    listenerCount: () => listeners.size,
  };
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

const createConnectionFixture = (publications: any[] = []) => {
  const context = { dispose: vi.fn() };
  const fatalEvent = createEvent<unknown>();
  const streamPublishedEvent = createEvent<{ publication: any }>();
  const localDataStream = { write: vi.fn() };
  const me = {
    id: "local-member",
    onFatalError: fatalEvent,
    subscribe: vi.fn(),
    publish: vi.fn().mockResolvedValue({ id: "local-publication" }),
  };
  const room = {
    publications,
    onStreamPublished: streamPublishedEvent,
    join: vi.fn().mockResolvedValue(me),
  };
  return {
    context,
    fatalEvent,
    streamPublishedEvent,
    localDataStream,
    me,
    room,
  };
};

describe("skyWay connection ownership", () => {
  let nextTimerId = 0;
  let clearedTimers: unknown[] = [];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    nextTimerId = 0;
    clearedTimers = [];
    vi.spyOn(globalThis, "setInterval").mockImplementation(
      () => ++nextTimerId as unknown as ReturnType<typeof setInterval>,
    );
    vi.spyOn(globalThis, "clearInterval").mockImplementation((timer) => {
      if (timer !== undefined) {
        clearedTimers.push(timer);
      }
    });
    mocks.httpFetch.mockResolvedValue({
      json: async () => ({ authToken: "auth-token" }),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reconnect disposes each old context, listener, and ping timer once", async () => {
    const first = createConnectionFixture();
    const second = createConnectionFixture();
    mocks.contextCreate
      .mockResolvedValueOnce(first.context)
      .mockResolvedValueOnce(second.context);
    mocks.roomFindOrCreate
      .mockResolvedValueOnce(first.room)
      .mockResolvedValueOnce(second.room);
    mocks.createDataStream
      .mockResolvedValueOnce(first.localDataStream)
      .mockResolvedValueOnce(second.localDataStream);
    const { skyWay } = await import("./skyway");

    await skyWay.connect();
    first.fatalEvent.emit({});
    skyWay.cleanup();

    expect(first.context.dispose).toHaveBeenCalledOnce();
    expect(first.fatalEvent.removers[0]).toHaveBeenCalledOnce();
    expect(first.streamPublishedEvent.removers[0]).toHaveBeenCalledOnce();
    expect(clearedTimers).toHaveLength(1);
    expect(mocks.showErrorToast).toHaveBeenCalledWith("接続が切断されました。");

    await skyWay.connect();
    skyWay.cleanup();

    expect(first.context.dispose).toHaveBeenCalledOnce();
    expect(second.context.dispose).toHaveBeenCalledOnce();
    expect(second.fatalEvent.removers[0]).toHaveBeenCalledOnce();
    expect(second.streamPublishedEvent.removers[0]).toHaveBeenCalledOnce();
    expect(clearedTimers).toHaveLength(2);
  });

  it("shares one initialization across concurrent connect calls", async () => {
    const fixture = createConnectionFixture();
    const context = deferred<typeof fixture.context>();
    mocks.contextCreate.mockReturnValue(context.promise);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    const first = skyWay.connect(1);
    const second = skyWay.connect(2);
    await vi.waitFor(() => expect(mocks.contextCreate).toHaveBeenCalledOnce());
    context.resolve(fixture.context);
    await Promise.all([first, second]);

    expect(mocks.httpFetch).toHaveBeenCalledOnce();
    expect(mocks.roomFindOrCreate).toHaveBeenCalledOnce();
    expect(fixture.me.publish).toHaveBeenCalledOnce();
    skyWay.cleanup();
  });

  it("a superseded delayed connection cannot attach resources to the replacement", async () => {
    const stale = createConnectionFixture();
    const current = createConnectionFixture();
    const staleContext = deferred<typeof stale.context>();
    mocks.contextCreate
      .mockReturnValueOnce(staleContext.promise)
      .mockResolvedValueOnce(current.context);
    mocks.roomFindOrCreate.mockResolvedValue(current.room);
    mocks.createDataStream.mockResolvedValue(current.localDataStream);
    const { skyWay } = await import("./skyway");

    const staleConnect = skyWay.connect();
    const staleRejection = expect(staleConnect).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(mocks.contextCreate).toHaveBeenCalledOnce());
    skyWay.cleanup();

    await skyWay.connect();
    staleContext.resolve(stale.context);
    await staleRejection;

    expect(stale.context.dispose).toHaveBeenCalledOnce();
    expect(stale.fatalEvent.add).not.toHaveBeenCalled();
    expect(stale.streamPublishedEvent.add).not.toHaveBeenCalled();
    expect(mocks.roomFindOrCreate).toHaveBeenCalledOnce();
    expect(current.me.publish).toHaveBeenCalledOnce();
    skyWay.cleanup();
  });

  it("catches and reports publication subscribe rejection", async () => {
    const error = new Error("subscribe failed");
    const remotePublisher = {
      id: "remote-member",
      subscribe: vi.fn(),
    };
    const publication = {
      id: "remote-publication",
      contentType: "data",
      publisher: remotePublisher,
    };
    const fixture = createConnectionFixture();
    fixture.me.subscribe.mockRejectedValue(error);
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    await skyWay.connect();
    fixture.streamPublishedEvent.emit({ publication });

    await vi.waitFor(() => {
      expect(mocks.reportError).toHaveBeenCalledWith(
        "skyway.publication.subscribe",
        error,
      );
    });
    skyWay.cleanup();
  });

  it("does not attach a data listener when subscribe resolves after cleanup", async () => {
    const remoteStream = {
      contentType: "data",
      onData: createEvent<unknown>(),
    };
    const subscription = deferred<{ stream: typeof remoteStream }>();
    const remotePublisher = {
      id: "remote-member",
      subscribe: vi.fn(),
    };
    const publication = {
      id: "remote-publication",
      contentType: "data",
      publisher: remotePublisher,
    };
    const fixture = createConnectionFixture([publication]);
    fixture.me.subscribe.mockReturnValue(subscription.promise);
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    await skyWay.connect();
    await vi.waitFor(() => expect(fixture.me.subscribe).toHaveBeenCalledOnce());
    skyWay.cleanup();
    subscription.resolve({ stream: remoteStream });
    await subscription.promise;
    await Promise.resolve();

    expect(remoteStream.onData.add).not.toHaveBeenCalled();
    expect(remotePublisher.subscribe).not.toHaveBeenCalled();
  });

  it("removes an attached data listener while remote subscribe is delayed", async () => {
    const remoteStream = {
      contentType: "data",
      onData: createEvent<unknown>(),
    };
    const publisherSubscription = deferred<void>();
    const remotePublisher = {
      id: "remote-member",
      subscribe: vi.fn(() => publisherSubscription.promise),
    };
    const publication = {
      id: "remote-publication",
      contentType: "data",
      publisher: remotePublisher,
    };
    const fixture = createConnectionFixture([publication]);
    fixture.me.subscribe.mockResolvedValue({ stream: remoteStream });
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    await skyWay.connect();
    await vi.waitFor(() => expect(remoteStream.onData.add).toHaveBeenCalled());
    skyWay.cleanup();

    expect(remoteStream.onData.removers[0]).toHaveBeenCalledOnce();
    expect(remoteStream.onData.listenerCount()).toBe(0);
    publisherSubscription.resolve();
    await publisherSubscription.promise;
    await Promise.resolve();
    expect(remoteStream.onData.removers[0]).toHaveBeenCalledOnce();
  });
});
