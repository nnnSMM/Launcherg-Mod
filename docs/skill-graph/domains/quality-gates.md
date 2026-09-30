---
id: quality-gates
title: Quality Gates
type: workflow
status: active
updated: 2026-09-30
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
