<script lang="ts">
  import { theme } from "@/store/theme";
  import BrandMark from "@/components/UI/BrandMark.svelte";
  import { onMount } from "svelte";
  import { withRequestTimeout } from "@/lib/requestTimeout";

  const repo = "https://github.com/nnnSMM/Launcherg-Mod";
  const usage = `${repo}/blob/main/USAGE.md`;
  const releaseApi = "https://api.github.com/repos/nnnSMM/Launcherg-Mod/releases/latest";
  const fallbackDownloadZip =
    `${repo}/releases/download/20260505/Launcherg-Mod_20260505_x64_ja-JP.zip`;
  const pageTitle =
    "Launcherg-Mod | VN・ノベルゲームのプレイ時間とスクリーンショット管理";
  const pageDescription =
    "Launcherg-Mod は、PC上のノベルゲームを登録して起動し、プレイ時間、スクリーンショット、メモをゲームごとに整理できる Windows アプリです。";

  const screenshots = [
    { title: "ライブラリ", src: "./demo-images/screens/home.webp", caption: "タイトルやブランドで検索し、一覧からゲームを起動できます。" },
    { title: "ゲーム詳細", src: "./demo-images/screens/work.webp", caption: "作品情報、プレイ履歴、メモ、撮影した画像をまとめて確認できます。" },
    { title: "プレイ記録", src: "./demo-images/screens/stats.webp", caption: "カレンダーから遊んだ日の作品をたどり、年ごとのプレイ時間を比較できます。" },
    { title: "画像一覧", src: "./demo-images/screens/gallery.webp", caption: "作品で絞り込み、グリッドとリストを切り替えて撮影した画像を探せます。" },
    { title: "画像表示", src: "./demo-images/screens/viewer.webp", caption: "画像を拡大し、全画面で見返せます。" },
  ];

  const faqItems = [
    [
      "対象ゲームは？",
      "エロゲー批評空間に登録されているノベルゲームを対象にしています。",
    ],
    [
      "データ収集はありますか？",
      "ユーザーのデータは収集しません。",
    ],
    [
      "詳細な使い方は？",
      "「使い方を見る」から確認できます。",
    ],
    [
      "Launchergとの関係は？",
      "ryoha000さんのLaunchergをクローンし、独自に改造した派生版です。",
    ],
  ];

  let imageIndex = 0;
  let downloadZip = fallbackDownloadZip;
  $: activeImage = screenshots[imageIndex];

  const updateLatestDownloadZip = async () => {
    try {
      const release = await withRequestTimeout(async (signal) => {
        const response = await fetch(releaseApi, {
          headers: { Accept: "application/vnd.github+json" },
          signal,
        });
        if (!response.ok) {
          return null;
        }
        return (await response.json()) as {
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        };
      });
      if (!release) {
        return;
      }
      const zipAsset = release.assets?.find(
        (asset) => asset.name?.endsWith(".zip") && asset.browser_download_url,
      );
      if (zipAsset?.browser_download_url) {
        downloadZip = zipAsset.browser_download_url;
      }
    } catch {
      // Keep the bundled fallback URL when GitHub API is unavailable.
    }
  };

  onMount(() => {
    void updateLatestDownloadZip();
  });
</script>

<svelte:head>
  <title>{pageTitle}</title>
  <meta
    name="description"
    content={pageDescription}
  />
</svelte:head>

<div class="landing desktop-shell">
  <header>
    <a class="brand" href="#/"><BrandMark /> Launcherg-Mod</a>
    <nav aria-label="サイトメニュー">
      <a href={usage} target="_blank" rel="noreferrer">使い方</a>
      <a href={repo} target="_blank" rel="noreferrer">GitHub</a>
    </nav>
  </header>

  <section class="intro">
    <div class="copy">
      <h1>Launcherg-Mod</h1>
      <p>Windowsで遊ぶノベルゲームを一か所に。ゲームを起動するとプレイ時間を記録し、メモやスクリーンショットも作品ごとにまとめられます。</p>
      <div class="actions">
        <a class="download" href={downloadZip} download target="_blank" rel="noreferrer">最新版をダウンロード</a>
        <a href="#/demo">デモを試す</a>
      </div>
    </div>
    <div class="showcase">
      <figure>
        <img src={$theme === "light" ? activeImage.src.replace(".webp", "-light.webp") : activeImage.src} width="1360" height="900" alt={activeImage.title} />
        <figcaption aria-live="polite">{activeImage.caption}</figcaption>
      </figure>
      <div class="screens" role="group" aria-label="画面を選択">
        {#each screenshots as screen, index}
          <button type="button" aria-pressed={imageIndex === index} on:click={() => imageIndex = index}>{screen.title}</button>
        {/each}
      </div>
    </div>
  </section>

  <div class="guide">
    <section>
      <h2>使い始めるには</h2>
      <p>ダウンロードしたZIPファイルを展開し、インストーラーを実行します。</p>
      <p>「ゲームを追加」からフォルダーを選ぶか、ゲームの実行ファイルをライブラリにドロップしてください。</p>
      <a href={usage} target="_blank" rel="noreferrer">使い方を見る</a>
    </section>
    <section>
      <h2>よくある質問</h2>
      {#each faqItems as [question, answer]}
        <details>
          <summary>{question}<span aria-hidden="true" class="i-material-symbols-expand-more-rounded" /></summary>
          <p>{answer}</p>
        </details>
      {/each}
    </section>
  </div>
</div>

<style>
  .landing {
    height: 100%;
    overflow-y: auto;
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--color-text-primary));
    font-family: "Segoe UI Variable Text", "Segoe UI", "Yu Gothic UI", Meiryo, sans-serif;
    padding-inline: clamp(20px, 5vw, 90px);
  }
  header, .intro, .guide { max-width: 1350px; margin: auto; }
  header, nav, .brand, .actions, .screens, summary { display: flex; align-items: center; }
  header, summary { justify-content: space-between; }
  header { min-height: 72px; border-bottom: 1px solid var(--color-border-primary); }
  nav { gap: 22px; color: rgb(var(--color-text-secondary)); font-size: 14px; }
  .brand { gap: 9px; font-size: 18px; font-weight: 650; }
  .brand :global(svg) { color: var(--highlight); font-size: 23px; }
  .intro, .guide { display: grid; gap: clamp(30px, 5vw, 96px); align-items: center; padding-block: clamp(42px, 5vw, 96px); grid-template-columns: minmax(0, .85fr) minmax(0, 1.35fr); }
  h1 { font: 700 clamp(34px, 4vw, 66px)/1.2 "Segoe UI", sans-serif; letter-spacing: -.04em; }
  p { font-size: 15px; color: rgb(var(--color-text-secondary)); margin: 14px 0; line-height: 1.9; }
  .copy p { font-size: 17px; }
  .actions { gap: 12px; flex-wrap: wrap; margin-top: 28px; }
  .actions a, button { font-size: 14px; font-weight: 600; border-radius: 8px; padding: 12px 18px; background: rgb(var(--color-bg-tertiary)); }
  .actions .download { background: #3369dc; color: white; }
  .actions .download:hover { background: #2558c1; }
  nav a:hover, .guide a { color: var(--highlight); }
  .showcase { display: flex; flex-direction: column; gap: 14px; }
  .screens { order: -1; gap: 4px; flex-wrap: wrap; }
  button { padding: 9px 14px; color: rgb(var(--color-text-secondary)); background: transparent; }
  button:hover, .actions a:hover { background: rgb(var(--color-bg-button-hover)); }
  button[aria-pressed=true] { color: var(--highlight); background: var(--selection); }
  img { display: block; width: 100%; height: auto; border: 1px solid var(--color-border-primary); border-radius: 12px; }
  figcaption { margin-top: 12px; font-size: 14px; color: rgb(var(--color-text-tertiary)); }
  .guide { border-top: 1px solid var(--color-border-primary); align-items: start; }
  h2 { font-size: 22px; font-weight: 650; margin-bottom: 16px; }
  summary { list-style: none; cursor: pointer; padding-block: 15px; }
  details { border-bottom: 1px solid var(--color-border-primary); }
  details[open] summary span { transform: rotate(180deg); }
  details p { margin-top: 0; }
  .landing :focus-visible { outline: 2px solid var(--highlight) !important; outline-offset: 2px; }
  @media (max-width: 960px) {
    .intro, .guide { grid-template-columns: minmax(0, 1fr); }
    h1 { font-size: clamp(30px, 8vw, 48px); }
    .copy p { font-size: 15px; }
    .brand { font-size: 15px; }
    nav { gap: 12px; font-size: 13px; }
    button { font-size: 13px; padding: 9px; }
    .actions a { padding: 12px; font-size: 13px; }
  }
</style>
