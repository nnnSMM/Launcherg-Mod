---
id: stability-session-20260728-async-pressure
title: Stability Session 2026-07-28 Async Pressure
type: session
status: complete
updated: 2026-07-28
links:
  - stability-branch-moc
  - stability-black-screen-investigation
  - stability-risk-map
  - stability-verification-ledger
  - decision-log
---

# Stability Session 2026-07-28 Async Pressure

## Scope

- Branch: `codex/stability-no-behavior-change`
- Verified code HEAD: `660b633`
- 正常時の表示、取得順、トレイ操作、Pause操作を維持し、stalled処理、連打、close、route変更時の実処理増殖だけを抑えた。

## Changes

- Workの初期取得と更新eventを同じattempt管理へ入れ、30秒後の回復要求を1本だけ許可した。route変更・destroy後の結果は破棄する。
- ScreenshotWindowとTrayMenuの `games → settings` を順次開始し、各stage後にattempt所有権を確認する。通常、timeout回復、event連打を通じた実IPCは最大2本。
- スクリーンショット通知と別窓はcloseでdestroyする。通知にはUUID labelと10秒watchdogを使い、main、overlay、tray menuのhide挙動は維持した。
- フォルダ探索はlazy列挙と共有4 permitを使い、timeout後もdetached supervisorが開始済みblocking taskのpermitを保持する。
- thumbnail、スクリーンショット削除、画像取込は共有上限を持ち、個別失敗を回収して決定的な先頭エラーを返す。
- Pauseのresumeを冪等化し、通知失敗時は直前状態へ戻す。トレイの遅延左クリックと即時右／ダブルクリックは同じmutexで直列化した。

## Black-screen Relevance

通知WebViewがスクリーンショット回数に比例して残る経路はコード上の確定欠陥だった。起動時の全量同期・大量ログ・残留overlay、4K Canvasとは独立した負荷源であり、旧事象との直接因果は未確認のまま [[stability-black-screen-investigation]] に分離している。

## Verification

- `npm run stability:check`: passed at `660b633` before graph更新。
- Frontend: 68 files / 434 tests passed。
- Rust: 226 tests passed。
- Shuffle: seed `42728` と `927164` は各68 files / 434 tests passed。
- Svelte check 0 errors / 0 warnings、ESLint、production build、Clippy、diff check: passed。

## Manual Gaps

- Windows実機での長時間スクリーンショット連打後のWebView2 process数とGPU working set。
- 左／右／ダブルクリックが実トレイevent順序で従来表示になること。
- 4K、高DPI、D3D capture、sidecar timeout、AVによるファイル占有。

次回は [[stability-continuation-runbook]] から再開し、実機値を [[stability-verification-ledger]] へ追加する。
