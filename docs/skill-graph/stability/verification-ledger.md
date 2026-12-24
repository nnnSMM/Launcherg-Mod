---
id: stability-verification-ledger
title: Stability Verification Ledger
type: log
status: active
updated: 2026-12-24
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

### 2026-08-01 — thumbnail 404 registration fix

- Branch: `codex/manual-add-toast-navigation`、base `eb686c0`上の検証済み作業ツリー。
- Reproduction evidence: 対象`.lnk`と解決先EXEは実在。Steam App ID `4800570`をmanifestから検出し、旧Steam CDN画像4候補がすべてHTTP 404であることを確認。アプリログの`thumbnail request returned 404 Not Found`とDB rollback結果も一致。App Details APIの`basic`応答と返却されたハッシュ付き`header_image`はともにHTTP 200、画像Content-Typeは`image/jpeg`だった。
- Frontend: 70 files / 437 tests passed。Svelte check 0 errors / 0 warnings、ESLint、production build passed。
- Shuffle: seed `20260801`と`20365530`は各70 files / 437 tests passed。
- Rust: 233 tests passed、`cargo check`、全target Clippy passed。App Detailsの動的App ID応答と画像欠落、サムネイル404の非致命化、アイコン失敗時の従来失敗境界、寸法保存失敗境界を回帰テストで固定。
- Graph: 記録更新後も32 Markdown files passed。
- Package: updater生成を無効化したローカル設定で`tauri build --bundles msi,nsis` passed。v0.3.3のMSI、NSIS、release EXEを生成。通常設定のupdater ZIP生成までは成功したが、ローカルに`TAURI_SIGNING_PRIVATE_KEY`がないため署名は未実施。
- Diff: `git diff --check` passed。全体`cargo fmt --check`は今回の変更外にある既存整形差分のため未通過だが、変更箇所へ新たな差分は報告されなかった。
- Manual gap: 修正版アプリで対象`.lnk`とErogameScape ID `40942`を再登録し、フォールバック画像表示とゲーム起動を確認する実機QAは未実施。
- Links: [[decision-log]], [[known-risks]], [[quality-gates]]

### 2026-12-12 — `e545812e` から `c4fc4413` までの高速化

- 検証対象は上記の実装と開始時から作業ツリーにあった差分。既存差分はコミット対象から分離した。
- `npm run stability:check` 成功。型検査、ESLint、Vitest 146ファイル・1,068件、グラフ、ビルド、Rust の check とテスト278件、Clippy を確認。実環境が必要な9件は既定で除外。ビルド時に500 kB超のチャンク警告あり。
- `npm run test:stability` は seed `12122026`、`471204` ともに1,068件合格。`design:check` は4件、`test:window-tabs` はフロント129件・Rust 8件合格。
- Chrome のモック環境でライト・ダーク各19シナリオを新旧両方で確認。一括保存後の通知が次の適用操作に一時的に重なる挙動は双方で再現。実WebView2、実ユーザーのDB、Steam・DMMからの実ゲーム起動は未確認。
- `cargo fmt --check` は既存の整形差分で未通過。変更した `distance.rs` は通過。`file.rs` の整形候補48箇所は追加・削除行ともに開始時と一致。
- 独立レビューで修正が必要な指摘なし。判断は [[decision-log]] に記録。

### 2026-12-15 — 0.7.0 候補 `386335a6`

- 他作業の未コミット差分を除いた検証用コピーで `check-release-readiness.ps1 -RunGates` を実行。20件合格、失敗なし。警告は `main` 統合前の1件。タグ候補 `20261215` は検査時点で未使用。
- `npm run stability:check` と `npm run test:stability`（seed `20261215`、`20365944`）が成功。Vitest は149ファイル・1,113件。Rust は282件合格、実環境が必要な9件は除外。Windows のサンドボックス内で一時ファイルの移動に失敗した19件は通常の一時フォルダーで再実行して合格。
- Windows の新規取得時に改行の差で失敗した9件は、同梱素材の LF 固定後に関連89件と全体で再確認した。[[decision-log]] を参照。デモビルドと前回タグからの `git diff --check` も成功。本体ビルドに500 kB超のチャンク警告あり。
- サンプルデータで V16 から V17 への更新と再実行を確認。ダミーの配布物で版ごとの本文選択、更新情報の生成と照合を確認。実データの移行、Steam・DMM の実ゲーム起動、スマホ実機の連携、署名付き配布物と実際の自動更新は未確認。

### 2026-12-19 — 0.7.2 候補の実装 `ee5a6a2a`

- 0.7.1 のタグ `20261219` は公開済みのため、0.7.2 は次の空きタグ `20261220`（更新用の内部版 `26.12.20`）を使う。署名鍵と更新先は維持する。
- フロントエンドは155ファイル・1,186件、Rust は324件合格、実環境などを要する10件は除外。型検査、ESLint、ビルド、Clippy、ウィンドウとタブの回帰検査を確認。公開前検査のシャッフル用 seed は `20261220` と `20365949`。
- ヘッドレスChromeでダミー1万作品のビッグピクチャーを3画面幅で確認。ダミー2,000作品で画面生成から初回レイアウトまでを5回ずつ測り、中央値は98.4msから3.1msに短縮。アプリ全体の起動時間や画像取得は計測に含めていない。
- 検証用コピーは親に同名の `src/test/setup.ts` がない場所に置く。`9226627b` では通常の検査と seed `20365949` が成功し、seed `20261220` でトレイの表示待ちが失敗した。トレイを初めてコンパイルする時間を表示待ちの判定から分離し、実際の部品を表示する検査と読み込み失敗時の検査を維持する。
- 実WebView2、利用者のDB、実ゲームでの撮影・起動、インストールを伴う自動更新は未確認。

### 2026-12-19 — 0.7.3 候補の実装 `0399a481`

- GitHub の最新正式版は 0.7.1（`20261219`）、0.7.2（`20261220`）はプレリリース。どちらからも更新できるよう、0.7.3 は次の空きタグ `20261221`（内部版 `26.12.21`）を使う。署名鍵と更新先は維持する。
- 更新元の表示修正は 0.7.3 が次の更新を案内するときから有効。公開前検査のシャッフル用 seed は `20261221` と `20365950`。実ゲームでの最終版の連写、インストールを伴う自動更新は未確認。
- `40f53614` は公開前検査に合格したが、Pages のビルドで一時停止表示と撮影通知が使う `Channel` がデモ用の Tauri モックにないことが判明した。通常ビルドとは参照先が異なるため、タグを付ける前に `npm run build-demo` も実行する。

### 2026-12-20 — 0.7.4 候補の実装 `befb7319`

- 0.7.3 のタグ `20261221` より新しい空きタグ `20261222`（内部版 `26.12.22`）を使う。公開前検査のシャッフル用 seed は `20261222` と `20365951`。署名鍵と自動更新先は維持する。
- デモで作品詳細のスクロール前後のボタン位置を6画面幅で確認。DLsiteの4作品で取得結果とあらすじ全文の一致を空白・改行を除いて確認した。
- 最終候補でのDMM・Steamの実ゲーム起動と計測、利用者のDB移行、インストールを伴う自動更新は未確認。

### 2026-12-24 — 0.7.5 候補の実装 `3b7d0ebc`

- 0.7.4 のタグ `20261222` より新しい空きタグ `20261224`（内部版 `26.12.24`）を選択。シャッフル用 seed は `20261224` と `20365953`。署名鍵と自動更新先は維持する。
- 撮影用の分離環境でプレイメモの開閉・透明度変更・自動保存・作品ページでの表示を確認。正式版での実機更新、スマホ実機での接続、既存利用者の環境での動作は未確認。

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
