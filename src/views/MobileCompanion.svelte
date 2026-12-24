<script lang="ts">
  import { workHero } from "@/components/Work/workHero";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import BrandMark from "@/components/UI/BrandMark.svelte";
  import { onDestroy, onMount, tick } from "svelte";
  import { MOBILE_COMPANION_CLIENT_VERSION } from "@/lib/mobileCompanionUrl";
  import { saveImageToCache, getAllCachedImages } from "@/lib/imageCache";
  import type {
    LocalStream,
    RoomPublication,
  } from "@skyway-sdk/room";
  import type {
    LaunchRequest,
    LaunchResult,
    InitMessage,
    LibraryRequestMessage,
    LibraryResponseMessage,
    MemoMessage,
    MemoAckMessage,
    ControlStatusMessage,
    ControlStatusRequestMessage,
    ImageMetadataMessage,
    PauseToggleMessage,
    PingMessage,
    RemoteGameSummary,
    ScreenshotResultMessage,
    TakeScreenshotMessage,
    ThumbnailRequestMessage,
    ThumbnailUnavailableMessage,
  } from "@/store/skywayMessage";
  import { configureMobileCompanionInstallManifest } from "@/lib/mobileCompanionInstall";
  import { SKYWAY_CONNECT_ENDPOINT } from "@/lib/mobileCompanionUrl";
  import { withRequestTimeout } from "@/lib/requestTimeout";
  import { createCleanupRegistry } from "@/lib/asyncCleanup";
  import { releaseOwnedWakeLock } from "@/lib/wakeLock";

  type ConnectionState =
    | "idle"
    | "connecting"
    | "connected"
    | "offline"
    | "error"
    | "missing";
  type ViewMode = "library" | "detail" | "connect" | "controller";
  type LibraryFilter =
    | "all"
    | "playing"
    | "unplayed"
    | "cleared"
    | "liked"
    | "installed";

  type MobileOutgoingMessage =
    | LaunchRequest
    | PingMessage
    | InitMessage
    | MemoMessage
    | TakeScreenshotMessage
    | LibraryRequestMessage
    | ThumbnailRequestMessage
    | ControlStatusRequestMessage
    | PauseToggleMessage;

  type PcMessage =
    | LaunchResult
    | PingMessage
    | MemoMessage
    | MemoAckMessage
    | ImageMetadataMessage
    | ThumbnailUnavailableMessage
    | LibraryResponseMessage
    | ScreenshotResultMessage
    | ControlStatusMessage
    | {
        type: "init_response";
        gameId: number;
        initialMemo: MemoMessage;
      };

  type LibraryCache = {
    games: RemoteGameSummary[];
    syncedAt: string;
  };

  type PendingImage = {
    path: string;
    mimeType: string;
    totalChunkLength: number;
    chunks: (Uint8Array | undefined)[];
    received: number;
  };

  const LIBRARY_CACHE_KEY = "launcherg-mobile-companion-library-v1";
  const PLAY_STATUS = {
    Unplayed: 0,
    Playing: 1,
    Cleared: 2,
    Interrupted: 3,
    LegacyShelved: 4,
  } as const;

  const statusLabels: Record<number, string> = {
    [PLAY_STATUS.Unplayed]: "未プレイ",
    [PLAY_STATUS.Playing]: "プレイ中",
    [PLAY_STATUS.Cleared]: "クリア済み",
    [PLAY_STATUS.Interrupted]: "中断",
    [PLAY_STATUS.LegacyShelved]: "中断",
  };

  const filterLabels: Record<LibraryFilter, string> = {
    all: "すべて",
    playing: "プレイ中",
    unplayed: "未プレイ",
    cleared: "クリア済み",
    liked: "お気に入り",
    installed: "導入済み",
  };

  const libraryFilters: LibraryFilter[] = [
    "all",
    "playing",
    "unplayed",
    "cleared",
    "liked",
    "installed",
  ];

  let connectionState: ConnectionState = "idle";
  let activeView: ViewMode = "library";
  let statusText = "接続待ち";
  let connectionErrorText = "";
  let dataStream: {write(data: string): void} | undefined;
  type Connection = {
    cleanup: ReturnType<typeof createCleanupRegistry>;
    publisherId: string | null;
    publicationId: string | null;
    lastControlResponseAt: number;
  };
  let currentConnection: Connection | null = null;
  const RESPONSE_TIMEOUT_MS = 15000;
  const MEMO_ACK_TIMEOUT_MS = 12000;
  const memoDrafts = new Map<number, { text: string; dirty: boolean }>();
  let pendingMemo: {
    connection: Connection;
    requestId: string;
    gameId: number;
    text: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let isSyncingMemo = false;
  let isDestroyed = false;
  let games: RemoteGameSummary[] = [];
  let selectedGameId: number | null = null;
  let memoText = "";
  let searchText = "";
  let libraryFilter: LibraryFilter = "all";
  let filtersOpen = false;
  let filterButton: HTMLButtonElement;

  function selectFilter(value: LibraryFilter) {
    libraryFilter = value;
    filtersOpen = false;
    filterButton.focus({ preventScroll: true });
  }
  let libraryHeading: HTMLHeadingElement;
  let isSendingScreenshot = false;
  let isPaused = false;
  let isTogglingPause = false;
  let isTracking = false;
  let activeGameId: number | null = null;
  let activeProcessId: number | null = null;
  let lastActionText = "";
  let pendingLaunch: LaunchRequest | null = null;
  let captureId = "";
  let preview: { gameId: number; url: string; name: string } | null = null;
  let previewDialog: HTMLDialogElement;
  let previewFetch: AbortController | undefined;
  const newRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2,"0")).join("");

  const clearPreview = () => {
    previewFetch?.abort();
    previewFetch = undefined;
    if (preview) URL.revokeObjectURL(preview.url);
    preview = null;
  };

  const receiveCapture = async (gameId: number, id: string) => {
    const controller = new AbortController();
    previewFetch = controller;
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch("/screenshot", {
        headers: { Authorization: `Bearer ${lanToken}`, "X-Capture-Id": id },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.size || blob.type !== "image/png") throw new Error();
      if (previewFetch !== controller || controller.signal.aborted) return;
      preview = { gameId, url: URL.createObjectURL(blob), name: `Launcherg-${Date.now()}.png` };
      lastActionText = "PCに保存しました";
    } catch {
      if (previewFetch === controller) lastActionText = "PCに保存しましたが、プレビューを取得できませんでした";
    } finally {
      clearTimeout(timeout);
      if (previewFetch === controller) previewFetch = undefined;
    }
  };
  let cachedAt: string | null = null;
  let didReceiveLibrary = false;
  let didSelectGameManually = false;
  let imageUrlsByPath: Record<string, string> = {};
  let pendingImages = new Map<number, PendingImage>();
  const completedThumbnails = new Set<string>();
  let visibleThumbnailGames: RemoteGameSummary[] = [];
  let thumbnailRequestsByPath = new Map<
    string,
    { attempts: number; lastRequestedAt: number; inFlight: boolean }
  >();
  let libraryRequestAttempts = 0;
  let libraryRetryTimer: ReturnType<typeof setInterval> | undefined;
  let controlStatusTimer: ReturnType<typeof setInterval> | undefined;
  let thumbnailRetryTimer: ReturnType<typeof setInterval> | undefined;

  let wakeLock: any = null;
  let wakeLockRequest: Promise<any> | null = null;

  const cleanupRegistry = createCleanupRegistry((error) => {
    console.warn("Mobile companion cleanup failed", error);
  });
  const registerCleanup = cleanupRegistry.add;
  const lifecycleTimers = new Set<ReturnType<typeof setTimeout>>();
  registerCleanup(() => {
    lifecycleTimers.forEach((timer) => clearTimeout(timer));
    lifecycleTimers.clear();
  });

  const setLifecycleTimeout = (callback: () => void, delay: number) => {
    const timer = setTimeout(() => {
      lifecycleTimers.delete(timer);
      if (!isDestroyed) {
        callback();
      }
    }, delay);
    lifecycleTimers.add(timer);
  };

  const requestWakeLock = async () => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    if (isDestroyed || wakeLock || wakeLockRequest) return;
    const connection = currentConnection;
    let request: Promise<any> | null = null;
    let didReleasePendingSentinel = false;
    try {
      request = (navigator as any).wakeLock.request("screen");
      wakeLockRequest = request;
      const nextWakeLock = await request;
      if (isDestroyed || !canControl || currentConnection !== connection) {
        await nextWakeLock.release().catch(() => {});
        didReleasePendingSentinel = true;
        return;
      }
      wakeLock = nextWakeLock;
      nextWakeLock.addEventListener("release", () => {
        if (wakeLock === nextWakeLock) {
          wakeLock = null;
        }
      });
    } catch (err) {
      console.warn("Wake Lock request failed", err);
    } finally {
      if (request && wakeLockRequest === request) {
        wakeLockRequest = null;
        if (didReleasePendingSentinel && !isDestroyed && canControl) {
          void requestWakeLock();
        }
      }
    }
  };

  const releaseWakeLock = async () => {
    const sentinel = wakeLock;
    if (!sentinel) return;
    await releaseOwnedWakeLock({
      sentinel,
      getCurrent: () => wakeLock,
      clearCurrent: () => {
        wakeLock = null;
      },
      shouldReacquire: () =>
        !isDestroyed &&
        canControl &&
        document.visibilityState === "visible",
      reacquire: () => {
        void requestWakeLock();
      },
    });
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === "visible" && canControl) {
      void requestWakeLock();
    }
  };

  const THUMBNAIL_BATCH_SIZE = 6;
  const THUMBNAIL_RETRY_DELAY_MS = 8000;
  const THUMBNAIL_MAX_ATTEMPTS = 3;

  const companionQuery = () => {
    const params = new URLSearchParams(window.location.search);
    const queryIndex = window.location.hash.indexOf("?");
    if (queryIndex === -1) {
      return params;
    }

    const hashParams = new URLSearchParams(
      window.location.hash.slice(queryIndex + 1),
    );
    hashParams.forEach((value, key) => {
      params.set(key, value);
    });
    return params;
  };

  const UI_STATE_KEY = "launcherg_mobile_ui_state";
  const restoreUiState = () => {
    try {
      const raw = localStorage.getItem(UI_STATE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      //
    }
    return null;
  };

  const query = companionQuery();
  configureMobileCompanionInstallManifest(query);
  const roomId = query.get("roomId") ?? "";
  const qrAuthToken = query.get("authToken") ?? "";
  const lanToken = query.get("lanToken") ?? "";
  const requestedMode = query.get("mode");
  const initialGameId = Number(query.get("gameId") ?? "");
  const hasInitialGameId = Number.isFinite(initialGameId) && initialGameId > 0;
  const hasRequiredParams = !!roomId || !!lanToken;

  const uiState = restoreUiState();
  const previousTheme = document.documentElement.dataset.theme;
  let theme: "dark" | "light" = (uiState?.theme ?? query.get("theme")) === "light" ? "light" : "dark";
  let listView = uiState?.listView === true;
  let recentExpanded = uiState?.recentExpanded !== false;
  let recentStrip: HTMLElement;
  let recentIndex = 0;
  let sortOrder: "recent" | "title" | "time" = uiState?.sortOrder === "title" || uiState?.sortOrder === "time"
    ? uiState.sortOrder : "recent";
  $: document.documentElement.dataset.theme = theme;
  $: themeLabel = theme === "dark" ? "ライトモードに切り替え" : "ダークモードに切り替え";

  function scrollRecent(delta: number) {
    recentStrip.scrollBy({ left: delta * recentStrip.clientWidth, behavior: "auto" });
  }

  if (requestedMode) {
    activeView = requestedMode === "library" ? "library" : "controller";
  } else if (uiState?.activeView && uiState.activeView !== "home") {
    activeView = uiState.activeView;
  } else {
    activeView = "library";
  }
  
  if (hasInitialGameId) {
    selectedGameId = initialGameId;
  } else if (uiState?.selectedGameId) {
    selectedGameId = uiState.selectedGameId;
  }

  if (uiState) {
    if (uiState.libraryFilter) libraryFilter = uiState.libraryFilter;
    if (uiState.searchText !== undefined) searchText = uiState.searchText;
    if (uiState.didSelectGameManually) didSelectGameManually = uiState.didSelectGameManually;
  }

  $: {
    try {
      localStorage.setItem(UI_STATE_KEY, JSON.stringify({
        theme,
        listView,
        sortOrder,
        recentExpanded,
        activeView,
        selectedGameId,
        libraryFilter,
        searchText,
        didSelectGameManually,
      }));
    } catch {
      // Keep controls usable when browser storage is unavailable.
    }
  }

  $: {
    if (canControl) {
      void requestWakeLock();
    } else {
      void releaseWakeLock();
    }
  }

  $: selectedGame =
    selectedGameId === null
      ? null
      : games.find((game) => game.id === selectedGameId) ?? null;
  $: selectedThumbnailUrl = selectedGame ? imageUrlsByPath[selectedGame.thumbnailPath?.trim() ?? ""] : undefined;
  let measuredCover: { url: string; width: number; height: number } | undefined;
  const measureCover = (event: Event) => {
    const img = event.currentTarget as HTMLImageElement;
    if (img.currentSrc !== selectedThumbnailUrl || !img.naturalWidth) return;
    measuredCover = { url: img.currentSrc, width: img.naturalWidth, height: img.naturalHeight };
  };
  $: coverSize = measuredCover && measuredCover.url === selectedThumbnailUrl ? measuredCover : null;
  $: hero = workHero(undefined, coverSize?.width || selectedGame?.thumbnailWidth || 0,
    coverSize?.height || selectedGame?.thumbnailHeight || 0);
  $: wideCover = !!selectedThumbnailUrl && !hero.framed;
  $: playingGames = games.filter(
    (game) => game.playStatus === PLAY_STATUS.Playing,
  );
  $: recentGames = games.filter((game) => !!game.lastPlayAt).slice(0, 6);
  $: favoriteGames = games.filter((game) => game.liked);
  $: unplayedGames = games.filter(
    (game) => game.playStatus === PLAY_STATUS.Unplayed,
  );
  $: clearedGames = games.filter(
    (game) => game.playStatus === PLAY_STATUS.Cleared,
  );
  $: activeGame =
    activeGameId === null
      ? null
      : games.find((game) => game.id === activeGameId) ?? null;
  $: canControl =
    connectionState === "connected" &&
    isTracking &&
    activeGameId !== null &&
    selectedGameId === activeGameId &&
    selectedGame !== null;
  $: showNowPlayingBar =
    activeView !== "controller" &&
    activeView !== "detail" &&
    activeGame !== null &&
    connectionState === "connected" &&
    isTracking;
  $: memoPreview = memoText.trim();
  $: libraryEmptyText =
    connectionState === "missing"
      ? "PCのスマホ連携QRから開いてください"
      : connectionState === "error"
        ? connectionErrorText || "接続に失敗しました"
        : connectionState === "connected" && didReceiveLibrary
          ? "PCのライブラリにゲームがありません"
          : connectionState === "connecting" || connectionState === "connected"
            ? "PCのライブラリを読み込んでいます"
            : "同期済みのゲームがありません";
  $: normalizedSearch = searchText.trim().toLowerCase();
  $: if (!recentGames.length || normalizedSearch || libraryFilter !== "all") recentIndex = 0;
  $: showRecent = recentGames.length > 0 && !normalizedSearch && libraryFilter === "all";
  $: matchedGames = games.filter((game) => {
    const matchesSearch =
      !normalizedSearch ||
      `${game.title} ${game.brandName}`.toLowerCase().includes(normalizedSearch);
    if (!matchesSearch) return false;

    switch (libraryFilter) {
      case "playing":
        return game.playStatus === PLAY_STATUS.Playing;
      case "unplayed":
        return game.playStatus === PLAY_STATUS.Unplayed;
      case "cleared":
        return game.playStatus === PLAY_STATUS.Cleared;
      case "liked":
        return game.liked;
      case "installed":
        return game.installed;
      default:
        return true;
    }
  });
  $: filteredGames = sortOrder === "recent" ? matchedGames : [...matchedGames].sort((a, b) =>
    sortOrder === "title" ? a.title.localeCompare(b.title, "ja") : b.totalPlayTimeSeconds - a.totalPlayTimeSeconds);

  let nearbyCards = new Set<HTMLElement>();
  const supportsObserver = typeof IntersectionObserver !== "undefined";
  let cardObserver: IntersectionObserver | undefined;

  function observeCover(node: HTMLElement) {
    if (!supportsObserver) return;
    cardObserver ??= new IntersectionObserver(entries => {
      const next = new Set(nearbyCards);
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        if (entry.isIntersecting) next.add(card);
        else next.delete(card);
      }
      nearbyCards = next;
    }, { root: node.closest(".library-content"), rootMargin: "280px 0px" });
    cardObserver.observe(node);
    return {
      destroy() {
        cardObserver?.unobserve(node);
        nearbyCards.delete(node);
      },
    };
  }

  $: nearbyIds = new Set(Array.from(nearbyCards, card => Number(card.dataset.gameId)));
  $: visibleThumbnailGames =
    activeView === "library"
      ? filteredGames.filter(game => !supportsObserver || nearbyIds.has(game.id))
      : activeView === "controller" && !canControl
        ? games.slice(0, 3)
        : selectedGame ? [selectedGame] : [];
  $: if (connectionState === "connected" && didReceiveLibrary) {
    requestThumbnailsForGames(visibleThumbnailGames);
  }

  $: if (activeView === "detail") {
    selectedGameId;
    void tick().then(() => {
      const container = document.querySelector(".detail-content");
      if (container) {
        container.scrollTop = 0;
      }
    });
  }

  const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object";

  const isRemoteGameSummary = (
    value: unknown,
  ): value is RemoteGameSummary => {
    if (!isObject(value)) return false;
    return (
      typeof value.id === "number" &&
      typeof value.title === "string" &&
      typeof value.brandName === "string" &&
      typeof value.playStatus === "number" &&
      typeof value.totalPlayTimeSeconds === "number" &&
      (typeof value.lastPlayAt === "string" || value.lastPlayAt === null) &&
      typeof value.installed === "boolean" &&
      typeof value.liked === "boolean" &&
      (value.thumbnailPath === undefined ||
        typeof value.thumbnailPath === "string" ||
        value.thumbnailPath === null) &&
      (value.thumbnailWidth === undefined ||
        typeof value.thumbnailWidth === "number" ||
        value.thumbnailWidth === null) &&
      (value.thumbnailHeight === undefined ||
        typeof value.thumbnailHeight === "number" ||
        value.thumbnailHeight === null)
    );
  };

  const isPcMessage = (value: unknown): value is PcMessage => {
    if (!isObject(value) || typeof value.type !== "string") return false;

    switch (value.type) {
      case "ping":
        return true;
      case "memo":
        return typeof value.gameId === "number" && typeof value.text === "string";
      case "memo_ack":
        return (
          typeof value.gameId === "number" &&
          typeof value.requestId === "string" &&
          typeof value.ok === "boolean" &&
          (value.error === undefined || typeof value.error === "string")
        );
      case "init_response":
        return (
          typeof value.gameId === "number" &&
          isObject(value.initialMemo) &&
          value.initialMemo.type === "memo" &&
          typeof value.initialMemo.gameId === "number" &&
          typeof value.initialMemo.text === "string"
        );
      case "library_response":
        return (
          Array.isArray(value.games) &&
          value.games.every((game) => isRemoteGameSummary(game))
        );
      case "thumbnail_unavailable":
        return typeof value.path === "string";
      case "image_metadata":
        return (
          typeof value.path === "string" &&
          typeof value.key === "number" &&
          typeof value.totalChunkLength === "number" &&
          typeof value.mimeType === "string"
        );
      case "launch_result":
        return typeof value.gameId === "number" && typeof value.requestId === "string" &&
          (value.error === undefined || typeof value.error === "string");
      case "screenshot_result":
        return (
          (value.requestId === undefined || typeof value.requestId === "string") &&
          typeof value.gameId === "number" &&
          typeof value.ok === "boolean" &&
          (typeof value.imagePath === "string" ||
            value.imagePath === undefined) &&
          (typeof value.error === "string" || value.error === undefined)
        );
      case "control_status":
        return (
          typeof value.isPaused === "boolean" &&
          (typeof value.isTracking === "boolean" ||
            value.isTracking === undefined) &&
          (typeof value.activeGameId === "number" ||
            value.activeGameId === null ||
            value.activeGameId === undefined) &&
          (typeof value.activeProcessId === "number" ||
            value.activeProcessId === null ||
            value.activeProcessId === undefined) &&
          (typeof value.error === "string" || value.error === undefined)
        );
      default:
        return false;
    }
  };

  const parsePcMessage = (data: string): PcMessage | null => {
    try {
      const parsed = JSON.parse(data) as unknown;
      return isPcMessage(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const sortGames = (nextGames: RemoteGameSummary[]) =>
    [...nextGames].sort((a, b) => {
      const aTime = a.lastPlayAt ? new Date(a.lastPlayAt).getTime() : 0;
      const bTime = b.lastPlayAt ? new Date(b.lastPlayAt).getTime() : 0;
      return bTime - aTime || a.title.localeCompare(b.title, "ja");
    });

  const saveLibraryCache = (nextGames: RemoteGameSummary[], syncedAt: string) => {
    try {
      const cache: LibraryCache = { games: nextGames, syncedAt };
      localStorage.setItem(LIBRARY_CACHE_KEY, JSON.stringify(cache));
    } catch (error) {
      console.warn("Failed to cache mobile companion library", error);
    }
  };

  const restoreLibraryCache = () => {
    try {
      const raw = localStorage.getItem(LIBRARY_CACHE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as Partial<LibraryCache>;
      if (
        !Array.isArray(parsed.games) ||
        !parsed.games.every((game) => isRemoteGameSummary(game)) ||
        typeof parsed.syncedAt !== "string"
      ) {
        return false;
      }

      games = sortGames(parsed.games);
      cachedAt = parsed.syncedAt;
      if (selectedGameId === null && games[0]) {
        selectedGameId = games[0].id;
      }
      return true;
    } catch (error) {
      console.warn("Failed to restore mobile companion library", error);
      return false;
    }
  };

  const handleImageMetadata = (message: ImageMetadataMessage) => {
    if (!Number.isInteger(message.totalChunkLength) || message.totalChunkLength <= 0 || message.totalChunkLength > 256) return;
    pendingImages.set(message.key, {
      path: message.path,
      mimeType: message.mimeType,
      totalChunkLength: message.totalChunkLength,
      chunks: new Array(message.totalChunkLength),
      received: 0,
    });
  };

  const toImageChunk = (data: unknown): Uint8Array | null => {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    return null;
  };

  const handleImageChunk = (data: unknown) => {
    const chunk = toImageChunk(data);
    if (!chunk || chunk.byteLength < 2) return;

    const key = chunk[0];
    const index = chunk[1];
    const pending = pendingImages.get(key);
    if (!pending || index >= pending.totalChunkLength) return;
    if (!pending.chunks[index]) {
      pending.received += 1;
    }
    pending.chunks[index] = chunk.slice(2);

    if (pending.received !== pending.totalChunkLength) return;
    const blob = new Blob(pending.chunks as Uint8Array[], {
      type: pending.mimeType,
    });
    const previousUrl = imageUrlsByPath[pending.path];
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    imageUrlsByPath[pending.path] = URL.createObjectURL(blob);
    pendingImages.delete(key);
    if (thumbnailRequestsByPath.delete(pending.path)) {
      completedThumbnails.add(pending.path);
      requestVisibleThumbnails();
    }
    void saveImageToCache(pending.path, blob);
  };

  const isCurrentConnection = (connection: Connection) =>
    !isDestroyed && currentConnection === connection;

  const finishPendingMemo = () => {
    if (pendingMemo) clearTimeout(pendingMemo.timer);
    pendingMemo = null;
    isSyncingMemo = false;
  };

  const disconnect = (connection: Connection, text = "PC接続が切れました") => {
    if (!isCurrentConnection(connection)) return;
    currentConnection = null;
    dataStream = undefined;
    connectionState = "offline";
    statusText = text;
    isTracking = false;
    isPaused = false;
    activeGameId = null;
    activeProcessId = null;
    isTogglingPause = false;
    isSendingScreenshot = false;
    captureId = "";
    clearPreview();
    if (pendingLaunch) lastActionText = "PCとの接続が切れたため、起動状態を確認できません";
    pendingLaunch = null;
    if (pendingMemo) lastActionText = "メモの同期を確認できませんでした（PC未接続）";
    finishPendingMemo();
    lifecycleTimers.forEach((timer) => clearTimeout(timer));
    lifecycleTimers.clear();
    connection.cleanup.dispose();
    pendingImages.clear();
    void releaseWakeLock();
  };

  const sendMessage = (message: MobileOutgoingMessage) => {
    const connection = currentConnection;
    if (!connection || connectionState !== "connected" || !dataStream) return false;
    try {
      dataStream.write(JSON.stringify(message));
      return true;
    } catch (error) {
      console.warn("[MobileCompanion] sendMessage failed", error);
      disconnect(connection);
      return false;
    }
  };

  // Only request a small window of covers. A failed transfer must not block
  // the rest of the library or fill the LAN message queue with retries.
  const requestThumbnailsForGames = (targetGames: RemoteGameSummary[]) => {
    if (!dataStream || connectionState !== "connected" || !didReceiveLibrary) return;
    const now = Date.now();
    let slots = THUMBNAIL_BATCH_SIZE;
    for (const state of thumbnailRequestsByPath.values()) {
      if (state.inFlight && now - state.lastRequestedAt < THUMBNAIL_RETRY_DELAY_MS) slots--;
    }
    const paths: string[] = [];
    for (const game of targetGames) {
      if (slots <= 0) break;
      const path = game.thumbnailPath?.trim();
      if (!path || completedThumbnails.has(path)) continue;
      const state = thumbnailRequestsByPath.get(path);
      if (state && (state.attempts >= THUMBNAIL_MAX_ATTEMPTS ||
          now - state.lastRequestedAt < THUMBNAIL_RETRY_DELAY_MS)) continue;
      thumbnailRequestsByPath.set(path, {
        attempts: (state?.attempts ?? 0) + 1,
        lastRequestedAt: now,
        inFlight: true,
      });
      paths.push(path);
      slots--;
    }
    if (paths.length) sendMessage({ type: "thumbnail_request", paths });
  };

  const requestVisibleThumbnails = () => requestThumbnailsForGames(visibleThumbnailGames);

  const requestControlStatus = () => {
    sendMessage({ type: "control_status_request" });
  };

  const loadGameMemo = (gameId: number) => {
    selectedGameId = gameId;
    memoText = memoDrafts.get(gameId)?.text ?? "";
    sendMessage({ type: "init", gameId });
  };

  const editMemo = (event: Event) => {
    memoText = (event.target as HTMLTextAreaElement).value;
    if (selectedGameId !== null) {
      memoDrafts.set(selectedGameId, { text: memoText, dirty: true });
    }
  };

  const receiveMemo = (gameId: number, text: string) => {
    if (memoDrafts.get(gameId)?.dirty) return;
    memoDrafts.set(gameId, { text, dirty: false });
    if (gameId === selectedGameId) memoText = text;
  };

  const adoptActiveGame = (nextActiveGameId: number | null) => {
    activeGameId = nextActiveGameId;
    // 手動で開いた詳細はpollingの追随対象にしない。
    if (activeView !== "controller" || nextActiveGameId === null || !isTracking) return;
    const target = games.find((game) => game.id === nextActiveGameId);
    if (target && selectedGameId !== target.id) {
      didSelectGameManually = false;
      loadGameMemo(target.id);
    }
  };

  const startControlStatusPolling = () => {
    requestControlStatus();
    if (controlStatusTimer) return;
    const connection = currentConnection;
    if (!connection) return;
    controlStatusTimer = setInterval(() => {
      if (!isCurrentConnection(connection)) return;
      if (Date.now() - connection.lastControlResponseAt >= RESPONSE_TIMEOUT_MS) {
        disconnect(connection, "PCからの応答がありません");
        return;
      }
      requestControlStatus();
    }, 5000);
    currentConnection?.cleanup.add(() => {
      if (controlStatusTimer) {
        clearInterval(controlStatusTimer);
        controlStatusTimer = undefined;
      }
    });
  };

  const startThumbnailRetry = () => {
    requestVisibleThumbnails();
    if (thumbnailRetryTimer) return;
    thumbnailRetryTimer = setInterval(() => {
      requestVisibleThumbnails();
    }, THUMBNAIL_RETRY_DELAY_MS);
    currentConnection?.cleanup.add(() => {
      if (thumbnailRetryTimer) {
        clearInterval(thumbnailRetryTimer);
        thumbnailRetryTimer = undefined;
      }
    });
  };

  const requestLibrary = () => {
    if (didReceiveLibrary || libraryRequestAttempts >= 5) return;
    libraryRequestAttempts += 1;
    sendMessage({ type: "library_request" });
    if (selectedGameId !== null) {
      sendMessage({ type: "init", gameId: selectedGameId });
    }
  };

  const startLibrarySync = () => {
    if (libraryRetryTimer) return;
    requestLibrary();
    libraryRetryTimer = setInterval(() => {
      if (didReceiveLibrary || libraryRequestAttempts >= 5) {
        if (libraryRetryTimer) {
          clearInterval(libraryRetryTimer);
          libraryRetryTimer = undefined;
        }
        return;
      }
      requestLibrary();
    }, 1200);
    currentConnection?.cleanup.add(() => {
      if (libraryRetryTimer) {
        clearInterval(libraryRetryTimer);
        libraryRetryTimer = undefined;
      }
    });
  };

  const selectGame = (game: RemoteGameSummary, nextView: ViewMode = "detail") => {
    didSelectGameManually = nextView === "detail";
    activeView = nextView;
    loadGameMemo(game.id);
    requestControlStatus();
  };

  const launch = (game: RemoteGameSummary) => {
    if (isTracking && activeGameId === game.id) {
      selectGame(game, "controller");
      return;
    }
    if (!lanToken || !game.installed || pendingLaunch || isTracking || !didReceiveLibrary) return;
    const request: LaunchRequest = { type: "launch_game", gameId: game.id, requestId: newRequestId() };
    if (!sendMessage(request)) return;
    pendingLaunch = request;
    lastActionText = `「${game.title}」をPCで起動中…`;
    setLifecycleTimeout(() => {
      if (pendingLaunch !== request) return;
      pendingLaunch = null;
      lastActionText = "起動を確認できませんでした。PCの画面をご確認ください";
    }, 60000);
  };

  const openController = () => {
    activeView = "controller";
    const target = activeGame ?? selectedGame ?? playingGames[0] ?? games[0];
    if (!target) return;

    didSelectGameManually = false;
    if (selectedGameId !== target.id) loadGameMemo(target.id);
    requestControlStatus();
  };

  const clearLibraryFilters = () => {
    searchText = "";
    libraryFilter = "all";
    filtersOpen = false;
    libraryHeading.focus();
  };

  const formatPlayTime = (seconds: number) => {
    if (seconds <= 0) return "0分";
    if (seconds < 7200) return `${Math.floor(seconds / 60)}分`;
    return `${Math.floor((seconds / 3600) * 10) / 10}時間`;
  };

  const formatLastPlay = (value: string | null) => {
    if (!value) return "未プレイ";
    return new Date(value).toLocaleDateString("ja-JP", {
      month: "2-digit",
      day: "2-digit",
    });
  };

  const formatSyncTime = (value: string | null) => {
    if (!value) return "未同期";
    return new Date(value).toLocaleTimeString("ja-JP", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const applyLibrary = (nextGames: RemoteGameSummary[]) => {
    const syncedAt = new Date().toISOString();
    didReceiveLibrary = true;
    if (libraryRetryTimer) {
      clearInterval(libraryRetryTimer);
      libraryRetryTimer = undefined;
    }

    const previousRecentId = recentGames[0]?.id;
    games = sortGames(nextGames);
    if (games.find(game => game.lastPlayAt)?.id !== previousRecentId) {
      recentIndex = 0;
      if (recentStrip) recentStrip.scrollLeft = 0;
    }
    cachedAt = syncedAt;
    saveLibraryCache(games, syncedAt);

    if (activeGameId !== null && games.some((game) => game.id === activeGameId)) {
      adoptActiveGame(activeGameId);
    } else if (selectedGameId === null) {
      const initialGame = hasInitialGameId
        ? games.find((game) => game.id === initialGameId)
        : undefined;
      const currentPlayingGame = games.find(
        (game) => game.playStatus === PLAY_STATUS.Playing,
      );
      selectedGameId =
        (initialGame ?? currentPlayingGame ?? games[0] ?? null)?.id ?? null;
    }

    statusText = `${games.length}本 同期済み`;
    connectionState = "connected";
    requestControlStatus();
  };

  const handlePcMessage = (message: PcMessage) => {
    if (message.type === "library_response") {
      applyLibrary(message.games);
      return;
    }

    if (message.type === "thumbnail_unavailable") {
      const state = thumbnailRequestsByPath.get(message.path);
      if (state) {
        state.inFlight = false;
        requestVisibleThumbnails();
      }
      return;
    }

    if (message.type === "image_metadata") {
      handleImageMetadata(message);
      return;
    }

    if (message.type === "init_response") {
      if (selectedGameId === null) {
        selectedGameId = message.gameId;
      }
      if (message.initialMemo.gameId === message.gameId) {
        receiveMemo(message.gameId, message.initialMemo.text);
      }
      return;
    }

    if (message.type === "memo_ack") {
      const pending = pendingMemo;
      if (!pending || pending.connection !== currentConnection ||
          pending.requestId !== message.requestId || pending.gameId !== message.gameId) return;
      if (message.ok) {
        const draft = memoDrafts.get(pending.gameId);
        if (draft?.text === pending.text) draft.dirty = false;
        lastActionText = draft?.dirty
          ? "送信したメモを同期しました（その後の編集は未同期です）"
          : "メモを同期しました";
      } else {
        lastActionText = message.error || "メモの同期に失敗しました";
      }
      finishPendingMemo();
      return;
    }

    if (message.type === "launch_result") {
      if (!pendingLaunch || pendingLaunch.requestId !== message.requestId || pendingLaunch.gameId !== message.gameId) return;
      if (message.error) {
        pendingLaunch = null;
        lastActionText = message.error;
      } else {
        requestControlStatus();
      }
      return;
    }

    if (message.type === "control_status") {
      if (currentConnection) currentConnection.lastControlResponseAt = Date.now();
      isPaused = message.isPaused;
      isTogglingPause = false;
      const ended = lanToken && didReceiveLibrary && isTracking && message.isTracking === false;
      isTracking = message.isTracking ?? false;
      if (ended) sendMessage({ type: "library_request" });
      activeProcessId = message.activeProcessId ?? null;
      if (isTracking && pendingLaunch && message.activeGameId === pendingLaunch.gameId) {
        pendingLaunch = null;
        lastActionText = "";
        activeView = "controller";
      }
      adoptActiveGame(message.activeGameId ?? null);
      if (message.isTracking === false) {
        statusText = "PC接続中 / ゲーム未検知";
      } else if (typeof message.activeGameId === "number") {
        statusText = "PC接続中 / 操作可能";
      }
      if (message.error) {
        lastActionText = message.error;
      }
      return;
    }

    if (message.type === "screenshot_result") {
      if (lanToken && (!captureId || message.requestId !== captureId)) return;
      captureId = "";
      isSendingScreenshot = false;
      if (message.gameId !== selectedGameId) return;
      if (message.ok && lanToken && message.requestId) {
        lastActionText = "PCに保存しました。プレビューを取得中…";
        void receiveCapture(message.gameId, message.requestId);
        return;
      }
      lastActionText = message.ok
        ? "スクリーンショットを保存しました"
        : message.error || "スクリーンショットの保存に失敗しました";
      return;
    }

    if (message.type === "memo") {
      receiveMemo(message.gameId, message.text);
    }
  };

  const getSkyWayAuthToken = async () => {
    if (qrAuthToken) {
      return qrAuthToken;
    }

    return withRequestTimeout(async (signal) => {
      const response = await fetch(SKYWAY_CONNECT_ENDPOINT, {
        method: "POST",
        signal,
      });
      const { authToken } = (await response.json()) as { authToken: string };
      return authToken;
    });
  };

  const getConnectionFailureText = (error: unknown) => {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("token")) {
      return "接続情報の期限が切れています。PC側のスマホ連携QRから開き直してください。";
    }
    if (message.includes("secure") || message.includes("https")) {
      return "公開PWAのQRから、安全な接続で開き直してください。";
    }
    return "PCに接続できません。PC側のスマホ連携QRから開き直してください。";
  };

  const assertCanUseSkyWay = () => {
    if (window.isSecureContext) {
      return;
    }

    throw new Error(
      "スマホからPCのdev serverをHTTPで開いているため接続できません。HTTPSのPWAで開いてください。",
    );
  };

  const connect = async () => {
    if (isDestroyed) return;
    if (!hasRequiredParams) {
      connectionState = games.length > 0 ? "offline" : "missing";
      statusText = games.length > 0 ? "前回同期" : "PC未接続";
      return;
    }

    if (currentConnection) disconnect(currentConnection);
    const connection: Connection = {
      cleanup: createCleanupRegistry((error) => {
        console.warn("Mobile companion connection cleanup failed", error);
      }),
      publisherId: null,
      publicationId: null,
      lastControlResponseAt: Date.now(),
    };
    currentConnection = connection;
    didReceiveLibrary = false;
    libraryRequestAttempts = 0;
    completedThumbnails.clear();
    thumbnailRequestsByPath = new Map();
    connectionErrorText = "";
    connectionState = "connecting";
    statusText = "PCに接続中";

    try {
      if (lanToken) {
        const events = new EventSource(`/events?token=${encodeURIComponent(lanToken)}`);
        connection.cleanup.add(() => events.close());
        dataStream = {write(data) {
          void fetch("/message", {method:"POST", headers:{"Authorization":`Bearer ${lanToken}`,"Content-Type":"application/json"},body:data})
            .then(response => { if(!response.ok) throw new Error("LAN connection failed"); })
            .catch(() => { if(isCurrentConnection(connection)) disconnect(connection); });
        }};
        events.onopen = () => {
          if(!isCurrentConnection(connection)) return;
          pendingImages.clear();
          connectionState="connected";
          connection.lastControlResponseAt=Date.now();
          statusText="ライブラリ同期中";
          startLibrarySync(); startControlStatusPolling(); startThumbnailRetry();
        };
        events.onmessage = event => {
          if(!isCurrentConnection(connection)) return;
          try {
            const packet = JSON.parse(event.data);
            if(typeof packet.text === "string") { const message=parsePcMessage(packet.text); if(message) handlePcMessage(message); }
            else if(Array.isArray(packet.binary)) handleImageChunk(new Uint8Array(packet.binary).buffer);
          } catch { disconnect(connection); }
        };
        events.onerror = () => { if(isCurrentConnection(connection)) disconnect(connection); };
        return;
      }
      assertCanUseSkyWay();
      const { SkyWayContext, SkyWayRoom, SkyWayStreamFactory } = await import(
        "@skyway-sdk/room"
      );
      if (!isCurrentConnection(connection)) return;
      const authToken = await getSkyWayAuthToken();
      if (!isCurrentConnection(connection)) return;
      const context = await SkyWayContext.Create(authToken);
      connection.cleanup.add(() => context.dispose());
      if (!isCurrentConnection(connection)) return;
      const room = await SkyWayRoom.FindOrCreate(context, {
        type: "p2p",
        name: roomId,
      });
      connection.cleanup.add(() => { void room.dispose().catch(() => {}); });
      if (!isCurrentConnection(connection)) return;
      const me = await room.join();
      connection.cleanup.add(() => { void me.leave().catch(() => {}); });
      if (!isCurrentConnection(connection)) return;
      connection.cleanup.add(me.onFatalError.add(() => disconnect(connection)).removeListener);

      const nextDataStream = await SkyWayStreamFactory.createDataStream();
      if (!isCurrentConnection(connection)) return;
      dataStream = nextDataStream;
      await me.publish(nextDataStream);
      if (!isCurrentConnection(connection)) return;

      const subscribePcStream = async (
        publication: RoomPublication<LocalStream>,
      ) => {
        if (!isCurrentConnection(connection)) return;
        if (publication.publisher.id === me.id) return;
        if (publication.contentType !== "data") return;
        if (connection.publicationId !== null) return;
        connection.publisherId = publication.publisher.id;
        connection.publicationId = publication.id;

        const { stream } = await me.subscribe(publication.id);
        if (!isCurrentConnection(connection)) return;
        if (stream.contentType !== "data") return;

        const { removeListener } = stream.onData.add((data) => {
          if (!isCurrentConnection(connection)) return;
          if (typeof data !== "string") {
            handleImageChunk(data);
            return;
          }
          const message = parsePcMessage(data);
          if (!message) return;
          handlePcMessage(message);
        });
        connection.cleanup.add(removeListener);

        if (!isCurrentConnection(connection)) return;
        connectionState = "connected";
        connection.lastControlResponseAt = Date.now();
        statusText = "ライブラリ同期中";
        startLibrarySync();
        startControlStatusPolling();
        startThumbnailRetry();
      };

      const subscribePcStreamSafely = (
        publication: RoomPublication<LocalStream>,
      ) => {
        void subscribePcStream(publication).catch((error) => {
          if (isCurrentConnection(connection)) {
            console.warn("Mobile companion stream subscription failed", error);
            disconnect(connection);
          }
        });
      };

      const { removeListener: removeStreamPublishedListener } =
        room.onStreamPublished.add((event) => {
          subscribePcStreamSafely(event.publication);
        });
      connection.cleanup.add(removeStreamPublishedListener);
      connection.cleanup.add(room.onMemberLeft.add(({ member }) => {
        if (member.id === connection.publisherId || member.id === me.id) disconnect(connection);
      }).removeListener);
      connection.cleanup.add(room.onStreamUnpublished.add(({ publication }) => {
        if (publication.id === connection.publicationId) disconnect(connection);
      }).removeListener);
      connection.cleanup.add(room.onClosed.add(() => disconnect(connection)).removeListener);
      room.publications.forEach(subscribePcStreamSafely);

      const pingTimer = setInterval(() => {
        sendMessage({ type: "ping" });
      }, 10000);
      connection.cleanup.add(() => clearInterval(pingTimer));
    } catch (error) {
      if (!isCurrentConnection(connection)) return;
      disconnect(connection);
      console.error("Mobile companion connection failed", error);
      connectionErrorText = getConnectionFailureText(error);
      connectionState = games.length > 0 ? "offline" : "error";
      statusText = games.length > 0 ? "PC未接続" : "接続に失敗しました";
    }
  };

  const refreshLibrary = () => {
    didReceiveLibrary = false;
    libraryRequestAttempts = 0;
    completedThumbnails.clear();
    thumbnailRequestsByPath = new Map();
    startLibrarySync();
  };

  const takeScreenshot = (hideText = false) => {
    if (!dataStream || selectedGameId === null) return;
    if (isSendingScreenshot) return;
    const id = newRequestId();
    captureId = id;
    isSendingScreenshot = true;
    clearPreview();
    if (!sendMessage({
      type: "take_screenshot",
      ...(lanToken ? { requestId: id } : {}),
      gameId: selectedGameId,
      cursorLine: Math.max(0, memoText.split("\n").length - 1),
      hideText,
    })) return;
    lastActionText = hideText
      ? "文字消しスクショをPCに要求しました"
      : "スクリーンショットをPCに要求しました";
    setLifecycleTimeout(() => {
      if (captureId !== id) return;
      captureId = "";
      isSendingScreenshot = false;
      lastActionText = "撮影結果を確認できませんでした";
    }, 12000);
  };

  const togglePause = () => {
    if (!dataStream) return;
    isTogglingPause = true;
    sendMessage({ type: "pause_toggle" });
    lastActionText = isPaused ? "一時停止解除をPCに要求しました" : "一時停止をPCに要求しました";
    setLifecycleTimeout(() => {
      isTogglingPause = false;
    }, 5000);
  };

  const syncMemo = () => {
    const connection = currentConnection;
    if (!connection || connectionState !== "connected" || selectedGameId === null || pendingMemo) return;
    const gameId = selectedGameId;
    const text = memoText;
    const requestId = newRequestId();
    memoDrafts.set(gameId, { text, dirty: true });
    const timer = setTimeout(() => {
      if (pendingMemo?.requestId !== requestId || !isCurrentConnection(connection)) return;
      finishPendingMemo();
      lastActionText = "メモの同期を確認できませんでした（下書きは保持しています）";
    }, MEMO_ACK_TIMEOUT_MS);
    pendingMemo = { connection, requestId, gameId, text, timer };
    isSyncingMemo = true;
    lastActionText = "メモを同期中です";
    if (!sendMessage({ type: "memo", gameId, text, requestId })) finishPendingMemo();
  };

  const handleViewportReset = () => {
    setLifecycleTimeout(() => {
      window.scrollTo(0, 0);
    }, 50);
  };

  onMount(() => {
    isDestroyed = false;
    const htmlEl = document.documentElement;
    const bodyEl = document.body;
    const appEl = document.querySelector("#app") as HTMLElement | null;
    if (htmlEl) {
      htmlEl.style.height = "100dvh";
      htmlEl.style.backgroundColor = "var(--companion-base)";
    }
    if (bodyEl) {
      bodyEl.style.height = "100dvh";
      bodyEl.style.backgroundColor = "var(--companion-base)";
    }
    if (appEl) {
      appEl.style.overflow = "hidden";
      appEl.style.height = "100dvh";
    }

    document.addEventListener("focusin", handleViewportReset);
    document.addEventListener("focusout", handleViewportReset);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    void getAllCachedImages()
      .then((cached) => {
        if (isDestroyed) return;
        // An older IndexedDB read may finish after a live transfer.
        const restored = { ...imageUrlsByPath };
        for (const { path, blob } of cached) {
          if (!restored[path]) restored[path] = URL.createObjectURL(blob);
        }
        imageUrlsByPath = restored;
      })
      .catch((error) => {
        if (!isDestroyed) {
          console.warn("Failed to restore cached companion images", error);
        }
      });

    const restored = restoreLibraryCache();
    if (restored && !hasRequiredParams) {
      connectionState = "offline";
      statusText = "前回同期";
    }

    void connect().catch((error) => {
      if (isDestroyed) return;
      console.error("Mobile companion connection failed", error);
      connectionErrorText = getConnectionFailureText(error);
      connectionState = games.length > 0 ? "offline" : "error";
      statusText = games.length > 0 ? "PC未接続" : "接続に失敗しました";
    });
  });

  onDestroy(() => {
    if (previousTheme) document.documentElement.dataset.theme = previousTheme;
    else delete document.documentElement.dataset.theme;
    if (currentConnection) disconnect(currentConnection);
    isDestroyed = true;
    dataStream = undefined;
    const htmlEl = document.documentElement;
    const bodyEl = document.body;
    const appEl = document.querySelector("#app") as HTMLElement | null;
    if (htmlEl) {
      htmlEl.style.height = "";
      htmlEl.style.backgroundColor = "";
    }
    if (bodyEl) {
      bodyEl.style.height = "";
      bodyEl.style.backgroundColor = "";
    }
    if (appEl) {
      appEl.style.overflow = "";
      appEl.style.height = "";
    }

    document.removeEventListener("focusin", handleViewportReset);
    document.removeEventListener("focusout", handleViewportReset);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    void releaseWakeLock();

    clearPreview();
    cleanupRegistry.dispose();
    cardObserver?.disconnect();
    Object.values(imageUrlsByPath).forEach(url => URL.revokeObjectURL(url));
  });
</script>

<svelte:head>
  <title>Launcherg スマホ連携</title>
</svelte:head>

<main class="mobile-shell">
  <header class="topbar">
    <h1><BrandMark />Launcherg</h1>
    <div
      class:connected={connectionState === "connected"}
      class:offline={connectionState === "offline"}
      class:error={connectionState === "error" || connectionState === "missing"}
      class="status-pill"
    >
      {connectionState === "connected" && didReceiveLibrary ? "PC接続中" : statusText}
    </div>
    <button type="button" class="theme-toggle" title={themeLabel} aria-label={themeLabel}
      on:click={() => theme = theme === "dark" ? "light" : "dark"}>
      <LibraryIcon name={theme === "dark" ? "moon" : "sun"} size={20} />
    </button>
  </header>
  {#if lastActionText}
    <div class="toast-line" role="status">{lastActionText}</div>
  {/if}
  <section class="content library-content" class:hidden={activeView !== 'library'}>
    <section class="library-view">
      <label class="search-shell">
        <LibraryIcon name="search" size={19} />
        <input bind:value={searchText} type="search" aria-label="タイトル・ブランドで検索"
          placeholder="タイトル・ブランドで検索" class="search-input" />
      </label>

      {#if showRecent}
        <section class="recent-section" aria-label="最近のプレイ">
          <div class="recent-header">
            <h2>
              <button type="button" aria-expanded={recentExpanded} on:click={() => recentExpanded = !recentExpanded}>
                {lanToken ? "続きから遊ぶ" : "最近のプレイ"} <span class:closed={!recentExpanded}><LibraryIcon name="down" /></span>
              </button>
            </h2>
            {#if recentExpanded && recentGames.length > 1}
              <button type="button" class="arrow" aria-label="前の作品" disabled={recentIndex === 0} on:click={() => scrollRecent(-1)}>
                <LibraryIcon name="previous" />
              </button>
              <button type="button" class="arrow" aria-label="次の作品" disabled={recentIndex >= recentGames.length - 1} on:click={() => scrollRecent(1)}>
                <LibraryIcon name="next" />
              </button>
            {/if}
          </div>
          <div class="recent-strip" hidden={!recentExpanded} bind:this={recentStrip}
            on:scroll={() => recentIndex = Math.round(recentStrip.scrollLeft / (recentStrip.clientWidth || 1))}>
            {#each recentGames as game (game.id)}
              {@const thumbnail = imageUrlsByPath[game.thumbnailPath?.trim() ?? ""]}
              <div class="recent-card">
                <button type="button" class="recent-game" data-game-id={game.id} use:observeCover on:click={() => selectGame(game)}>
                  <span class="game-thumb">
                    {#if thumbnail}<img src={thumbnail} alt="" />{:else}<span aria-hidden="true">{Array.from(game.title)[0]}</span>{/if}
                  </span>
                  <span class="game-card-body">
                    <span class="game-title">{game.title}</span>
                    <span class="game-meta">{formatLastPlay(game.lastPlayAt)} ・ {formatPlayTime(game.totalPlayTimeSeconds)}</span>
                  </span>
                  <span class="open-detail"><LibraryIcon name="next" /></span>
                </button>
                {#if lanToken}
                  <button type="button" class="primary-action launch-button"
                    disabled={!game.installed || connectionState !== "connected" || !didReceiveLibrary || !!pendingLaunch || (isTracking && activeGameId !== game.id)}
                    on:click={() => launch(game)}>
                    {connectionState !== "connected" ? "PC未接続" : !game.installed ? "未導入" :
                      pendingLaunch?.gameId === game.id ? "起動中…" :
                      isTracking ? (activeGameId === game.id ? "コントローラーを開く" : "別のゲームをプレイ中") : "PCで起動"}
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <div class="library-toolbar">
        <h2 bind:this={libraryHeading} tabindex="-1">
          {normalizedSearch ? "検索結果" : libraryFilter !== "all" ? "絞り込み結果" : "すべてのゲーム"}
          <span role="status">{filteredGames.length}</span>
        </h2>
        <div class="library-actions">
          <button type="button" aria-label="お気に入り" aria-pressed={libraryFilter === "liked"}
            on:click={() => libraryFilter = libraryFilter === "liked" ? "all" : "liked"}>
            <LibraryIcon name="favorite" filled={libraryFilter === "liked"} />
          </button>
          <button class="filter-toggle" bind:this={filterButton} type="button" aria-controls="mobile-filters"
            aria-label={"絞り込み、現在は" + filterLabels[libraryFilter]} aria-expanded={filtersOpen} class:filtered={libraryFilter !== "all" && libraryFilter !== "liked"}
            on:click={() => filtersOpen = !filtersOpen}>
            <LibraryIcon name="filter" /> 絞り込み
          </button>
          <label class="sort" class:filtered={sortOrder !== "recent"}>
            <LibraryIcon name="sort" />
            <select aria-label="ゲームの並べ替え" bind:value={sortOrder}>
              <option value="recent">最終プレイ順</option>
              <option value="title">タイトル順</option>
              <option value="time">プレイ時間順</option>
            </select>
          </label>
          <div class="modes" role="group" aria-label="表示形式">
            <button type="button" aria-label="表紙で表示" aria-pressed={!listView} on:click={() => listView = false}>
              <LibraryIcon name="grid" />
            </button>
            <button type="button" aria-label="リストで表示" aria-pressed={listView} on:click={() => listView = true}>
              <LibraryIcon name="list" />
            </button>
          </div>
        </div>
      </div>
      {#if libraryFilter !== "all" && !filtersOpen}
        <button type="button" class="current-filter" on:click={() => selectFilter("all")} aria-label={filterLabels[libraryFilter] + "を解除"}>
          {filterLabels[libraryFilter]}<LibraryIcon name="close" size={16} />
        </button>
      {/if}
      <div class="filter-strip" id="mobile-filters" aria-label="絞り込み" hidden={!filtersOpen}>
        {#each libraryFilters as filter}
          <button
            type="button"
            class:active={libraryFilter === filter}
            aria-pressed={libraryFilter === filter}
            on:click={() => selectFilter(filter)}
          >
            {filterLabels[filter]}
          </button>
        {/each}
      </div>

      <div class="game-card-list" class:list={listView}>
        {#if games.length === 0}
          <div class="empty-state">{libraryEmptyText}</div>
        {:else if filteredGames.length === 0}
          <div class="empty-state">
            <span>該当するゲームがありません</span>
            <button type="button" class="clear-filters" on:click={clearLibraryFilters}>
              検索と絞り込みをクリア
            </button>
          </div>
        {:else}
          {#each filteredGames as game (game.id)}
            {@const thumbnailUrl = imageUrlsByPath[game.thumbnailPath?.trim() ?? ""]}
            <button
              type="button"
              class="game-card"
              data-game-id={game.id}
              use:observeCover
              on:click={() => selectGame(game)}
            >
              <div class="game-thumb">
                {#if thumbnailUrl}
                  <img src={thumbnailUrl} alt="" loading="lazy" />
                {:else}
                  <span aria-hidden="true">{Array.from(game.title)[0]}</span>
                {/if}
                {#if game.liked}<span class="favorite" aria-label="お気に入り">♥</span>{/if}
              </div>
              <div class="game-card-body">
                <div class="game-title">{game.title}</div>
                <div class="game-meta">{game.brandName || "ブランド未設定"}</div>
                {#if listView}
                  <div class="meta-chips">
                    <span>{statusLabels[game.playStatus] ?? "—"}</span>
                    <span>{formatPlayTime(game.totalPlayTimeSeconds)}</span>
                  </div>
                {/if}
              </div>
            </button>
          {/each}
        {/if}
      </div>
    </section>
  </section>

  <section class="content detail-content" class:hidden={activeView !== 'detail'}>
    {#if selectedGame}
      <section class="detail-panel">
        <button type="button" class="back-button" on:click={() => (activeView = "library")}>
          <span class="i-material-symbols:arrow-back-rounded text-[20px]" />
          <span>一覧</span>
        </button>
        <div class="detail-overview art-header" class:wide={wideCover} class:with-art={!!selectedThumbnailUrl}
          style:--cover-ratio={hero.ratio} style:--cover-limit={hero.limit}>
          {#if selectedThumbnailUrl}
            <img class="art-backdrop" src={selectedThumbnailUrl} alt="" />
          {/if}
          <div class="detail-thumb">
            {#if selectedThumbnailUrl}
              <img src={selectedThumbnailUrl} alt="" on:load={measureCover} />
            {:else}
              <span aria-hidden="true">{Array.from(selectedGame.title)[0]}</span>
            {/if}
          </div>
          <div>
            <div class="detail-kicker">{selectedGame.installed ? "導入済み" : "未導入"}</div>
            <div class="detail-title">{selectedGame.title}</div>
            <div class="detail-brand">{selectedGame.brandName || "ブランド未設定"}</div>
          </div>
        </div>

        {#if lanToken}
          <button type="button" class="primary-action launch-button"
            disabled={!selectedGame.installed || connectionState !== "connected" || !didReceiveLibrary || !!pendingLaunch || (isTracking && activeGameId !== selectedGame.id)}
            on:click={() => selectedGame && launch(selectedGame)}>
            {connectionState !== "connected" ? "PC未接続" : !selectedGame.installed ? "未導入" :
              pendingLaunch?.gameId === selectedGame.id ? "起動中…" :
              isTracking ? (activeGameId === selectedGame.id ? "コントローラーを開く" : "別のゲームをプレイ中") : "PCで起動"}
          </button>
        {/if}

        <div class="detail-stats">
          <div>
            <span>{statusLabels[selectedGame.playStatus] ?? "不明"}</span>
            <small>状態</small>
          </div>
          <div>
            <span>{formatPlayTime(selectedGame.totalPlayTimeSeconds)}</span>
            <small>プレイ時間</small>
          </div>
          <div>
            <span>{formatLastPlay(selectedGame.lastPlayAt)}</span>
            <small>最終プレイ</small>
          </div>
        </div>

        <section class="memo-preview">
          <div class="section-head">
            <h2>メモ</h2>
          </div>
          <div class="detail-memo-editor">
            <textarea
              aria-label="ゲームのメモ"
              value={memoText}
              on:input={editMemo}
              placeholder="メモを入力"
            />
            <button
              type="button"
              disabled={connectionState !== "connected" || selectedGameId === null || isSyncingMemo}
              on:click={syncMemo}
            >
              {pendingMemo?.gameId === selectedGameId ? "同期中…" : "メモを同期"}
            </button>
          </div>
        </section>
      </section>
    {:else}
      <section class="empty-state">ゲームを選択してください</section>
    {/if}

  </section>

  <section class="content connect-content" class:hidden={activeView !== 'connect'}>
    <section class="connect-view">
      <section class="section">
        <div class="section-head">
          <h2>PC接続</h2>
          <button
            type="button"
            disabled={connectionState !== "connected"}
            on:click={refreshLibrary}
          >
            更新
          </button>
        </div>
        <div
          class:connected={connectionState === "connected"}
          class:offline={connectionState === "offline"}
          class:error={connectionState === "error" || connectionState === "missing"}
          class="connect-card"
        >
          <span class="i-material-symbols:desktop-windows-outline-rounded text-[28px]" />
          <div>
            <strong>{statusText}</strong>
            <span>{cachedAt ? `最終同期 ${formatSyncTime(cachedAt)}` : "未同期"}</span>
          </div>
        </div>
      </section>

      <section class="section">
        <h2>再接続</h2>
        <div class="connect-copy">
          PC側のスマホ連携QRから開くと、このPWAを同じPCに接続できます。ホーム画面アイコンが古い場合は削除して追加し直してください。
        </div>
        <button type="button" class="secondary-full-action" on:click={() => window.location.reload()}>
          <span class="i-material-symbols:refresh-rounded text-[22px]" />
          <span>再読み込み</span>
        </button>
      </section>
    </section>
  </section>

  <section class="content controller-content" class:controller-mode={true} class:hidden={activeView !== 'controller'}>
    {#if canControl && selectedGame}
      <section class="controller-panel">
        <div class="controller-header art-header" class:wide={wideCover} class:with-art={!!selectedThumbnailUrl}
          style:--cover-ratio={hero.ratio} style:--cover-limit={hero.limit}>
          {#if selectedThumbnailUrl}
            <img class="art-backdrop" src={selectedThumbnailUrl} alt="" />
          {/if}
          <div class="detail-thumb">
            {#if selectedThumbnailUrl}
              <img src={selectedThumbnailUrl} alt="" on:load={measureCover} />
            {:else}
              <span aria-hidden="true">{Array.from(selectedGame.title)[0]}</span>
            {/if}
          </div>
          <div class="controller-header-text">
            <div class="controller-kicker">プレイ中</div>
            <div class="controller-game">{selectedGame.title}</div>
            <div class="controller-status">
              {isPaused ? "一時停止中" : "記録中"} ・ <span>{formatPlayTime(selectedGame.totalPlayTimeSeconds)}</span>
            </div>
          </div>
          <button
            type="button"
            class="reconnect-small-button"
            title="再接続"
            aria-label="再接続"
            on:click={() => window.location.reload()}
          >
            <span class="i-material-symbols:refresh-rounded text-[20px]" />
          </button>
        </div>

        <div class="controller-actions">
          <button
            type="button"
            class:paused-action={isPaused}
            class="pause-button"
            disabled={connectionState !== "connected" || isTogglingPause}
            on:click={togglePause}
          >
            <span
              class={`${isPaused
                ? "i-material-symbols:play-arrow-rounded"
                : "i-material-symbols:pause-rounded"} text-[30px]`}
            />
            <span>{isPaused ? "記録再開" : "一時停止"}</span>
          </button>

          <button
            type="button"
            class="shutter-button"
            disabled={connectionState !== "connected" || isSendingScreenshot}
            on:click={() => takeScreenshot()}
          >
            <span class="i-material-symbols:photo-camera-outline-rounded text-[24px]" />
            <span style="font-size: 11px;">{isSendingScreenshot ? "撮影中" : "スクショ"}</span>
          </button>

          <button
            type="button"
            class="textless-button"
            disabled={connectionState !== "connected" || isSendingScreenshot}
            on:click={() => takeScreenshot(true)}
          >
            <span class="i-material-symbols:visibility-off-outline-rounded text-[24px]" />
            <span style="font-size: 11px;">文字消しスクショ</span>
          </button>
        </div>

        {#if preview && preview.gameId === selectedGameId}
          <div class="capture-preview">
            <button type="button" aria-label="撮影画像を拡大" on:click={() => previewDialog.showModal()}>
              <img src={preview.url} alt="撮影したスクリーンショット" />
            </button>
            <a href={preview.url} download={preview.name}>画像を保存</a>
          </div>
          <dialog class="capture-dialog" bind:this={previewDialog}>
            <img src={preview.url} alt="撮影したスクリーンショットの拡大表示" />
            <p>画像の長押しでも保存できます</p>
            <button type="button" class="secondary-full-action" on:click={() => previewDialog.close()}>閉じる</button>
          </dialog>
        {/if}

        <section class="memo-preview" style="flex: 1; display: flex; flex-direction: column; min-height: 0;">
          <div class="section-head">
            <h2>メモ</h2>
            <span class="subtle">編集</span>
          </div>
          <div class="detail-memo-editor" style="flex: 1; display: flex; flex-direction: column; min-height: 0;">
            <textarea
              aria-label="ゲームのメモ"
              value={memoText}
              on:input={editMemo}
              placeholder="メモを入力"
              style="flex: 1; resize: none; min-height: 60px;"
            />
            <button
              type="button"
              disabled={connectionState !== "connected" || selectedGameId === null || isSyncingMemo}
              on:click={syncMemo}
            >
              {pendingMemo?.gameId === selectedGameId ? "同期中…" : "メモを同期"}
            </button>
          </div>
        </section>

      </section>
    {:else}
      <section class="empty-state controller-waiting">
        {#if connectionState === "connected" && games.length}
          <div class="cover-stack" aria-hidden="true">
            {#each games.slice(0, 3) as game (game.id)}
              {@const cover = imageUrlsByPath[game.thumbnailPath?.trim() ?? ""]}
              <div class="detail-thumb">
                {#if cover}<img src={cover} alt="" />{:else}{Array.from(game.title)[0]}{/if}
              </div>
            {/each}
          </div>
        {:else}
          <span class="i-material-symbols:gamepad-outline-rounded text-[34px]" />
        {/if}
        {#if connectionState === "connected"}
          <strong>起動中のゲームを待っています</strong>
          <small>PCのLauncherg-Modでゲームを起動すると、ここでスクリーンショットの撮影やメモの編集ができます。</small>
          {#if games.length}
            <button type="button" class="primary-action" on:click={() => (activeView = "library")}>
              ゲーム一覧を見る
            </button>
          {/if}
          <button type="button" class="secondary-full-action" on:click={requestControlStatus}>
            状態を更新
          </button>
        {:else}
          <strong>{statusText}</strong>
          <button type="button" class="secondary-full-action" on:click={() => (activeView = "connect")}>
            接続画面を開く
          </button>
        {/if}
      </section>
    {/if}

  </section>

  {#if showNowPlayingBar && activeGame}
    <button type="button" class="now-playing-bar" on:click={openController}>
      <LibraryIcon name="controller" size={21} />
      <strong>{activeGame.title}</strong>
      <span>{isPaused ? "一時停止中" : "操作を開く"}</span>
      <LibraryIcon name="next" size={16} />
    </button>
  {/if}

  <nav class="bottom-nav" aria-label="スマホ連携">
    <button
      type="button"
      aria-label="一覧"
      class:active={activeView === "library" || activeView === "detail"}
      aria-pressed={activeView === "library" || activeView === "detail"}
      on:click={() => (activeView = "library")}
    >
      <LibraryIcon name="library" size={25} />
    </button>
    <button
      type="button"
      aria-label="操作"
      class:active={activeView === "controller"}
      aria-pressed={activeView === "controller"}
      on:click={openController}
    >
      <LibraryIcon name="controller" size={26} />
    </button>
    <button
      type="button"
      aria-label="接続"
      class:active={activeView === "connect"}
      aria-pressed={activeView === "connect"}
      on:click={() => (activeView = "connect")}
    >
      <span aria-hidden="true" class="i-material-symbols:wifi-tethering-rounded text-[26px]" />
    </button>
  </nav>
</main>

<style>
  :global(html:has(.mobile-shell)) { --companion-base: #13151a; }
  :global(html[data-theme="light"]:has(.mobile-shell)) { --companion-base: #f7f8fb; }
  .mobile-shell {
    --surface: rgb(var(--color-bg-secondary));
    --ink: var(--color-text-primary);
    --muted: rgb(var(--color-text-tertiary));
    --field: var(--surface);
    --accent: var(--color-text-link);
    --selected: var(--selection);
    --warning: #fbd38d;
    --error: #feb2b2;
  }

  :global(html[data-theme="light"]) .mobile-shell {
    --warning: #844306;
    --error: #b21e35;
  }
  :global(body), :global(html) {
    overscroll-behavior-y: none;
    overflow: hidden;
    height: 100%;
    width: 100%;
    margin: 0;
    padding: 0;
  }

  .mobile-shell {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    height: 100%;
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--ink));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    overscroll-behavior-y: none;
    max-width: 620px;
    margin: 0 auto;
    padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
    --bottom-gap: clamp(14px, 2.6dvh, 26px);
    --end-space: clamp(48px, 9dvh, 88px);
    overflow-wrap: anywhere;
    box-sizing: border-box;
  }

  @media (max-height: 500px) {
    .mobile-shell {
      --bottom-gap: 6px;
      --end-space: 24px;
    }
  }

  .topbar {
    min-height: calc(56px + env(safe-area-inset-top, 0px));
    padding: calc(4px + env(safe-area-inset-top, 0px)) 16px 4px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid rgba(var(--ink), 0.1);
    background: var(--surface);
  }

  .subtle {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }

  h1,
  h2 {
    margin: 0;
    letter-spacing: 0;
  }

  h1 {
    margin-top: 1px;
    white-space: nowrap;
    font-size: 18px;
    line-height: 1.15;
  }

  h2 {
    font-size: 16px;
  }

  .status-pill {
    margin-left: auto;
    min-width: 0;
    max-width: 158px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: 1px solid rgba(var(--ink), 0.14);
    border-radius: 999px;
    padding: 5px 8px;
    color: rgba(var(--ink), 0.72);
    background: rgba(var(--ink), 0.06);
    font-size: 11px;
    font-weight: 700;
  }

  .status-pill.connected {
    border-color: rgba(var(--accent), 0.55);
    color: rgb(var(--accent));
  }

  .status-pill.offline {
    border-color: rgb(245 158 11 / 0.5);
    color: var(--warning);
  }

  .status-pill.error {
    border-color: rgb(252 129 129 / 0.45);
    color: var(--error);
  }

  .content, .recent-strip, textarea { scrollbar-width: none; }
  .content::-webkit-scrollbar,
  .recent-strip::-webkit-scrollbar,
  textarea::-webkit-scrollbar { display: none; }

  .content {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 14px 14px var(--end-space);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    gap: 14px;
  }

  .content.controller-mode {
    display: flex;
    flex-direction: column;
    padding-bottom: min(40px, var(--end-space));
  }

  .section,
  .empty-state,
  .toast-line {
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 8px;
    background: rgba(var(--ink), 0.045);
  }

  .section {
    padding: 14px;
  }

  .section-head,
  .library-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .section-head button,
  .clear-filters,
  .back-button {
    min-height: 44px;
    min-width: 44px;
    border: 0;
    background: transparent;
    color: rgb(var(--accent));
    font-size: 13px;
    font-weight: 800;
  }

  .back-button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0;
  }

  .game-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    font-weight: 800;
  }

  .game-meta {
    margin-top: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }

  .search-input {
    height: 42px;
    min-width: 0;
    flex: 1;
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 8px;
    background: var(--field);
    color: rgb(var(--ink));
    padding: 0 12px;
    outline: none;
    font-size: 14px;
  }

  .search-input::placeholder {
    color: var(--muted);
  }

  .filter-strip {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    padding: 12px 0 2px;
  }

  .filter-strip button {
    min-height: 36px;
    min-width: 0;
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 999px;
    background: rgba(var(--ink), 0.05);
    color: rgba(var(--ink), 0.68);
    padding: 0 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 800;
  }

  .filter-strip button.active {
    border-color: rgba(var(--accent), 0.55);
    background: rgba(var(--accent), 0.16);
    color: rgb(var(--accent));
  }

  .library-toolbar { margin-top: 16px; }
  .library-toolbar h2 span { font-size: 14px; font-weight: 500; color: var(--muted); margin-left: 4px; }
  .library-actions, .modes, .recent-header, .recent-header button, .recent-game {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .library-actions { margin-top: 10px; }
  .library-actions button, .sort, .recent-header button, .theme-toggle, .open-detail {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 40px;
    height: 40px;
    background: transparent;
    color: rgb(var(--color-text-secondary));
    border: 0;
    border-radius: 8px;
    font-size: 13px;
  }

  .library-actions .filter-toggle { padding: 0 8px; }
  .sort { position: relative; }
  .sort select { position: absolute; inset: 0; width: 100%; opacity: 0; }
  .sort:focus-within { outline: 2px solid var(--highlight); }
  .library-actions button[aria-pressed=true], .library-actions .filtered,
  .filter-toggle[aria-expanded=true], .current-filter {
    background: var(--selection);
    color: var(--highlight);
  }

  .modes {
    margin-left: auto;
    padding: 3px;
    gap: 0;
    border-radius: 8px;
    background: rgb(var(--color-bg-tertiary));
  }
  .modes button { height: 34px; border-radius: 6px; color: var(--muted); }
  .library-actions .modes button[aria-pressed=true] {
    background: var(--surface);
    box-shadow: 0 1px 3px #0002;
  }

  .recent-section { margin-top: 14px; }
  .recent-header h2 { margin-right: auto; }
  .recent-header h2 button { font-size: 18px; font-weight: 650; color: inherit; }
  .recent-header .closed { transform: rotate(-90deg); }
  .recent-header .arrow {
    background: var(--surface);
    border: 1px solid var(--color-border-primary);
  }

  .recent-strip {
    display: flex;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    padding: 12px 0 20px;
    border-bottom: 1px solid var(--color-border-primary);
  }
  .recent-card {
    flex: 0 0 100%;
    min-width: 0;
    scroll-snap-align: start;
  }
  .launch-button { width: 100%; min-height: 46px; margin-top: 12px; }
  .launch-button:disabled { opacity: 0.55; }
  .capture-preview { display: flex; align-items: center; gap: 16px; margin-top: 12px; }
  .capture-preview button { width: 42%; padding: 0; background: transparent; }
  .capture-preview img { display: block; width: 100%; max-height: 90px; object-fit: contain; border-radius: 6px; }
  .capture-preview a { color: inherit; text-decoration: underline; padding: 12px; font-weight: 700; }
  .capture-dialog { width: 96%; margin: auto; padding: 12px; background: var(--surface); color: inherit; border: 0; border-radius: 12px; }
  .capture-dialog::backdrop { background: rgba(0,0,0,.75); }
  .capture-dialog img { width: 100%; max-height: 72dvh; object-fit: contain; -webkit-touch-callout: default; }
  .capture-dialog p { text-align: center; margin: 12px 0; font-size: 13px; }
  .recent-game {
    width: 100%;
    min-width: 0;
    text-align: left;
    gap: 14px;
    color: inherit;
    background: transparent;
  }
  .recent-game .game-thumb { width: 29%; max-width: 100px; height: 76px; }
  .recent-game .game-card-body, .list .game-card-body { flex: 1; min-width: 0; padding: 0; }
  .recent-game .game-meta { display: block; }
  .open-detail { background: var(--surface); border: 1px solid var(--color-border-primary); border-radius: 50%; }
  .game-card-list.list { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .list .game-card {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 0;
    border-bottom: 1px solid var(--color-border-primary);
  }
  .list .game-thumb { width: 76px; height: 58px; }
  .list .game-card-body .game-title { -webkit-line-clamp: 1; }
  .filter-strip[hidden], .recent-strip[hidden] { display: none; }
  .current-filter {
    display: flex; align-items: center; gap: 8px; border-radius: 8px;
    margin-top: 10px; min-height: 40px; padding: 0 12px; font-size: 13px;
  }

  .search-shell {
    flex: 1; min-width: 0;
    min-height: 46px;
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 8px;
    background: var(--field);
    color: var(--muted);
    padding: 0 12px;
  }

  .search-shell .search-input {
    height: auto;
    min-width: 0;
    flex: 1;
    border: 0;
    background: transparent;
    padding: 0;
  }

  .game-card-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px 12px;
    margin-top: 16px;
    align-items: start;
  }

  @media (min-width: 540px) {
    .game-card-list { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }

  .game-card-list .empty-state { grid-column: 1 / -1; }
  .game-card {
    min-width: 0;
    padding: 0;
    text-align: left;
    color: rgb(var(--ink));
    border: 0;
    background: transparent;
  }

  .game-thumb, .detail-thumb {
    display: grid;
    place-items: center;
    position: relative;
    aspect-ratio: 100 / 76;
    border: 1px solid var(--color-border-primary);
    border-radius: 10px;
    background: linear-gradient(135deg, var(--selected), var(--surface));
    color: rgb(var(--accent));
    font-size: 30px;
    font-weight: 650;
    overflow: hidden;
  }

  .favorite {
    position: absolute;
    right: 6px;
    top: 6px;
    width: 26px;
    line-height: 26px;
    font-size: 15px;
    text-align: center;
    color: #ff9eaf;
    border-radius: 50%;
    background: #111827cc;
  }

  .game-thumb img, .detail-thumb img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .game-card-body { padding: 9px 2px 0; }

  .game-card-body .game-title {
    display: -webkit-box;
    overflow: hidden;
    text-overflow: initial;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-height: 1.35;
  }

  .meta-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 4px;
  }

  .meta-chips span { color: var(--muted); font-size: 11px; font-weight: 500; }
  .meta-chips span + span::before { content: "·"; margin-right: 5px; }
  .detail-title,
  .controller-game {
    margin-top: 4px;
    font-size: 19px;
    line-height: 1.25;
    font-weight: 900;
  }

  .detail-brand,
  .controller-status {
    margin-top: 6px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 700;
  }

  .controller-status span { white-space: nowrap; }

  .controller-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }

  .controller-header-text {
    flex: 1;
    min-width: 0;
  }

  .controller-game {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }

  .controller-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 16px;
  }

  .reconnect-small-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    gap: 4px;
    border: 1px solid rgba(var(--ink), 0.15);
    border-radius: 4px;
    background: rgba(var(--ink), 0.05);
    color: rgba(var(--ink), 0.7);
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 800;
    width: fit-content;
  }

  .detail-kicker,
  .controller-kicker {
    color: rgb(var(--accent));
    font-size: 12px;
    font-weight: 900;
  }

  .detail-overview {
    display: grid;
    grid-template-columns: 36% minmax(0, 1fr);
    align-items: center;
    gap: 16px;
    margin-top: 8px;
  }

  .detail-thumb { aspect-ratio: 4 / 5; }
  .controller-header .detail-thumb { flex: 0 0 23%; }

  .art-header.with-art {
    --art-height: clamp(156px, 26dvh, 280px);
    position: relative;
    isolation: isolate;
    overflow: hidden;
    border-radius: 12px;
    padding: 12px;
    gap: 12px;
    grid-template-columns: 44% minmax(0, 1fr);
  }
  .controller-header.with-art {
    --art-height: clamp(120px, 19dvh, 200px);
    gap: 10px;
  }
  .art-backdrop {
    position: absolute;
    inset: 0;
    z-index: -1;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: blur(18px) saturate(1.2);
    transform: scale(1.18);
    opacity: .2;
    mask-image: linear-gradient(110deg, black, transparent 105%);
  }
  .with-art .detail-thumb {
    width: min(100%, var(--cover-limit, 100%));
    aspect-ratio: var(--cover-ratio);
    max-height: var(--art-height);
    border: 0;
    background: transparent;
    justify-self: center;
  }
  .controller-header.with-art .detail-thumb { flex: 0 0 min(38%, var(--cover-limit, 100%)); }
  .with-art .detail-thumb img { object-fit: contain; }
  .art-header.wide {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 0 12px 12px;
  }
  .wide .art-backdrop { mask-image: linear-gradient(black 45%, transparent 110%); opacity: .34; }
  .art-header.wide .detail-thumb {
    grid-column: 1 / -1;
    width: calc(100% + 24px);
    max-width: none;
    aspect-ratio: clamp(1.5, var(--cover-ratio), 3);
  }
  .detail-overview.wide > div:last-child { grid-column: 1 / -1; }
  .detail-overview.wide > div:last-child, .wide .controller-header-text {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 8px;
  }
  .wide .detail-title, .wide .controller-game { grid-area: 1 / 1; margin: 0; }
  .wide .detail-kicker, .wide .controller-kicker {
    grid-area: 1 / 2;
    background: var(--selected);
    padding: 3px 8px;
    border-radius: 6px;
  }
  .wide .detail-brand, .wide .controller-status { grid-column: 1 / -1; margin: 0; }
  .detail-overview.wide { --art-height: clamp(156px, 23dvh, 280px); }
  .controller-header.wide { --art-height: clamp(120px, 17dvh, 200px); }
  @media (max-height: 620px) {
    .art-header.with-art {
      display: flex;
      padding: 8px;
      --art-height: 100px;
    }
    .art-header.with-art .detail-thumb { flex: 0 0 38%; width: 38%; }
    .detail-overview.wide > div:last-child, .wide .controller-header-text { display: block; min-width: 0; }
    .wide .controller-kicker, .wide .detail-kicker { display: inline-block; margin-bottom: 4px; }
  }

  .detail-stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-top: 16px;
  }

  .detail-stats div {
    min-height: 66px;
    border-radius: 8px;
    background: rgba(var(--ink), 0.055);
    padding: 10px;
  }

  .detail-stats span,
  .detail-stats small {
    display: block;
  }

  .detail-stats span {
    font-size: 14px;
    font-weight: 900;
  }

  .detail-stats small {
    margin-top: 7px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 700;
  }

  .primary-action,
  .secondary-action,
  .textless-button,
  .secondary-full-action {
    min-height: 56px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px solid rgba(var(--ink), 0.12);
    border-radius: 8px;
    font-size: 14px;
    font-weight: 900;
  }

  .primary-action {
    background: var(--action);
    color: white;
  }

  .secondary-action,
  .textless-button,
  .secondary-full-action {
    background: rgba(var(--ink), 0.06);
    color: rgba(var(--ink), 0.9);
  }

  .secondary-action.paused-action,
  .pause-button.paused-action {
    border-color: rgb(245 158 11 / 0.5);
    background: rgb(245 158 11 / 0.18);
    color: var(--warning);
  }

  .textless-button {
    width: 100%;
    flex-direction: column;
    gap: 4px;
  }

  .secondary-full-action {
    width: 100%;
    margin-top: 12px;
  }

  .memo-preview { margin-top: 18px; }
  .detail-memo-editor {
    display: grid;
    gap: 10px;
    margin-top: 12px;
  }

  .detail-memo-editor textarea {
    box-sizing: border-box;
    min-height: 120px;
    width: 100%;
    resize: vertical;
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 8px;
    background: var(--field);
    color: rgb(var(--ink));
    padding: 12px;
    outline: none;
    font-size: 14px;
    line-height: 1.6;
  }

  .detail-memo-editor textarea::placeholder {
    color: var(--muted);
  }

  .detail-memo-editor button {
    min-height: 46px;
    border: 0;
    border-radius: 8px;
    background: white;
    color: #13151a;
    font-weight: 900;
  }

  .connect-view {
    display: grid;
    gap: 14px;
  }

  .connect-card {
    min-height: 82px;
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    border: 1px solid rgba(var(--ink), 0.1);
    border-radius: 8px;
    background: rgba(var(--ink), 0.045);
    padding: 12px;
  }

  .connect-card.connected {
    border-color: rgba(var(--accent), 0.45);
  }

  .connect-card.offline {
    border-color: rgb(245 158 11 / 0.42);
  }

  .connect-card.error {
    border-color: rgb(252 129 129 / 0.42);
  }

  .connect-card div > strong,
  .connect-card div > span {
    display: block;
  }

  .connect-card div > strong {
    font-size: 15px;
    font-weight: 900;
  }

  .connect-card div > span {
    margin-top: 4px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 700;
  }

  .connect-copy {
    margin-top: 12px;
    color: rgba(var(--ink), 0.62);
    font-size: 13px;
    line-height: 1.65;
  }

  .controller-panel {
    display: flex;
    flex-direction: column;
    flex: 1 0 auto;
  }

  .pause-button {
    grid-column: span 2;
    min-height: 48px;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    border: 1px solid rgba(var(--ink), 0.12);
    border-radius: 8px;
    background: rgba(var(--ink), 0.06);
    color: rgba(var(--ink), 0.9);
    font-size: 18px;
    font-weight: 950;
  }

  .shutter-button {
    min-height: 84px;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 0;
    border-radius: 8px;
    background: var(--action);
    color: white;
    font-size: 16px;
    font-weight: 950;
  }

  .now-playing-bar {
    flex: none;
    min-height: 48px;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    border: 0;
    border-top: 1px solid var(--color-border-primary);
    background: var(--selected);
    color: rgb(var(--ink));
    padding: 8px 16px;
  }

  .now-playing-bar strong {
    min-width: 0;
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 650;
  }

  .now-playing-bar span {
    color: rgb(var(--accent));
    font-size: 12px;
    font-weight: 600;
  }

  .empty-state {
    min-height: 132px;
    display: grid;
    place-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 700;
    text-align: center;
    padding: 16px;
  }

  .controller-waiting {
    flex: 1 0 auto;
    align-content: center;
    border: 0;
    background: transparent;
  }

  .cover-stack {
    display: flex;
    justify-content: center;
    margin: 20px 0 28px;
  }

  .cover-stack .detail-thumb {
    width: min(23vw, 100px);
    box-shadow: 0 5px 14px rgb(0 0 0 / 0.2);
    border: 2px solid var(--surface);
  }

  .cover-stack .detail-thumb:first-child:not(:only-child) {
    transform: translate(16%, 8%) rotate(-11deg);
  }
  .cover-stack .detail-thumb:last-child:not(:only-child) {
    transform: translate(-16%, 8%) rotate(11deg);
  }
  .cover-stack .detail-thumb:nth-child(2) { z-index: 1; }
  .controller-waiting button { width: min(100%, 240px); min-height: 46px; }
  .controller-waiting .primary-action { margin-top: 18px; }
  .controller-waiting .secondary-full-action {
    margin-top: 0;
    border: none;
    background: transparent;
    color: rgb(var(--accent));
  }

  .controller-waiting strong,
  .controller-waiting small {
    display: block;
  }

  .controller-waiting strong {
    color: rgba(var(--ink), 0.84);
    font-size: 17px;
    font-weight: 900;
  }

  .controller-waiting small {
    max-width: 280px;
    color: var(--muted);
    font-size: 12px;
    line-height: 1.6;
  }


  .toast-line {
    padding: 10px 12px;
    color: rgba(var(--ink), 0.72);
    font-size: 13px;
    font-weight: 700;
  }

  .bottom-nav {
    flex: none;
    width: 100%;
    padding-bottom: max(var(--bottom-gap), env(safe-area-inset-bottom, 0px));
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border-top: 1px solid rgba(var(--ink), 0.1);
    background: var(--surface);
  }

  .bottom-nav button {
    display: flex;
    min-height: 50px;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--muted);
  }

  .bottom-nav button.active {
    color: rgb(var(--accent));
  }

  button:disabled {
    pointer-events: none;
    opacity: 0.42;
  }

  button:active {
    transform: translateY(1px);
  }

  .mobile-shell { font-size: 15px; line-height: 1.5; }
  .topbar h1 { display: flex; align-items: center; gap: 10px; font-size: 17px; font-weight: 650; }
  .topbar h1 :global(svg) { color: rgb(var(--accent)); font-size: 20px; }
  .library-toolbar h2 { font-size: 20px; font-weight: 650; }
  .library-view, .detail-panel, .connect-view { min-width: 0; }
  .mobile-shell .filter-strip button { font-size: 13px; font-weight: 600; border-radius: 8px; min-height: 40px; }
  .mobile-shell .game-title { font-weight: 600; font-size: 14px; line-height: 20px; }
  .detail-memo-editor textarea, .search-shell .search-input { font-size: 16px; }
  .detail-memo-editor textarea { background: var(--surface); }
  .detail-memo-editor button { background: var(--action); color: white; font-weight: 650; }
  .search-shell:focus-within, .detail-memo-editor textarea:focus { border-color: rgb(var(--accent)); }
  .mobile-shell button:focus-visible { outline: 2px solid rgb(var(--accent)) !important; outline-offset: -2px; }
  .hidden {
    display: none !important;
  }
</style>
