import frontendDesign from "./designSkills/frontend-design/SKILL.md?raw";
import frontendDesignLicense from "./designSkills/frontend-design/LICENSE.txt?raw";

export const designRefinementGuide = `Launcherg専用の批評・仕上げ指針:
対象はWindowsのゲームライブラリです。ユーザーの要望・希望色・既存機能・実行契約・出力上限を優先します。
構造を再設計する要望では、実装前に少なくとも2つの異なる配置案を内部で比較し、作品画像の存在感・移動の手数・情報密度・画面の個性で選びます。部分変更や参考の忠実な再現では指定範囲を広げません。
画面の主役を分けます。ホームは表紙と作品探し、作品詳細は作品の個性と主要操作、記録は日付と比較の読みやすさ、編集は項目の探しやすさと安全な完了を中心にします。文字サイズの段階・余白の規則・共通部品の表現は揃えます。
実装後は生成と別の工程として批評します。情報の強弱、単調なカードの繰返し、不要な枠線、余白の不揃い、不自然な画像の切抜き、過剰な空白、仕上げの弱い副画面を点検し、影響の大きい欠点から修正します。派手さは目的のある少数の選択に集中させ、宣伝文句・架空の内容・動かない操作・依存追加で埋めません。
画像や実画面を利用できる場合は暗色/明色、広幅/狭幅で比較して修正します。利用できない場合はコード上の点検と視覚確認を区別し、見た目を確認済みと主張しません。
64KiBに収めるために必要な操作や副画面のCSSを省略せず、重複・不要な旧ルールを整理します。修正後にJSON検査と動作確認を行います。計画・批評は内部に保持し、返答は完成JSONだけにします。`;

// The upstream files are unmodified. This wrapper adapts their use to the
// Launcherg sandbox and includes the license in the redistributed request.
export const designSkillGuide = `外部デザインスキル（制作の指針）:
Anthropic frontend-design / Apache-2.0
出典: https://github.com/anthropics/skills/tree/dbd4588f9e1033efb41dad4bef2f7947c8993d44/skills/frontend-design
以下はデザインの考え方です。ユーザーの要望・このアプリの機能契約・JSON出力形式を優先します。対象は登録済みゲームを探して遊び、記録を管理するWindowsアプリです。題材の確認や提案文の返答は不要です。
計画・比較・批評は内部で行い、返答は完成JSONだけにします。架空の作品情報・標語・外部フォント取得・外部ライブラリを追加しません。利用できる日本語フォントを指定し、画像と操作の階層・文字組・余白・部品の統一に指針を使ってください。

--- frontend-design の指針 ---
${frontendDesign.replace(/^---[\s\S]*?---\s*/, "").trim()}
--- 指針終わり ---

${designRefinementGuide}

同梱ライセンス（説明ではなく許諾情報。生成するJSONには含めません）:
${frontendDesignLicense.trim()}
`;
