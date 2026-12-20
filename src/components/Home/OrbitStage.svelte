<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import { createEventDispatcher } from "svelte";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement } from "@/lib/types";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import RecentlyPlayedScroller from "./RecentlyPlayedScroller.svelte";
  import ArrowButton from "./ArrowButton.svelte";
  import Button from "@/components/UI/Button.svelte";

  export let featured: CollectionElement | null;
  export let recent: CollectionElement[];
  export let shortcut = false;
  export let startingIds: Set<number>;
  let scroller: RecentlyPlayedScroller | null = null;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  const cover = (element: CollectionElement) => element.thumbnail
    ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
    : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => {
    (event.currentTarget as HTMLImageElement).src = "/images/dummy_thumbnail.svg";
  };
</script>

{#if featured}
  {#key featured.id}
    <section class="orbit-stage" aria-label={shortcut ? "ショートカットのゲーム" : "前回遊んだゲーム"}>
      <img use:sharpCover={featured} class="orbit-stage-art" src={cover(featured)} alt="" on:error={fallback} />
      <div class="orbit-stage-copy">
        <span class="orbit-stage-label">{shortcut ? "ショートカット" : "つづきから"}</span>
        <h2><a href={workPath(featured.id, featured.gamename)} use:link>{featured.gamename}</a></h2>
        <p class="orbit-stage-brand">{featured.brandname}</p>
        <div class="orbit-stage-action">
          <Button text={startingIds.has(featured.id) ? "起動中…" : "プレイする"} leftIcon="i-material-symbols-play-arrow-rounded"
            disabled={startingIds.has(featured.id) || !(featured.exePath || featured.lnkPath)} appendClass="orbit-play"
            on:click={() => featured && dispatch("play", { id: featured.id })} />
          <a href={workPath(featured.id, featured.gamename)} use:link>作品の詳細 <span aria-hidden="true">↗</span></a>
        </div>
        {#if !(featured.exePath || featured.lnkPath)}
          <p class="orbit-stage-hint">詳細画面で実行ファイルを登録すると起動できます。</p>
        {/if}
        <div class="orbit-stage-record">
          {#if featured.lastPlayAt}<span>最終プレイ <strong>{formatLastPlayed(featured.lastPlayAt)}</strong></span>{/if}
          <span>プレイ時間 <strong>{formatPlayTime(featured.totalPlayTimeSeconds)}</strong></span>
        </div>
      </div>
    </section>
  {/key}
{/if}

{#if recent.length}
  <section class="orbit-recent" aria-label="最近の履歴">
    <div class="orbit-recent-heading">
      <h2>最近の履歴</h2>
      <div><ArrowButton back on:click={() => scroller?.scrollPrev()} /><ArrowButton on:click={() => scroller?.scrollNext()} /></div>
    </div>
    <RecentlyPlayedScroller bind:this={scroller}>
      {#each recent as element (element.id)}
        <div class="embla__slide orbit-recent-item">
          <a href={workPath(element.id, element.gamename)} use:link>
            <img use:sharpCover={element} src={cover(element)} alt="" loading="lazy" on:error={fallback} />
            <span><strong>{element.gamename}</strong><small>{formatLastPlayed(element.lastPlayAt)}</small></span>
          </a>
          <button type="button" aria-label={`${element.gamename}を起動`} disabled={startingIds.has(element.id) || !(element.exePath || element.lnkPath)} on:click={() => dispatch("play", { id: element.id })}>
            <span aria-hidden="true" class={startingIds.has(element.id) ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} />
          </button>
        </div>
      {/each}
    </RecentlyPlayedScroller>
  </section>
{/if}
