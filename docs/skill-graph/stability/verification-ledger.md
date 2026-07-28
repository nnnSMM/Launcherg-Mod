---
id: stability-verification-ledger
title: Stability Verification Ledger
type: log
status: active
updated: 2026-07-28
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-risk-map
  - quality-gates
  - stability-session-20260718
  - stability-session-20260728-persistence
  - stability-session-20260728-async-pressure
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

### 2026-07-28 — code `660b633`

- Branch: `codex/stability-no-behavior-change`
- Frontend: 68 files / 434 tests passed。
- Shuffle: seed `42728` と `927164` は各68 files / 434 tests passed。
- Rust: 226 tests passed、`cargo check`、全target Clippy passed。
- Frontend gates: Svelte check 0 errors / 0 warnings、ESLint、production build passed。
- Graph: 更新後の32 Markdown files passed。
- Diff: `git diff --check` passed。
- Migration: fresh V1〜V16、同DB再実行0件、legacy V9履歴からV10〜V16を自動確認。
- Review: 補助画面、Work、通知、Pause/Trayは独立レビューで未解決P1/P2/P3なし。永続化の先行レビューでP2 4件・P3 4件を検出して全件修正したが、修正後の独立最終再レビューは実行枠制限で未完了。
- Manual gap: Windows実機の黒画面再発、長時間WebView2/GPU working set、実トレイevent順序、電源断／AV file lock、live IPC切断は未確認。
- Details: [[stability-session-20260728-async-pressure]]、[[stability-session-20260728-persistence]]、[[stability-black-screen-investigation]]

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
- `npm run test:stability -- --sequence.seed=<seed>` を異なる2 seed
- `git diff --check <round-base>..HEAD`

Windows手動QAを実行できない場合は、対象項目を「未確認」として残し、自動テストへ読み替えません。追加ラウンドの結果は日付とHEADを付けてこのノートへ追記します。
