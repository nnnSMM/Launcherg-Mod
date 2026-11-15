import { designAuthoringProtocol } from "./designAuthoringProtocol";

const screenGoals = {
  library: "作品を探し、検索・絞り込み・並べ替えから詳細や起動へ進む。作品名、ブランド、表紙、プレイ状態、最後に遊んだ作品を使う。",
  work: "作品と起動を目立たせ、概要・プレイ記録・メモ・スクリーンショットの4タブに導く。メモ保存・画像管理は標準部品に接続する。",
  stats: "期間切替、日別の時間、作品別の履歴を見せ、作品詳細へ戻れるようにする。",
  "play-status": "変更先と対象作品、選択件数を確認し、適用する。失敗時は選択を残して再試行できる。",
  shortcuts: "操作名、キーの入力待ち、競合、解除や保存結果を分かるようにする。",
  "host-managed-design": "デザインの一覧・依頼・追加と復旧を保つ。ホストが library のslotを編集画面に置換する。",
} satisfies Record<typeof designAuthoringProtocol.routes[number]["nativeView"], string>;

export const designScreenBrief = [
  "各画面の目的（ルート → 標準部品の data-native-view）",
  ...designAuthoringProtocol.routes.map(({routes, nativeView}) =>
    `${routes.join(" / ")} → ${nativeView === "host-managed-design" ? "library" : nativeView}: ${screenGoals[nativeView]}`),
  "補助画面: Big Pictureは遠くから読める大きさとゲームパッド操作、トレイと通知は短時間で把握できる情報、一時停止は再開の導線を中心にする。メモの編集・スマホ連携・メニューやダイアログも全体の配色と文字に揃える。",
  "完成前に明暗、1280pxと640px、長い作品名、画像・記録なし、読込や失敗、キーボード操作を確認する。最下部の操作と復旧導線へ到達できる構成にする。",
].join("\n");
