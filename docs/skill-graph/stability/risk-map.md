---
id: stability-risk-map
title: Stability Risk Map
type: domain
status: active
updated: 2026-07-24
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-verification-ledger
  - architecture-map
  - known-risks
---

# Stability Risk Map

優先度は「操作不能・データ不整合」「自動復帰不能」「一時的な表示不整合」の順です。既知の一般注意は [[known-risks]] も参照します。

## 起動とゲーム情報更新

- 主な場所: `src/App.svelte`、`src/lib/appStartup.ts`、`src/lib/scrapeAllGame.ts`、`src/lib/command.ts`、`src-tauri/src/usecase/all_game_cache.rs`
- 不変条件: 重い起動処理はmain WebViewだけが所有し、外部取得、DB更新、画面初期化のすべてに失敗終端がある。
- 再監査条件: WebView追加、更新元変更、キャッシュ件数増加、Tauri managed state変更。

## 全画面・補助ウィンドウ

- 主な場所: `src/views/Overlay.svelte`、`src/views/ScreenshotWindow.svelte`、`src/views/TrayMenu.svelte`
- 不変条件: 初期化失敗、対象プロセス終了、ウィンドウ再利用の全経路で全画面表示を解除できる。
- 手動確認: Pause表示と復帰、スクリーンショット初期表示、ウィンドウ閉鎖後の再利用。

## 非同期UIとイベント

- 主な場所: `src/lib/asyncCleanup.ts`、各 `onMount`、Tauri `listen`、store再取得。
- 不変条件: unmount前後の登録競合を解放し、古い要求が新しい画面状態を上書きせず、rejectを未処理にしない。
- 再監査条件: listener、timer、polling、route parameter依存fetchの追加。

## ゲーム追跡とPause所有権

- 主な場所: `src-tauri/src/usecase/game_tracker.rs`、`pause_manager.rs`、`screenshot_watcher.rs`
- 不変条件: 古い追跡タスクは新しいセッションのPause状態、overlay、shortcut、watcherを終了できない。
- 残課題: 複数ゲーム同時追跡時のPause計上状態は共有される。仕様変更を伴うため、今回の安定化範囲では分離しない。

## Windows APIとblocking処理

- 主な場所: `src-tauri/src/infrastructure/windowsimpl`、`src-tauri/src/usecase/file.rs`、`process.rs`
- 不変条件: COM/WinRTハンドルを必ず解放し、D3Dやファイル探索をasync executor上で直接ブロックせず、OS応答待ちは有限にする。
- 手動確認: foreground復元、D3D capture、`.lnk`、権限拒否、対象ウィンドウ消失。

## SQLiteと永続化

- 主な場所: `src-tauri/src/infrastructure/repositoryimpl`、`src-tauri/src/migrations`
- 不変条件: 大量SQLを変数上限内に分割し、置換処理は単一トランザクションで旧データを保護する。
- 再監査条件: migration追加、全件置換、複数repositoryにまたがる更新。

各ラウンドで何を検証済みにしたかは [[stability-verification-ledger]] に記録します。

