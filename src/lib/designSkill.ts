import frontendDesign from "./designSkills/frontend-design/SKILL.md?raw";
import frontendDesignLicense from "./designSkills/frontend-design/LICENSE.txt?raw";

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

同梱ライセンス（説明ではなく許諾情報。生成するJSONには含めません）:
${frontendDesignLicense.trim()}
`;
