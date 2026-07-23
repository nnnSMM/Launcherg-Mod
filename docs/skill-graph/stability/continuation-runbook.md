---
id: stability-continuation-runbook
title: Stability Continuation Runbook
type: workflow
status: active
updated: 2026-07-24
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-risk-map
  - stability-verification-ledger
  - maintenance-routine
---

# Stability Continuation Runbook

## 1. Resume

1. `git worktree list` で統合worktreeとブランチを確認する。
2. 統合worktreeで `git status --short` を実行し、既存差分の所有者を確認する。
3. `git log --oneline --decorate -15` で最新ラウンドを把握する。
4. [[stability-branch-moc]]、[[stability-risk-map]]、[[stability-verification-ledger]] の順に読む。
5. 台帳の最新HEADと実HEADが違う場合は、先に差分と検証履歴を調べる。

## 2. Frame One Round

- 監査対象をフロントエンド、Tauri/Windows、テスト信頼性など重複しない単位へ分ける。
- 並列worktreeは統合ブランチの最新HEADから `codex/stability-*` 名で作る。
- 各担当へ「正常系の挙動不変」「担当外を編集しない」「回帰テスト」「コミット」「残リスク報告」を明示する。

## 3. Integrate

1. 各worktreeがクリーンであることを確認する。
2. コミット差分、テスト、正常系への影響をレビューする。
3. 統合ブランチへ小単位で取り込み、競合は意味を確認して解く。
4. 統合HEADで [[stability-verification-ledger#Full Gate]] を実行する。
5. 独立レビューで高重大度の見落としがないことを確認する。

## 4. Record

- 重要判断は [[decision-log]]。
- 横断的な危険箇所は [[known-risks]] と [[stability-risk-map]]。
- 実行結果は [[stability-verification-ledger]]。
- 各ラウンドは `docs/skill-graph/stability/sessions/` にセッションログとして残す。
- 次回へ送る未実装案は [[idea-bank]] に移し、今回の修正と混ぜない。

## 5. Stop Safely

- 統合worktreeと並列worktreeに未コミット差分がない。
- 最新HEAD、検証結果、未実施QA、次の監査候補がグラフから辿れる。
- `npm run graph:check` と `git diff --check` が成功している。

