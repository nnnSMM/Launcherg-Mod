<script lang="ts">
  import type { ComponentProps } from "svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import ScreenPreview from "./ScreenPreview.svelte";

  type View = { file: string; mode?: string; caption: string };
  type Screen = { title: string; icon: ComponentProps<LibraryIcon>["name"]; views: View[] };

  const screens: Screen[] = [
    {
      title: "ライブラリ", icon: "library",
      views: [
        { file: "home", caption: "タイトルやブランドで検索。「最近のプレイ」からすぐに起動できます。" },
      ],
    },
    {
      title: "作品詳細", icon: "controller",
      views: [
        { file: "work", caption: "表紙に合わせて色が変わる作品ページで、あらすじやプレイ記録を確認できます。" },
      ],
    },
    {
      title: "プレイ記録", icon: "history",
      views: [
        { file: "stats", mode: "プレイ履歴", caption: "ヒートマップで日付を選ぶと、遊んだ作品とプレイ時間がわかります。" },
        { file: "analysis", mode: "ライブラリ分析", caption: "曜日ごとのプレイ時間や、クリアした作品の割合がグラフでわかります。" },
      ],
    },
    {
      title: "画像一覧", icon: "image",
      views: [
        { file: "gallery", mode: "グリッド", caption: "スクリーンショットを作品ごとに絞り込んで、一覧で見返せます。" },
        { file: "gallery-list", mode: "リスト", caption: "作品名と撮影日時を手がかりに、もう一度見たい場面を探せます。" },
      ],
    },
    {
      title: "メモ", icon: "note",
      views: [
        { file: "memo", caption: "好きな台詞や次に試したい選択肢を、作品ごとのメモに残せます。" },
      ],
    },
  ];

  // Include both display modes in the enlarged view's previous/next order.
  const views = screens.flatMap(screen => screen.views);
  let current = views[0];
  let viewer: ScreenPreview;
  $: screen = screens.find(item => item.views.includes(current))!;
  $: title = current.mode ? `${screen.title}（${current.mode}）` : screen.title;
</script>

<div class="picker" role="group" aria-label="画面を選択">
  {#each screens as item}
    <button type="button" aria-pressed={screen === item} on:click={() => { if (screen !== item) current = item.views[0]; }}>
      <LibraryIcon name={item.icon} size={19} />{item.title}
    </button>
  {/each}
</div>
<figure>
  <ScreenPreview bind:this={viewer} {title} file={current.file} index={views.indexOf(current)}
    total={views.length} select={next => current = views[next]} />
  <figcaption>
    <span aria-live="polite">{current.caption}</span>
    <div class="tools">
      {#if screen.views.length > 1}
        <div class="modes" role="group" aria-label="{screen.title}の表示形式">
          {#each screen.views as view}
            <button type="button" aria-pressed={current === view} on:click={() => current = view}>
              {view.mode}
            </button>
          {/each}
        </div>
      {/if}
      <button type="button" class="zoom" on:click={() => viewer.open()} aria-haspopup="dialog">
        <span class="i-iconoir-zoom-in" aria-hidden="true" />拡大して見る
      </button>
    </div>
  </figcaption>
</figure>

<style>
  .picker, button, figcaption, .tools, .modes { display: flex; align-items: center; }
  .picker { width: fit-content; padding: 5px; margin: 0 auto 22px; background: var(--canvas); border-radius: 16px; box-shadow: 0 0 0 1px var(--line); }
  button { justify-content: center; min-height: 44px; gap: 8px; color: var(--copy); transition: background-color .16s, color .16s; }
  button:hover { color: var(--ink); }
  button span { font-size: 19px; }
  .picker button { font-size: 14px; font-weight: 650; padding: 0 18px; border-radius: 11px; }
  button[aria-pressed="true"] { background: var(--selection); color: var(--accent); }
  figcaption { justify-content: space-between; gap: 20px; font-size: 14px; color: var(--copy); margin: 12px 6px 0; line-height: 1.8; }
  .tools { flex: none; gap: 20px; font-weight: 600; }
  .modes { background: var(--line); padding: 3px; border-radius: 12px; }
  .modes button { padding: 0 14px; border-radius: 9px; font-size: 13px; }
  .modes [aria-pressed="true"] { background: var(--surface); box-shadow: 0 1px 3px var(--shadow); }
  .zoom { color: var(--accent); }
  @media (max-width: 800px) {
    .picker { width: 100%; margin-bottom: 16px; padding: 4px; }
    .picker button { flex: 1; padding: 6px 0; gap: 4px; flex-direction: column; font-size: clamp(10px, 3vw, 13px); }
    figcaption { margin: 14px 0 0; flex-direction: column; gap: 8px; font-size: 13px; text-align: center; }
    figcaption > span { min-height: 3.6em; }
    .tools { justify-content: center; flex-wrap: wrap; gap: 8px 14px; }
    .modes button { padding-inline: 9px; font-size: 12px; }
  }
  @media (max-width: 359px) {
    .tools { gap: 8px; }
    .modes button { padding-inline: 5px; }
    .zoom { gap: 3px; font-size: 12px; }
  }
</style>
