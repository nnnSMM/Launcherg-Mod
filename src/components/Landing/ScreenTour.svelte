<script lang="ts">
  import ScreenPreview from "./ScreenPreview.svelte";

  const screens = [
    { title: "ライブラリ", file: "home", icon: "i-iconoir-book-stack", caption: "タイトルやブランドで絞り込み、表紙を見ながら遊ぶ作品を選べます。" },
    { title: "作品詳細", file: "work", icon: "i-iconoir-app-window", caption: "表紙に合わせて画面の色が変わります。作品情報、履歴、メモ、撮った画像もここに。" },
    { title: "プレイ記録", file: "stats", icon: "i-iconoir-reports", caption: "カレンダーで遊んだ日をたどったり、年ごとによく遊んだ作品を比べたりできます。" },
    { title: "画像一覧", file: "gallery", icon: "i-iconoir-media-image-list", caption: "撮ったスクリーンショットを作品ごとに絞り込んで、一覧で見返せます。" },
    { title: "メモ", file: "memo", icon: "i-iconoir-page-edit", caption: "セーブ位置や感想を作品ごとに記録。プレビューを見ながら書けます。" },
  ];

  let index = 0;
  let viewer: ScreenPreview;
  $: screen = screens[index];
</script>

<div class="picker" role="group" aria-label="画面を選択">
  {#each screens as item, i}
    <button type="button" aria-pressed={index === i} on:click={() => index = i}>
      <span class={item.icon} aria-hidden="true" />{item.title}
    </button>
  {/each}
</div>
<figure>
  <ScreenPreview bind:this={viewer} title={screen.title} file={screen.file} {index}
    total={screens.length} select={next => index = next} />
  <figcaption>
    <span aria-live="polite">{screen.caption}</span>
    <button type="button" on:click={() => viewer.open()} aria-haspopup="dialog">
      <span class="i-iconoir-zoom-in" aria-hidden="true" />拡大して見る
    </button>
  </figcaption>
</figure>

<style>
  .picker, button, figcaption { display: flex; align-items: center; }
  .picker { width: fit-content; padding: 5px; margin: 0 auto 22px; background: var(--canvas); border-radius: 16px; box-shadow: 0 0 0 1px var(--line); }
  button { justify-content: center; min-height: 44px; gap: 8px; color: var(--copy); transition: background-color .16s, color .16s; }
  button:hover { color: var(--ink); }
  button span { font-size: 19px; }
  .picker button { font-size: 14px; font-weight: 650; padding: 0 18px; border-radius: 11px; }
  .picker button[aria-pressed="true"] { background: var(--selection); color: var(--accent); }
  figcaption { justify-content: space-between; gap: 20px; font-size: 14px; color: var(--copy); margin: 12px 6px 0; line-height: 1.8; }
  figcaption button { color: var(--accent); flex: none; font-weight: 600; }
  @media (max-width: 800px) {
    .picker { width: 100%; margin-bottom: 16px; padding: 4px; }
    .picker button { flex: 1; padding: 6px 0; gap: 4px; flex-direction: column; font-size: clamp(10px, 3vw, 13px); }
    .picker button span { font-size: 18px; }
    figcaption { margin: 14px 0 0; flex-direction: column; gap: 0; font-size: 13px; text-align: center; }
    figcaption > span { min-height: 3.6em; }
  }
</style>
