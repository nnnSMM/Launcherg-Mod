import type {
  AllGameCacheOne,
  CollectionElement,
  CollectionElementDailyPlayTime,
  CollectionElementDetail,
  PlayStatus,
  Screenshot,
  ScreenshotGame,
} from "@/lib/types";
import {
  invoke as tauriInvoke,
  type InvokeArgs,
} from "@tauri-apps/api/core";

const MODULES_STATE_RETRY_DELAY_MS = 50;
export const MODULES_STATE_MAX_RETRIES = 300;

const isModulesStateNotManagedError = (error: unknown) => {
  const detail =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return (
    detail.includes("state not managed for field `modules`") &&
    detail.includes("You must call `.manage()`")
  );
};

const waitForModulesState = () =>
  new Promise((resolve) => setTimeout(resolve, MODULES_STATE_RETRY_DELAY_MS));

const invoke = async <T>(cmd: string, args?: InvokeArgs): Promise<T> => {
  for (let retryCount = 0; ; retryCount++) {
    try {
      return args === undefined
        ? await tauriInvoke<T>(cmd)
        : await tauriInvoke<T>(cmd, args);
    } catch (error) {
      if (
        !isModulesStateNotManagedError(error) ||
        retryCount >= MODULES_STATE_MAX_RETRIES
      ) {
        throw error;
      }
      await waitForModulesState();
    }
  }
};

export type DiscordMode = "auto" | "anonymous" | "off";

export type DiscordPresenceStatus = {
  enabled: boolean;
  revision: number;
  recovery: boolean;
  saving: boolean;
  saveFailed: boolean;
  guardedWrites: boolean;
  available: boolean;
  connection: "idle" | "waitingForGame" | "connecting" | "connected" | "disconnected"
    | "rejected" | "clearing" | "clearUnconfirmed" | "settingsUnavailable";
};

export type DiscordWorkSettings = {
  token: { gameId: number; registration: number; revision: number };
  mode: DiscordMode;
  canShare: boolean;
  enabled: boolean;
  failedMode: DiscordMode | null;
};

export const commandDiscordPresenceStatus = () =>
  invoke<DiscordPresenceStatus>("discord_presence_status");

export const commandSetDiscordPresenceEnabled = (enabled: boolean, revision: number, resume = false) =>
  invoke<void>("discord_presence_set_enabled", { enabled, revision, resume });

export const commandDiscordWorkSettings = (gameId: number) =>
  invoke<DiscordWorkSettings>("discord_presence_game", { gameId });

export const commandSetDiscordWorkMode = (token: DiscordWorkSettings["token"], mode: DiscordMode) =>
  invoke<void>("discord_presence_set_game", { token, mode });

export const commandRetryDiscordPresence = () => invoke<void>("discord_presence_retry");

export const commandCreateElementsInPc = async (
  exploreDirPaths: string[],
  useCache: boolean
) => {
  return await invoke<string[]>("create_elements_in_pc", {
    exploreDirPaths,
    useCache,
  });
};

export const commandGetNearestKeyAndDistance = async (
  key: string,
  calculateDistanceKv: [string, string][]
) => {
  return await invoke<[string, number]>("get_nearest_key_and_distance", {
    key,
    calculateDistanceKv,
  });
};

export const commandUploadImage = async (id: number, base64Image: string) => {
  return await invoke<string>("upload_image", {
    id,
    base64Image,
  });
};

export const commandUpsertCollectionElement = async (arg: {
  exePath: string | null;
  lnkPath: string | null;
  gameCache: AllGameCacheOne;
}) => {
  return await invoke<boolean>("upsert_collection_element", arg);
};

export const commandPrepareCollectionElementReplacement = async (
  currentId: number,
  arg: {
    exePath: string | null;
    lnkPath: string | null;
    gameCache: AllGameCacheOne;
  },
) => {
  return await invoke<string>("prepare_collection_element_replacement", {
    currentId,
    ...arg,
  });
};

export const commandFinalizeCollectionElementReplacement = async (
  operationId: string,
) => {
  return await invoke<boolean>("finalize_collection_element_replacement", {
    operationId,
  });
};

export const commandRollbackCollectionElementReplacement = async (
  operationId: string,
) => {
  return await invoke<boolean>("rollback_collection_element_replacement", {
    operationId,
  });
};

export const commandRenewCollectionElementReplacement = async (
  operationId: string,
  targetId: number,
) => {
  return await invoke<void>("renew_collection_element_replacement", {
    operationId,
    targetId,
  });
};

export type CollectionElementReplacementStatus =
  | "pending"
  | "committed"
  | "rolled_back"
  | "not_found";

export const commandGetCollectionElementReplacementStatus = async (
  operationId: string,
) => {
  return await invoke<CollectionElementReplacementStatus>(
    "get_collection_element_replacement_status",
    { operationId },
  );
};

export const commandUpdateCollectionElementIcon = async (
  id: number,
  path: string
) => {
  return await invoke<void>("update_collection_element_icon", {
    id,
    path,
  });
};

export const commandGetDefaultImportDirs = async () => {
  return await invoke<string[]>("get_default_import_dirs", {});
};

export const commandGetStoreImportDirs = () => invoke<string[]>("get_store_import_dirs");

export const commandPlayGame = async (
  collectionElementId: number,
  isRunAsAdmin: boolean,
  upscaleOnce = false,
) => {
  return await invoke<void>("play_game", {
    elementId: collectionElementId,
    isRunAsAdmin,
    ...(upscaleOnce ? { upscaleOnce } : {}),
  });
};

export const commandUpscaleGeneration = () => invoke<string>("upscale_generation");

export const commandStartGameUpscale = (gameId: number, sessionId: string, timerGeneration: string | null) =>
  invoke<void>("start_game_upscale", { gameId, sessionId, timerGeneration });

export const commandGetPlayTomeMinutes = async (
  collectionElementId: number
) => {
  return await invoke<number>("get_play_time_minutes", { collectionElementId });
};

export const commandGetCollectionElement = async (
  collectionElementId: number
) => {
  return await invoke<CollectionElement>("get_collection_element", {
    collectionElementId,
  });
};

export const commandDeleteCollectionElement = async (
  collectionElementId: number
) => {
  return await invoke<void>("delete_collection_element", {
    collectionElementId,
  });
};

export const commandGetNotRegisterdDetailElementIds = async () => {
  return await invoke<number[]>("get_not_registered_detail_element_ids", {});
};

export const commandCreateElementDetails = async (
  details: CollectionElementDetail[],
  replacementOperationId?: string,
) => {
  return await invoke<void>("create_element_details", {
    details,
    replacementOperationId,
  });
};

export const commandGetAllElements = async () => {
  return await invoke<CollectionElement[]>("get_all_elements", {});
};

export const commandGetPendingGameImages = () =>
  invoke<{ id: number; thumbnail: boolean }[]>("get_pending_game_images");

export const commandRepairGameImages = (id: number, thumbnailUrl?: string) =>
  invoke<boolean>("repair_game_images", { id, thumbnailUrl });

export const commandUpdateElementLike = async (id: number, isLike: boolean) => {
  return await invoke<void>("update_element_like", { id, isLike });
};

export const commandUpdateElementPlayStatus = async (id: number, playStatus: PlayStatus) => {
  return await invoke<void>("update_element_play_status", { id, playStatus });
};

export const commandUpdatePlayStatusBatch = (ids: number[], playStatus: PlayStatus) =>
  invoke<void>("update_play_status_batch", { ids, playStatus });

export const commandAdjustUntrackedPlayTimeSeconds = async (
  id: number,
  seconds: number
) => {
  return await invoke<number>("adjust_untracked_play_time_seconds", { id, seconds });
};

export const commandGetCollectionElementDailyPlayTimes = async (
  collectionElementId: number
) => {
  return await invoke<CollectionElementDailyPlayTime[]>(
    "get_collection_element_daily_play_times",
    { collectionElementId }
  );
};

export const commandGetAllCollectionElementDailyPlayTimes = async () => {
  return await invoke<CollectionElementDailyPlayTime[]>(
    "get_all_collection_element_daily_play_times",
    {},
  );
};

export const commandOpenFolder = async (path: string) => {
  return await invoke<void>("open_folder", { path });
};

export const commandGetAllGameCacheLastUpdated = async () => {
  const lastUpdated = await invoke<[number, string] | null>(
    "get_all_game_cache_last_updated"
  );
  if (!lastUpdated) {
    return null;
  }
  const [id, dateString] = lastUpdated;
  return { id, date: new Date(dateString) };
};

export const commandUpdateAllGameCache = async (
  gameCaches: AllGameCacheOne[]
) => {
  await invoke("update_all_game_cache", {
    gameCaches,
  });
};

export const commandGetGameCandidates = async (filepath: string) => {
  return await invoke<[number, string][]>("get_game_candidates", {
    filepath,
  });
};

export type DemoGameMatchingPreview = {
  scannedFileCount: number;
  matchedCount: number;
  results: Array<{
    path: string;
    matched: null | {
      id: number;
      gamename: string;
      thumbnailUrl: string;
    };
    candidates: Array<[number, string]>;
  }>;
};

export const commandPreviewDemoGameMatching = async (exploreDirPaths: string[]) => {
  return await invoke<DemoGameMatchingPreview>("preview_demo_game_matching", {
    exploreDirPaths,
  });
};

export const commandSearchAllGameCache = async (
  query: string,
  limit: number,
  offset: number,
) => {
  return await invoke<AllGameCacheOne[]>("search_all_game_cache", {
    query,
    limit,
    offset,
  });
};

export const commandGetExePathByLnk = async (filepath: string) => {
  return await invoke<string>("get_exe_path_by_lnk", {
    filepath,
  });
};

export const commandGetGameCacheById = async (id: number) => {
  return await invoke<AllGameCacheOne | null>("get_game_cache_by_id", {
    id,
  });
};

export const commandSaveScreenshotByPid = async (
  workId: number,
  processId: number
) => {
  return await invoke<string>("save_screenshot_by_pid", {
    workId,
    processId,
  });
};

export const commandSaveFullscreenScreenshot = async (workId: number, sessionId?: string, mobileCapture?: [string, string]) => {
  return await invoke<string>("save_fullscreen_screenshot", { workId, ...(mobileCapture ? { mobileCapture } : {}), ...(sessionId === undefined ? {} : { sessionId }) });
};

export const commandSendRightClick = async () => {
  return await invoke<void>("send_right_click");
};

export const commandSendRightClickForTrackingGame = async (
  gameId: number,
  expectedProcessId?: number,
  sessionId?: string,
) => {
  return await invoke<number>("send_right_click_for_tracking_game", {
    gameId,
    expectedProcessId,
    ...(sessionId === undefined ? {} : { sessionId }),
  });
};

export const commandUpdateGameImage = async (
  elementId: number,
  imageType: "icon" | "thumbnail",
  newImagePath: string
) => {
  await invoke("update_game_image", { elementId, imageType, newImagePath });
};

export const commandGetAppSetting = async (key: string) => {
  return await invoke<string | null>("get_app_setting", { key });
};

export const commandSetAppSetting = async (
  key: string,
  value: string | null
) => {
  return await invoke<void>("set_app_setting", { key, value });
};

export const commandUpdateShortcutRegistration = async (
  newShortcutKey: string | null,
) => {
  return await invoke<void>("update_shortcut_registration", { newShortcutKey });
};

export const commandUpdatePauseShortcutRegistration = async (
  newShortcutKey: string | null,
) => {
  return await invoke<void>("update_pause_shortcut_registration", {
    newShortcutKey,
  });
};

export const commandUpdateScreenshotShortcutRegistration = async (
  newShortcutKey: string | null,
) => {
  return await invoke<void>("update_screenshot_shortcut_registration", {
    newShortcutKey,
  });
};

export const commandTogglePauseTracking = async () => {
  return await invoke<boolean>("toggle_pause_tracking");
};

export const commandReadMemoImage = async (gameId: number, path: string) => {
  return await invoke<number[]>("read_memo_image", { gameId, path });
};

export const commandResumePauseTracking = async (gameId: number, sessionId: string) => {
  return await invoke<boolean>("resume_pause_tracking", { gameId, sessionId });
};

export const commandGetPauseState = async () => {
  return await invoke<boolean>("get_pause_state");
};

export type TrackingSession = {
  gameId: number;
  sessionId: string;
  canCancelDmmWait?: boolean;
  processId: number | null;
  phase: "launching" | "discovering" | "launchUncertain" | "tracking" | "finishing";
  isPaused: boolean;
};

export type TrackingState = {
  sessions: TrackingSession[];
  revision: number;
  isTracking: boolean;
  isPaused: boolean;
  activeGameId: number | null;
  activeProcessId: number | null;
};

export const commandTakeDmmGuide = () => invoke<number | null>("take_dmm_guide");

export const commandCancelDmmWait = (gameId: number, sessionId: string) =>
  invoke<boolean>("cancel_dmm_wait", { gameId, sessionId });

export const commandGetTrackingState = async () => {
  return await invoke<TrackingState>("get_tracking_state");
};

export const commandGetGameScreenshots = async (gameId: number) => {
  return await invoke<Screenshot[]>("get_game_screenshots", { gameId });
};

export const commandGetScreenshotGames = () =>
  invoke<ScreenshotGame[]>("get_screenshot_games", {});

export const commandRepairScreenshotThumbnail = (gameId: number, screenshotId: number) =>
  invoke<string | null>("repair_screenshot_thumbnail", { gameId, screenshotId });

export const commandImportScreenshot = async (
  gameId: number,
  filePath: string
) => {
  return await invoke<void>("import_screenshot", { gameId, filePath });
};

export const commandDeleteScreenshot = async (screenshotId: number) => {
  return await invoke<void>("delete_screenshot", { screenshotId });
};

export const commandDeleteScreenshots = async (screenshotIds: number[]) => {
  return await invoke<void>("delete_screenshots", { screenshotIds });
};

export const commandUpdateScreenshotsOrder = async (
  updates: Array<{ id: number; orderIndex: number }>
) => {
  return await invoke<void>("update_screenshots_order", { updates });
};

export const commandDmmShortcut = (
  id: number,
  action: "status" | "search" | { select: string },
) => invoke<boolean | null>("manage_dmm_shortcut", { id, action });

export const commandUpdateCollectionElementPath = async (
  id: number,
  path: string
) => {
  return await invoke<void>("update_collection_element_path", { id, path });
};

export const commandDeleteCollectionElementLogical = async (id: number) => {
  return await invoke<void>("delete_collection_element_logical", { id });
};

export const commandGetAllScreenshots = async () => {
  return await invoke<Screenshot[]>("get_all_screenshots", {});
};

export const commandOpenScreenshotWindow = async (
  gameId?: number,
  initialScreenshotId?: number,
  initialScreenshot?: Screenshot,
) => {
  return await invoke<void>("open_screenshot_window", {
    gameId,
    initialScreenshotId,
    initialScreenshot,
  });
};

export const commandLaunchShortcutGame = async () => {
  return await invoke<void>("launch_shortcut_game", {});
};

export const commandShowMainWindow = async () => {
  return await invoke<void>("show_main_window", {});
};

export const commandIsMainWindowFullscreen = async () => {
  return await invoke<boolean>("is_main_window_fullscreen");
};

export const commandSetMainWindowFullscreen = async (fullscreen: boolean) => {
  return await invoke<void>("set_main_window_fullscreen", { fullscreen });
};

export const commandRestoreMainWindowFullscreen = async () => {
  return await invoke<void>("restore_main_window_fullscreen");
};

export const commandGetLaunchRequest = async () =>
  invoke<import("@/lib/launchModeRouting").LaunchRequest>("get_launch_request");

export const commandHideTrayMenu = async () => {
  return await invoke<void>("hide_tray_menu", {});
};

export const commandSaveMainWindowState = async () => {
  return await invoke<void>("save_main_window_state", {});
};

export const commandQuitApp = async () => {
  return await invoke<void>("quit_app", {});
};
