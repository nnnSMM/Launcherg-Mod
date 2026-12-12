---
id: usage-update-ledger
title: USAGE Update Ledger
type: maintenance
status: active
updated: 2026-12-12
links:
  - launcherg-improvement-moc
  - maintenance-routine
  - ai-design-customization
---

# USAGE Update Ledger

`USAGE.md` に反映すべきユーザー向け変更を一時管理するノートです。機能追加ごとに `USAGE.md` を直接直すのではなく、まずこのノートに差分を積みます。

## 使い方

- 新機能やUI変更を入れたら、ユーザー向け説明が必要なものだけここに追加する。
- `USAGE.mdを変更して` と依頼されたら、まずこのノートを読み、対象項目を `USAGE.md` に反映する。
- スクリーンショットが必要な項目は、本文を仮決めせず、ユーザーに画像提供を依頼する。
- `USAGE.md` へ反映した項目は `status: reflected` に変えるか、履歴として完了日を追記する。
- このノートを更新したら `updated` を更新し、`npm run graph:check` を実行する。

## Pending Items

### ライブラリ・プレイ記録・一括編集の操作を統一

- status: pending
- 検索結果がないときは「すべてのゲームを表示」で条件を解除でき、一括編集では選択と変更前の状態が残る。起動するゲームはタイトル・ブランドで検索し、矢印キーとEnterで選べる。日別記録は読み込み失敗時に再試行できる。
- スクリーンショットの削除対象は現在の一覧から選ぶ。ビッグピクチャーでは検索欄から下矢印で一覧に移動でき、スマホ連携では絞り込みを解除して一覧に戻れる。
- 作品の表紙は概要・記録・メモ・スクリーンショットの全タブで同じ大きさを保つ。ライブラリ全体のプレイ記録では表示年の合計と記録日平均を確認できる。横幅が足りないときは左右のボタンで期間を送り、日付にフォーカスして上下キーで1日、左右キーで1週間、Home・Endで年初・年末へ移動する。
- 横長の表紙は作品概要の中央に全体を表示し、その下にタイトルとブランドを並べる。ホームでは下へスクロールしても絞り込み・表示切り替えを使え、上向き矢印で先頭へ戻れる。表紙とリストを切り替えても閲覧位置を保ち、作品概要から戻ると「最近のプレイ」の続きが見える。
- 「最近のプレイ」は左右の矢印をクリックするか、作品をマウスで左右にドラッグして移動する。サイドバーを閉じると左端のアイコンからライブラリ・プレイ記録・一括編集・キー設定・使い方を開ける。狭いウィンドウでは左上のボタンでサイドバーを開く。
- 作品詳細で表紙を押すと拡大表示。ホイールまたは＋・−で倍率変更、0で全体表示、Escで閉じる。詳細タブは左右キーとHome・Endで切り替えられる。プレイ状況・プレイ時間は表示部分全体を押せる。
- 作品詳細から開く登録内容の変更画面は「変更を保存」で確定する。設定の「使用できるキー」は画面上部に集約した。公開デモの画面例は画面名を押して切り替える。
- 「最近のプレイ」と一覧の各ゲームから直接起動できる。「最近のプレイ」は折りたたみ可能。作品名や表紙を押すと詳細が開き、一覧に戻るとスクロール位置が復元される。
- 上部の検索欄は / でフォーカスし、Esc で入力を解除する。ライブラリでは検索欄から ↓ で一覧に移り、矢印キーで作品を選んで Enter で詳細を開ける。先頭行で ↑ を押すと検索欄に戻る。お気に入り・絞り込み・並べ替え・表紙とリストの切り替えは一覧の上部にある。
- サイドバーからプレイ記録、一括編集、ショートカット設定を開く。一括編集では選択中の件数に非表示のゲームも含む。下部で変更先と件数を確認して適用する。
- 「デザインを変更」、AIへの依頼、JSON取り込みは廃止。以下の旧デザイン関連項目は説明への反映対象から外す。明暗切り替えはタイトルバーに残る。[[decision-log]]

### インターネットショートカットの登録

- status: pending
- ゲームの登録と管理に追記する。ファイル選択、ドラッグ＆ドロップ、自動スキャンで .url を登録できる。手動追加と差替えでは作品のエロゲー批評空間 ID を指定する。
- プレイボタンから Windows の関連付けで開く。最終プレイ日時を更新し、プレイ時間の計測は行わない。
- スクリーンショットは不要。[[decision-log]]

### AI制作資料の契約と検査ツール

- status: pending
- target sections: デザイン / AIに作成を依頼
- 参考の有無を問わず、依頼文をチャットAIに渡し、返ったJSONを「デザインを追加」へ貼り付ける。自由制作と、標準操作をアプリが接続する自動組立の両方を取り込める。
- 「制作資料を保存」で両形式のスキーマ、公開API、検査HTMLを保存する。参考を選んだ場合はそのパックの実装も含む。
- screenshot needed: なし。ファイル名と静的検査の範囲を説明する。
- Links: [[ai-design-customization]]

### Orbit・Folioのホーム入口を整理

- status: pending
- target sections: デザイン / 画面移動
- summary: OrbitとFolioのタイトルバーから重複していたホームボタンを削除する。ゲームライブラリへの移動は画面内のナビゲーションを使う。保存済みの同梱版にも反映し、独自に編集したデザインは保持する。
- screenshot needed: ホームボタンを整理したOrbitとFolioのタイトルバー。
- Links: [[ai-design-customization]]

### 管理画面のタブ生成を廃止

- status: pending
- target sections: 画面移動 / プレイ記録 / プレイ状態一括編集 / キー設定 / デザイン
- summary: プレイ編集・プレイ記録・キー設定・デザインはタブを増やさずに開く。作品とメモのタブは残り、クリックで戻れる。記録の月・選択日、一括編集の選択、デザインの入力途中の内容は同じウィンドウ内で戻って続けられる。
- screenshot needed: 作品タブを残したままプレイ記録を開いた画面。
- Links: [[decision-log]], [[product-context]]

### LAN内のQR連携

- status: pending
- PCとスマホを同じWi-Fiまたは同じVPNに接続し、タイトルバーのコントローラーからQRを読み取る。外部の認証サービスやアカウントは不要。
- ネットワークが複数ある場合はPCのWi-Fi側、VPN利用時はVPN側を選ぶ。Windowsの確認ではプライベートネットワークの受信を許可する。
- QR画面を閉じても連携は続く。「連携を停止」で切断し、「QRを再発行」または次回のQR表示で古いURLを失効させる。
- HTTPによる直接通信のため信頼できるWi-FiまたはVPNで使う。VPN越しに使う場合は、VPN側の端末間通信と受信許可が必要。
- 開発時もスマホ画面を組み込むため、Tauriの起動前にフロントエンドをbuildする。
- screenshot needed: 新しいQR画面とスマホのコントローラー。

### デザイン適用時の更新通知

- status: pending
- target sections: デザイン / 更新
- summary: Orbit・Folioを含む生成タイトルバーでも更新がある時に通知を表示し、既存の更新画面を開ける。自作デザインでは通知の位置と見た目を指定できる。
- screenshot needed: 更新通知が表示されたタイトルバー。
- Links: [[ai-design-customization]]

### ツールチップのデザイン対応

- status: pending
- target sections: デザイン / AIへの依頼
- summary: Orbit・Folioのホバー説明をデザインに合わせ、外部AIにも `surfaces.tooltip` で説明の見た目を指定できる。Defaultの表示は変わらない。スマホでも同期後に適用し、標準復帰と切断で解除する。
- screenshot needed: OrbitとFolioでの説明表示。
- Links: [[ai-design-customization]]

### デザイン画面の名称変更

- status: pending
- target sections: デザイン / AIへの依頼
- summary: 画面とタブは「デザイン」、タイトルバーの入口は「デザインを変更」。一覧で選択でき、画面内からAIへ作成を依頼できる。
- screenshot needed: デザイン一覧とAIへの依頼画面の名称更新。
- Links: [[ai-design-customization]]

### AIデザインのBig Picture・補助画面対応

- status: pending
- target sections: AIデザイン / AIへの依頼
- summary: Big Picture、一時停止、スクリーンショット窓・通知、トレイ、スマホ連携の見た目とCSS配置を画面別に指定できる。既存操作は維持する。スマホは接続時とPC側の選択変更時に同期し、標準表示への復帰操作を持つ。
- screenshot needed: Big Pictureとスマホ連携のデザイン適用例。
- Links: [[ai-design-customization]], [[quality-gates]]

### Big Pictureのデザイン別配色

- status: pending
- target sections: ビッグピクチャーモード / AIデザイン
- summary: Defaultは標準画面に合わせた青・灰色、Orbitは黄緑を使い、両方とも明暗テーマに対応する。Folioは旧Big Pictureの青灰色をAIデザインの画面別CSSで再現する。
- screenshot needed: Default・Orbitの明暗、FolioのBig Picture。
- Links: [[ai-design-customization]], [[quality-gates]]

### ShioriデザインとUXの刷新

- status: pending
- target sections: AIデザイン / デザイン一覧
- summary: Taste Skillの既存アプリ向けスキルを用いてShiori（栞）を追加する。冒頭の直近作品、常設検索と作品棚、文字付きの現在地ナビ、暖色の明暗パレットを備える。詳細、記録、状態整理、キー設定、AI編集と共通部品、Big Picture、補助窓を同じ方針で整える。既存のDefault・8案と保存データは維持する。
- design rationale: `docs/designs/shiori/DESIGN.md`
- screenshot needed: Shioriの作品棚、詳細4タブ、プレイ記録、状態整理、AI編集、明暗と狭幅。確認済み画像と未実施の区別は `docs/designs/shiori/VERIFICATION.md` に記録する。
- Links: [[ai-design-customization]], [[quality-gates]]

### Pulseデザインの追加

- status: pending
- target sections: AIデザイン / デザイン一覧
- summary: VoltAgentのLinear/PlayStation資料を参考にした寒色のPulseを追加。Defaultと既存7案と同じ一覧で切り替える。作品詳細4タブ、記録、状態編集、設定、AI画面、メニュー・モーダルを明暗で仕上げる。
- screenshot needed: Pulseのホーム・詳細・プレイ記録・状態編集・AI一覧とライトモード。
- Links: [[ai-design-customization]]

### AIによるUI・機能の拡張

- status: pending
- target sections: 設定 / AIデザイン・機能
- summary: Default・8サンプル・保存した自作デザインの一覧から選んで切り替える。「デザインを追加」でJSONを貼付・ファイルから読み、一覧に保存する。プレビューや標準復帰・前デザイン・再有効化の専用操作は設けない。
- details: パレットから一覧を開き、選択で保存・適用して同じタブに留まる。サンプルも自作も同じ切り替え操作を使う。「AIに作成を依頼」で依頼文をコピーでき、参考JSONはなし・8サンプル・自作から選べる。Defaultでは参考なしを初期選択する。旧保存の現在・直前と新たに取り込んだ複数のデザインを保持し、Default選択でも失わない。作品情報と日別記録から独自画面を実装でき、拡張固有の目標・タグ・メモ等を保存できる。作品編集やデータ保存はデザイン切り替えで巻き戻らない。
- deletion: Default以外のサンプル・自作をカードから確認して削除できる。使用中ならDefaultへ切り替わり、作品データと拡張固有データは保持する。サンプルの削除も保存し、同じJSONの再追加で一覧へ戻せる。
- authoring: 参考デザインを任意で選び、依頼文をチャットAIに渡す。自由制作のJSONと自動組立用のJSONを同じ画面に貼り付けて取り込む。
- screenshot needed: デザイン一覧・削除確認・追加・AI依頼画面、Session一覧/詳細/記録/状態編集、独自目標と保存後の復元。
- Links: [[ai-design-customization]]

### 累計時間と日別ヒートマップの独立管理

- status: pending
- target sections: ゲームのプレイと記録 / 統計
- summary: 個別ゲームの累計時間を正として、ヒートマップの日別記録とは独立管理する。累計は既存の詳細・統計表示、日別記録は各ゲームと全体のヒートマップで確認でき、表示中の追跡更新も自動反映する。
- details:
  - 手動の計上・減算は累計時間だけを変更し、日別記録やプレイ日時を変更しない。
  - このアプリが追跡したプレイだけを、累計と該当日の日別記録へ同時に加算する。
  - 日別合計から累計を上書きしたり、累計との差を日別セルへ推定配置したりしない。
  - 日別記録の保存期間に上限は設けず、当年または記録が存在する任意の過去年をGitHub風の年メニューから選択できる。
  - 元のヒートマップの情報量を維持し、記録日、最新記録、最長連続に加えて期間メニューだけを表示する。
  - 年メニューは「2026年」のような西暦表記にする。未記録日、未来日、暦年外の余白セルは同じ暗色で表示し、パネル背景もGitHubのダーク表示に近い黒へ揃える。
  - セルとセル間隔、パネル余白を縮小し、セルの角丸も控えめにする。外枠も内容幅へ追従させて中央に配置し、GitHubに近い密度で表示する。
- screenshot needed:
  - 作品詳細のヒートマップで元の3指標と期間メニューが見える状態。
  - 統計画面の全体ヒートマップで元の3指標と期間メニューが見える状態。
- suggested image names:
  - `images/game_heatmap_total.png`
  - `images/stats_heatmap_total.png`

### 登録完了トーストからゲーム詳細へ移動

- status: pending
- target sections: ゲームの登録と管理
- summary: 手動追加の登録完了トーストをクリックすると、追加したゲームの詳細画面へ移動できる。
- details:
  - タイトルバーからの手動追加と、EXE・ショートカットのドラッグ＆ドロップ追加を対象にする。
  - 従来の登録完了メッセージと表示時間は維持する。
- screenshot needed: 不要

### 探す画面と高機能検索

- status: pending
- target sections: はじめに / ゲームを探す / 注意事項
- summary: タイトルバーに「探す」を追加し、ErogameScapeを使って日本向けPCゲームの新作、発売予定、トレンド、おすすめ、中央値順、短編の棚と検索専用ページを表示する。
- details:
  - 「探す」画面は購入機能を持たず、新しい作品を見つけてErogameScapeで確認するための場所にする。
  - トレンド、おすすめ、新着順、発売予定、中央値順、短編の横スクロール棚を表示する。
  - 検索後は専用ページへ移動し、キーワード、ブランド、発売年、長さ、中央値、データ数、画像あり、所持済み表示、発見状態、並び順で絞り込める。
  - 所持済みの可能性がある作品はローカルライブラリ名から判定してバッジ表示する。
  - 発見状態は「気になる」「対象外」として専用SQLite DBへ保存する。
  - 発売予定と最近のおすすめはErogameScape本体ページの並びを優先し、取得できない場合は固定SQLに戻す。
  - ErogameScape SQLフォームと本体ページの結果はキャッシュし、呼び出しは直列化して過剰アクセスを避ける。
- screenshot needed:
  - 探す画面の各棚が見えている状態。
  - 検索専用ページで複数フィルタを使っている状態。
- suggested image names:
  - `images/discover_home.png`
  - `images/discover_search.png`

### ライトモード

- status: pending
- target sections: 設定
- summary: 表示設定からダークモードとライトモードを切り替えられる。
- details:
  - 既定は従来に近いダークモードにする。
  - ライトモード選択時は背景、カード、入力欄、トースト、スクロールバーなどの基本色を明るい配色へ切り替える。
  - 設定はアプリ設定として保存し、次回起動時に復元する。
- screenshot needed:
  - 表示設定のテーマ切り替え。
  - ライトモードのホーム画面または探す画面。
- suggested image names:
  - `images/display_theme.png`
  - `images/light_mode_discover.png`

### VNDBホバープレビュー

- status: pending
- target sections: はじめに / ゲーム一覧 / 設定
- summary: ホーム画面のゲームカードにホバーすると、VNDBスクリーンショットを使ったSteam風プレビューが表示される。
- details:
  - ホバー開始後にプレビューを表示する。
  - 既存サムネイルを最初に表示し、VNDB画像はサムネイルから先に読み込んで高速表示する。
  - 画像は1秒ごとに切り替わる。
  - 画像順はVNDBの掲載順を維持する。
  - 画像比率が違う場合は切り取らず全体表示し、余白はぼかしたサムネイル背景で埋める。
  - タイトルなどの情報と黒いグラデーションは数秒後に消え、インジケーターだけ残る。
  - 最近プレイしたゲーム欄でも同じホバープレビューを使う。
- screenshot needed:
  - ホーム画面でゲームカードをホバーしてVNDBプレビューが出ている状態。
  - 画像下部のインジケーターが見える状態。
- suggested image names:
  - `images/home_hover_preview.png`

### VNDBスクリーンショット取得とキャッシュ

- status: pending
- target sections: ゲームの登録と管理 / 設定 / 注意事項
- summary: ゲーム追加時と初回ホバー時にVNDBスクリーンショット情報を取得し、SQLiteにキャッシュする。
- details:
  - ゲーム追加時にバックグラウンドでVNDBスクリーンショットを先取り取得する。
  - 失敗してもゲーム追加自体は失敗扱いにしない。
  - キャッシュが有効な場合はAPIを再呼び出ししない。
  - VNDBの候補選択はゲーム名、ゲーム名ルビ、発売日、ブランド名を使う。
  - 日本語専用スクリーンショットを優先し、ない場合は日本語を含む非MTLリリースの画像を使う。
- screenshot needed:
  - 基本的には不要。設定画面かホバープレビュー画像で補足できる。

### 表示設定

- status: pending
- target sections: 設定
- summary: タイトルバーに「表示」設定を追加し、ホーム画面プレビュー関連の設定をショートカット設定から移動した。
- details:
  - `表示設定` 画面を追加した。
  - `刺激の強いVNDBスクリーンショットも表示する` トグルを表示設定に移動した。
  - 既存設定値はそのまま引き継ぐ。
- screenshot needed:
  - 表示設定画面。
- suggested image names:
  - `images/display_settings.png`

### ホーム画面のショートカット枠と最近プレイ履歴

- status: pending
- target sections: はじめに / ゲームのプレイと記録 / 設定
- summary: ホーム画面の大きい枠は「最近プレイした一番目」ではなく、ショートカット設定済みゲームを表示する。
- details:
  - 最近プレイ履歴は先頭だけを分離せず、全件を同じ横スクロール欄に表示する。
  - 大きいヒーロー枠にはショートカット設定済みゲームを表示する。
  - ショートカット未設定時は大きい枠を表示しない。
- screenshot needed:
  - ショートカットゲームがホーム上部に表示されている状態。
  - 最近プレイ履歴が先頭を含めて横並びになっている状態。
- suggested image names:
  - `images/home_shortcut_hero.png`

### ゲームカード表示の簡素化

- status: pending
- target sections: はじめに / ゲーム一覧
- summary: 通常のゲームカード上に表示する情報をタイトルとCLEAR表示だけに整理した。
- details:
  - 通常カードでは最終プレイ日時と総プレイ時間を表示しない。
  - 詳細情報はホバープレビューや詳細画面で確認する。
- screenshot needed:
  - ホームの通常ゲームカード一覧。
  - CLEARバッジが表示されているカードがあると望ましい。
- suggested image names:
  - `images/game_cards_simplified.png`

### ビッグピクチャーモード

- status: pending
- target sections: ゲーム一覧 / スマホからのプレイ
- summary: タイトルバーの全画面アイコンから、Moonlight経由でもタップしやすい専用モードへ切り替えられる。
- details:
  - 遊べるゲーム、最近プレイ、お気に入り、すべての絞り込みとタイトル・ブランド検索。
  - タイルをタップして作品を選び、大きなプレイボタンで既存の記録付き起動を行う。
  - 各タイル右上のプレイボタンから直接起動もできる。一覧右端の上下ボタンで作品を送る。
  - 歯車の表示設定から「小さめ」「標準」「大きめ」を選び、保存できる。小さめは0.9倍・5列、標準は1倍・4列、初期値の大きめは1.3倍・3列。旧特大の保存値は大きめとして表示する。
  - 表示設定は×、外側のタップ、Esc、サイズ選択で閉じる。検索欄にクリアボタンを追加し、検索と絞り込み変更で一覧を先頭へ戻す。常設の操作説明とMoonlightの起動説明は表示しない。
  - 「通常画面へ」で前の全画面状態を復元する。SunshineのLauncherg起動には `--big-picture` を付け、Moonlightからだけ専用画面で開始する。PCの通常起動とトレイからの表示は通常画面にする。
  - 旧「起動時もこの画面」設定は使用しない。起動済みでもMoonlightからの要求を同じメインウィンドウへ渡す。
- screenshot needed:
  - 720p横画面のライブラリと作品選択後の大きなプレイボタン。
- suggested image names:
  - `images/big_picture_library.png`
  - `images/big_picture_game.png`

## USAGE更新時の作業メモ

1. このノートの `Pending Items` を確認する。
2. 文章だけで反映できる項目を先に `USAGE.md` へ反映する。
3. `screenshot needed` がある項目は、必要な画像名と撮影状態をユーザーに伝えて画像提供を依頼する。
4. 画像が届いたら `USAGE.md` の該当箇所へ `<img src="./images/...">` 形式で追加する。
5. 反映済み項目の `status` を更新する。
6. `npm run graph:check` を実行する。
