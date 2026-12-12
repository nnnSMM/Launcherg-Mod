<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import type { Readable } from "svelte/store";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { playStatusLabel } from "@/lib/playStatus";
  import { formatPlayTime } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import GameCard from "@/components/UI/GameCard.svelte";
  import { startingGameIds } from "@/store/startProcessMap";

  export let games: CollectionElement[];
  export let list: boolean;
  export let setVirtualHeight: (value: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let containerHeight: Readable<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();

  const gap = 18;
  $: columns = list ? 1 : Math.max(1, Math.floor(($contentsWidth + gap) / 182));
  $: width = ($contentsWidth + gap) / columns - gap;
  $: row = list ? 84 : Math.round(width) + 76;
  $: rows = Math.ceil(games.length / columns);
  $: setVirtualHeight(rows * row);
  $: first = Math.max(0, Math.min(rows - 1, Math.floor($contentsScrollY / row) - 1));
  $: last = Math.ceil(($contentsScrollY + $containerHeight) / row) + 1;
</script>

<div class="shelf" class:list style:top={first * row + "px"} style:grid-template-columns={"repeat(" + columns + ",minmax(0,1fr))"} style:grid-auto-rows={row + "px"} style:column-gap={gap + "px"}>
  {#each games.slice(first * columns, last * columns) as item (item.id)}
    <article>
      <div class="cover">
        <GameCard collectionElement={item} isLaunching={$startingGameIds.has(item.id)} on:play={(event) => dispatch("play", event.detail)} />
      </div>
      <a href={workPath(item.id,item.gamename)} use:link title={item.gamename}>
        <strong>{item.gamename}</strong>
        <span>{item.brandname || "—"}</span>
      </a>
      {#if list}
        <small>{playStatusLabel[item.playStatus]}<span>{formatPlayTime(item.totalPlayTimeSeconds)}</span></small>
      {/if}
    </article>
  {/each}
</div>

<style>
  .shelf { display:grid; position:absolute; width:100%; }
  article,a { min-width:0; }
  .cover { aspect-ratio:1; }
  .cover :global(.game-card-link) { border-radius:6px; box-shadow:0 2px 6px #0002; }
  .cover :global(.game-card-title) { display:none; }
  .cover :global(.game-card-caption) { padding:10px; }
  a { display:block; padding-top:10px; }
  strong,span { display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
  strong { font-size:14px; font-weight:700; }
  a:hover strong { color:var(--record-ink); }
  span,small { color:rgb(var(--color-text-tertiary)); font-size:12px; line-height:1.8; }
  small { text-align:right; font-variant-numeric:tabular-nums; }
  .list article { display:flex; gap:16px; align-items:center; border-bottom:1px solid var(--color-border-primary); }
  .list a { flex:1; padding:0; }
  .list .cover { width:62px; }
  .list :global(.game-card-caption),.list :global(.game-card-link > div.absolute.top-2) { display:none; }
  @media (prefers-reduced-motion:reduce) {
    .cover :global(*) { transition:none; }
  }
</style>
