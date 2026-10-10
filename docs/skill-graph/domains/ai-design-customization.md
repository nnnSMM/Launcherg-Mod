---
id: ai-design-customization
title: AI Design and Feature Extensions
type: domain
status: active
updated: 2026-10-10
links:
  - launcherg-improvement-moc
  - architecture-map
  - decision-log
  - quality-gates
  - usage-update-ledger
---

# 外部AIで作る画面と機能

外部AIへ依頼してHTML・CSS・JavaScriptを実装させ、JSONパックを取り込む。固定部品や6案の設定項目だけに制限せず、新しい画面・計算・操作・独自保存データを作れる。mainから作成した codex/ai-extension-platform に実装し、以前の6案を固定デザインとしては取り込まない。

## 操作と生成範囲

タイトルバーのパレットで /settings/design を開く。要望・公開API・JSON Schema・動く参考実装をコピーし、外部AIに渡す。返答を貼り付けるかJSONファイルを読む。コード・必要権限を確認してプレビューし、常設バーから保存・終了する。保存したパックと前のパック、標準画面へ戻せる。

プレビュー開始は拡張画面へ自動移動し、終了は必ず編集画面へ戻る。未保存の要望・JSONはメモリで保持する。起動未確認・実行失敗中は保存ボタンを無効にする。編集・標準画面では生成パレットを解除し、専用拡張画面からの標準復帰は作品一覧へ移動する。

format: launcherg-extension、version: 1、UTF-8最大64KiB。extensionにHTML/CSS/JavaScript、ID、権限を含める。workspaceは通常の一覧・作品詳細・記録・状態編集・専用拡張画面、pageは専用画面を差し替える。ショートカット等の設定・既存メモ・その他のルートは標準機能へ渡し、拡張で横取りしない。タイトルバー・復帰・停止・編集は生成画面の外。Big Picture、補助ウィンドウ、ランディング、スマホ画面は対象外。

CSS Grid/Flex、複数ペイン、大型画像、レスポンシブ構成、SVG等で自由に実装する。配色はCSSで指定でき、任意のpalettesでホストの明暗配色も指定できる。基本コントラストを検査するが、全生成画面のアクセシビリティを保証するものではない。

## 情報と操作

許可された作品メタデータ・累計時間・状態・お気に入り・次に遊ぶを渡す。日別時間は読取API。パス・既存メモ・画像内容を依頼文に自動収集しない。作品画像は作品IDを指定した要素へホストが設定する。

許可APIで作品詳細/アプリ内移動、起動、状態/お気に入り更新、共有リスト追加/削除/並べ替えを行える。任意JSONを拡張IDごとに最大64KiB保存でき、新しい目標・タグ・リスト・メモ等を実装できる。書込・起動・移動は実操作1回につき1API、5秒以内の単発トークンを要求する。DB削除・SQL・任意ファイル・任意ネイティブ呼出は提供しない。

プレビュー中の実操作も共有データへ反映する。デザイン取消は作品編集や独自データ保存の巻き戻しではない。この意味を取込画面と依頼文に明示する。

## 実行と復帰

生成JavaScriptはsandbox=allow-scriptsのopaque iframe内で作るBlob Workerで実行する。Workerはiframeのconnect-src noneを継承し、DOM・親画面・localStorage・Tauriへ直接触れない。送信元ウィンドウとランダムchannel、権限・作品ID・引数をホストで検証する。

生成HTMLはDOMPurifyで処理し、Shadow DOMへ描画する。URL、script、イベント属性、style属性、Popover/Invokerのトップレイヤー呼出等を取り除く。CSSではURL・import・エスケープを拒否する。contain:strictで描画範囲を閉じ込める。通信件数・出力容量を制限し、初期化・データ更新・操作の応答を監視する。完了通知は未信頼Workerが偽装できるため、監視は生成ミス検出用であり、悪意あるコードへの厳密なCPU時間・メモリ制限ではない。標準画面・停止を常に利用可能にする。

初期JavaScriptのawaitを許可する。親画面が受け付けたAPIの応答待ちは5秒のWorker監視から外し、ホスト側で40秒の期限を設ける。完了後はWorker監視を再開する。既に発行したネイティブ操作は取り消せないが、終了後の後続一括操作は開始しない。

再描画ではイベント名・作品ID等でフォーカス対象を照合し、入力途中の値と選択範囲を保持する。IME変換中は描画を保留する。data-liveを指定した入力だけ確定時/input時の通知を追加する。読み込み済み一覧を起動のたびに再取得しない。

ai-extension-pack-v1に有効状態・パック・直前のパックを保存する。プレビューはメモリだけ。書込成功後に状態を切り替え、保存失敗では既存パックとプレビューを保持する。独自データはai-extension-state:<id>、共有リストはSessionと同じsession-play-next。停止・再起動で独自データを消さない。

## 参照と検証

サンプルの一覧・状態編集・次に遊ぶは各12作品ずつページ分割し、大量の登録作品でもHTML上限を超えないようにする。状態編集の選択はページ間で保持し、100件を超えた場合は理由を表示して適用を無効にする。

参照: [DOMPurify](https://github.com/cure53/DOMPurify)、[WorkerのCSP継承](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers)、[JSON Schema](https://json-schema.org/understanding-json-schema/reference/object)。実装仕様とサンプルはsrc/lib/extensionContract.ts、extensionExample.ts。Session Labは公開APIだけで一覧・詳細・記録・状態編集・共有リストに加え、目標時間と作品別独自メモを実装する。

検証はスキーマ・保存失敗/復元・データ投影・権限/トークン/引数・サニタイズ/トップレイヤー/CSS・UI取込をテストする。ブラウザーで実Worker起動、API操作、独自保存、再起動、復帰、停止、通信拒否、生成ミス、明暗・狭幅を確認する。Windows WebViewでの隔離・クリップボード・ファイル選択・実ゲーム起動は別途実機確認が必要。
