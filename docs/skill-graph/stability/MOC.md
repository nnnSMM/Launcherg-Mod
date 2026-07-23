---
id: stability-branch-moc
aliases:
  - stability-branch-moc
title: Stability Branch MOC
type: moc
status: active
updated: 2026-07-24
links:
  - launcherg-improvement-moc
  - stability-branch-handbook
  - stability-risk-map
  - stability-verification-ledger
  - stability-continuation-runbook
  - stability-session-20260718
---

# Stability Branch MOC

`codex/stability-no-behavior-change` を継続的に育てるための入口です。目的は、正常時の機能・結果・順序・UI仕様を保ったまま、停止、競合、失敗、終了時の復帰性だけを高めることです。

## Start Here

- [[stability-branch-handbook]]: このブランチの目的、不変条件、編集と統合のルール。
- [[stability-risk-map]]: 黒画面、起動同期、非同期UI、Windows統合、DBなどの監査地図。
- [[stability-verification-ledger]]: どのHEADに何を実行し、何が未確認かを残す台帳。
- [[stability-continuation-runbook]]: 次回のCodexが安全に再開するための手順。

## History

- [[stability-session-20260718]]: 初回の全体安定化と黒画面経路の修正。

## 関連する全体グラフ

設計の現在地は [[architecture-map]]、変更種別ごとの検証は [[quality-gates]]、横断的な注意事項は [[known-risks]]、重要判断は [[decision-log]] を参照します。

