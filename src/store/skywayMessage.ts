import type { PlayStatus } from "@/lib/types";

export type PingMessage = { type: "ping" };
export type MemoMessage = {
  type: "memo";
  text: string;
  gameId: number;
  requestId?: string;
};
export type MemoAckMessage = {
  type: "memo_ack";
  gameId: number;
  requestId: string;
  ok: boolean;
  error?: string;
};
export type InitMessage = { type: "init"; gameId: number };
export type InitResponseMessage = {
  type: "init_response";
  gameId: number;
  initialMemo: MemoMessage;
};
export type LaunchRequest = { type: "launch_game"; gameId: number; requestId: string };
export type LaunchResult = { type: "launch_result"; gameId: number; requestId: string; error?: string };
export type TakeScreenshotMessage = {
  requestId?: string;
  type: "take_screenshot";
  gameId: number;
  cursorLine: number;
  hideText?: boolean;
};
export type ControlStatusRequestMessage = {
  type: "control_status_request";
};
export type PauseToggleMessage = {
  type: "pause_toggle";
};
export type ScreenshotResultMessage = {
  type: "screenshot_result";
  gameId: number;
  ok: boolean;
  imagePath?: string;
  requestId?: string;
  error?: string;
};
export type ControlStatusMessage = {
  type: "control_status";
  isPaused: boolean;
  isTracking?: boolean;
  activeGameId?: number | null;
  activeProcessId?: number | null;
  error?: string;
};
export type LibraryRequestMessage = {
  type: "library_request";
};
export type ThumbnailRequestMessage = {
  type: "thumbnail_request";
  paths: string[];
};
export type ThumbnailUnavailableMessage = {
  type: "thumbnail_unavailable";
  path: string;
};
export type RemoteGameSummary = {
  id: number;
  title: string;
  brandName: string;
  playStatus: PlayStatus;
  totalPlayTimeSeconds: number;
  lastPlayAt: string | null;
  installed: boolean;
  liked: boolean;
  thumbnailPath?: string | null;
  thumbnailWidth?: number | null;
  thumbnailHeight?: number | null;
};
export type LibraryResponseMessage = {
  type: "library_response";
  games: RemoteGameSummary[];
};
export type ImageMetadataMessage = {
  type: "image_metadata";
  path: string;
  key: number;
  totalChunkLength: number;
  mimeType: string;
};

export type LocalMessage =
  | PingMessage
  | MemoMessage
  | MemoAckMessage
  | InitResponseMessage
  | LibraryResponseMessage
  | LaunchResult
  | ScreenshotResultMessage
  | ControlStatusMessage
  | ThumbnailUnavailableMessage
  | ImageMetadataMessage;
export type RemoteMessage =
  | PingMessage
  | MemoMessage
  | InitMessage
  | LibraryRequestMessage
  | ThumbnailRequestMessage
  | LaunchRequest
  | TakeScreenshotMessage
  | ControlStatusRequestMessage
  | PauseToggleMessage;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object";

const isGameId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export const isRemoteMessage = (value: unknown): value is RemoteMessage => {
  if (!isObject(value) || typeof value.type !== "string") {
    return false;
  }

  switch (value.type) {
    case "ping":
      return true;
    case "memo":
      return (
        typeof value.text === "string" && isGameId(value.gameId) &&
        (value.requestId === undefined ||
         (typeof value.requestId === "string" && value.requestId.trim().length > 0 && value.requestId.length <= 128))
      );
    case "init":
      return isGameId(value.gameId);
    case "library_request":
      return true;
    case "thumbnail_request":
      return (
        Array.isArray(value.paths) &&
        value.paths.length <= 64 &&
        value.paths.every((path) => typeof path === "string")
      );
    case "control_status_request":
      return true;
    case "pause_toggle":
      return true;
    case "launch_game":
      return isGameId(value.gameId) && typeof value.requestId === "string" && /^[a-f0-9]{32}$/.test(value.requestId);
    case "take_screenshot":
      return (
        (value.requestId === undefined || (typeof value.requestId === "string" && /^[a-f0-9]{32}$/.test(value.requestId))) &&
        isGameId(value.gameId) &&
        Number.isSafeInteger(value.cursorLine) && (value.cursorLine as number) >= 0 &&
        (value.hideText === undefined || typeof value.hideText === "boolean")
      );
    default:
      return false;
  }
};

export const parseRemoteMessage = (data: string): RemoteMessage | null => {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (isRemoteMessage(parsed)) {
      return parsed;
    }
  } catch (error) {
    console.warn("[skyWay] Ignoring invalid remote message JSON.", error);
    return null;
  }

  console.warn("[skyWay] Ignoring unexpected remote message payload.", data);
  return null;
};
