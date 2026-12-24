import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  launch: vi.fn(),
  tracking: vi.fn(),
  contextCreate: vi.fn(),
  roomFindOrCreate: vi.fn(),
  createDataStream: vi.fn(),
  httpFetch: vi.fn(),
  reportError: vi.fn(),
  showErrorToast: vi.fn(),
  createMobileCompanionUrl: vi.fn(() => "https://companion.test/"),
  getRoomId: vi.fn(() => "room-id"),
  createChunks: vi.fn(),
  readThumbnail: vi.fn(),
  readMemoImage: vi.fn(),
  sidebarRefetch: vi.fn(),
  sidebarValue: vi.fn((): { id?: number; exePath?: string; thumbnail: string; icon: string }[] => []),
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({invoke:mocks.invoke}));
vi.mock("@tauri-apps/api/event", () => ({listen:mocks.listen}));

vi.mock("@skyway-sdk/room", () => ({
  SkyWayContext: { Create: mocks.contextCreate },
  SkyWayRoom: { FindOrCreate: mocks.roomFindOrCreate },
  SkyWayStreamFactory: { createDataStream: mocks.createDataStream },
  uuidV4: () => "uuid",
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: mocks.httpFetch,
}));

vi.mock("../store/memoState", () => ({
  memo: { update: vi.fn() },
}));

vi.mock("@/store/startProcessMap", () => ({launchGame: mocks.launch}));
vi.mock("@/lib/command", () => ({
  commandSaveFullscreenScreenshot: mocks.capture,
  commandSendRightClick: vi.fn(),
  commandSendRightClickForTrackingGame: vi.fn(),
  commandReadMemoImage: mocks.readMemoImage,
  commandTogglePauseTracking: vi.fn(),
  commandGetTrackingState: mocks.tracking,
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
vi.mock("@/lib/companionThumbnail", () => ({ readCompanionThumbnail: mocks.readThumbnail }));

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
  it("LANからは登録済みの起動先を通常権限で一度だけ起動する", async () => {
    mocks.invoke.mockResolvedValue({url: "http://192.168.1.3/companion.html#/companion?lanToken=test"});
    mocks.listen.mockResolvedValue(vi.fn());
    mocks.sidebarValue.mockReturnValue([{id: 1, exePath: "game.exe", thumbnail: "", icon: ""}]);
    mocks.tracking.mockResolvedValue({sessions: []});
    const {skyWay} = await import("./skyway");
    await skyWay.connectLan();
    const send = (gameId: number) => mocks.listen.mock.calls[0][1]({payload: {token: "test",
      data: JSON.stringify({type: "launch_game", gameId, requestId: "a".repeat(32), isAdmin: true})}});
    const replies = () => mocks.invoke.mock.calls.filter(([name]) => name === "send_lan_companion");
    send(2);
    await vi.waitFor(() => expect(replies()).toHaveLength(1));
    expect(mocks.launch).not.toHaveBeenCalled();
    send(1);
    send(1);
    await vi.waitFor(() => expect(replies()).toHaveLength(3));
    expect(mocks.launch).toHaveBeenCalledWith(1, false);
    expect(replies().some(([, {packet}]) => JSON.parse(packet.text).error?.includes("ゲームを検出できません"))).toBe(true);
    mocks.tracking.mockResolvedValue({sessions: [{gameId: 1, phase: "tracking"}]});
    send(1);
    await vi.waitFor(() => expect(replies()).toHaveLength(4));
    expect(mocks.launch).toHaveBeenCalledOnce();
    skyWay.cleanup();
    mocks.sidebarValue.mockReturnValue([]);
  });

  it("LAN撮影はPCの追跡セッションと撮影IDを紐付け、保存先パスを返さない", async () => {
    mocks.invoke.mockResolvedValue({url: "http://192.168.1.3/companion.html#/companion?lanToken=test"});
    mocks.listen.mockResolvedValue(vi.fn());
    mocks.sidebarValue.mockReturnValueOnce([{id: 1, thumbnail: "", icon: ""}]);
    mocks.tracking.mockResolvedValue({sessions: [{gameId: 1, phase: "tracking", sessionId: "session", processId: 42}]});
    mocks.capture.mockResolvedValue("private.png");
    const {skyWay} = await import("./skyway");
    await skyWay.connectLan();
    const requestId = "b".repeat(32);
    const data = JSON.stringify({type: "take_screenshot", gameId: 1, cursorLine: 0, requestId});
    mocks.listen.mock.calls[0][1]({payload: {token: "test", data}});
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("send_lan_companion", expect.anything()));
    expect(mocks.capture).toHaveBeenCalledWith(1, "session", ["test", requestId]);
    const response = mocks.invoke.mock.calls.find(([name]) => name === "send_lan_companion")![1];
    expect(JSON.parse(response.packet.text)).toEqual({type: "screenshot_result", gameId: 1, requestId, ok: true});
    skyWay.cleanup();
  });

  it("LANでは一覧の表紙だけを変換し、画像がない場合もスマホに応答する", async () => {
    mocks.invoke.mockResolvedValue({ url: "http://192.168.1.3/companion.html#/companion?lanToken=test" });
    mocks.listen.mockResolvedValue(vi.fn());
    mocks.sidebarValue.mockReturnValueOnce([{ thumbnail: "cover.png", icon: "icon.png" }]);
    mocks.readThumbnail.mockRejectedValueOnce(new Error("missing"));
    const { skyWay } = await import("./skyway");
    document.documentElement.dataset.theme = "light";
    try {
      const url = new URL(await skyWay.connectLan());
      expect(new URLSearchParams(url.hash.split("?")[1]).get("theme")).toBe("light");
    } finally {
      delete document.documentElement.dataset.theme;
    }
    const receive = (data: unknown) => mocks.listen.mock.calls[0][1]({ payload: { token: "test", data: JSON.stringify(data) } });
    receive({ type: "library_request" });
    await vi.waitFor(() => expect(mocks.sidebarValue).toHaveBeenCalled());
    receive({ type: "thumbnail_request", paths: ["private.png", "cover.png"] });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("send_lan_companion", {
      token: "test", packet: { text: JSON.stringify({ type: "thumbnail_unavailable", path: "cover.png" }) },
    }));
    expect(mocks.readThumbnail).toHaveBeenCalledOnce();
    expect(mocks.readThumbnail).toHaveBeenCalledWith("cover.png", "icon.png");
    skyWay.cleanup();
  });

  it("LAN接続は外部認証を呼ばず、停止後や古いQRからの操作を受け付けない", async () => {
    const callbacks: ((event:{payload:{token:string,data:string}})=>void)[]=[];
    const unlisten=vi.fn();
    mocks.listen.mockImplementation(async (_name,callback)=>{callbacks.push(callback);return unlisten;});
    mocks.invoke.mockImplementation(async name=>name === "start_lan_companion" ? {url:"http://192.168.1.3:4567/companion.html#/companion?lanToken=new-secret"} : undefined);
    const {skyWay}=await import("./skyway");
    await expect(skyWay.connectLan()).resolves.toContain("lanToken=new-secret&mode=library");
    expect(mocks.httpFetch).not.toHaveBeenCalled();
    mocks.invoke.mockClear();
    callbacks[0]({payload:{token:"old-secret",data:JSON.stringify({type:"library_request"})}});
    await Promise.resolve(); expect(mocks.sidebarRefetch).not.toHaveBeenCalled();
    callbacks[0]({payload:{token:"new-secret",data:JSON.stringify({type:"library_request"})}});
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith("send_lan_companion",expect.objectContaining({token:"new-secret",packet:expect.objectContaining({text:expect.stringContaining("library_response")})})));
    skyWay.cleanup();
    expect(unlisten).toHaveBeenCalledOnce();
    expect(mocks.invoke).toHaveBeenCalledWith("stop_lan_companion",{token:"new-secret"});
  });
  let nextTimerId = 0;
  let clearedTimers: unknown[] = [];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    nextTimerId = 0;
    clearedTimers = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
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
    mocks.createChunks.mockReset();
    mocks.createChunks.mockResolvedValue([
      {
        chunkId: "default-chunk",
        mimeType: "image/png",
        totalChunkLength: 0,
      },
      [],
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("スマホの購読時にデザインを送信しない", async () => {
    const remoteStream = {contentType:"data", onData:createEvent<unknown>()};
    const publisher = {id:"phone", subscribe:vi.fn().mockResolvedValue(undefined)};
    const fixture = createConnectionFixture([{id:"remote", contentType:"data", publisher}]);
    fixture.me.subscribe.mockResolvedValue({stream:remoteStream});
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const {skyWay} = await import("./skyway");
    await skyWay.connect();
    await vi.waitFor(() => expect(publisher.subscribe).toHaveBeenCalled());
    expect(fixture.localDataStream.write).not.toHaveBeenCalledWith(expect.stringContaining("design_surface"));
    skyWay.cleanup();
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

  it("SDK接続が停止したら再試行でき、遅れて返った接続を破棄する", async () => {
    const fixture = createConnectionFixture();
    const pending = deferred<typeof fixture.context>();
    mocks.contextCreate.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");
    vi.useFakeTimers();
    try {
      const first = skyWay.connect();
      const rejection = expect(first).rejects.toThrow("タイムアウト");
      await vi.advanceTimersByTimeAsync(30_000);
      await rejection;
      pending.resolve(fixture.context);
      await vi.advanceTimersByTimeAsync(0);
      expect(fixture.context.dispose).toHaveBeenCalledOnce();
      await expect(skyWay.connect()).resolves.toBe("https://companion.test/");
      skyWay.cleanup();
    } finally { vi.useRealTimers(); }
  });

  it("認証待ちのタイムアウトで通信を中断し、新しい接続を試せる", async () => {
    const fixture = createConnectionFixture();
    let firstSignal: AbortSignal | undefined;
    mocks.httpFetch.mockImplementationOnce((_url: string, options: {signal:AbortSignal}) => {
      firstSignal = options.signal;
      return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");
    vi.useFakeTimers();
    try {
      const first = skyWay.connect();
      const rejection = expect(first).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(30_000); await rejection;
      expect(firstSignal?.aborted).toBe(true);
      await expect(skyWay.connect()).resolves.toBe("https://companion.test/");
      expect(mocks.httpFetch.mock.calls[1][1].signal).not.toBe(firstSignal);
      skyWay.cleanup();
    } finally { vi.useRealTimers(); }
  });

  it("waits for the same pending publish before completing concurrent connects", async () => {
    const fixture = createConnectionFixture();
    const publication = deferred<{ id: string }>();
    fixture.me.publish.mockReturnValue(publication.promise);
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    const first = skyWay.connect(1, "first");
    await vi.waitFor(() => expect(fixture.me.publish).toHaveBeenCalledOnce());
    const second = skyWay.connect(2, "second");
    await Promise.resolve();

    expect(mocks.createMobileCompanionUrl).not.toHaveBeenCalled();
    expect(mocks.httpFetch).toHaveBeenCalledOnce();
    publication.resolve({ id: "local-publication" });
    await Promise.all([first, second]);

    expect(fixture.me.publish).toHaveBeenCalledOnce();
    expect(mocks.createMobileCompanionUrl).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        roomId: "room-id",
        mode: "controller",
        gameId: 1,
        seiyaUrl: "first",
        authToken: "auth-token",
      }),
    );
    expect(mocks.createMobileCompanionUrl).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        roomId: "room-id",
        mode: "controller",
        gameId: 2,
        seiyaUrl: "second",
        authToken: "auth-token",
      }),
    );
    const initializationOrder = [
      mocks.httpFetch,
      mocks.contextCreate,
      mocks.roomFindOrCreate,
      fixture.room.join,
      fixture.fatalEvent.add,
      mocks.createDataStream,
      fixture.me.publish,
      vi.mocked(globalThis.setInterval),
      fixture.streamPublishedEvent.add,
    ].map((mock) => mock.mock.invocationCallOrder[0]);
    expect(initializationOrder).toEqual(
      [...initializationOrder].sort((a, b) => a - b),
    );
    skyWay.cleanup();
  });

  it("propagates the same pending publish failure to concurrent connects", async () => {
    const fixture = createConnectionFixture();
    const publication = deferred<{ id: string }>();
    const error = new Error("publish failed");
    fixture.me.publish.mockReturnValue(publication.promise);
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const { skyWay } = await import("./skyway");

    const first = skyWay.connect(1);
    await vi.waitFor(() => expect(fixture.me.publish).toHaveBeenCalledOnce());
    const second = skyWay.connect(2);
    const results = Promise.allSettled([first, second]);
    publication.reject(error);

    expect(await results).toEqual([
      { status: "rejected", reason: error },
      { status: "rejected", reason: error },
    ]);
    expect(mocks.httpFetch).toHaveBeenCalledOnce();
    expect(fixture.context.dispose).toHaveBeenCalledOnce();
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

  it("a stale deferred image queue cannot block the replacement connection", async () => {
    const first = createConnectionFixture();
    const second = createConnectionFixture();
    const staleChunks = deferred<
      [
        {
          chunkId: string;
          mimeType: string;
          totalChunkLength: number;
        },
        Uint8Array[],
      ]
    >();
    mocks.contextCreate
      .mockResolvedValueOnce(first.context)
      .mockResolvedValueOnce(second.context);
    mocks.roomFindOrCreate
      .mockResolvedValueOnce(first.room)
      .mockResolvedValueOnce(second.room);
    mocks.createDataStream
      .mockResolvedValueOnce(first.localDataStream)
      .mockResolvedValueOnce(second.localDataStream);
    mocks.createChunks
      .mockReturnValueOnce(staleChunks.promise)
      .mockResolvedValueOnce([
        {
          chunkId: "new-chunk",
          mimeType: "image/png",
          totalChunkLength: 1,
        },
        [new Uint8Array([1])],
      ]);
    const { skyWay } = await import("./skyway");

    await skyWay.connect();
    const staleSync = skyWay.syncMemo(1, "![old](old.png)");
    await vi.waitFor(() => expect(mocks.createChunks).toHaveBeenCalledOnce());
    first.fatalEvent.emit({});

    await skyWay.connect();
    const currentSync = skyWay.syncMemo(2, "![new](new.png)");
    await vi.waitFor(() =>
      expect(mocks.createChunks).toHaveBeenCalledWith("new.png", expect.any(Function)),
    );
    await currentSync;

    const currentWrites = second.localDataStream.write.mock.calls.map(
      ([value]) => value,
    );
    expect(
      currentWrites.some(
        (value) =>
          typeof value === "string" && value.includes('"path":"new.png"'),
      ),
    ).toBe(true);
    expect(
      currentWrites.some(
        (value) =>
          typeof value === "string" && value.includes('"path":"old.png"'),
      ),
    ).toBe(false);

    staleChunks.resolve([
      {
        chunkId: "old-chunk",
        mimeType: "image/png",
        totalChunkLength: 1,
      },
      [new Uint8Array([2])],
    ]);
    await staleSync;

    expect(first.localDataStream.write).not.toHaveBeenCalled();
    expect(
      second.localDataStream.write.mock.calls.some(
        ([value]) =>
          typeof value === "string" && value.includes('"path":"old.png"'),
      ),
    ).toBe(false);
    skyWay.cleanup();
  });

  it("memo images use native authorization and rejected paths are never transmitted", async () => {
    const fixture = createConnectionFixture();
    mocks.contextCreate.mockResolvedValue(fixture.context);
    mocks.roomFindOrCreate.mockResolvedValue(fixture.room);
    mocks.createDataStream.mockResolvedValue(fixture.localDataStream);
    const actual = await vi.importActual<typeof import("@/lib/chunk")>("@/lib/chunk");
    mocks.createChunks.mockImplementation(actual.useChunk().createChunks);
    mocks.readMemoImage.mockResolvedValue([1, 2, 3]);
    const { skyWay } = await import("./skyway");
    await skyWay.connect();
    await skyWay.syncMemo(1, "![private](C:/private/image.png)");
    expect(mocks.readMemoImage).not.toHaveBeenCalled();
    const path = "C:/save/game-memos/1/image.png";
    await skyWay.syncMemo(1, `![managed](${path})`);
    expect(mocks.readMemoImage).toHaveBeenCalledWith(1, path);
    expect(fixture.localDataStream.write.mock.calls.some(([value]) =>
      typeof value === "string" && value.includes('"image_metadata"') && value.includes(path),
    )).toBe(true);
    const spaced = "C:/My Games (PC)/game-memos/1/image.png";
    await skyWay.syncMemo(1, "![](<" + spaced + ">)");
    expect(mocks.readMemoImage).toHaveBeenCalledWith(1, spaced);
    await skyWay.syncMemo(1, "![](<C:/My Games (PC)/game-memos/2/image.png>)");
    expect(mocks.readMemoImage).toHaveBeenCalledTimes(2);
    mocks.readMemoImage.mockRejectedValueOnce(new Error("outside resolved root"));
    await skyWay.syncMemo(1, "![junction](C:/save/game-memos/1/link.png)");
    expect(fixture.localDataStream.write.mock.calls.some(([value]) =>
      typeof value === "string" && value.includes('"image_metadata"') && value.includes("link.png"),
    )).toBe(false);
    skyWay.cleanup();
  });

  it("does not carry sent-image suppression into a replacement connection", async () => {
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
    await skyWay.syncMemo(1, "![shared](shared.png)");
    first.fatalEvent.emit({});

    await skyWay.connect();
    await skyWay.syncMemo(2, "![shared](shared.png)");

    expect(mocks.createChunks).toHaveBeenCalledTimes(2);
    expect(mocks.createChunks).toHaveBeenNthCalledWith(1, "shared.png", expect.any(Function));
    expect(mocks.createChunks).toHaveBeenNthCalledWith(2, "shared.png", expect.any(Function));
    skyWay.cleanup();
  });
});
