---
id: stability-branch-handbook
title: Stability Branch Handbook
type: guide
status: active
updated: 2026-07-24
links:
  - stability-branch-moc
  - stability-risk-map
  - stability-verification-ledger
  - stability-continuation-runbook
  - quality-gates
  - decision-log
---

# Stability Branch Handbook

## Branch Identity

- 統合ブランチ: `codex/stability-no-behavior-change`
- 標準worktree: `E:\Launcherg-Mod-worktrees\stability-integration`
- `main` は比較基準として保持し、安定化作業を直接書き込まない。
- 並列監査ブランチは必ず統合ブランチの最新HEADから作り、統合後も元ブランチとの差分を追跡できるようにする。

## Non-negotiable Invariants

1. 正常時の入力、出力、処理順、保存形式、画面遷移、ユーザー操作を変えない。
2. 変更対象は失敗時の復帰、有限待機、cleanup、所有権競合、原子性、診断可能性に限定する。
3. データ移行、ID対応、既存SQLite内容を推測で書き換えない。
4. 広範なリファクタ、命名整理、書式変更を安定化修正へ混ぜない。
5. 具体的な失敗経路または回帰テストを説明できない変更は入れない。
6. Windows実機でしか確認できない項目を、自動テストだけで完了扱いにしない。

## Change Protocol

1. [[stability-risk-map]] から監査対象を1つ選ぶ。
2. 対象ファイル、即時呼び出し元、共有utility、既存テストを読む。
3. 先に正常時の不変条件と失敗終端を文章化する。
4. 最小修正と、壊れた時だけ失敗する回帰テストを同じコミットへ入れる。
5. [[quality-gates]] の該当検証を実行し、結果を [[stability-verification-ledger]] に記録する。
6. 重要な所有権、再試行、タイムアウト、トランザクション判断は [[decision-log]] に残す。

## Integration Protocol

- 並列worktreeのコミットは内容と検証を確認してから、統合ブランチへ小単位で取り込む。
- 同じ領域を複数ブランチが触った場合は自動的に混ぜず、より局所的でテストされた方を選ぶ。
- 統合後は対象テストだけでなく、フルゲートを統合HEADで再実行する。
- 完了時はworktreeをクリーンにし、未コミット差分、未確認項目、次の監査候補をセッションログへ残す。

次回の具体的な開始・終了コマンドは [[stability-continuation-runbook]] を使います。

