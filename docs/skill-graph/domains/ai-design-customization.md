---
id: ai-design-customization
title: AI Design and Feature Extensions
type: domain
status: active
updated: 2026-10-11
links:
  - launcherg-improvement-moc
  - architecture-map
  - decision-log
  - quality-gates
  - usage-update-ledger
---

# 外部AIで作る画面と機能

外部AIへ依頼してHTML・CSS・JavaScriptを実装させ、JSONパックを取り込む。固定部品や6案の設定項目だけに制限せず、新しい画面・計算・操作・独自保存データを作れる。mainから作成した codex/ai-extension-platform に実装する。以前の6案は編集可能な通常のJSONサンプルとして取り込み、独自UIの作成も引き続き許可する。

## 操作と生成範囲

タイトルバーのパレットで /settings/design を開く。初期表示は「デザインを適用」。JSONを貼り付ける、ファイルを読む、Glass/Gallery/Atelier/Orbit/Index/Sessionを選んでJSONを読む、のいずれかから同じ「このデザインを適用」を押す。パック・CSS・タイトルバーを検証して保存し、そのまま拡張画面を開く。サンプルも自作も同じパックとして扱い、プレビューや追加の保存操作は設けない。保存したパックと前のパック、標準画面へ戻せる。

「AIに作成を依頼」で要望・公開API・JSON Schema・参考実装をコピーし、外部AIへ渡す。返答を取り込んで同じ適用操作を行う。未適用の要望・JSONはメモリで保持する。保存失敗では現在のパックと表示モードを保持し、遷移しない。明示的な標準復帰では生成パレットを解除し、専用拡張画面からの標準復帰は作品一覧へ移動する。

編集画面は他の設定と同じ固定タブ(-103)で開く。通常タブ・戻る・タブを閉じる操作で退出し、未適用の要望とJSONはメモリで保持する。パレットと専用画面からの編集は同じタブを再利用するが、現在の履歴を上書きせず移動する。編集の「ライブラリを開く」も表示モードを整えて退出する。編集でも選択中のタイトルバー・配色・extension.cssを維持する。アプリ管理の編集部品をShadow DOMに表示し、入力・JSONはWorkerへ渡さない。CSS不正・部品読込失敗時は通常編集にフォールバックする。編集と退出先の表示は初期同期を待たず、デザイン適用時もタイトルバーだけ先に変わる状態を避ける。同期完了後は共通のゲーム一覧を再取得し、同期前の読込エラーや古いデータから復旧する。

編集は「デザインを適用」「AIに作成を依頼」を切り替える。仕様・コード確認・保存済み管理は折り畳む。読込方法と適用ボタンを同じ画面に並べ、適用時に保存されることを明示する。使用中と同じJSONの適用ボタン、使用中画面への専用ボタンは表示しない。標準デザインへ戻したときは保存済みデザインを再有効化できる。使用中を知らせる常設バーや追加のAI拡張ボタンは置かず、実行失敗時に標準復帰・編集を表示する。ゲーム情報同期は画面隅の進捗表示にし、ホームやタブの操作を遮らない。

パック直下のtitlebar={html,css}でタイトルバー全体を任意HTML/SVG/CSSから組める。左右ボタン配列・プリセットに制限しない。隔離したShadow DOMで描画し、data-titlebar-action付きbuttonを既存のアプリ操作へ接続する。ウィンドウ移動はdata-titlebar-drag。最大化ボタン内のdata-titlebar-state=normal/maximized、テーマボタン内のdark/lightは実状態に合わせて表示を切り替える。SVGや要素の内容はデザイン側で指定でき、操作名・最大化aria-pressedとホストのdata-window-stateも同期する。旧サンプルの固定SVGだけは描画時に互換補完し、保存JSONや独自アイコンを変更しない。design/minimize/maximize/closeと移動領域を必須とし、不正なHTML/CSSは適用前に拒否、復元時は標準バーへ戻す。HTML/CSS各8KiB、表示枠36〜120px。CSSは描画領域の外に出さず、外部URL・script・イベント属性は通常拡張と同様に除去する。Ctrl+Shift+Dで生成バーに依存せず標準編集へ戻れる。未指定の旧workspaceは重複ナビを省いた標準バーを使う。SessionサンプルもこのHTML/CSSでブランド表示・登録・デスクトップ操作・ウィンドウ操作を再現し、ホームは画面内のナビにまとめる。

format: launcherg-extension、version: 1、UTF-8最大64KiB、拡張CSSは32KiB、タイトルバーHTML/CSSは各8KiB。extensionにHTML/CSS/JavaScript、ID、権限を含める。workspaceは通常の一覧・作品詳細・記録・状態編集・専用拡張画面、pageは専用画面を差し替える。キー設定はnativeRoutesに/settings/shortcutを明示した場合だけ差し替える。既存メモ・その他のルートは標準機能へ渡す。タイトルバーは任意の生成HTML/CSSへ置換でき、適用・保存と標準編集への復帰はアプリが処理する。Big Picture、補助ウィンドウ、ランディング、スマホ画面は対象外。

CSS Grid/Flex、複数ペイン、大型画像、レスポンシブ構成、SVG等で自由に実装する。配色はCSSで指定でき、任意のpalettesでホストの明暗配色も指定できる。基本コントラストを検査するが、全生成画面のアクセシビリティを保証するものではない。

## 情報と操作

AI編集でも生成HTMLの外枠・ナビゲーションを同じワークスペースで表示し、1つの標準部品slotをホストが編集画面へ置換する。旧Sessionのlibrary slotもそのまま使えるため再適用は不要。slotを出さないデザインではホストの編集画面を維持する。編集入力・JSON・イベントはWorkerに送らず、再描画・配色変更でも同じ部品と下書きを維持する。生成コード停止時は編集部品だけで継続でき、編集部品自体の失敗時は標準編集に復旧する。

許可された作品メタデータ・累計時間・状態・お気に入り・次に遊ぶを渡す。日別時間は読取API。パス・既存メモ・画像内容を依頼文に自動収集しない。作品画像は作品IDを指定した要素へホストが設定する。

許可APIで作品詳細/アプリ内移動、起動、状態/お気に入り更新、共有リスト追加/削除/並べ替えを行える。任意JSONを拡張IDごとに最大64KiB保存でき、新しい目標・タグ・リスト・メモ等を実装できる。書込・起動・移動は実操作1回につき1API、5秒以内の単発トークンを要求する。DB削除・SQL・任意ファイル・任意ネイティブ呼出は提供しない。

適用した画面の実操作は共有データへ反映する。前のデザインや標準画面へ戻しても、作品編集や独自データ保存は巻き戻さない。

## 実行と復帰

生成JavaScriptはsandbox=allow-scriptsのopaque iframe内で作るBlob Workerで実行する。Workerはiframeのconnect-src noneを継承し、DOM・親画面・localStorage・Tauriへ直接触れない。送信元ウィンドウとランダムchannel、権限・作品ID・引数をホストで検証する。

生成HTMLはDOMPurifyで処理し、Shadow DOMへ描画する。URL、script、イベント属性、style属性、Popover/Invokerのトップレイヤー呼出等を取り除く。CSSではURL・import・エスケープを拒否する。contain:strictで描画範囲を閉じ込める。通信件数・出力容量を制限し、初期化・データ更新・操作の応答を監視する。完了通知は未信頼Workerが偽装できるため、監視は生成ミス検出用であり、悪意あるコードへの厳密なCPU時間・メモリ制限ではない。標準画面・停止を常に利用可能にする。

初期JavaScriptのawaitを許可する。親画面が受け付けたAPIの応答待ちは5秒のWorker監視から外し、ホスト側で40秒の期限を設ける。完了後はWorker監視を再開する。既に発行したネイティブ操作は取り消せないが、終了後の後続一括操作は開始しない。

再描画ではイベント名・作品ID等でフォーカス対象を照合し、入力途中の値と選択範囲を保持する。IME変換中は描画を保留する。data-liveを指定した入力だけ確定時/input時の通知を追加する。読み込み済み一覧を起動のたびに再取得しない。

ai-extension-pack-v1に有効状態・パック・直前のパックを保存する。適用は検証・書込成功後に状態を切り替え、保存失敗では既存パックを保持する。同じJSONの再適用でも直前の異なるパックを保持する。以前の保存データも同じ形式で復元する。直前のパックだけが壊れていても正常な現在パックを復元する。画面破棄後のAPIタイムアウトは再開した画面を停止しない。標準部品のモジュール読込は15秒の期限を設ける。独自データはai-extension-state:<id>、共有リストはSessionと同じsession-play-next。停止・再起動で独自データを消さない。

## 参照と検証

編集用JSONの整形でUTF-8の64KiB上限を超える場合はコンパクト形式を用い、受け付けた現在パックを再編集可能にする。IME中の描画は最新の保留結果を維持して確定後に検証し、不正出力は通常と同じ停止・復旧へ渡す。停止時は保留を破棄し、古い生成画面や標準部品を再マウントしない。

既定サンプルはSession最終版(codex/session-all-screens@7812784)の構成・配色・CSSを再現する。一覧は順序付きキュー・24作品の表紙一覧・常設起動バー、詳細は大型カバーと標準操作/情報/記録/メモ/画像、統計は概要・日別・傾向・作品別、状態編集は対象・選択・適用フッター、キー設定は二列カード。タイトルバーはsessionTitlebar.tsのHTML/CSSで描画する。

任意の標準画面部品はnative.uiとlibrary.readを要求する。data-native-viewで現在ルートに合うlibrary/work/stats/play-status/shortcutsを1つ配置し、登録済み作品だけを開く。標準Svelte部品を別のShadow DOMへマウントし、アプリCSSと検証済み生成CSSを適用する。位置・サイズ・安定クラスによる見た目は外部AIが変更できるが、内部HTML・処理を変更することはできない。自由なHTML/公開APIによる独自UIも引き続き使える。

標準部品の入力・メモ・パス・設定・イベントはWorkerへ送らない。native.uiは部品内の通常操作（メモ・ファイル・設定を含む）を利用する許可であり、Workerの直接APIには権限を追加しない。再描画は同じ部品を再利用して入力とフォーカスを保持し、ルート変更・終了は遅いマウントも中断する。Workerの描画には表示ルートを添付し、古いルートからの描画を破棄する。部品のHTMLはホスト生成なので生成HTML64KiBの制限を消費しない。埋め込み一覧はSidebarに依存せず共有検索・フィルター・ソートを購読する。

参照: [DOMPurify](https://github.com/cure53/DOMPurify)、[WorkerのCSP継承](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers)、[JSON Schema](https://json-schema.org/understanding-json-schema/reference/object)。実装仕様と既定サンプルはsrc/lib/extensionContract.ts、extensionExample.ts。以前のSession LabはextensionLabExample.tsに保持し、公開APIだけで目標時間・独自メモ等を作る参考と大量作品の回帰検証に使う。

検証はスキーマ・保存失敗/復元・データ投影・権限/トークン/引数・サニタイズ/トップレイヤー/CSS・UI取込をテストする。ブラウザーで実Worker起動、API操作、独自保存、再起動、復帰、停止、通信拒否、生成ミス、明暗・狭幅を確認する。Windows WebViewでの隔離・クリップボード・ファイル選択・実ゲーム起動は別途実機確認が必要。

## 6案の最終版サンプル

6案は7812784に残る最終版から復元する。Glass/Galleryの大型カード、Atelierの再開作品・縦履歴・棚、Orbitの写真ステージ・112px作品行、Indexの選択机・二列目録・下部ナビ、Sessionの保存リスト・表紙一覧・起動バーを保持する。詳細画面もAtelier/Orbit/Indexの専用構成を使い、記録・状態編集は当時の構成、Sessionのみ項目別構成を使う。

任意のextension.nativeLayoutで標準部品の構成を指定できる。省略は従来のSession部品と互換。ホストがナビ・目録・タブ・入力・処理を管理し、生成Workerには内容を渡さない。AI編集にも同じ外枠を使い、適用変更・明暗・再描画でタブ操作と下書きを保つ。固定プリセットのみへの制限ではなく、標準部品を使わない自由なHTML/APIも引き続き作成できる。

src/lib/designSamplesのSCSSは最終ソースのスナップショット。script/build-design-samples.mjsで:host向けの通常/明色CSSとタイトルバーCSSを再生成し、外部通信・エスケープを除く。サンプルJSONは同じ容量制限・CSS検証・保存・復帰経路を通す。デモのホームルートは標準と同じ__PUBLIC_DEMO_BUILD__で判定する。
