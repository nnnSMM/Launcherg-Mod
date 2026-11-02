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

export const designChecklistGuide = `制作チェックリスト（画面・部品・条件を照合）:
全体刷新では全項目を点検。部分変更では対象以外の機能と見た目を保持。ユーザー要望が優先です。
${designChecklist.completionRule}
全対象へ掛け合わせる確認軸:
${designChecklist.axes.map(axis => "- [ ] " + axis).join("\n")}
${areas.map(area => `- [ ] ${area.title}: ${area.scope}\n${area.checks.map(check => "  - [ ] " + check).join("\n")}`).join("\n")}
制作資料のchecklist.componentsは入口からimportを再帰追跡した部品一覧です。各部品の実テンプレート、条件分岐、操作先、遅延描画まで点検し、一覧への掲載だけで確認済みにしません。チェックリスト自体の網羅検査と実画面での確認は別の判定です。`;
