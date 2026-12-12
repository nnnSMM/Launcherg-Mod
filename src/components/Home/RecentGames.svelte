<script lang="ts">
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed, localStorageWritable } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import LaunchButton from "./LaunchButton.svelte";
  import IconButton from "@/components/UI/IconButton.svelte";
  import GameArtwork from "./GameArtwork.svelte";

  export let games: CollectionElement[];
  export let shortcutId: number | null;
  export let startingIds: ReadonlySet<number>;

  const expanded = localStorageWritable("home-recent-expanded", true);
  let viewport: HTMLDivElement;
  let width = 0;
  let left = 0;
  const gap = 14;
  $: count = Math.max(1, Math.floor((width + gap) / 302));
  $: step = (width + gap) / count;
  function move(direction: number) {
    viewport.scrollBy({ left: step * direction });
  }
</script>

<section bind:clientWidth={width} aria-label="最近のプレイ">
  <header>
    <h2>
      <button aria-expanded={$expanded} on:click={() => $expanded = !$expanded}>
        {games.length === 1 && !games[0].lastPlayAt ? "ショートカット" : "最近のプレイ"}
        <span class="i-material-symbols-expand-more-rounded" class:closed={!$expanded}></span>
      </button>
    </h2>
    {#if $expanded && games.length > count}
      <IconButton ariaLabel="前の作品" icon="i-material-symbols-chevron-left-rounded" appendClass="recent-arrow"
        disabled={left < 1} on:click={() => move(-1)} />
      <IconButton ariaLabel="次の作品" icon="i-material-symbols-chevron-right-rounded" appendClass="recent-arrow"
        disabled={left >= (games.length - count) * step - 1} on:click={() => move(1)} />
    {/if}
  </header>
  <div class="recent" class:hidden={!$expanded} bind:this={viewport} on:scroll={() => left = viewport.scrollLeft}
    style:gap={gap + "px"} style:grid-auto-columns={step - gap + "px"}>
    {#each games as game (game.id)}
      <article title={game.gamename}>
        <div class="art"><GameArtwork {game} /></div>
        <div class="info">
          <a href={workPath(game.id,game.gamename)} use:link>{game.gamename}</a>
          <p>
            {#if game.id === shortcutId}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="ショートカット">
                <title>ショートカット</title>
                <path d="M6 3h12v2h-2v6l3 3v2h-6v5l-1 2-1-2v-5H5v-2l3-3V5H6z"/>
              </svg>
            {/if}
            {game.lastPlayAt ? formatLastPlayed(game.lastPlayAt) : "ショートカット"}
          </p>
          {#if game.exePath || game.lnkPath}
            <LaunchButton {game} starting={startingIds.has(game.id)} on:play />
          {:else}
            <span class="unavailable">起動先未設定</span>
          {/if}
        </div>
      </article>
    {/each}
  </div>
</section>

<style>
  section { padding-bottom: 26px; }
  header, button, p { display: flex; align-items: center; }
  header { gap: 4px; min-height: 32px; }
  h2 { margin-right: auto; }
  header :global(.recent-arrow) { background: transparent; border: 0; }
  header :global(.recent-arrow > div) { width: 19px; height: 19px; color: rgb(var(--color-text-secondary)); }
  header :global(.recent-arrow:disabled) { opacity: .35; }
  header :global(.recent-arrow:enabled:hover) { background: rgb(var(--color-bg-tertiary)); }
  h2 button { background: transparent; height: 32px; font-size: 18px; font-weight: 700; color: inherit; width: auto; gap: 6px; }
  h2 button:enabled:hover { background: transparent; color: var(--highlight); }
  h2 span { color: rgb(var(--color-text-tertiary)); }
  .closed { transform: rotate(-90deg); }
  .recent { display: grid; grid-auto-flow: column; overflow-x: auto; scrollbar-width: none; scroll-snap-type: x mandatory; padding: 14px 0 4px; }
  .recent.hidden { display: none; }
  article {
    position: relative;
    display: flex;
    gap: 14px;
    padding: 10px;
    background: rgb(var(--color-bg-secondary));
    border: 1px solid var(--color-border-primary);
    border-radius: 12px;
    scroll-snap-align: start;
  }
  article:hover { border-color: rgb(var(--color-text-tertiary), .46); }
  .art { width: 34%; height: 108px; border-radius: 7px; overflow: hidden; flex-shrink: 0; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; padding: 2px 2px 2px 0; }
  a { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 14px; font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; }
  a::after { content: ""; position: absolute; inset: 0; border-radius: 11px; }
  a:focus-visible::after { box-shadow: inset 0 0 0 2px var(--highlight); }
  p { gap: 5px; margin: 4px 0 auto; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  p svg { color: var(--highlight); }
  .unavailable { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  @media (prefers-reduced-motion: no-preference) { .recent { scroll-behavior: smooth; } }
</style>
