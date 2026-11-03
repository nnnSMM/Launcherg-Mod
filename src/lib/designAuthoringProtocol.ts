import { DESIGN_SURFACES, EXTENSION_PERMISSIONS, MAX_DESIGN_LENGTH, MAX_EXTENSION_CSS, NATIVE_LAYOUTS } from "./designPackCore";

export const designAuthoringProtocol = {
  format: "launcherg-authoring-protocol", version: 1,
  priority: ["userRequest", "outputSchema", "protocol", "runtimeContract", "componentSources", "designGuidance"],
  workflow: [
    { id: "plan", action: "変更する画面・保持する機能・標準部品/独自UI・各操作の実行先を表にする。ユーザーが求めていない新機能を増やさない。" },
    { id: "inspect", action: "選んだlayoutのcomponents.template/styleとnativeFoundationsを読む。CSSの祖先、条件分岐、inline寸法、既存!importantを照合し、存在しないクラスやAPIを作らない。" },
    { id: "implement", action: "既存の動く機能接続を保持して実装する。作品詳細・起動・戻る・タブ・編集画面への到達を先に確保し、その後に外観を整える。" },
    { id: "critique", action: "Launcherg専用の批評・仕上げ指針で、生成した各画面を別工程として評価し、根拠のある欠点を修正する。機能接続と希望色を保持し、修正後の成果物を次の静的検査・実操作確認へ渡す。" },
    { id: "preflight", action: "filesのlauncherg-design-check.htmlをUTF-8で保存し、ブラウザーで開く。完成JSONを検査し、failを修正して再実行する。window.launchergDesignPreflight(jsonText)でも同じ結果を取得できる。" },
    { id: "interaction", action: "実アプリでinteractionChecksを実行する。利用できない環境はnot-run。静的合格、HTML見本、画像だけで動作合格にしない。検査結果は作業用の別ファイルに残す。" },
    { id: "deliver", action: "完成JSONオブジェクト1つを返す。台帳・検査結果・protocolを完成JSONの独自キーへ追加しない。検査未実施を合格と主張しない。" },
  ],
  output: { encoding: "UTF-8", packBytes: MAX_DESIGN_LENGTH, extensionCssLimit: MAX_EXTENSION_CSS, titlebarFieldBytes: 8192, surfaceCssBytes: 8192 },
  runtime: {
    execution: "isolated-worker-no-dom", permissions: EXTENSION_PERMISSIONS, layouts: NATIVE_LAYOUTS,
    event: { attributes: ["data-event", "data-id", "data-live"], idType: "string", writeCallsPerToken: 1, tokenLifetimeMs: 5000 },
    workDetails: { method: "work.open", args: { id: "Number(e.id), registered work id" }, permission: "work.open", gesture: "e.token" },
    navigation: { method: "route.open", permission: "route.open", workRoute: "work.openを使う。route.openは/works/:idを受け付けない。", href: "hrefとonclickは除去される。独自の移動ボタンはdata-eventとapp.onEventで接続する。" },
    native: { permissions: ["native.ui", "library.read"], slotsPerRender: 1, initialHtml: "workspaceでは空文字を推奨。固定のlibrary slotを置かず、初回drawとapp.onDataでrouteに合うslotを描く。", hostOwned: ["作品詳細の既存編集・起動", "メモ", "画像管理", "設定", "デザイン編集"], unsupported: "標準部品の内部HTML・イベントはWorkerから変更できない。CSSと外枠だけを変更する。" },
  },
  routes: [
    { routes: ["/", "/demo", "/extensions/current"], nativeView: "library" },
    { routes: ["/works/:registeredId"], nativeView: "work" },
    { routes: ["/stats"], nativeView: "stats" },
    { routes: ["/settings/play-status"], nativeView: "play-status" },
    { routes: ["/settings/shortcut"], nativeView: "shortcuts", requiresNativeRoute: "/settings/shortcut" },
    { routes: ["/settings/design"], nativeView: "host-managed-design", workerSlot: "libraryをホストが置換。design slotは自作しない。" },
  ],
  cssBoundaries: [
    { field: "extension.css", roots: ["外枠Shadow DOM", "標準部品の別Shadow DOM"], selector: ":host .session-posters", invalidAncestor: ".ai-shell .session-postersはShadow境界を越えない", invariant: "body/#app/:global()を使わない。外枠用:hostと部品用:hostは同じCSSを共有する。" },
    { field: "titlebar.css", roots: ["タイトルバー専用Shadow DOM"], selector: ":host([data-theme=light])", invariant: "extension.cssの外枠セレクターは届かない。必須ボタンとドラッグ余白を全幅で確保。" },
    { field: "surfaces", roots: DESIGN_SURFACES, invariant: "各画面の#app、tooltipのみ.tippy-box。@media/@supports/@container以外の@規則を使わない。" },
    { field: "portal", roots: ["body上のメニュー/モーダル"], invariant: "extension.cssが届く前提にしない。ホストが継承する色変数を使い、メニューを自作して既存操作を失わない。" },
  ],
  layoutRules: [
    "操作を隠してレイアウトを収めない。全要素へのdisplay:none/overflow:hidden、固定高さでの切捨てを避ける。",
    "Grid/Flexのページ領域はmin-width:0/min-height:0/minmax(0,1fr)と到達可能なスクロールを持つ。最後の項目・適用ボタンまで到達させる。",
    "仮想一覧のinline位置・行高はホスト計算。CSSだけで変更しない。表示要素や[data-event]にpointer-events:noneを適用しない。",
    "標準タブ・内蔵ナビを保持し、独自ナビを重複追加しない。条件付きの非表示・disabled状態をCSSで上書きして常時表示/有効にしない。",
    "基準色1色から配色ルールで複数色を導く。希望色を全要素へ同じまま適用しない。",
  ],
  interactionChecks: [
    { id: "work-navigation", steps: ["一覧で画像または詳細操作をクリック", "選んだ作品の/works/:idと作品名を確認", "戻るで一覧へ戻る", "別の作品でも繰り返す", "詳細URLから再読み込み"], expected: "正しい作品を表示。Workerエラー、無反応、一覧への固定表示がない。" },
    { id: "controls", steps: ["標準構成の表示条件に合う操作を台帳と照合", "ホーム・詳細4タブ・記録・状態編集・キー設定・デザイン編集を往復", "長文/多数作品で末尾へスクロール", "Tabで操作へ移動しEnter/Escapeを確認"], expected: "必要なボタンが隠れず、他要素に覆われず、表示条件とdisabled状態を保持し、実操作へ接続する。" },
    { id: "window", themes: ["dark", "light"], widths: [1280, 1024, 850, 640], steps: ["サイドバー開閉", "最大化と復元", "空一覧/画像なし/長い作品名/読込中/失敗を表示"], expected: "見切れ・重なり・読めない文字・スクロール不能がない。" },
    { id: "titlebar", steps: ["design/minimize/maximize/closeと更新あり時のupdateを確認", "ドラッグ余白とボタン領域を確認"], expected: "狭幅でも必須操作へ到達できる。標準バーを使う場合も確認する。" },
  ],
  evidence: { status: ["pass", "fail", "not-run", "not-applicable"], required: ["checkId", "status", "steps", "observed", "environment"], rule: "not-applicableには理由が必要。failを修正して再実行する。実機未確認のnot-runをpassへ置き換えない。" },
} as const;
