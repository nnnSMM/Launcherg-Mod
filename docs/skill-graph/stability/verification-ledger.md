---
id: stability-verification-ledger
title: Stability Verification Ledger
type: log
status: active
updated: 2026-07-24
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-risk-map
  - quality-gates
  - stability-session-20260718
---

# Stability Verification Ledger

検証結果は「成功したコマンド」だけでなく、対象HEAD、未実施の手動確認、既知の基準線との差分を一緒に残します。

## Verified Heads

### 2026-07-18 — `6f8ecc1`

- Branch: `codex/stability-no-behavior-change`
- Vitest: 47 files / 259 tests passed。
- Rust: 95 tests passed、`cargo check`、全target Clippy passed。
- Frontend: Svelte check 0 errors / 0 warnings、ESLint passed、production build passed。
- Graph: 23 Markdown files passed。
- Independent review: 未解決P1/P2なし。
- Exception: repository全体の `cargo fmt --check` は変更前から存在する書式差分で失敗。変更Rustファイル単位のrustfmt checkは成功。
- Manual gap: Windows実機でのPause overlay、foreground復元、D3D captureは未実施。
- Details: [[stability-session-20260718]]

## Full Gate

安定化ラウンドの統合HEADでは、変更範囲にかかわらず次を完了条件にします。

- `npm run test:run`
- `npm run check`
- `npm run lint`
- `npm run build`
- `npm run graph:check`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `cargo check --manifest-path src-tauri/Cargo.toml`
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
- `git diff --check <round-base>..HEAD`

Windows手動QAを実行できない場合は、対象項目を「未確認」として残し、自動テストへ読み替えません。追加ラウンドの結果は日付とHEADを付けてこのノートへ追記します。

