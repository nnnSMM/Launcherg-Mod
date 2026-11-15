import areas from "./designChecklistCatalog.json";
import components from "./designAuthoringAssets/checklist-inventory.json";
import exclusions from "./designChecklistExclusions.json";

export const designChecklist = {
  version: 1,
  completionRule: "各対象のチェックと部品一覧を照合し、未着手・実装済み・静的確認済み・実画面確認済み・対象外を区別する。対象外には理由、実画面未確認には確認手順を残す。対象内の未着手行を埋めてから返す。チェック結果は作業台帳に保持し、完成JSONに独自キーを追加しない。静的検査成功だけで見た目と操作の合格にしない。",
  axes: [
    "ライト/ダークは背景色だけでなく画像フィルター、グラデーション、文字、枠線、選択状態、入力、スクロール、タイトルバーまで一組で確認。希望色とコントラスト4.5以上を両立。",
    "幅1280/1024/850px、狭幅640px、サイドバー開閉、最大化/復元、OS表示倍率で見切れ・重なり・最後の項目への到達を確認。",
    "通常・hover・focus-visible・active・selected・disabled・開/閉・処理中・成功・失敗/再試行。存在しない状態は理由付き対象外とする。",
    "空/1件/多数、画像なし/縦長/横長、長い作品名/説明、日本語IME、履歴なし、遅延読込、欠損値を確認。",
    "初期表示だけでなく遅延追加・再描画・ルート往復・タブ切替・デザイン交換・停止/復旧・再起動を確認。",
    "Light DOM・生成Shadow DOM・標準部品Shadow DOM・body上のメニュー/モーダル・別窓・スマホを区別。CSSが届かない所を装飾済みとしない。",
    "クリック・キーボード/Tab/Escape・フォーカス復帰・スクロール・必要箇所のタッチ/ゲームパッドを確認。動きを減らす設定にも対応。",
    "作品編集/起動・メモ/画像/設定の保存を保持し、保存失敗で元の値と下書きを失わない。実データを資料や生成JSONへ埋め込まない。",
  ],
  areas,
  components,
  exclusions,
};
