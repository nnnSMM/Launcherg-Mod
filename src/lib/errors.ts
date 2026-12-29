export type AppErrorCategory =
  | "permission"
  | "notFound"
  | "invalidShortcut"
  | "busy"
  | "network"
  | "database"
  | "canceled"
  | "unknown";

export const getErrorDetail = (error: unknown): string => {
  if (typeof error === "string") {
    return error;
  }

  if (error instanceof Error) {
    return error.message || error.name;
  }

  if (error === null || error === undefined) {
    return "";
  }

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

const trackingNotices: ReadonlyMap<string, string> = new Map([
  ["MEMO_KEY_UNAVAILABLE", "プレイメモのキーを登録できません。ショートカット設定で別のキーを指定してください。"],
  ["MEMO_OPEN_FAILED", "プレイメモを開けませんでした。"],
  ["UPSCALE_KEY_UNAVAILABLE", "超解像のキーを登録できません。自動で再試行します。競合が続く場合は別のキーを指定してください。"],
  ["UPSCALE_KEY_READY", "超解像のキーが使えるようになりました。"],
  ["UPSCALE_FAILED", "全画面表示できませんでした。対象のウィンドウを前面にしてもう一度お試しください。"],
  ["UPSCALE_POINTER_LIMITED", "マウスが届かない部分があります。全画面を解除し、元のウィンドウ全体が画面内に収まるようにしてください。"],
  ["UPSCALE_NOT_FOCUSED", "ゲームを前面で確認できませんでした。「5秒後に開始」を押してゲームに切り替えてください。"],
  ["UPSCALE_SESSION_ENDED", "プレイ状況が変わりました。作品画面からもう一度お試しください。"],
  ["UPSCALE_BUSY", "超解像を切り替え中です。少し待ってからもう一度お試しください。"],
  ["UPSCALE_TIMER_CANCELED", "超解像の操作があったため、タイマーを中止しました。"],
  ["SCREENSHOT_KEY_UNAVAILABLE", "撮影キーを登録できません。競合するアプリを終了するか、設定で撮影キーを変更してください。プレイ中は自動で再試行します。"],
  ["SCREENSHOT_KEY_READY", "撮影キーが使えるようになりました。"],
  ["STORE_SHORTCUT_REQUIRED", "起動にはDMM公式ショートカットが必要です。DMM GAMES PLAYERの「マイゲーム」→ 作品の「︙」→「ショートカット作成」を選び、Launchergで「プレイ」を押してください。"],
  ["STORE_LAUNCHER_UNAVAILABLE", "公式ランチャーのインストールと起動状態を確認してください。"],
  ["STORE_LAUNCH_FAILED", "公式ショートカットを開けませんでした。ランチャーの状態を確認してください。"],
  ["STORE_GAME_NOT_DETECTED", "ゲーム本体を確認できませんでした。公式ランチャーの状態を確認してください。"],
  ["DMM_PLAYER_WAITING", "ゲーム本体の起動を待っています。DMM GAMES PLAYER の更新や認証が終わってもゲームが開かない場合は、もう一度Playしてください。"],
  ["DMM_GAME_NOT_DETECTED", "ゲーム本体を確認できず計測していません。紹介ページが表示された場合は DMM GAMES PLAYER でショートカットを再作成してください。"],
  ["LAUNCH_RESULT_UNCERTAIN", "起動結果を確認できません。前回の起動要求が残っている可能性があります。"],
  ["LAUNCH_SCOPE_UNAVAILABLE", "前回の起動先を確認できません。公式ランチャーを確認してください。元のパスが使えない場合は、時間を置いて別のパスを設定してください。"],
  ["LAUNCH_CANDIDATE_AMBIGUOUS", "起動中のゲーム本体を一意に確認できません。関連するゲームウィンドウを確認してください。"],
  ["GAME_REGISTRATION_BUSY", "ゲームの起動・計測・保存が終わってから変更してください。"],
  ["PLAYTIME_PERSISTENCE_PENDING", "未保存のプレイ時間が残っています。保存が完了するまでお待ちください。"],
  ["PROCESS_OBSERVATION_UNAVAILABLE", "ゲームの稼働状況を確認できないため、プレイ時間の加算を保留しています。"],
]);

export const trackingNotice = (detail: string) =>
  trackingNotices.get(detail.match(/\b[A-Z][A-Z_]+\b/)?.[0] ?? "");

const includesAny = (value: string, patterns: string[]) =>
  patterns.some((pattern) => value.includes(pattern));

export const classifyError = (error: unknown): AppErrorCategory => {
  const message = getErrorDetail(error);
  if (trackingNotice(message)) return "busy";
  const detail = message.toLowerCase();

  if (
    includesAny(detail, [
      "cancelled",
      "canceled",
      "operation canceled",
      "operation cancelled",
    ])
  ) {
    return "canceled";
  }

  if (
    includesAny(detail, [
      "invalid shortcut",
      "invalid accelerator",
      "accelerator parse",
      "failed to parse shortcut",
    ])
  ) {
    return "invalidShortcut";
  }

  if (
    includesAny(detail, [
      "permission denied",
      "access denied",
      "access is denied",
      "eacces",
      "eperm",
      "権限",
      "アクセスが拒否",
    ])
  ) {
    return "permission";
  }

  if (
    includesAny(detail, [
      "404 not found",
      "thumbnail request returned",
      "http status",
    ])
  ) {
    return "network";
  }

  if (
    includesAny(detail, [
      "executable not found",
      "not found",
      "no such file",
      "path does not exist",
      "指定されたファイルが見つかりません",
      "指定されたパスが見つかりません",
      "見つかりません",
    ])
  ) {
    return "notFound";
  }

  if (
    includesAny(detail, [
      "already registered",
      "already exists",
      "in use",
      "being used",
      "使用中",
      "既に登録",
    ])
  ) {
    return "busy";
  }

  if (
    includesAny(detail, [
      "network",
      "fetch",
      "timeout",
      "timed out",
      "connection",
      "dns",
      "http",
      "request",
    ])
  ) {
    return "network";
  }

  if (
    includesAny(detail, [
      "sqlite",
      "sqlx",
      "database",
      "db error",
      "データベース",
    ])
  ) {
    return "database";
  }

  return "unknown";
};

export const getFriendlyErrorMessage = (
  error: unknown,
  fallbackMessage: string,
): string => {
  const notice = trackingNotice(getErrorDetail(error));
  if (notice) return notice;
  switch (classifyError(error)) {
    case "permission":
      return `${fallbackMessage}。ファイルやフォルダへのアクセス権限を確認してください。`;
    case "notFound":
      return `${fallbackMessage}。対象のファイルまたはフォルダが見つかりません。パスを設定し直してください。`;
    case "invalidShortcut":
      return `${fallbackMessage}。ショートカットキーの形式を確認してください。例: Ctrl+Shift+L`;
    case "busy":
      return `${fallbackMessage}。同じショートカットやファイルが別の機能・アプリで使用中の可能性があります。`;
    case "network":
      return `${fallbackMessage}。ネットワーク接続や外部サービスの状態を確認してください。`;
    case "database":
      return `${fallbackMessage}。データベースの読み書きに失敗しました。アプリを再起動して再度試してください。`;
    case "canceled":
      return "操作をキャンセルしました。";
    case "unknown":
      return `${fallbackMessage}。詳細は開発者ログに記録しました。`;
  }
};

const writeDiagnosticLog = (context: string, detail: string) => {
  if (typeof window === "undefined" || !(window as any).__TAURI_INTERNALS__) {
    return;
  }

  void import("@tauri-apps/api/core")
    .then(({ invoke }) =>
      invoke("app_log", {
        level: "error",
        message: `[frontend.${context}] ${detail || "Unknown error"}`,
      }),
    )
    .catch((logError) => {
      console.warn("[app_log] failed to write diagnostic log", logError);
    });
};

export const reportError = (context: string, error: unknown) => {
  const detail = getErrorDetail(error);
  console.error(`[${context}] ${detail || "Unknown error"}`, error);
  writeDiagnosticLog(context, detail);
};

export const setupGlobalErrorLogging = () => {
  const handleError = (event: ErrorEvent) => {
    reportError("window.error", event.error ?? event.message);
  };

  const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    reportError("window.unhandledrejection", event.reason);
  };

  window.addEventListener("error", handleError);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);

  return () => {
    window.removeEventListener("error", handleError);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  };
};
