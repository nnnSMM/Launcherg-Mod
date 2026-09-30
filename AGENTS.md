# Agent Instructions

- 返答は日本語にする。ユーザーの指示を優先し、必要な範囲で自律的に準備・実装・検証まで進める。必須情報や承認が不足するときだけ確認する。
- 変更前に関連する実装・呼び出し元・既存の共有ユーティリティを確認する。
- 要求を満たす最小の変更を、既存の規約に合わせて行う。無関係なリファクタリングや整形はしない。
- 完了条件を定め、変更に見合う検証を実行する。結果、未実施の確認、残る不確実性を報告する。
- 反復可能な処理や検証は決定的なスクリプト・既存コマンドを優先し、テストは変更の意図を検証するものに絞る。

## 変更後のレビューとコミット

- ファイルを変更する作業は、独立レビュー、指摘の修正、変更に見合う検証、目的別のローカルコミットまでを完了条件にする。ユーザーが「未コミットで」「レビューのみ」などと指定した場合は、その指示を優先する。
- レビュー専用のサブエージェントを1つ起動し、要求、対象差分、関連実装、検証結果を渡す。レビュアーには読み取り専用での確認を依頼し、編集・stage・commitをさせない。サブエージェントを使えない場合は自己レビューへ切り替え、独立レビュー未実施と報告する。
- 詳細手順は `docs/skill-graph/domains/review-and-commit.md` に従う。修正後の差分を再レビューし、コミット直前にstage済み差分がレビュー済みの内容と一致することを確認する。
- 作業開始時の既存差分を把握し、今回の対象だけをstageする。他セッションの変更を巻き込んだ一括コミット、無関係な差分の破棄、未承認の履歴書き換えをしない。
- 通常のローカルコミットは追加の確認を待たずに行う。必須検証の失敗や未解決の不具合がある場合は修正を続け、解消できない時だけ理由と残差分を報告する。push・公開・リリースはユーザーの指示がある場合だけ行う。
- 完了時はコミットID、レビュー結果、検証結果、未実施の確認、残る差分を日本語で報告する。差分がなければ空コミットを作らない。

## Launcherg-Mod Improvement Skill Graph

- For product, architecture, UX, maintenance, or idea-generation work, start from `docs/skill-graph/MOC.md`, then read only the linked notes relevant to the task.
- Use the graph with progressive disclosure: read frontmatter and summaries first, then follow Wikilinks only when they are useful.
- Keep graph notes small, Japanese, and connected with Wikilinks. Update `updated` when a note materially changes.
- Record meaningful technical/product decisions in `docs/skill-graph/domains/decision-log.md`; put deferred improvement ideas in `docs/skill-graph/backlog/idea-bank.md`.
- After editing the graph, run `npm run graph:check` and report the result.
