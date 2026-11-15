import { DESIGN_SURFACES, NATIVE_LAYOUTS } from "./designPackCore";
import { EXTENSION_NAVIGATION_ROUTES } from "./extensionApi";

export const extensionAuthoringContract = `
extension={id:英小文字始まりの3〜40字の英小文字/数字/ハイフン,view:"workspace"|"page",permissions:必要権限だけの配列,html:初期HTML,css:CSS,javascript:JavaScript,nativeRoutes?:["/settings/shortcut"],nativeLayout?:${NATIVE_LAYOUTS.map(layout => JSON.stringify(layout)).join("|")}}。
任意のsurfaces={${DESIGN_SURFACES.map(surface => `${surface}?:CSS`).join(",")}}で別画面の見た目と配置を指定できます。各CSSは8KiB以内。memoは[data-design-memo]内、portalsは.glass-menu-surface・[data-design-dialog]・.toastify内、tooltipは説明の箱と子要素、それ以外は対象画面の#app内に作用します。操作は標準機能が実行します。@media/@supports/@container以外の@規則と外部リソースは使用できません。
workspaceはナビ・一覧(/と/demo)・作品詳細(/works/:id)・記録(/stats)・状態編集(/settings/play-status)・専用拡張画面(/extensions/current)を置き換えます。nativeRoutesに指定したキー設定も置き換えます。指定しない設定・既存メモ・その他の画面は標準機能を表示します。デザイン編集(/settings/design)でもworkspaceの外枠ナビを維持し、標準部品slotをホストが編集画面に置き換えます。編集処理・入力JSON・メモ・イベントはWorkerへ渡りません。編集の失敗後も入力中の内容を保持します。pageはAI拡張画面のみ。部品やレイアウトを既定の選択肢から選ぶ必要はありません。
パック直下のtitlebar={html:任意のタイトルバーHTML,css:タイトルバー専用CSS}でタイトルバー全体もコードで実装できます。HTML/CSS各8KiB以内。通常画面とは別のShadow DOMに描画するため:hostから始め、配置・高さ・文字・アイコン・ボタンを自由に作れます。ボタンにdata-titlebar-action="sidebar|back|forward|home|add|shortcuts|companion|big-picture|theme|stats|play-status|help|update|design|standard|minimize|maximize|close"を付けるとアプリが実操作を処理します。固定の部品を選ぶ方式ではなく、任意HTML/SVGで操作ボタンを自作してください。design/minimize/maximize/closeの4ボタンは必須。updateは任意で、更新がある時だけ表示し更新画面を開きます。省略時はdesignの直前に標準ボタンを補います。CSSで[data-titlebar-action="update"]を装飾できます。タイトルバー全体の余白・ロゴでウィンドウを移動でき、ボタン・リンク・入力部品は移動対象から除外します。data-titlebar-dragは互換用の移動領域として少なくとも1つ配置してください。各操作は1つまで。button以外に操作属性を付けることはできません。戻る/進むの可否とmaximizeのaria-pressed・操作名はアプリが更新します。maximizeボタン内にdata-titlebar-state="normal"と"maximized"を付けた任意SVG/要素を配置すると、実際のウィンドウ状態に合う方だけ表示します。themeボタン内はdata-titlebar-state="dark"と"light"で現在テーマのアイコンを切り替え、操作名も次のテーマに合わせます。ホストのdata-window-state="normal|maximized"もCSSで利用できます。ホストのdata-theme="dark|light"で明暗CSSを切り替えられ、img[data-titlebar-icon]でアプリアイコンを表示できます。heightはCSSで設定し、表示枠は36〜120px。CSSの外部リソース/エスケープ/importは禁止です。titlebar未指定のworkspaceは重複ナビを省いた標準バーに戻ります。デザイン編集でもタイトルバー・配色を保持し、extension.cssをホストの編集部品にも適用します。安定クラスdesign-studio/studio-content/studio-panel/studio-steps/desktop-tabs等で編集の見た目も変更できます。編集の処理・入力・JSONはWorkerへ渡しません。Ctrl+Shift+Dでデザインを解除した標準編集へ一時復旧し、タブから退出すると選択中のデザインへ戻れます。JSON読込後の適用・保存はアプリ側で一度に処理し、プレビューや使用中の告知バーは表示しません。
これまでの構成を参考にできます: Glass=半透明の大型カード、Gallery=大型画像の展示、Atelier=読書机と棚、Orbit=縦ナビ/写真ステージ/線形リスト、Index=選択机/二列目録/下部ナビ、Session=表紙一覧/常設起動バー。同梱サンプルはOrbitとFolioです。FolioはAtelierのホームと外枠、Sessionの固定幅詳細、月カレンダー中心のプレイ記録、右側操作パネルの状態編集を組み合わせた追加サンプルです。nativeLayoutは標準画面部品を使う場合の任意指定で、各案の元の作品一覧・詳細・ナビ・目録・タブ配置を再利用します。省略時は従来のSession標準部品です。ナビのあるnativeLayoutを使う際は外枠に同じナビを重複させないでください。配色・細部は引き続きextension.css/titlebarで変更できます。標準部品を使わず自由なHTML/APIで独自UIを実装することもできます。
JavaScriptはDOMのない隔離Workerで動きます。初期コードでawaitを使用できます。document/window/localStorage/Tauri/ネットワーク/import/外部ライブラリは使えません。以下のapp APIを使います。独自の計算・絞込・UI・目標・タグ・保存リスト等を実装できます。
app.data={route,theme:"dark"|"light",loading,error,library}。起動時に利用できます。
library.read権限:libraryに全登録作品の{id,title,brand,releaseDate,installedAt,firstPlayedAt,lastPlayedAt,liked:boolean,status:0未プレイ/1プレイ中/2クリア/3中断/4旧中断,playSeconds,registeredAt,updatedAt,launchable:boolean}。権限なしは空配列。ファイルパス・既存メモは渡しません。
app.stateはこの拡張id固有の保存済みJSON（初回null）。独自リスト/目標/タグ/メモ等に使えます。既存DBは変えません。
app.escape(value)で作品名・入力をHTMLエスケープ。
app.render(html,optionalCss)でHTML全体を描画。任意の安全なHTML・inline SVG・CSS grid/flex/メディアクエリ/動的CSSに対応。HTMLはサニタイズ、style属性/script/form/外部URLは除去。CSSは@media/@supports/@container/@keyframes/@layer対応、@import/url()/image-set()/エスケープは不可。画像は<img data-work-id="作品ID" alt="...">。ホストが登録画像を表示します。HTML64KB、CSS合計32KB以内。
作品一覧・状態編集・保存リストなどはページ分割し、作品数が多くても描画上限を超えないようにします。一括状態編集の選択は100件以内に制限するか、超過時は理由を表示して適用を無効にします。
任意のHTMLで全画面を実装するほか、既存機能を完全に残す標準画面部品を配置できます(native.uiとlibrary.read)。1画面に1つの空要素<div data-native-view="library|work|stats|play-status|shortcuts"></div>を配置。現在のrouteに合う種類だけ許可:一覧=library、登録済み作品詳細=work、記録=stats、状態編集=play-status、キー設定=shortcuts。shortcutsを使う場合だけnativeRoutesに/settings/shortcutを追加します。デザイン編集routeではこのslotをホストが編集部品に置き換えます。Workerはslotを描画しても編集用の入力JSON・メモ・イベントや編集処理を受け取りません。部品内の操作は標準機能が処理し、Workerへ入力・メモ・パス・設定は渡りません。HTMLで部品の位置とサイズ、CSSで安定クラス(session-library/session-posters/session-player/session-work/work-information/stats-shell/session-stats-summary/session-bulk/shortcut-settings等)の見た目を指定できます。部品の利用は任意です。外部AIが標準部品の内部HTML・処理を変更することはできません。独自構成が必要なら上記データ/APIで実装してください。
操作部品にdata-event="自由なイベント名"と必要ならdata-id="値"を付けます。
app.onEvent(async e=>{...})に{type:"click"|"change"|"input",name,id:string,value:string,checked:boolean,token}が来ます。input/select/textareaはchange、input/textareaにdata-liveを付けた場合のみ入力中のinputも届きます。日本語の変換中はinputを送らず、確定後に送ります。onclickやDOMイベント登録は使いません。
app.onData(()=>{...})でroute/theme/library/loadingの更新時に再描画。初回描画は自分で実行。入力値をJS変数に保持し、不要な再描画を避けます。
await app.call(method,args,e.token)で操作。書込/起動/移動はユーザー操作1回につき1API、5秒以内（同じtokenを再利用しない）。読み取りはtoken不要。APIエラーをcatchし画面へ表示。自動起動・自動状態編集は不可。
API（括弧内は必要権限）:
history.read({}) → [{id,date,seconds}] 日別プレイ記録(history.read)
work.open({id}) → /works/:idへ移動(work.open)
route.open({route:${EXTENSION_NAVIGATION_ROUTES.map(route => JSON.stringify(route)).join("|")}}) → アプリ内移動(route.open)。workspaceはapp.data.routeから自分で各画面を描画。
help.open({}) → アプリの使い方ページを開く(route.open)。URLはアプリ側で固定。
game.launch({id}) → 既存起動経路から起動(game.launch)。launchable=falseは無効化。
library.update({ids:[登録ID1〜100件],status?:0|1|2|3,liked?:boolean}) → 状態/お気に入り更新(library.write)。対象を明示して操作し、成功・失敗を表示。
state.save(任意JSON64KB以内) → 拡張固有データ保存(state.write)。成功後に自分の状態も更新。
任意ファイル/SQL/削除/ネットワークは提供しません。適用した画面の操作は実データに反映され、デザインを戻しても操作内容は戻りません。
追加機能はこの汎用APIとHTML/CSS/JavaScriptの組み合わせで拡張内に実装します。ホストに新しい専用API・ストア・部品を要求する前提にはしません。保存JSONのキーは自由に決められ、リスト・タグ・目標等を同時に保持できます。state.saveは保存JSON全体を置き換えるので、変更しないキーは保持してください。イベントのasync処理は自動で直列化されません。すべての保存操作に共通の保存中ガードを設け、完了前の追加操作を無効化・案内し、finallyで解除してください。専用のqueue API・共有の次に遊ぶ情報はありません。
例:let saved=app.state&&typeof app.state==='object'&&!Array.isArray(app.state)?app.state:{};let saving=false;app.onEvent(async e=>{if(e.type==='click'&&e.name==='add-to-list'){if(saving){app.render('<p>保存中です。完了後にもう一度操作してください。</p>');return;}saving=true;try{const list=Array.isArray(saved.list)?saved.list:[];const next={...saved,list:[...new Set([...list,Number(e.id)])]};await app.call('state.save',next,e.token);saved=next;/* 自分の描画関数で一覧を更新 */}catch(error){app.render('<p>'+app.escape(error.message)+'</p>');}finally{saving=false;}}});
`;
