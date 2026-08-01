---
id: known-risks
title: Known Risks
type: domain
status: active
updated: 2026-07-28
links:
  - launcherg-improvement-moc
  - architecture-map
  - quality-gates
  - stability-black-screen-investigation
---

# Known Risks

変更前に確認する壊れやすい領域です。

## データと互換性

- SQLite migrationは既存ユーザーのデータを直接壊しうる。
- ゲームID、キャッシュID、スクリーンショットIDの対応を崩すと、画像やメモの紐付けが破綻する。
- ファイルパスはWindows特有の表記、権限、移動、ショートカット解決を受ける。
- 全ゲームキャッシュのような大量置換はSQLiteの変数上限を超えうる。削除・挿入は小分けにし、全体を単一トランザクションで保護する。
- キャッシュの空状態とDB状態取得エラーを同一視しない。観測不能時は全量初期化へ進まず、既存データを保持する。
- migration runnerは過去のV9名・改行差による履歴差を許容する。新migration追加時はfresh DBの全適用、二回目の冪等性、legacy履歴からの継続を同時に検査する。
- DB/ファイルjournalの破損を無限再試行すると全mutationを永久に塞ぐ。破損・危険path・回復不能だけをpayloadと理由ごと原子的にquarantineし、一時的なDB/IO失敗はpendingのまま再試行する。

## UIと状態

- 複数ウィンドウは `main`、`overlay`、`screenshot_window`、`tray_menu` で表示条件が異なる。
- 起動時の全ゲーム同期、タブ初期化、作品詳細補完、更新確認は `main` WebViewだけが所有する。専用WebViewから重複実行しない。
- 起動時の外部取得は接続だけでなく応答本文の読込にも有限のタイムアウトを適用し、失敗時も `finally` で初期化状態を解除する。
- Svelte storeの初期化順序を変えると、画面遷移や初期ロードが壊れやすい。
- 非同期listenerを `onMount(async)` で登録するとcleanupが無視される。登録完了前のunmountも含めて解放する。
- 接続、画面要求、Wake Lockのような非同期資源は世代または所有者を持たせ、古いawait完了が新しい状態を変更しないようにする。直列queueも接続世代をまたいで共有しない。
- `Promise.all` の一方をtimeoutしても兄弟promiseは継続する。実IPC数を制御する画面ではstageを順次開始し、各await後にattemptとdestroy状態を再確認する。
- 一意labelで都度生成する通知WebViewをhideだけで閉じると、画面が見えなくてもrenderer/GPU資源が蓄積する。使い捨て画面はdestroyし、watchdogは厳密なlabel一致に限定する。
- 仮想スクロール、画像サイズ、背景画像はレイアウト崩れやパフォーマンス低下につながりやすい。
- Canvasの幅・高さは面積で増える。複数のfilter用backing storeを再描画ごとに確保せず、再利用、再描画の合流、明示解放を監査する。画素数上限を設けない場合は4K初回確保を別の残リスクとして測定する。

## Windows統合

- グローバルショートカットは登録済みキー、解除漏れ、アプリ終了時の状態に注意する。
- トレイクリックはWindowsイベント順序の影響を受ける。
- 左単クリックの遅延処理と右／ダブルクリックの即時処理は同じmutex内で世代更新と表示を直列化し、確認後実行までのTOCTOUを作らない。
- Pauseオーバーレイは追跡セッションの終了、プロセス探索失敗、通常Resumeの全終端で非表示にする。古い非同期タスクが新しい追跡を片付けないよう、共有状態の終了は現在の追跡所有者だけに許可する。
- スクリーンショットやプロセス監視は環境差が出やすく、手動確認の価値が高い。
- タイムアウトは開始済みblocking処理やsidecarを必ず停止するわけではない。最終パスへ直接書かせず、一意なstagingと独立cleanup所有者で遅延完了を隔離する。
- SQLやHTTPの詳細ログは、出力filterだけでなく生成元のstatement/trace loggingも抑える。大量同期中の文字列生成と複数sink転送を負荷源として扱う。

## ドキュメント

既存の日本語ドキュメントや一部ソースコメントには文字化けして見える箇所がある。無関係な文字コード修正は別タスクに分け、必要な時だけ範囲を決めて直す。
