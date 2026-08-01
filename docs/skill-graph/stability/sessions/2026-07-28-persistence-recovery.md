---
id: stability-session-20260728-persistence
title: Stability Session 2026-07-28 Persistence Recovery
type: session
status: complete
updated: 2026-07-28
links:
  - stability-branch-moc
  - stability-branch-handbook
  - stability-risk-map
  - stability-verification-ledger
  - decision-log
---

# Stability Session 2026-07-28 Persistence Recovery

## Scope

- Integration branch: `codex/stability-no-behavior-change`
- Source branch: `codex/stability-r4-replacement-journal`
- Source final: `dd9d926`
- Verified integration code HEAD: `660b633`
- 正常時の機能、結果、画面遷移を変えず、途中失敗、競合、終了、再起動での復帰性だけを対象にした。

## Decisions and Changes

- プレイ時間の最終flushを3回の有限再試行にし、残件を `.pending-play-time` の原子的JSON journalへ保存した。
- operation IDをプレイ時間本体と同じSQLite transactionへ記録し、起動回収の再実行を冪等にした。
- 最終プレイ日時を最終プレイ時間と同じ更新単位へ含めた。手動減算のclampと日別内訳更新も同じtransaction内で決める。
- ゲームとスクリーンショットのファイル削除は、rename前にpending manifestを保存し、DB削除と同じtransactionでcommittedへ変える。同一ゲームの削除操作は共有lockで直列化した。
- ゲーム差替えはV14 journalとcurrent/targetのsorted lockをprepareからfinalize/rollbackまで保持する。詳細取得中は30秒heartbeatで5分leaseを延長し、期限切れ所有者は復活できない。
- process探索開始時からactive game IDを公開し、異ID差替えが進行中ゲームの待機プレイ時間を失う経路をjournal/file変更前に拒否した。
- 差替え確定／rollbackをV16 outcomeへ同一transactionで保存し、finalize済みなのにIPC応答だけ失われた場合を成功として回収する。
- 通常の詳細補完、スクリーンショット読込とthumbnail生成も同じgame lockを使い、lock待機後にDBを再読込する。
- corrupt、unsafe path、回復不能journalはpayloadと理由をV16 quarantineへ原子的に移す。一時的なDB/IO失敗ではjournalを残し、mutation gateを閉じたまま再試行する。
- Settingsの永続化commandは共通wrapperへ統一し、Modules state登録待ちの15秒retryを維持した。

## Crash Window Order

### Play Time

1. DB反映前に失敗: queueを保持し、終了時はjournalへ保存する。
2. DB commit済み・呼出し結果不明: DB内operation markerが残り、journal回収は0秒適用として二重加算を防ぐ。
3. journal回収でDB commit済み・journal未削除: markerが再回収を冪等にする。
4. journal削除済み・marker未削除: プレイ時間は確定済みで、残るのは無害なmarkerだけ。

### File Deletion

1. pending manifest作成済み・rename前: 起動回収は存在するoriginalを保ち、manifestを片付ける。
2. rename途中または完了・DB commit前: pending回収でstaged pathをoriginalへ戻す。
3. DB削除とcommitted化のtransaction後: 起動回収でstaged pathを廃棄する。
4. staged path廃棄済み・manifest未削除: 再回収は何も削除せずmanifestを片付ける。

### Collection Replacement

1. journal作成済み・backup途中: rollback成功時だけjournalを削除し、失敗時は回収用に残す。
2. 新規DB/画像作成済み・finalize前: pending回収が元のtarget登録と画像を正確に復元する。
3. finalize transaction済み・IPC応答喪失: V16 committed outcomeによりUIは成功としてrefetchと旧tab cleanupへ進む。
4. committed cleanup途中: journalを残して起動回収し、旧ファイルの廃棄後に除去する。

## Startup Order

`Modules::new` は `Db::new` のmigration完了後にuse caseを構築し、managed state登録、invoke command公開、ゲーム監視、screenshot watcher開始より前に回収workerを開始する。回収が不完全な間は共有RwLockとready gateがmutationを拒否し、batch残件は同じworkerが有限間隔で継続する。

## Verification

- `npm run stability:check`: passed。
- Vitest: 68 files / 434 tests passed。
- Rust: 226 tests passed。
- Svelte check: 0 errors / 0 warnings。
- ESLint、production build、`cargo check`、全target Clippy、Skill Graph validation: passed。
- shuffle seed `42728` と `927164`: 各68 files / 434 tests passed。
- fresh 16 migrations、同DB再実行0件、legacy V9からV10〜V16、DB commit後・journal削除前、restart、lock競合、lease expiryを自動テストで確認。
- 先行独立レビューで挙がったP2 4件・P3 4件は対応テストを追加して解消した。修正後の独立最終再レビューは実行枠制限で完遂できず、統合競合は主担当が精読しfull gateで検証した。

## Manual Gaps

- Windows実機での強制終了または電源断相当。
- ウイルス対策ソフトなどがstaged pathを占有した状態での再起動回収。
- live Tauriでfinalize直後にIPC接続を切るクラッシュ注入。
- 実データを使ったゲーム差替えとタブ移動中の目視確認。

次回は [[stability-continuation-runbook]] に従い、統合HEADでfull gateを再実行する。
