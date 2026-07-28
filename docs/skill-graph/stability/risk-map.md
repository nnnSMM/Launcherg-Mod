---
id: stability-risk-map
title: Stability Risk Map
type: domain
status: active
updated: 2026-07-28
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-verification-ledger
  - stability-black-screen-investigation
  - architecture-map
  - known-risks
---

# Stability Risk Map

優先度は「操作不能・データ不整合」「自動復帰不能」「一時的な表示不整合」の順です。既知の一般注意は [[known-risks]] も参照します。

## 起動とゲーム情報更新

- 主な場所: `src/App.svelte`、`src/lib/appStartup.ts`、`src/lib/scrapeAllGame.ts`、`src/lib/command.ts`、`src-tauri/src/usecase/all_game_cache.rs`
- 不変条件: 重い起動処理はmain WebViewだけが所有し、外部取得、DB更新、画面初期化のすべてに失敗終端がある。
- 状態の区別: 空キャッシュだけが初回全量取得へ進む。状態取得エラーは一度だけ再確認し、継続失敗時は既存DBを保持して画面制限を解除する。
- 診断負荷: SQL本文と依存ライブラリTraceを通常ログへ生成せず、同期処理そのものとログ出力がI/Oを奪い合わない。
- 再監査条件: WebView追加、更新元変更、キャッシュ件数増加、Tauri managed state変更。

## 全画面・補助ウィンドウ

- 主な場所: `src/views/Overlay.svelte`、`src/views/ScreenshotWindow.svelte`、`src/views/TrayMenu.svelte`
- 不変条件: 初期化失敗、対象プロセス終了、ウィンドウ再利用の全経路で全画面表示を解除できる。
- 寿命: main、overlay、tray menuはhideを維持する。スクリーンショット通知と別窓はcloseでdestroyし、通知は10秒watchdogでも厳密なUUID labelの画面だけを破棄する。
- 読込: ScreenshotWindowとTrayMenuは `games → settings` を順次開始し、各stage後に最新attemptとdestroy状態を確認する。timeout回復を含めても実IPCは最大2本で、敗者は後段を開始しない。
- 手動確認: Pause表示と復帰、スクリーンショット初期表示、ウィンドウ閉鎖後の再利用。

## 非同期UIとイベント

- 主な場所: `src/lib/asyncCleanup.ts`、各 `onMount`、Tauri `listen`、store再取得。
- 不変条件: unmount前後の登録競合を解放し、古い要求が新しい画面状態を上書きせず、rejectを未処理にしない。
- Work読込: 初期取得は30秒後に1回だけ回復要求を許し、初期取得と更新eventを合わせた実処理を最大2本にする。route変更・destroy後の完了は表示も後段処理も変更しない。
- 接続資源: SkyWay context、listener、timer、stream、送信queueは接続世代が所有し、同時connectは準備完了まで同じPromiseを待つ。
- ゲーム差替え: サーバー側の差替え確定前に旧ゲームや旧タブを削除しない。再取得が失敗しても、確定済みの旧タブcleanupは開始時に捕捉したtab IDへ行う。
- 再監査条件: listener、timer、polling、route parameter依存fetchの追加。

## WebView描画と画像メモリ

- 主な場所: `src/components/Work/WorkLayout.svelte`、`src/components/Work/PlayHeatmap.svelte`、画像Object URL生成箇所。
- 不変条件: CSS上の構図と通常寸法の描画結果を維持しつつ、同じCanvasを再利用して連続resizeを1フレームへ合流し、古い画像ロードを破棄し、一時CanvasとObject URLを寿命終了時に解放する。
- 未解決: 画素数上限は見た目を変えるため導入していない。4K表示ではmainを含む初回Canvas backing storeだけで概算380MiB級になり得るため、実WebViewでworking setとrenderer停止を測る。
- 再監査条件: 高DPI/4K対応、Canvas filter追加、背景画像切替、詳細画面の高さ増加。

## ゲーム追跡とPause所有権

- 主な場所: `src-tauri/src/usecase/game_tracker.rs`、`pause_manager.rs`、`screenshot_watcher.rs`
- 不変条件: 古い追跡タスクは新しいセッションのPause状態、overlay、shortcut、watcherを終了できない。
- 終了時永続化: 最終プレイ時間と最終プレイ日時は同じ更新単位で有限回再試行し、残件はoperation ID付きjournalへ保存する。回収時はDB markerとjournal削除順で二重加算を防ぐ。
- 残課題: 複数ゲーム同時追跡時のPause計上状態は共有される。仕様変更を伴うため、今回の安定化範囲では分離しない。

## Windows APIとblocking処理

- 主な場所: `src-tauri/src/infrastructure/windowsimpl`、`src-tauri/src/usecase/file.rs`、`process.rs`
- 不変条件: COM/WinRTハンドルを必ず解放し、D3Dやファイル探索をasync executor上で直接ブロックせず、OS応答待ちは有限にする。
- ファイル公開: capture、sidecar、画像decodeは同一ディレクトリの一意なstagingだけへ書き、検証後に原子的に公開する。初回作成は既存finalを上書きしない。
- フォルダ探索: ルート列挙はlazyに消費し、全要求を通じたblocking探索を最大4本にする。呼出し側timeout後も開始済み探索のpermitとcleanup所有者をdetached supervisorが保持する。
- 手動確認: foreground復元、D3D capture、`.lnk`、権限拒否、対象ウィンドウ消失。

## SQLiteと永続化

- 主な場所: `src-tauri/src/infrastructure/repositoryimpl`、`src-tauri/src/migrations`
- 不変条件: 大量SQLを変数上限内に分割し、置換処理は単一トランザクションで旧データを保護する。ファイル削除はpending/committed journalと同一ゲーム単位lockを使い、DB失敗時は復元、DB成功後は再起動時にも廃棄を完了できる。
- 差替え所有権: current/targetのsorted lockをprepareからfinalize/rollbackまで保持する。長い詳細取得は30秒heartbeatで5分leaseを延長し、期限切れ所有者は復活できない。異ID差替えはcurrentがprocess探索開始後のtracking対象ならjournal/file変更前に拒否する。
- 回収: V13はプレイ時間と削除、V14は差替えjournal、V15はrollback時刻保護、V16は破損journal quarantineとdurable outcomeを追加する。回収中は共有RwLockでmutationを隔離し、corrupt/unsafeだけを証拠ごと退避する。
- 応答喪失: 差替えのcommitted/rolled_back結果はjournal削除後もV16 outcomeへ残し、finalize応答だけ失われた時にUIが確定済み変更を誤ってrollbackしない。
- 再監査条件: migration追加、全件置換、複数repositoryにまたがる更新。

各ラウンドで何を検証済みにしたかは [[stability-verification-ledger]] に記録します。
