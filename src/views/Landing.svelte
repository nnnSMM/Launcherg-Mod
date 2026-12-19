<script lang="ts">
  import { onMount } from "svelte";
  import BrandMark from "@/components/UI/BrandMark.svelte";
  import ScreenTour from "@/components/Landing/ScreenTour.svelte";
  import PlayWeek from "@/components/Landing/PlayWeek.svelte";
  import { introVideoUrl, repositoryUrl as repo, usageUrl } from "@/lib/projectLinks";
  import { withRequestTimeout } from "@/lib/requestTimeout";
  import { theme } from "@/store/theme";

  const latest = `${repo}/releases/latest`;
  const faqItems = [
    ["どのゲームを登録できますか？", "「エロゲー批評空間」に登録されているノベルゲームが対象です。一般向けの作品も含まれます。未登録の作品は正しく追加できない場合があります。"],
    ["ブラウザのデモでは何ができますか？", "サンプルのライブラリで、作品の検索や絞り込み、詳細画面やプレイ記録の閲覧を試せます。PC上のゲームを実際に起動して記録するには、Windows版をお使いください。"],
    ["プレイ時間はいつ記録されますか？", "Launcherg-Mod からゲームを起動すると計測が始まり、ゲームを終了すると記録されます。離席するときは計測を一時停止できます。"],
    ["個人情報は収集されますか？", "Launcherg-Mod は、個人情報やキー入力、開いたファイルの情報を収集しません。作品情報の取得や更新の確認などには通信を使います。"],
    ["オリジナルの Launcherg との関係は？", "ryoha000 さんが開発した Launcherg をベースに、独自の変更を加えた派生版です。"],
  ];

  let download = latest;
  let version = "";
  let top: HTMLElement;
  let tour: HTMLElement;
  let history: HTMLElement;
  let guide: HTMLElement;
  let faq: HTMLElement;

  async function toggleTheme() {
    try {
      await theme.set($theme === "light" ? "dark" : "light");
    } catch {
      // Keep the in-memory theme if browser storage is unavailable.
    }
  }

  // GitHub Pages can be deployed before the matching release is published.
  onMount(() => {
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const previousViewport = viewport?.content;
    if (viewport) viewport.content = "width=device-width, initial-scale=1.0, viewport-fit=cover";

    void withRequestTimeout(async (signal) => {
      const response = await fetch("https://api.github.com/repos/nnnSMM/Launcherg-Mod/releases/latest", { signal });
      if (!response.ok) return;
      const release = await response.json();
      const tag = release.tag_name;
      if (!/^\d{8}$/.test(tag)) return;
      const file = `Launcherg_${tag}_x64_ja-JP.msi.zip`;
      const url = `${repo}/releases/download/${tag}/${file}`;
      if (release.assets?.some((asset: { browser_download_url: string }) => asset.browser_download_url === url)) {
        download = url;
        if (/^v?\d+\.\d+\.\d+$/.test(release.name)) version = "v" + release.name.replace(/^v/, "");
      }
    }, 6000).catch(() => {
      // The latest release page also works without the API or a known asset name.
    });
    return () => {
      if (viewport && previousViewport) viewport.content = previousViewport;
    };
  });

  function jump(target: HTMLElement) {
    // Hashes belong to the demo router.
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }
</script>

<div class="landing desktop-shell">
  <header bind:this={top} tabindex="-1">
    <a class="brand" href="#/"><BrandMark />Launcherg-Mod</a>
    <nav aria-label="サイトメニュー">
      <button type="button" on:click={() => jump(tour)}>画面紹介</button>
      <button type="button" on:click={() => jump(history)}>プレイ記録</button>
      <button type="button" on:click={() => jump(guide)}>はじめ方</button>
      <button type="button" on:click={() => jump(faq)}>よくある質問</button>
    </nav>
    <div class="utilities">
      <a class="manual" href={usageUrl} target="_blank" rel="noreferrer">使い方<span class="i-material-symbols-north-east-rounded" aria-hidden="true" /></a>
      <a href={repo} aria-label="GitHub" target="_blank" rel="noreferrer"><span class="i-iconoir-github" aria-hidden="true" /></a>
      <button type="button" aria-label={$theme === "light" ? "ダークモードに切り替え" : "ライトモードに切り替え"}
        on:click={toggleTheme}>
        <span class={$theme === "light" ? "i-iconoir-half-moon" : "i-iconoir-sun-light"} aria-hidden="true" />
      </button>
    </div>
  </header>

  <main>
    <section class="hero">
      <svg class="lines" aria-hidden="true" viewBox="0 0 1440 640" preserveAspectRatio="none" fill="none">
        {#each Array(32) as _, i}
          <path d={`M-10 ${100 + i * 10} C 180 ${136 + i * 16}, 250 ${496 - i * 7}, 650 ${525 + i * 4} S 1180 ${182 + i * 13}, 1450 ${255 - i * 4}`} />
        {/each}
      </svg>
      <h1>ノベルゲームを、<br />ひとつの場所に<span>。</span></h1>
      <p>ゲームを起動して、プレイ時間を自動記録。<br />メモもスクリーンショットも、作品ごとに。</p>
      <div class="actions">
        <a class="download" href={download} target="_blank" rel="noreferrer">
          <svg width="17" height="17" viewBox="0 0 17 17" fill="currentColor" aria-hidden="true">
            <path d="M0 0h8v8H0zM9 0h8v8H9zM0 9h8v8H0zM9 9h8v8H9z" />
          </svg>
          Windows版をダウンロード
        </a>
        <a class="demo" href="#/demo">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M3 2.6Q3 1.1 4.4 1.9L13.2 7.2Q14.5 8 13.2 8.8L4.4 14.1Q3 14.9 3 13.4Z" />
          </svg>
          デモを試す
        </a>
      </div>
      <div class="release">
        Windows x64 <span>·</span> ZIP形式 <span>·</span>
        <a href={latest} target="_blank" rel="noreferrer">{version || "リリース情報"}<span class="i-material-symbols-north-east-rounded" aria-hidden="true" /></a>
      </div>
      <a class="video" href={introVideoUrl} target="_blank" rel="noreferrer">
        <span class="i-material-symbols-play-circle-outline-rounded" aria-hidden="true" />
        2分で見る使い方（YouTube）
      </a>
    </section>

    <section bind:this={tour} aria-label="画面紹介" tabindex="-1" class="showcase">
      <ScreenTour />
    </section>
    <section bind:this={history} aria-label="プレイ記録の体験" tabindex="-1" class="history">
      <PlayWeek />
    </section>

    <section bind:this={guide} aria-labelledby="guide-title" tabindex="-1" class="columns">
      <div>
        <h2 id="guide-title">はじめ方</h2>
        <a class="more" href={usageUrl} target="_blank" rel="noreferrer">使い方を詳しく見る<span class="i-material-symbols-north-east-rounded" aria-hidden="true" /></a>
      </div>
      <ol>
        <li>
          <h3>Windows版をインストール</h3>
          <p>
            {#if download === latest}
              <a href={latest} target="_blank" rel="noreferrer">最新リリース</a>の Assets から、名前が「.msi.zip」で終わるファイルを選びます。
            {:else}
              <a href={download} target="_blank" rel="noreferrer">最新版のZIPファイル</a>をダウンロードします。
            {/if}
            ZIPを展開し、中のインストーラー（.msi）を実行してください。
          </p>
        </li>
        <li>
          <h3>ゲームを登録</h3>
          <p>ゲームの実行ファイルやショートカットをライブラリにドロップします。「ゲームを追加」からフォルダをまとめて検索することもできます。</p>
        </li>
        <li>
          <h3>ライブラリからプレイ</h3>
          <p>作品を選んで「プレイ」を押すと、プレイ時間の計測が始まります。次回は「最近のプレイ」からすぐに起動できます。</p>
        </li>
      </ol>
    </section>

    <section bind:this={faq} aria-labelledby="faq-title" tabindex="-1" class="columns">
      <h2 id="faq-title">よくある質問</h2>
      <div>
        {#each faqItems as [question, answer]}
          <details>
            <summary>{question}<span aria-hidden="true" /></summary>
            <p>{answer}</p>
          </details>
        {/each}
      </div>
    </section>
  </main>

  <footer>
    <button type="button" class="brand" on:click={() => jump(top)}><BrandMark />Launcherg-Mod</button>
    <a href="#/demo">デモを試す</a>
    <a href={latest} target="_blank" rel="noreferrer">最新リリース</a>
    <a href={repo} target="_blank" rel="noreferrer">GitHub</a>
    <button type="button" aria-label="先頭に戻る" on:click={() => jump(top)}><span class="i-iconoir-nav-arrow-up" aria-hidden="true" /></button>
  </footer>
</div>

<style>
  .landing {
    --canvas: #0b0f18;
    --surface: #151c29;
    --ink: #f4f7ff;
    --copy: #c1cada;
    --muted: #98a9c1;
    --accent: #91baff;
    --line: #d4e4ff26;
    --wash: 54, 112, 207;
    --shadow: #03071180;
    --gutter: clamp(20px, 5vw, 84px);
    --content: min(1080px, 100% - 2 * var(--gutter));
    --space: clamp(60px, 7vw, 100px);
    height: 100%;
    overflow: auto;
    background: var(--canvas);
    color: var(--ink);
    font-family: "Segoe UI Variable Text", "Segoe UI", "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif;
    font-weight: 500;
    line-height: 1.6;
    -webkit-user-select: text;
    user-select: text;
    scroll-behavior: smooth;
  }
  :global(html[data-theme="light"]) .landing {
    --canvas: #f7f9fd;
    --surface: #fff;
    --ink: #131d30;
    --copy: #40516c;
    --muted: #516380;
    --accent: #2158b5;
    --line: #263e661f;
    --wash: 137, 191, 255;
    --shadow: #294d8226;
  }

  .landing :global(:where(button)) { background-color: transparent; }
  main > section:not(.hero), footer {
    width: var(--content);
    margin: auto;
    scroll-margin-top: 32px;
  }
  [tabindex="-1"]:focus { outline: none; }
  header, nav, .brand, .utilities, .actions, .release, summary, footer { display: flex; align-items: center; }
  header, footer { color: var(--copy); font-size: 14px; font-weight: 600; }
  header {
    position: relative;
    z-index: 1;
    width: min(1320px, 100% - 2 * var(--gutter));
    margin: auto;
    justify-content: space-between;
    height: 74px;
  }
  a, button { display: inline-flex; justify-content: center; align-items: center; gap: 5px; }
  header :is(button, a), footer :is(button, a) { min-height: 44px; }
  :is(button, a, summary) { transition: color .15s, background-color .15s, transform .15s; }
  :is(button, a, summary):hover { color: var(--accent); }
  .brand { gap: 8px; font-size: 21px; font-weight: 720; letter-spacing: -.045em; color: var(--ink); }
  .brand :global(svg) { font-size: 29px; }
  nav { gap: clamp(20px, 2.6vw, 40px); }
  .utilities { gap: 2px; margin-right: -10px; }
  .utilities > :not(.manual), footer button:last-child { width: 44px; border-radius: 50%; font-size: 21px; }
  .utilities > :not(.manual):hover, footer button:last-child:hover { background: var(--line); }
  .manual { margin-right: 14px; }
  .manual::after { content: ""; height: 18px; border-right: 1px solid var(--line); margin-left: 14px; }

  .hero {
    position: relative;
    isolation: isolate;
    overflow: clip visible;
    text-align: center;
    padding: clamp(46px, 4.3vw, 76px) var(--gutter) clamp(34px, 3vw, 54px);
  }
  .hero::before {
    content: "";
    position: absolute;
    z-index: -2;
    inset: -74px 0 -610px;
    background: radial-gradient(ellipse 65% 48% at 50% 52%, rgba(var(--wash), .38), transparent),
                radial-gradient(ellipse 38% 32% at 0% 35%, rgba(var(--wash), .3), transparent),
                radial-gradient(ellipse 38% 35% at 100% 34%, rgba(57, 165, 197, .19), transparent);
  }
  .lines {
    position: absolute;
    z-index: -1;
    inset: -28px 0 auto;
    width: 100%;
    height: 640px;
    stroke: var(--accent);
    stroke-width: .9;
    opacity: .25;
    mask-image: linear-gradient(90deg, black, #0002 26%, transparent 42% 58%, #0002 74%, black);
  }
  h1 br { display: none; }
  h1 {
    font-size: clamp(38px, 4.5vw, 72px);
    font-weight: 750;
    line-height: 1.22;
    letter-spacing: -.055em;
    padding-left: .5em;
  }
  h1 span { color: var(--accent); }
  .hero p { color: var(--copy); font-size: clamp(16px, 1.24vw, 19px); margin: 16px 0 26px; line-height: 1.83; }
  .actions, .release { justify-content: center; gap: 12px; }
  .actions a {
    min-height: 52px;
    padding: 0 24px;
    border-radius: 12px;
    font-size: 16px;
    font-weight: 700;
    gap: 11px;
  }
  .download { color: #fff; background: #2f65de; box-shadow: inset 0 1px #ffffff42, 0 5px 18px #0c3b9830; }
  .download:hover { background: #2555c1; color: #fff; }
  .demo { background: var(--surface); border: 1px solid var(--line); }
  .actions a:active { transform: scale(.98); }
  .release { font-size: 13px; color: var(--muted); margin-top: 8px; gap: 9px; }
  .release a { min-height: 36px; }
  .showcase { position: relative; }
  .history, .columns { padding-block: var(--space); }
  .columns, footer { border-top: 1px solid var(--line); }
  .columns { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 40px; }
  h2 { font-size: clamp(30px, 3.2vw, 42px); line-height: 1.4; font-weight: 700; letter-spacing: -.035em; }
  .video, .more, li a { color: var(--accent); font-weight: 600; }
  .video { font-size: 14px; min-height: 40px; }
  .video span { font-size: 20px; }
  .more { margin-top: 12px; min-height: 40px; }
  .video:hover, .more:hover, li a:hover { text-decoration: underline; text-underline-offset: 4px; }
  li { position: relative; padding: 0 0 32px 60px; }
  li:last-child { padding-bottom: 0; }
  li::before {
    content: counter(list-item, decimal-leading-zero);
    position: absolute;
    left: 0;
    top: -3px;
    color: var(--accent);
    background: rgba(var(--wash), .14);
    border-radius: 50%;
    width: 38px;
    line-height: 38px;
    text-align: center;
    font-size: 14px;
    font-weight: 650;
  }
  li:not(:last-child)::after { content: ""; position: absolute; inset: 42px auto 10px 18px; border-left: 1px solid var(--line); }
  h3, summary { font-weight: 650; font-size: 18px; }
  li p, details p { margin-top: 8px; line-height: 1.95; color: var(--copy); font-size: 15px; }
  details { border-bottom: 1px solid var(--line); }
  details:first-child { border-top: 1px solid var(--line); }
  details p { margin: 0 24px 20px 0; }
  summary { list-style: none; cursor: pointer; justify-content: space-between; gap: 18px; min-height: 72px; padding-block: 16px; }
  summary::-webkit-details-marker { display: none; }
  summary span, summary span::after { width: 16px; height: 2px; background: currentColor; border-radius: 2px; flex: none; }
  summary span::after { content: ""; display: block; transform: rotate(90deg); transition: transform .18s; }
  details[open] summary span::after { transform: rotate(0); }
  footer { gap: 26px; padding-block: 30px max(30px, env(safe-area-inset-bottom)); }
  footer .brand { margin-right: auto; font-size: 18px; }
  footer button:last-child { border: 1px solid var(--line); }

  @media (max-width: 1060px) {
    nav { gap: 18px; }
  }
  @media (max-width: 900px) {
    header { flex-wrap: wrap; height: auto; padding-top: 8px; }
    nav {
      order: 1;
      width: 100%;
      gap: 0;
      justify-content: space-between;
      font-size: clamp(12px, 3.4vw, 14px);
      border-bottom: 1px solid var(--line);
    }
    .hero::before { top: -98px; }
    .columns { grid-template-columns: 1fr; gap: 24px; }
    .more { margin-top: 2px; }
  }
  @media (max-width: 670px) {
    .brand { font-size: 17px; gap: 5px; }
    .brand :global(svg) { font-size: 24px; }
    .manual { margin: 0; font-size: 13px; }
    .manual::after { display: none; }
    .hero { padding-block: 32px 28px; }
    .lines { height: 555px; opacity: .17; }
    h1 br { display: block; }
    h1 { font-size: clamp(33px, 9.8vw, 50px); }
    .hero p { font-size: clamp(12px, 3.55vw, 16px); line-height: 1.85; margin: 16px auto 24px; }
    .actions { gap: 8px; }
    .actions a { font-size: 13px; padding-inline: 12px; gap: 7px; min-height: 48px; border-radius: 10px; }
    .release { font-size: 12px; }
    li { padding-left: 46px; }
    li::before { width: 32px; line-height: 32px; }
    li:not(:last-child)::after { left: 15px; top: 36px; }
    h3, summary { font-size: 16px; }
    summary { min-height: 62px; }
    footer { flex-wrap: wrap; gap: 8px 20px; font-size: 13px; padding-block: 24px; }
    footer .brand { flex-basis: 70%; justify-content: start; order: -2; }
    footer button:last-child { order: -1; }
  }
  @media (max-width: 375px) {
    .manual { display: none; }
    .actions { flex-direction: column; }
    .actions a { width: 232px; }
    .hero { padding-block: 28px 22px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .landing { scroll-behavior: auto; }
  }
</style>
