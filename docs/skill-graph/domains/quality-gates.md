---
id: quality-gates
title: Quality Gates
type: workflow
status: active
updated: 2026-11-02
links:
  - launcherg-improvement-moc
  - architecture-map
  - known-risks
  - stability-branch-moc
  - review-and-commit
---

# Quality Gates

変更の種類に応じて必要な検証を選びます。すべてを毎回実行するのではなく、壊れる範囲に合わせます。

## 常用コマンド

- Skill Graphを編集した時: `npm run graph:check`
- TypeScript/Svelteを触った時: `npm run check`
- フロントエンドロジックや既存テスト対象を触った時: `npm run test:run`
- 画面・部品・import・ルート・AIデザイン契約を変えた時: `node script/build-design-authoring.mjs`で部品資料を更新し、`npm run design:check`で台帳の網羅を確認する。新しい画面はチェック分類へ、未接続部品は理由付き除外へ登録する。静的検査で実画面の完成を代替しない。
- Rust/Tauriを触った時: `cargo check --manifest-path src-tauri/Cargo.toml`
- リリース影響がある時: `npm run build`

## 安定化ブランチのフルゲート

- 統合HEADの標準ゲート: `npm run stability:check`
- 順序・worker競合の追加検査: `npm run test:stability`
- ラウンド差分の空白検査: `git diff --check <round-base>..HEAD`
- `test:stability` は少なくとも2つのseedで実行し、seedを [[stability-verification-ledger]] に残す。
- timeout・再試行・画面破棄を触った時は、UIの最新値だけでなく、実IPC/workerの最大同時数、敗者の後段開始、destroy後の状態更新を検査する。
- migration追加時はfresh DB、同じDBへの再実行、既存migration履歴からの継続をRustテストで固定する。
- repository全体の `cargo fmt --check` が既知の基準線差分で失敗する間は、失敗を隠さず、変更Rustファイルのrustfmt結果と基準線由来である証拠を分けて残す。

## 手動確認が必要な領域

ウィンドウ・上部タブの過去不具合は `npm run test:window-tabs` で回帰確認する。実TitleBar/GeneratedTitlebar、タブ部品とストア、Big Picture、汎用の全画面所有権、Rustの通常ウィンドウ状態を検証する。Defaultと8サンプル、最大化中のデザイン交換、保存待ちの最小化/閉じる、余白と操作ボタンのドラッグ判定、幅・隙間・枠線が異なるタブの左右補正、連続クリックと画面再生成を含む。

DOM寸法・trusted入力・OS操作はテスト境界で再現する。RustではBig Picture終了→手動サイズ変更→最小化時の状態保存→再起動、および複数回の全画面復元を検査する。実WebView2のリサイズ・フォーカス・マルチモニター到達性は自動テストだけで保証せず、Tauri実機で確認する。この限定コマンドは全体テストやApp/AI編集画面の統合テストを置き換えない。

横スクロール部品も同じコマンドで検査する。Light DOM/Shadow DOMで、ホバーしたタブの選択→ホスト再挿入→本文のホイールが取り消されないこと、別の列を動かさないこと、はみ出しなし・横入力・ズーム・処理済み入力・終了後の入力を含む。実際のスクロール量はブラウザー/Tauriで別途確認する。

- トレイの右クリック、左クリック、ダブルクリック挙動。
- グローバルショートカット登録、解除、一時停止。
- スクリーンショット別ウィンドウの初期表示、再利用、閉じる挙動。
- ゲーム登録時の `.exe`、`.lnk`、ドラッグアンドドロップ、フォルダスキャン。
- 既存SQLiteデータを持つユーザーのマイグレーション。
- ゲーム詳細を繰り返し切り替えた時のWebViewメモリと背景描画。
- SkyWay再接続、スマホWake Lock、sidecar timeout、D3D captureの実機挙動。

## 完了報告の基準

変更作業は [[review-and-commit]] に従い、独立レビュー、指摘修正、検証、目的別のローカルコミットまでを既定の完了条件にします。ユーザーが未コミットやレビューのみを指定した場合は、その指示を優先します。

コミットID、レビュー方式と結果、実行した検証、実行しなかった検証、残リスク、残る差分を報告します。特にWindows実機確認が必要な変更では、コマンドが通っても完了証拠は限定的だと明示します。
