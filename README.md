# Launcherg-Mod

ノベルゲームをまとめて管理できるWindows向けランチャー。プレイ時間を自動で記録し、作品ごとにメモとスクリーンショットを残せます。

**[Windows x64 版をダウンロード](https://github.com/nnnSMM/Launcherg-Mod/releases/latest)**　·　[ブラウザで試す](https://nnnsmm.github.io/Launcherg-Mod/#/demo)　·　[使い方](./USAGE.md)　·　[0.7.0 の変更点](./docs/releases/0.7.0.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./public/demo-images/screens/home-light.webp">
  <img src="./public/demo-images/screens/home.webp" alt="ゲームライブラリ。上段の「最近のプレイ」と下段の表紙一覧から、遊びたい作品を直接起動できます。">
</picture>

## 最初の1本を登録する

1. [最新リリース](https://github.com/nnnSMM/Launcherg-Mod/releases/latest)の **Assets** から `.msi.zip` で終わるファイルをダウンロードし、展開して中の `.msi` を実行します。
2. ゲームの `.exe`、`.lnk`、`.url` をライブラリにドロップします。作品の候補を選ぶか、エロゲー批評空間の作品IDまたはURLを入力して「追加」を押します。
3. 「プレイ」で起動します。次回からは「最近のプレイ」の ▶ ボタンで直接起動できます。

対象はエロゲー批評空間に登録されたノベルゲームです。一般向け作品も含みます。ストア経由の起動には[計測できる条件](./USAGE.md#ゲームの登録と管理)があります。

## 遊んだ日から作品を探す

「先週末に遊んだのは何だっけ」というときは、**プレイ記録**で色の付いた日を選んでください。その日に遊んだ作品とプレイ時間がわかります。作品を開けば、前回の選択肢を書いたメモや、お気に入りの場面も見返せます。

| [プレイ記録](./USAGE.md#プレイ記録) | [作品詳細](./USAGE.md#作品の見た目とメモ) |
| --- | --- |
| [![日ごとのプレイ時間と月別の合計](./public/demo-images/screens/stats-light.webp)](./public/demo-images/screens/stats-light.webp) | [![表紙に合わせて配色が変わる作品ページ](./public/demo-images/screens/work.webp)](./public/demo-images/screens/work.webp) |

- **まとめて登録**　フォルダーや Steam・DMM の候補から作品を探し、[プレイ状態を一括編集](./USAGE.md#ライブラリの整理)できます。
- **好きな場面を残す**　ゲームを前面にして `F1` で撮影。画像は[作品別の一覧](./USAGE.md#スクリーンショット)で見返せます。
- **スマホを使う**　[QRコードでPCに接続](./USAGE.md#スマホ連携)すると、手元で計測を一時停止したり、メモを同期したりできます。

[紹介ページ](https://nnnsmm.github.io/Launcherg-Mod/)では、サンプルの画面とプレイ記録を見られます。デモでの操作にゲームのインストールは不要です。実際の起動と計測には Windows 版をお使いください。

## プライバシーポリシー / Privacy policy

Launcherg は利用者の個人情報、キー入力、開いたファイルの情報を収集しません。ライブラリやプレイ記録はPCに保存されます。作品情報や画像の取得、更新の確認には外部サービスと通信します。スマホ連携を使うと、接続した端末に作品一覧やメモなどが送られます。

Launcherg does not collect personal information, keystrokes, or information about files you open. Your library and play history are stored on your PC. The app contacts external services for game details, images, and updates. If you connect a phone, the app shares library data and notes with that device.

## このプロジェクトについて

Launcherg-Mod は ryoha000 さんの [Launcherg](https://github.com/ryoha000/launcherg) をもとにした派生版です。[ソフトウェアのライセンス](./LICENSE)をご確認ください。画面例に含まれるゲーム画像の権利は各権利者に帰属します。
