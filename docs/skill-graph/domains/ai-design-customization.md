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

プレビュー開始は拡張画面へ自動移動し、終了は編集への遷移完了後にプレビューを解除する。未保存の要望・JSONはメモリで保持する。Workerと標準部品の両方の起動確認後だけ保存でき、未確認・実行失敗中はストアも保存を拒否する。明示的な標準復帰では生成パレットを解除し、専用拡張画面からの標準復帰は作品一覧へ移動する。

編集画面は他の設定と同じ固定タブ(-103)で開く。通常タブ・戻る・タブを閉じる操作で退出し、未保存の要望とJSONはメモリで保持する。パレット、プレビュー終了、専用画面からの編集は同じタブを再利用する。編集でも選択中のタイトルバー・配色・extension.cssを維持する。アプリ管理の編集部品をShadow DOMに表示し、入力・JSONはWorkerへ渡さない。CSS不正・部品読込失敗時は通常編集にフォールバックする。初期同期を待たず編集を開ける。

編集は「依頼を作る」「JSONを取り込む」を切り替える2工程にする。仕様・サンプル・コード確認・保存済み管理は折り畳む。保存したデザインの使用中を知らせる常設バーと追加のAI拡張ボタンは置かない。未保存プレビューの保存・終了、実行失敗時の標準復帰だけを表示する。ゲーム情報同期は画面隅の進捗表示にし、ホームやタブの操作を遮らない。

パック直下のtitlebar={html,css}でタイトルバー全体を任意HTML/SVG/CSSから組める。左右ボタン配列・プリセットに制限しない。隔離したShadow DOMで描画し、data-titlebar-action付きbuttonを既存のアプリ操作へ接続する。ウィンドウ移動はdata-titlebar-drag。design/minimize/maximize/closeと移動領域を必須とし、不正なHTML/CSSはプレビュー前に拒否、復元時は標準バーへ戻す。HTML/CSS各8KiB、表示枠36〜120px。CSSは描画領域の外に出さず、外部URL・script・イベント属性は通常拡張と同様に除去する。Ctrl+Shift+Dで生成バーに依存せず標準編集へ戻れる。未指定の旧workspaceは重複ナビを省いた標準バーを使う。SessionサンプルもこのHTML/CSSでブランド表示・登録・デスクトップ操作・ウィンドウ操作を再現し、ホームは画面内のナビにまとめる。

format: launcherg-extension、version: 1、UTF-8最大64KiB、拡張CSSは32KiB、タイトルバーHTML/CSSは各8KiB。extensionにHTML/CSS/JavaScript、ID、権限を含める。workspaceは通常の一覧・作品詳細・記録・状態編集・専用拡張画面、pageは専用画面を差し替える。キー設定はnativeRoutesに/settings/shortcutを明示した場合だけ差し替える。既存メモ・その他のルートは標準機能へ渡す。タイトルバーは任意の生成HTML/CSSへ置換でき、プレビューの保存・終了と標準編集への復帰はアプリが処理する。Big Picture、補助ウィンドウ、ランディング、スマホ画面は対象外。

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

ai-extension-pack-v1に有効状態・パック・直前のパックを保存する。プレビューはメモリだけ。書込成功後に状態を切り替え、保存失敗では既存パックとプレビューを保持する。直前のパックだけが壊れていても正常な現在パックを復元する。画面破棄後のAPIタイムアウトは再開したプレビューの状態を変更しない。標準部品のモジュール読込は15秒の期限を設ける。独自データはai-extension-state:<id>、共有リストはSessionと同じsession-play-next。停止・再起動で独自データを消さない。

## 参照と検証

既定サンプルはSession最終版(codex/session-all-screens@7812784)の構成・配色・CSSを再現する。一覧は順序付きキュー・24作品の表紙一覧・常設起動バー、詳細は大型カバーと標準操作/情報/記録/メモ/画像、統計は概要・日別・傾向・作品別、状態編集は対象・選択・適用フッター、キー設定は二列カード。タイトルバーはsessionTitlebar.tsのHTML/CSSで描画する。

任意の標準画面部品はnative.uiとlibrary.readを要求する。data-native-viewで現在ルートに合うlibrary/work/stats/play-status/shortcutsを1つ配置し、登録済み作品だけを開く。標準Svelte部品を別のShadow DOMへマウントし、アプリCSSと検証済み生成CSSを適用する。位置・サイズ・安定クラスによる見た目は外部AIが変更できるが、内部HTML・処理を変更することはできない。自由なHTML/公開APIによる独自UIも引き続き使える。

標準部品の入力・メモ・パス・設定・イベントはWorkerへ送らない。native.uiは部品内の通常操作（メモ・ファイル・設定を含む）を利用する許可であり、Workerの直接APIには権限を追加しない。再描画は同じ部品を再利用して入力とフォーカスを保持し、ルート変更・終了は遅いマウントも中断する。Workerの描画には表示ルートを添付し、古いルートからの描画を破棄する。部品のHTMLはホスト生成なので生成HTML64KiBの制限を消費しない。埋め込み一覧はSidebarに依存せず共有検索・フィルター・ソートを購読する。

参照: [DOMPurify](https://github.com/cure53/DOMPurify)、[WorkerのCSP継承](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers)、[JSON Schema](https://json-schema.org/understanding-json-schema/reference/object)。実装仕様と既定サンプルはsrc/lib/extensionContract.ts、extensionExample.ts。以前のSession LabはextensionLabExample.tsに保持し、公開APIだけで目標時間・独自メモ等を作る参考と大量作品の回帰検証に使う。

検証はスキーマ・保存失敗/復元・データ投影・権限/トークン/引数・サニタイズ/トップレイヤー/CSS・UI取込をテストする。ブラウザーで実Worker起動、API操作、独自保存、再起動、復帰、停止、通信拒否、生成ミス、明暗・狭幅を確認する。Windows WebViewでの隔離・クリップボード・ファイル選択・実ゲーム起動は別途実機確認が必要。
