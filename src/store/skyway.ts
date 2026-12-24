import {
  SkyWayContext,
  SkyWayRoom,
  SkyWayStreamFactory,
  uuidV4,
  type RoomPublication,
  type LocalStream,
  type RemoteRoomMember,
} from "@skyway-sdk/room";
import { launchGame } from "@/store/startProcessMap";
import { readLocalStorageJson } from "@/lib/utils";
import { memo } from "../store/memoState";
import { fetch } from "@tauri-apps/plugin-http";
import {
  commandSaveFullscreenScreenshot,
  commandSendRightClickForTrackingGame,
  commandTogglePauseTracking,
  commandGetTrackingState,
} from "@/lib/command";
import { showErrorToast } from "@/lib/toast";
import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
import { readCompanionThumbnail } from "@/lib/companionThumbnail";
import { useChunk } from "@/lib/chunk";
import {
  parseRemoteMessage,
  type ControlStatusMessage,
  type ImageMetadataMessage,
  type InitResponseMessage,
  type LibraryResponseMessage,
  type LocalMessage,
  type MemoMessage,
  type PingMessage,
  type RemoteGameSummary,
} from "@/store/skywayMessage";
import {
  createMobileCompanionUrl,
  SKYWAY_CONNECT_ENDPOINT,
} from "@/lib/mobileCompanionUrl";
import { getOrCreateMobileCompanionRoomId } from "@/lib/mobileCompanionRoom";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import type { CollectionElement } from "@/lib/types";
import { createCleanupRegistry } from "@/lib/asyncCleanup";
import { readManagedMemoImage } from "@/lib/memoImageSecurity";

const createSkyWay = () => {
  const roomId = getOrCreateMobileCompanionRoomId(uuidV4);
  type Connection = {
    cleanupRegistry: ReturnType<typeof createCleanupRegistry>;
    abortController: AbortController;
    authToken?: string;
    lanToken?: string;
    launching?: boolean;
    dataStream?: { write: (data: string | ArrayBuffer) => void };
    imageSendQueue: Promise<void>;
    sentImagePathSet: Set<string>;
    libraryThumbnails: Map<string, string>;
  };

  let activeConnection: Connection | null = null;
  let connectionPromise: Promise<Connection> | null = null;
  let pendingConnection: Connection | null = null;
  const { createChunks } = useChunk();

  const thumbnailChunks = async (path: string, owner: Connection) => {
    const icon = owner.libraryThumbnails.get(path);
    if (icon === undefined) throw new Error("ライブラリにない画像です");
    const blob = await readCompanionThumbnail(path, icon);
    return createChunks(path, async () => new Uint8Array(await blob.arrayBuffer()), blob.type);
  };

  const sendImagesAsChunks = async (
    imagePaths: string[],
    owner: Connection,
    options: { skipSent?: boolean; rememberSent?: boolean; memoGameId?: number } = {},
  ) => {
    const { skipSent = true, rememberSent = true } = options;
    const uniqueImagePaths = Array.from(
      new Set(
        imagePaths.filter(
          (path) => path && (!skipSent || !owner.sentImagePathSet.has(path)),
        ),
      ),
    );
    for (const path of uniqueImagePaths) {
      if (!isActiveConnection(owner)) return;
      try {
        const [{ chunkId, mimeType, totalChunkLength }, chunks] =
          await (options.memoGameId === undefined
            ? thumbnailChunks(path, owner)
            : createChunks(path, () => readManagedMemoImage(options.memoGameId!, path)));
        if (!isActiveConnection(owner)) return;
        const message: ImageMetadataMessage = {
          type: "image_metadata",
          path,
          key: chunkId,
          totalChunkLength,
          mimeType,
        };
        sendMessage(message, owner);
        chunks.forEach((chunk) => sendBinaryMessage(chunk, owner));
        if (rememberSent) {
          owner.sentImagePathSet.add(path);
        }
        await wait(16);
      } catch (error) {
        if (options.memoGameId === undefined) {
          sendMessage({ type: "thumbnail_unavailable", path }, owner);
        }
        reportError("skyway.image.send", error);
      }
    }
  };

  const queueImagesAsChunks = (
    imagePaths: string[],
    owner: Connection,
    options?: { skipSent?: boolean; rememberSent?: boolean; memoGameId?: number },
  ) => {
    owner.imageSendQueue = owner.imageSendQueue
      .catch((error) => {
        reportError("skyway.image.queue", error);
      })
      .then(() => sendImagesAsChunks(imagePaths, owner, options));
    return owner.imageSendQueue;
  };

  const getMemoImagePaths = (text: string) => {
    const regex = /!\[.*?\]\((?:<([^>\r\n]+)>|([^)\r\n]*))\)/g;
    const paths: string[] = [];
    let match: RegExpExecArray | null = null;
    while ((match = regex.exec(text)) !== null) {
      paths.push(match[1] ?? match[2]);
    }

    return paths;
  };
  const getMemo = (gameId: number): { value: string; imagePaths: string[] } => {
    const memoKey = `smde_memo-${gameId}`;
    const memo = localStorage.getItem(memoKey) ?? "";

    const paths = getMemoImagePaths(memo);

    return { value: memo, imagePaths: paths };
  };
  const setRemoteMemo = (workId: number, text: string) => {
    const memoKey = `smde_memo-${workId}`;
    localStorage.setItem(memoKey, text);

    memo.update((v) => {
      // 開いてないときはわざわざ store に入れない
      if (!v.find((v) => v.workId === workId)) {
        return v;
      }
      return v.map((v) =>
        v.workId === workId ? { ...v, value: text, lastModified: "remote" } : v
      );
    });
  };

  const createInitResponseMessage = async (
    workId: number,
    owner: Connection,
  ) => {
    const { value, imagePaths } = getMemo(workId);
    await queueImagesAsChunks(imagePaths, owner, { memoGameId: workId });

    const message: InitResponseMessage = {
      type: "init_response",
      gameId: workId,
      initialMemo: {
        type: "memo",
        text: value,
        gameId: workId,
      },
    };
    return message;
  };

  const toRemoteGameSummary = (
    element: CollectionElement,
  ): RemoteGameSummary => ({
    id: element.id,
    title: element.gamename,
    brandName: element.brandname,
    playStatus: element.playStatus,
    totalPlayTimeSeconds: element.totalPlayTimeSeconds,
    lastPlayAt: element.lastPlayAt,
    installed: !!(element.exePath || element.lnkPath),
    liked: !!element.likeAt,
    thumbnailPath: element.thumbnail?.trim() || element.icon?.trim() || null,
    thumbnailWidth: element.thumbnailWidth,
    thumbnailHeight: element.thumbnailHeight,
  });

  const createLibraryResponseMessage =
    async (owner: Connection): Promise<LibraryResponseMessage> => {
      await sidebarCollectionElements.refetch();
      const elements = sidebarCollectionElements.value();
      const games = elements.map(toRemoteGameSummary);
      if (isActiveConnection(owner)) {
        owner.libraryThumbnails.clear();
        games.forEach((game, index) => {
          if (game.thumbnailPath) owner.libraryThumbnails.set(game.thumbnailPath, elements[index].icon?.trim() ?? "");
        });
      }
      return {
        type: "library_response",
        games,
      };
    };

  const sendRequestedThumbnails = async (
    paths: string[],
    owner: Connection,
  ) => {
    const thumbnailPaths = paths.filter((path) =>
      owner.libraryThumbnails.has(path),
    );
    await queueImagesAsChunks(
      thumbnailPaths,
      owner,
      {
        skipSent: false,
        rememberSent: false,
      },
    );
  };

  const wait = (milliseconds: number) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

  const createControlStatusMessage =
    async (error?: string): Promise<ControlStatusMessage> => {
      const state = await commandGetTrackingState();
      return {
        type: "control_status",
        isPaused: state.isPaused,
        isTracking: state.isTracking,
        activeGameId: state.activeGameId,
        activeProcessId: state.activeProcessId,
        error,
      };
    };

  const isActiveConnection = (connection: Connection) =>
    activeConnection === connection && !connection.cleanupRegistry.isDisposed();

  const disposeConnection = (connection: Connection) => {
    if (activeConnection === connection) {
      activeConnection = null;
    }
    connection.dataStream = undefined;
    connection.abortController.abort();
    connection.authToken = undefined;
    connection.sentImagePathSet.clear();
    connection.libraryThumbnails.clear();
    connection.cleanupRegistry.dispose();
    if (pendingConnection === connection) {
      pendingConnection = null;
      connectionPromise = null;
    }
  };

  const cleanup = () => {
    const connection = activeConnection;
    activeConnection = null;
    connectionPromise = null;
    pendingConnection = null;
    if (connection) {
      disposeConnection(connection);
    }
  };

  const ensureConnectionIsActive = (connection: Connection) => {
    if (!isActiveConnection(connection)) {
      throw new DOMException("SkyWay connection was superseded", "AbortError");
    }
  };

  const handleRemoteData = async (connection: Connection, data: string) => {
        if (!isActiveConnection(connection)) return;
        const message = parseRemoteMessage(data);
        if (!message) return;

        if (message.type !== "ping") {
          console.log("receive message", message);
        }
        switch (message.type) {
          case "ping":
            return;
          case "memo": {
            try {
              setRemoteMemo(message.gameId, message.text);
              if (message.requestId !== undefined) {
                sendMessage({
                  type: "memo_ack", gameId: message.gameId,
                  requestId: message.requestId, ok: true,
                }, connection);
              }
            } catch (error) {
              reportError("skyway.memo.save", error);
              if (message.requestId !== undefined) {
                sendMessage({
                  type: "memo_ack", gameId: message.gameId,
                  requestId: message.requestId, ok: false,
                  error: getFriendlyErrorMessage(error, "メモの保存に失敗しました"),
                }, connection);
              }
            }
            return;
          }
          case "init": {
            const response = await createInitResponseMessage(
              message.gameId,
              connection,
            );
            sendMessage(response, connection);
            break;
          }
          case "library_request": {
            const response = await createLibraryResponseMessage(connection);
            sendMessage(response, connection);
            break;
          }
          case "thumbnail_request": {
            void sendRequestedThumbnails(message.paths, connection).catch(
              (error) => reportError("skyway.thumbnail.send", error),
            );
            break;
          }
          case "control_status_request": {
            const response = await createControlStatusMessage();
            sendMessage(response, connection);
            break;
          }
          case "pause_toggle":
            try {
              const isPaused = await commandTogglePauseTracking();
              const state = await commandGetTrackingState();
              sendMessage(
                {
                  type: "control_status",
                  isPaused,
                  isTracking: state.isTracking,
                  activeGameId: state.activeGameId,
                  activeProcessId: state.activeProcessId,
                },
                connection,
              );
            } catch (e) {
              reportError("skyway.pause.toggle", e);
              const response = await createControlStatusMessage(
                getFriendlyErrorMessage(e, "一時停止の切り替えに失敗しました"),
              );
              sendMessage(response, connection);
            }
            break;
          case "launch_game": {
            if (!connection.lanToken) return;
            const { gameId, requestId } = message;
            const reply = (error?: string) => sendMessage({ type: "launch_result", gameId, requestId, error }, connection);
            if (connection.launching) return reply("PCで起動処理中です");
            connection.launching = true;
            try {
              const state = await commandGetTrackingState();
              ensureConnectionIsActive(connection);
              const game = sidebarCollectionElements.value().find(entry => entry.id === gameId);
              if (!game?.exePath && !game?.lnkPath) return reply("起動先が登録されていません");
              if (state.sessions.length) return reply("PCで起動中のゲームを確認してください");
              if (readLocalStorageJson<Record<number, boolean>>("play-admin-cache", {})?.[gameId]) {
                return reply("管理者権限を使う作品はPCから起動してください");
              }
              await launchGame(gameId, false);
              ensureConnectionIsActive(connection);
              const after = await commandGetTrackingState();
              const detectable = after.sessions.some(session => session.gameId === gameId &&
                (session.phase === "launching" || session.phase === "discovering" || session.phase === "tracking"));
              reply(detectable ? undefined : "起動を依頼しましたが、ゲームを検出できません。PCの画面をご確認ください");
            } catch (error) {
              reportError("lan.launch", error);
              reply("起動できませんでした。PCで起動先を確認してください");
            } finally {
              connection.launching = false;
            }
            break;
          }
          case "take_screenshot": {
            let hiddenTextProcessId: number | undefined;
            let sessionId: string | undefined;
            try {
              const state = await commandGetTrackingState();
              const session = state.sessions.find((entry) => entry.gameId === message.gameId && entry.phase === "tracking");
              if (!session || session.processId === null) throw new Error("対象ゲームを確認できません");
              sessionId = session.sessionId;
              if (message.hideText) {
                ensureConnectionIsActive(connection);
                hiddenTextProcessId = await commandSendRightClickForTrackingGame(message.gameId, session.processId, sessionId);
                ensureConnectionIsActive(connection);
                await wait(400);
              }
              ensureConnectionIsActive(connection);
              const imagePath = await commandSaveFullscreenScreenshot(
                message.gameId,
                sessionId,
                connection.lanToken && message.requestId ? [connection.lanToken, message.requestId] : undefined,
              );
              ensureConnectionIsActive(connection);
              sendMessage(
                {
                  type: "screenshot_result",
                  gameId: message.gameId,
                  ok: true,
                  ...(connection.lanToken ? { requestId: message.requestId } : { imagePath }),
                },
                connection,
              );
            } catch (e) {
              reportError("skyway.screenshot.capture", e);
              const error = getFriendlyErrorMessage(
                e,
                "スクリーンショットの取得に失敗しました",
              );
              showErrorToast(error);
              sendMessage(
                {
                  type: "screenshot_result",
                  gameId: message.gameId,
                  requestId: message.requestId,
                  ok: false,
                  error,
                },
                connection,
              );
            } finally {
              if (hiddenTextProcessId !== undefined && isActiveConnection(connection)) {
                await wait(120);
                try {
                  ensureConnectionIsActive(connection);
                  await commandSendRightClickForTrackingGame(message.gameId, hiddenTextProcessId, sessionId);
                } catch (e) {
                  reportError("skyway.screenshot.restore_text", e);
                }
              }
            }
            break;
          }
        }
      };


  const initializeConnection = async (connection: Connection) => {
    try {
      const { authToken } = await (async () => {
        const response = await fetch(SKYWAY_CONNECT_ENDPOINT, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          signal: connection.abortController.signal,
        });
        if (response.ok === false) throw new Error("連携サーバーへの接続に失敗しました。");
        const data: unknown = await response.json();
        if (!data || typeof data !== "object" || !("authToken" in data) || typeof data.authToken !== "string" || !data.authToken) throw new Error("連携サーバーから認証情報を取得できませんでした。");
        return { authToken: data.authToken };
      })();
      ensureConnectionIsActive(connection);
      connection.authToken = authToken;

      const context = await SkyWayContext.Create(authToken);
      connection.cleanupRegistry.add(() => context.dispose());
      ensureConnectionIsActive(connection);

      const room = await SkyWayRoom.FindOrCreate(context, {
        type: "p2p",
        name: roomId,
      });
      ensureConnectionIsActive(connection);
      const me = await room.join();
      ensureConnectionIsActive(connection);

      const { removeListener: removeFatalErrorListener } =
        me.onFatalError.add(() => {
          if (!isActiveConnection(connection)) return;
          disposeConnection(connection);
          showErrorToast("接続が切断されました。");
        });
      connection.cleanupRegistry.add(removeFatalErrorListener);

      let myPublication: Awaited<ReturnType<typeof me.publish>>;


      const onPublicate = async (
        publication: RoomPublication<LocalStream>,
      ) => {
        if (!isActiveConnection(connection)) return;
        if (publication.publisher.id === me.id) return;
        if (publication.contentType !== "data") return;

        const { stream } = await me.subscribe(publication.id);
        if (!isActiveConnection(connection)) return;
        if (stream.contentType !== "data") return;

        connection.sentImagePathSet.clear();
        const { removeListener } = stream.onData.add((data) => {
          if (typeof data !== "string") return;
          void handleRemoteData(connection, data).catch((error) => {
            reportError("skyway.message.handle", error);
          });
        });
        connection.cleanupRegistry.add(removeListener);
        if (!isActiveConnection(connection)) return;

        // PC側の準備が完了したら subscribe させる
        await (publication.publisher as RemoteRoomMember).subscribe(
          myPublication.id,
        );
      };

      const onPublicateSafely = (
        publication: RoomPublication<LocalStream>,
      ) => {
        void onPublicate(publication).catch((error) => {
          reportError("skyway.publication.subscribe", error);
        });
      };

      const nextDataStream = await SkyWayStreamFactory.createDataStream();
      ensureConnectionIsActive(connection);
      connection.dataStream = nextDataStream;
      myPublication = await me.publish(nextDataStream);
      ensureConnectionIsActive(connection);

      const pingTimer = setInterval(() => {
        if (!isActiveConnection(connection)) return;
        const message: PingMessage = { type: "ping" };
        sendMessage(message, connection);
      }, 10000);
      connection.cleanupRegistry.add(() => clearInterval(pingTimer));

      room.publications.forEach(onPublicateSafely);
      const { removeListener: removeStreamPublishedListener } =
        room.onStreamPublished.add((event) => {
          onPublicateSafely(event.publication);
        });
      connection.cleanupRegistry.add(removeStreamPublishedListener);

      return connection;
    } catch (error) {
      disposeConnection(connection);
      throw error;
    }
  };

  const setDataStream = () => {
    if (connectionPromise) {
      return connectionPromise;
    }
    if (activeConnection?.dataStream) {
      return Promise.resolve(activeConnection);
    }

    const connection: Connection = {
      cleanupRegistry: createCleanupRegistry((error) => {
        reportError("skyway.connection.cleanup", error);
      }),
      abortController: new AbortController(),
      imageSendQueue: Promise.resolve(),
      sentImagePathSet: new Set(),
      libraryThumbnails: new Map(),
    };
    activeConnection = connection;
    pendingConnection = connection;
    let timeout: ReturnType<typeof setTimeout>;
    const timedOut = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        disposeConnection(connection);
        reject(new Error("補助コントローラーへの接続がタイムアウトしました。"));
      }, 30_000);
    });
    const nextPromise = Promise.race([initializeConnection(connection), timedOut]).finally(() => {
      clearTimeout(timeout);
      if (pendingConnection === connection) {
        pendingConnection = null;
      }
      if (connectionPromise === nextPromise) {
        connectionPromise = null;
      }
    });
    connectionPromise = nextPromise;
    return nextPromise;
  };

  const connect = async (workId?: number, seiyaUrl = "") => {
    const connection = await setDataStream();
    ensureConnectionIsActive(connection);
    return createMobileCompanionUrl({
      roomId,
      mode: "controller",
      gameId: workId,
      seiyaUrl,
      authToken: connection.authToken,
    });
  };

  const sendMessage = (
    message: LocalMessage,
    owner = activeConnection ?? undefined,
  ) => {
    if (!owner || !isActiveConnection(owner) || !owner.dataStream) return;
    if (message.type !== "ping") {
      console.log("send message", message);
    }

    owner.dataStream.write(JSON.stringify(message));
  };
  const sendBinaryMessage = (
    message: Uint8Array,
    owner = activeConnection ?? undefined,
  ) => {
    if (!owner || !isActiveConnection(owner) || !owner.dataStream) return;

    owner.dataStream.write(
      message.buffer.slice(
        message.byteOffset,
        message.byteOffset + message.byteLength,
      ),
    );
  };

  const syncMemo = async (workId: number, text: string) => {
    const connection = activeConnection;
    if (!connection?.dataStream || !isActiveConnection(connection)) return;
    const imagePaths = getMemoImagePaths(text);
    const notSharedImages = imagePaths.filter(
      (path) => !connection.sentImagePathSet.has(path)
    );
    await queueImagesAsChunks(notSharedImages, connection, { memoGameId: workId });

    const message: MemoMessage = {
      type: "memo",
      text,
      gameId: workId,
    };
    sendMessage(message, connection);
  };

  let lanStartQueue = Promise.resolve();
  const connectLan = async (workId?: number, seiyaUrl = "", address?: string) => {
    cleanup();
    const { invoke } = await import("@tauri-apps/api/core");
    const { listen } = await import("@tauri-apps/api/event");
    const connection: Connection = {cleanupRegistry:createCleanupRegistry(), abortController:new AbortController(), imageSendQueue:Promise.resolve(), sentImagePathSet:new Set(), libraryThumbnails:new Map()};
    activeConnection = connection;
    let token = "";
    try {
      const unlisten = await listen<{token:string,data:string}>("lan-companion-message", event => {
        if (!isActiveConnection(connection) || event.payload.token !== token) return;
        const message = parseRemoteMessage(event.payload.data);
        if (!message) return;
        if (message.type !== "launch_game" && "gameId" in message && !sidebarCollectionElements.value().some(game => game.id === message.gameId)) return;
        if (message.type === "library_request") connection.sentImagePathSet.clear();
        void handleRemoteData(connection, event.payload.data).catch(error => reportError("lan.message", error));
      });
      connection.cleanupRegistry.add(unlisten);
      const start = lanStartQueue.then(() => { ensureConnectionIsActive(connection); return invoke<{url:string}>("start_lan_companion", {address}); });
      lanStartQueue = start.then(() => {}, () => {});
      const { url } = await start;
      const parsed = new URL(url);
      const params = new URLSearchParams(parsed.hash.split("?")[1]);
      token = params.get("lanToken") ?? "";
      connection.lanToken = token;
      connection.cleanupRegistry.add(() => { void invoke("stop_lan_companion",{token}).catch(error => reportError("lan.stop", error)); });
      ensureConnectionIsActive(connection);
      let sendQueue = Promise.resolve();
      connection.dataStream = {write(data) {
        const packet = typeof data === "string" ? {text:data} : {binary:Array.from(new Uint8Array(data))};
        sendQueue = sendQueue.then(async () => { if(isActiveConnection(connection)) await invoke("send_lan_companion", {packet, token}); }).catch(error => reportError("lan.send", error));
      }};
      if(workId !== undefined) params.set("gameId", String(workId));
      else params.set("mode", "library");
      if (document.documentElement.dataset.theme === "light") params.set("theme", "light");
      if(seiyaUrl) params.set("seiyaUrl", seiyaUrl);
      parsed.hash = '/companion?' + params;
      return parsed.toString();
    } catch(error) { disposeConnection(connection); throw error; }
  };
  const lanAddresses = async () => {
    const {invoke} = await import("@tauri-apps/api/core");
    return invoke<{name:string,address:string}[]>("lan_companion_addresses");
  };
  return { connect, connectLan, lanAddresses, syncMemo, cleanup, roomId };
};

export const skyWay = createSkyWay();
