---
id: stability-black-screen-investigation
title: 黒画面調査
type: investigation
status: active
updated: 2026-07-28
links:
  - stability-branch-moc
  - stability-risk-map
  - stability-verification-ledger
  - decision-log
  - known-risks
---

# 黒画面調査

黒画面は単一原因と断定せず、「全画面UIが残る」「WebView描画が停止する」「プロセスが停止する」を別経路として扱います。現在の証拠は旧インストール版から得たもので、安定化ブランチを実機配布した後の再現確認は未完了です。

## 確認できた事実

- 対象ログは `%LOCALAPPDATA%\ryoha.moe\logs\Launcherg.log`。2026-07-23 21:38頃の起動で、約2.5MB、物理行86,000超、時刻付きイベント約24,000件、うちTRACE約23,600件が短時間に出力された。
- 同じ起動で `all_game_caches` を30,990件削除し、30,992件を分割INSERTした。SQL本文とbind値の整形だけで約62,000行を占め、HTTP/2のDebug/Traceも大量に記録された。
- 実行していたのは `E:\Launcherg\launcherg.exe --autostart` の2026-06-07版であり、この安定化ブランチのバイナリではない。
- 旧版ログにはmain以外のWebViewもmain起動処理へ入り、managed state取得が競合した形跡がある。旧フロントは任意の状態取得エラーを「未初期化」と扱い、全量同期へ進み、reject時に初期化オーバーレイを解除しない経路を持っていた。
- 該当時刻にWindows Error Reporting、Application Error、Crashpad dumpは確認できず、GPU process crashを直接示す証拠はない。
- ゲーム詳細背景はfilter用に `3w × 3h` のCanvasを2枚生成する。1920×1080級でもraw RGBAだけで約80MB、4K級では約340MBになり得て、filter中間面と再描画分は別途必要になる。
- コード監査で、スクリーンショット通知は毎回一意labelのWebViewを作る一方、close時に常駐画面と同じhide経路へ入り、プロセス終了までdestroyされないことを確認した。スクリーンショット回数に比例して非表示WebViewと描画資源が増える経路だった。

## 現時点の推定

最も証拠が多い起動経路は、旧版の複数WebView起動競合、誤った全量初期化、大量SQL/HTTPログ、例外後も残る初期化オーバーレイが重なったものです。新ゲーム情報更新が引き金だった可能性と整合します。

ゲーム詳細のCanvas大量確保は、この起動経路とは独立した黒画面候補です。WebView rendererのメモリ圧迫を説明できますが、事象発生時に詳細画面を開いていた証拠はないため、確定原因とは扱いません。

スクリーンショット通知WebViewの未破棄も、GPU/renderer資源を継続的に増やす明確な欠陥でした。ただし、問題発生前のスクリーンショット回数やWebView2 process数を記録していないため、報告された黒画面の直接原因だったとは断定しません。

## このブランチの抑止策

- main WebViewだけが重い起動処理を所有し、起動初期化を一度だけ実行する。
- 空キャッシュとDB状態取得失敗を区別し、継続障害時は全量同期せず既存データを守る。
- 外部取得とblocking処理に期限を設け、初期化画面、Pause overlay、通知画面をすべての失敗終端で復帰させる。
- 全ゲーム置換を直列化・分割・単一トランザクション化する。
- SQL statement loggingと依存Debug/Trace、未使用WebView log sinkを生成元から抑える。
- Canvasを再利用してresize再描画を1フレームへ合流し、割当ての反復と古い画像ロードを制御する。通常表示の見た目を守るため画素数上限は設けず、4K初回確保は未解決リスクとして残す。
- screenshot、icon、thumbnailはstagingへ隔離し、検証済みファイルだけを原子的に公開する。
- スクリーンショット通知と別窓はcloseでdestroyする。通知はUUID labelで対象を限定し、通常のcloseが届かない場合も10秒watchdogが該当WebViewだけをdestroyする。main、overlay、tray menuのhide挙動は維持する。
- Work、TrayMenu、ScreenshotWindowの再取得はattempt所有権と実IPC上限を持ち、閉じた画面や敗者requestが後段IPCを開始しない。

## 次回再現時に採る証拠

1. 黒い範囲がアプリだけ、全画面overlay、デスクトップ全体のどれかを記録する。
2. 発生直前の操作が起動、ゲーム情報同期、詳細画面、Pause、スクリーンショットのどれかを記録する。
3. `Launcherg.log` の末尾5分、LaunchergとWebView2各processのworking set、Windows Event Viewer/WERを保存する。
4. 安定化ブランチのcommit、インストール時刻、表示解像度、GPU driver、発生までのスクリーンショット回数を一緒に記録する。
5. 再起動以外にmain window再表示、overlay解除、WebView renderer終了のどれで復帰したかを区別する。

検証結果と実機未確認項目は [[stability-verification-ledger]]、横断的な再監査箇所は [[stability-risk-map]] を更新します。
