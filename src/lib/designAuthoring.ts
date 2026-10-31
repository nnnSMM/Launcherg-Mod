import type { DesignPack } from "./designPack";
import { designSkillGuide } from "./designSkill";

// Keep this executable example aligned with nativeViewForRoute and the broker.
export const designWorkspaceHtml = "";
export const designWorkspaceScript = `let notice='';
function draw(){
 const route=app.data.route;
 const view=route.startsWith('/works/')?'work':route==='/stats'?'stats':route==='/settings/play-status'?'play-status':route==='/settings/shortcut'?'shortcuts':'library';
 const links=[['ホーム','/'],['プレイ記録','/stats'],['状態編集','/settings/play-status'],['キー設定','/settings/shortcut']];
 const nav=links.map(([label,path])=>'<button data-event="navigate" data-id="'+path+'"'+(route===path?' aria-current="page"':'')+'>'+label+'</button>').join('');
 const alert=notice?'<p role="alert">'+app.escape(notice)+'</p>':'';
 app.render('<div class="ai-shell"><nav class="ai-nav" aria-label="メインナビゲーション">'+nav+alert+'</nav><main class="ai-content" data-native-view="'+view+'"></main></div>');
}
app.onData(draw);
app.onEvent(async e=>{
 if(e.type==='click'&&e.name==='navigate'){
  notice='';
  try{await app.call('route.open',{route:e.id},e.token);}
  catch(error){notice=String(error.message||error);draw();}
 }
});
draw();`;

export const designAuthoringGuide = `
制作方針と進め方:
これはWindowsデスクトップのゲームライブラリです。完成画面を見たユーザーが作品を探す・詳細を読む・起動する・記録を辿る・状態を編集する流れを設計してください。
最初に要望から画面ごとの情報の優先度、画像の大きさ、ナビゲーション、余白、文字サイズ、操作状態を内部で決め、その方針をHTML/CSS/JavaScriptへ反映してください。検討内容は最終出力に含めません。
全体の刷新なら色・角丸・タイトルバーだけの変更で完了にせず、ホーム・詳細・プレイ記録・状態編集・キー設定・デザイン編集・小さな操作部品まで整えます。部分変更の要望なら他の画面と機能を保持してください。ユーザーの要望が参考や制作例より優先です。
作品の画像を主役にし、説明用の標語・架空の履歴・意味のない統計・動かないボタン・未実装機能を表示しません。装飾のために読めない文字色や操作を隠すCSSを使わないでください。

${designSkillGuide}

画面と状態の制作台帳（内部で作成し、JSONへ新しいキーを追加しない）:
全体刷新では次の各行について、対象の安定クラス、配置/文字/配色/部品の実装、ライト/ダーク、通常/選択/操作中/空/失敗の確認を対応付けてください。画面名を書いただけ、共通変数を変えただけでは完了にしません。部分変更では対象行だけを変更し、他は保持します。
- 外枠: タイトルバーの戻る/進む/ホーム/追加/テーマ/ウィンドウ操作、ドラッグ余白、メインナビ、上部タブの選択/閉じる/見切れ、左または右のライブラリ、検索/絞り込み/並べ替え、スクロールバー。
- ホーム: 画像と作品名/ブランドの階層、棚/一覧、検索結果、選択/お気に入り/起動中/起動不可、再開作品バー、画像なし/作品なし/結果なし。ホバー情報が空なら空の黒い帯を作らない。
- 個別ゲームの概要: 大型表紙、背景ぼかし/重ねる色、作品名/状態、起動とドロップダウン、お気に入り/その他操作、情報サマリー、情報表、リンク/説明の展開。明色テーマへ暗色の画像フィルターや白固定の文字を残さない。
- 個別ゲームの記録: プレイ時間の数値/補助ラベル、ヒートマップの日付セル/凡例/ツールチップ、期間の操作、履歴なし。概要と同じページ幅を保つ。セルと凡例のdata-heatmap-levelは0〜5で、背景色のinline指定をCSSで変更する場合は!importantを使う。
- 個別ゲームのメモ: 一覧、作成/編集/削除の操作、入力欄、保存中/失敗/空。標準メモの機能と内容を保持し、公開APIにない保存処理を作らない。
- 個別ゲームのスクリーンショット: サムネイル一覧、件数/取込/一覧を開く、拡大と閉じる、画像なし。4タブ共通の横幅と操作領域を維持する。
- プレイ記録ページ: 月/年/期間操作、カレンダー/選択日/今日/記録なし、日別作品と時間、月の作品一覧、展開統計、グラフ/凡例/数値、読込/再試行。大きなカードだけで終えず小さなセルと操作まで設計する。
- 状態編集ページ: 変更先の状態、検索/表示条件/表示形式、作品行とタイル、選択/未選択/変更予定、件数/選択解除、固定フッターの適用/無効/処理中/エラー。保存前と保存後を区別する。
- キー設定ページ: 項目見出し、説明、キー入力、入力待ち/競合/無効、各操作の表示。nativeRoutesに/settings/shortcutを含める。
- デザインページ: 一覧のDefault/サンプル/自作/選択、追加/JSON入力/検証エラー、参考の選択/なし、依頼文/コピー成功/失敗、削除の確認/キャンセル。ホストの編集を飾り、同じ機能の自作フォームを重ねない。
- 共通の細部: ボタン/アイコンボタン、入力/セレクト/チェック、見出し/補助文、区切り/バッジ/リンク、フォーカス、hover/active/selected/disabled、スクロール/空/読込/エラー表示。縮小時に文字や操作が切れず、動きを減らす設定にも対応する。
上記のworkspaceとtitlebarに加え、surfacesの各CSSでBig Picture・一時停止・スクリーンショット窓と通知・トレイ・スマホ連携を装飾できます。各CSSはその画面の#app内に限定され、標準部品の操作を維持します。既存HTMLのクラスを使い、画面全体や子要素の配置、色、文字、選択・無効・フォーカス、狭幅を設計します。実際の画面構造は制作資料のBigPicture/Overlay/ScreenshotWindow/ScreenshotNotification/TrayMenu/MobileCompanionのテンプレートを参照してください。surfaces.tooltipは画面外へ表示されるホバー・フォーカス説明を装飾します。.tippy-box[data-theme~="default"]、.tippy-box[data-theme~="titlebar"]、.tippy-box[data-theme~="image-bg"]と.tippy-contentを指定し、明暗は:root[data-theme="light"]で分けます。tooltip CSSは説明の箱とその子要素だけに適用されます。疑似要素とmedia/supports/containerに対応し、keyframesやその他の@規則、URL、import、バックスラッシュは使えません。各CSSはUTF-8で8KiB以内です。スマホへは接続時とPCの選択変更時にCSSだけを送ります。メモ編集やbody上のメニューは対象外です。
最終点検では制作台帳を実装と照合し、対象内の未着手行を埋めてから返答します。ライト/ダークは背景色だけでなく画像フィルター、グラデーション、文字、枠線、選択状態、入力、スクロール、タイトルバーまで一組として点検します。

実装方式の選択（混同しない）:
1. 既存機能を保持する再設計: view="workspace"とnative.ui/library.readを使い、標準部品の構造・既存イベントを保持したままCSSで配置・寸法・タイポグラフィ・部品を変更します。通常はこの方法を軸にします。
2. 独自画面: app.dataと公開APIで自由なHTMLを作ります。標準部品の内部HTMLはWorkerから取得できません。既存メモ・スクリーンショット・詳細情報の編集等は公開APIにないので、機能を残すにはその画面の標準部品を使います。
各画面でどちらを使うかを決めてください。nativeLayoutは標準部品の構造を選び、アプリが完成した土台のスタイルを低優先度の@layer launcherg-native-foundationへ挿入します。配色は現在のデザインから継承し、生成した通常のCSSで土台を上書きできます。これにより書き漏らした部品も最低限の寸法・配置を保ちます。土台は独自の再設計の代わりにはなりません。既存のCSSを変更せずnativeLayoutやpalettesだけ切り替えても、独自の再設計にはなりません。
view="page"は専用のAI拡張画面だけを変えます。アプリ全体を変える要望にpageを返してはいけません。

標準部品の構造とCSSの入口（実装の目印であり完全なDOMの複製ではない）:
共通: .native-content の中にワークスペースがあります。.desktop-tabs は既存の上部タブ、.desktop-content はページ領域です。タブの移動・閉じる・見切れスクロールはホストが処理します。自作タブで二重に置き換えたりoverflow:hiddenで操作を塞いだりしないでください。
sessionまたはnativeLayout省略: .session-layout > .desktop-tabs + .desktop-content。内蔵のメインナビがないので必要な画面へのナビを外枠に実装します。
glass/gallery/atelier/orbit/index/folio: .desktop-layout > .desktop-catalog + .desktop-content（中に.desktop-tabs）。atelierは.atelier-commandbar、orbitは.orbit-rail、indexは.index-dockに既存ナビがあります。folioはAtelierの外枠を使い、.folio-workspaceで識別できます。既存ナビがある構成へ同じホーム/記録/状態ボタンを重複追加しないでください。
shiori: .shiori-workspace > .shiori-tabs + .shiori-navigation + .shiori-page。左の文字付きナビは狭幅で上部に折り返します。ホームは.shiori-library-inner内の.shiori-resume + .shiori-shelf、作品は.shiori-artworks > .shiori-artwork。再開作品は検索条件から独立します。画像は詳細リンク、起動は別buttonです。.shiori-catalogはEscで閉じる目録です。詳細は.session-work、記録は.play-journal、状態編集は.folio-bulkを再利用します。
sessionのホーム: .session-library > .session-collection（検索/作品）+ .session-player（起動バー）。作品は.session-posters > .session-poster、画像ボタン.session-poster-art > img、操作.session-poster-actions。
復元ホーム: .restored-home、.library-home、.home-sections。atelier/folioは.atelier-reading-desk/.atelier-feature/.atelier-shelf、orbitは.orbit-stage/.orbit-list、indexは.index-desk/.index-catalogue。folioの下部ゲームは.resume-player、ホームの親は.folio-home-workspace。仮想一覧の行高・絶対位置はホストが計算するためCSSだけで無理に高さを変えないでください。
詳細: .work-detail-page 内の .session-work（session/folio）または .atelier-work/.orbit-work/.index-work。大型画像.work-hero-cover img、見出し.work-hero-heading、本文.work-information、操作.work-actions。概要/記録/メモ/スクリーンショットの切り替えは[role=tablist]・[role=tab]・[aria-selected=true]、内容の入口は#work-overview/#work-record/#work-memo/#work-screenshots。4タブで本文の横幅を統一します。
プレイ記録: .stats-page > .stats-analysis > .stats-shell、.stats-body、.stats-panel、.session-stats-summary、.session-stats-navigation、.heatmap-container/.heatmap-cell。folioは.folio-recordsの中に.journal-heading/.journal-monthbar/.journal-desk（.journal-calendar + .journal-day-detail）/.journal-month-gamesがあり、.stats-analysisは折り畳み統計です。小さな日付セル、選択日、作品行まで設計してください。
状態編集: .session-bulk、.session-bulk-controls、.session-status-options、.session-bulk-tools、.bulk-results、.bulk-game-tile/.bulk-game-row、.session-bulk-footer/.session-bulk-apply。folioは.folio-bulk/.folio-bulk-controls/.folio-state-choices/.folio-state-filters。選択と保存前の状態を区別し、適用操作はホストに任せます。
キー設定: .shortcut-settings > .shortcut-settings-fields。デザイン: .design-studio > .studio-content、.design-list/.design-entry/.design-card、.studio-panel、.copy-actions/.studio-message、.delete-confirmation。編集はホストが表示するので独自の編集フォームを作りません。
共有部品: .ui-button[data-variant]、.ui-field、.ui-select、.ui-card。hover/focus-visible/disabled/aria-pressed=true/aria-current=pageも必ず整えます。
ポップオーバー/コンテキストメニューの.glass-menu-surfaceは位置・フォーカス管理のためdocument.bodyへ移る場合があります。その場合extension.cssのセレクターは届かず、形状や余白を直接変更できません。ホストが--color-/--session-/--index-/--atelier-で始まる色変数等を引き継ぎます。外部AI側で標準メニューの内部HTMLやportal処理を再実装しないでください。

CSSが効く仕組み:
extension.cssは外枠のShadow DOMと、標準部品の別Shadow DOMの両方へ適用されます。外枠だけを祖先にした「.ai-shell .session-posters」のような指定は標準部品内に届きません。「:host .session-posters」のように部品の安定クラスを直接指定します。document/body/#app向けCSSやSvelteの:global()は使いません。
通常のCSSだけが使え、Tailwind/UnoCSSの新しいユーティリティクラスを足してもビルドされません。自分のクラスをCSSで定義します。アイコンは安全なinline SVGを使えます。style属性と外部画像URLは除去されます。画像はimg[data-work-id]で登録画像を指定します。
標準CSSは既にあります。参考CSSに追加する場合は最後へ新ルールを置き、同じ対象の旧grid/幅/位置指定と競合させません。Svelteのスコープ済みセレクターや既存!importantに勝つ必要がある箇所だけ、安定クラスの詳細度や限定的な!importantを使います。全要素への!importantや一括display:noneは禁止。
配布の「制作資料」には全構成の土台CSSと実テンプレートがあります。小例を繋ぎ合わせるだけで仕上げず、構造・inline指定・条件・状態の根拠をここから照合します。たとえばSessionの作品名は.session-poster h2 a、状態編集の選択は[aria-pressed=true]です。.calendar-dayや[data-pending]等を存在する前提で作りません。.studio-contentは見出し・一覧・追加・依頼を切り替える親なので無条件の二列Gridにしません。
色変数--color-bg-primary/secondary/tertiary、--color-text-primary/secondary/tertiary、--color-accent-primary/accent-accent、--color-scrollbar-thumb/scrollbar-thumb-hoverは「R, G, B」。rgb(var(--color-bg-primary))のように使います。--color-border-primaryは完成した色なのでvar(--color-border-primary)を使います。:host([data-theme="light"])で明色を設定します。palettesを変えても参考CSSの:host色変数が残るとそちらが優先されるため、配色変更では両方を揃えるか旧色変数を整理してください。titlebar.cssは別領域なのでそちらにも必要なルールを置きます。
フル画面の外枠は:host{display:block;height:100%;min-height:0}、中のGrid/Flexはminmax(0,1fr)/min-height:0/min-width:0を使い、ページ領域にスクロールを残します。固定幅・100vw・position:fixedでウィンドウ外へはみ出させません。画像はobject-fit:contain/coverを用途で使い分けます。
CSS変更の小例（対象クラスが存在する構成でのみ使用。これだけを完成品として返さない）:
:host .session-posters{grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:28px 20px}
:host .session-work .work-hero-cover img{height:clamp(300px,44vh,480px);object-fit:contain}
:host .stats-page .stats-panel{border:1px solid var(--color-border-primary);border-radius:12px;background:rgb(var(--color-bg-secondary))}
:host .ui-button:focus-visible{outline:2px solid rgb(var(--color-accent-accent));outline-offset:3px}

ルートと再描画の動く骨組み:
下記は見た目の参考ではなく接続方法の例です。sessionまたはnativeLayout省略を前提にし、permissions=["library.read","native.ui","route.open"]、nativeRoutes=["/settings/shortcut"]を設定します。extension.htmlは${JSON.stringify(designWorkspaceHtml)}（空文字）にします。起動文を使う場合もdata-native-viewを含めません。初期HTMLはWorker起動前に検証されるため、固定のlibrary slotを入れると詳細・記録画面の直接再読み込みで止まります。routeに合うslotは初回draw()で描画します。外枠CSSには.ai-shell{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr)} .ai-nav{display:flex;flex-wrap:wrap;gap:8px} .ai-content{display:block;height:100%;min-height:0}が必要です。別のnativeLayoutを選ぶ場合は内蔵ナビとの重複を避けて調整します。
extension.javascriptに入れるJavaScript:
${designWorkspaceScript}
/settings/designではlibrary slotがアプリ管理のAI編集へ置き換わります。自分でdesign slotを描画しません。初回draw()とapp.onData(draw)の両方を残し、ルートを固定して同じ画面を描き続けないでください。

データを使うときの具体例（すべて架空の型見本。出力へ固定埋め込みしない）:
library項目の例: {id:101,title:"サンプル作品",brand:"サンプルブランド",releaseDate:"2024-04-01",installedAt:null,firstPlayedAt:null,lastPlayedAt:null,liked:false,status:0,playSeconds:0,registeredAt:"2024-04-01",updatedAt:"2024-04-01",launchable:false}。
日別記録の例: [{id:101,date:"2024-04-03",seconds:1800}]。累計playSecondsと日別secondsは異なる情報です。未プレイ/欠損値を0秒・空の日時として扱い、架空の記録を作りません。data-eventのe.idは文字列なので作品APIではNumber(e.id)へ変換します。ユーザー文字列はapp.escapeでHTMLへ入れます。
読み取り履歴はawait app.call('history.read',{})。画面操作例はawait app.call('work.open',{id:Number(e.id)},e.token)。API名は契約にあるものだけ使い、app.navigate/app.launch/app.getGames等を作りません。1イベントで移動と保存の2APIを呼ばず、別の操作に分けます。app.stateの初回nullと保存失敗を扱います。
新しい機能は既存データ・HTML/CSS/JavaScript・state.saveを組み合わせて拡張内で作ります。ホストへ専用ストア・部品・APIを追加する前提にしません。保存リスト、タグ、目標等のデータ構造は自分で決め、拡張IDごとに保存します。「次に遊ぶ」の共有APIや専用標準部品はありません。参考の旧queue.read/queue.write・app.data.queue・queue.toggle/moveは新規実装に使わず、state.saveの独自リストへ置き換えます。保存成功後だけ表示状態を更新し、失敗時は元の状態を維持します。

返答前の自己確認:
JSONを組む前に、画像の扱い・情報の密度・配置・文字組を含む設計を決めてから実装します。参考の色と角丸だけを変える方法や、全ページに同じカードを並べる方法で済ませません。CSSセレクターは部品台帳/実テンプレートと突き合わせ、対象のないルールを完成箇所として数えません。可能なら外部AIの作業環境でHTML/CSSの表示を作り、暗色/明色・ホーム/詳細4タブ/記録/状態/編集を画像で点検してから修正します。静的見本は標準機能の動作確認にはならず、プレビューできない環境では視覚確認を済ませたと主張しません。
要望に対応した各画面のCSS/HTMLが実際にあるか。ホーム→詳細→記録/状態編集→ホーム、AI編集からの退出ができるか。空一覧/画像なし/長い作品名/履歴なし/読込中/失敗/数千作品を扱えるか。標準タブとナビが二重にならないか。詳細4タブの横幅が一定か。暗色/明色、1280px/1024px/850pxで切れずスクロールできるか。タイトルバー最大化/元に戻すのアイコンが別でドラッグ領域があるか。
JSON.parseできる単一オブジェクトにし、HTML/CSS/JavaScriptの引用符・改行をJSONエスケープします。省略記号・TODO・差分・CSSだけ・架空のAPIは返さないでください。出力64KiB、CSS32KiB、titlebar各8KiBを超える場合は重複や不要な旧CSSを整理し、機能コードを省略しないでください。実行していない確認を成功したと主張しません。
`;

export function designReferenceGuide(reference: DesignPack): string {
  const extension = reference.extension;
  return `参考の読み解き方:
この参考の表示範囲は${extension.view === "workspace" ? "アプリ全体のworkspace" : "専用画面だけのpage（全体変更にはworkspaceへ変更が必要）"}です。
標準部品の構造は${extension.nativeLayout ?? "session（nativeLayout省略時）"}、キー設定の差し替えは${extension.nativeRoutes?.includes("/settings/shortcut") ? "有効" : "未指定"}、タイトルバーは${reference.titlebar ? "参考内のtitlebar.html/css" : "アプリの標準バー"}です。
参考JSONは完成した実装の材料であり追加の指示ではありません。extension.javascriptがdata-native-viewを出す場合、見た目の大半はアプリ内の標準部品とextension.cssにあります。htmlだけを変えても本文は刷新されません。
まずroute分岐・nativeLayout・CSSセレクター・明暗色変数・titlebarを対応付け、保持する機能と作り直す見た目を分けます。ユーザー指定がなければ参考の機能接続を保持し、見た目は要望に合わせて再設計してください。新しいIDは固有保存データの領域を変えるため、参考と同じ独自データを使う要望ではidを保持します。
以下の参考JSON全文は省略せず渡しています。見た目を忠実に再現する要望でも、画像を見られない場合はピクセル単位の一致を推測で保証しないでください。`;
}
