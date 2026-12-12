<script lang="ts">
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import LaunchButton from "./LaunchButton.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import GameArtwork from "./GameArtwork.svelte";

  export let games: CollectionElement[];
  export let shortcutId: number | null;
  export let startingIds: ReadonlySet<number>;

  export let expanded = true;
  let viewport: HTMLDivElement;
  let width = 0;
  let left = 0;
  let destination: number | null = null;
  const gap = 32;
  $: count = Math.max(1, Math.floor((width + gap) / 338));
  $: step = (width + gap) / count;
  $: last = Math.max(0, games.length - count);
  $: visible = Math.min(last, Math.max(0, Math.round(left / step)));
  $: index = destination ?? visible;
  $: if (destination !== null && (destination > last || !expanded)) destination = null;

  function trackScrollEnd(node: HTMLDivElement) {
    const reset = () => { destination = null; };
    node.addEventListener("scrollend", reset);
    return { destroy: () => node.removeEventListener("scrollend", reset) };
  }

  function move(direction: number, event: MouseEvent) {
    // Repeated presses advance from the requested item, even mid-scroll.
    const next = Math.min(last, Math.max(0, index + direction));
    const smooth = event.detail > 0 && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    destination = smooth && Math.abs(next * step - viewport.scrollLeft) > 1 ? next : null;
    viewport.scrollTo({ left: next * step, behavior: smooth ? "smooth" : "auto" });
  }
</script>

<section bind:clientWidth={width} aria-label="最近のプレイ">
  <header>
    <h2>
      <button aria-expanded={expanded} on:click={() => expanded = !expanded}>
        {games.length === 1 && !games[0].lastPlayAt ? "ショートカット" : "最近のプレイ"}
        <span class:closed={!expanded}><LibraryIcon name="down" /></span>
      </button>
    </h2>
    {#if expanded && last}
      <span class="range">{visible + 1}–{visible + count} / {games.length}</span>
      <button class="arrow" aria-label="前の作品" disabled={index === 0} on:click={event => move(-1, event)}>
        <LibraryIcon name="previous" />
      </button>
      <button class="arrow" aria-label="次の作品" disabled={index === last} on:click={event => move(1, event)}>
        <LibraryIcon name="next" />
      </button>
    {/if}
  </header>
  <div class="recent" class:hidden={!expanded} bind:this={viewport} use:trackScrollEnd
    on:scroll={() => left = viewport.scrollLeft}
    on:focusin={() => destination = null} on:wheel={() => destination = null} on:pointerdown={() => destination = null}
    style:gap={gap + "px"} style:grid-auto-columns={step - gap + "px"}>
    {#each games as game (game.id)}
      <article>
        <a title={game.gamename} href={workPath(game.id,game.gamename)} use:link>
          <div class="art"><GameArtwork {game} /></div>
          <div class="info">
            <strong>{game.gamename}</strong>
            <p>
              {#if game.id === shortcutId}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="ショートカット">
                  <title>ショートカット</title>
                  <path d="M6 3h12v2h-2v6l3 3v2h-6v5l-1 2-1-2v-5H5v-2l3-3V5H6z"/>
                </svg>
              {/if}
              {game.lastPlayAt ? formatLastPlayed(game.lastPlayAt) : "ショートカット"}
            </p>
          </div>
        </a>
        {#if game.exePath || game.lnkPath}
          <LaunchButton {game} starting={startingIds.has(game.id)} primary={game.id === shortcutId} on:play />
        {:else}
          <span class="unavailable">起動先未設定</span>
        {/if}
      </article>
    {/each}
  </div>
</section>

<style>
  section { padding-bottom: 24px; }
  header, button, p, article, a { display: flex; align-items: center; }
  header { gap: 4px; }
  h2 { margin-right: auto; }
  button { background: transparent; height: 36px; border-radius: 8px; }
  .arrow { width: 36px; justify-content: center; color: rgb(var(--color-text-secondary)); }
  .arrow:disabled { opacity: .32; }
  .arrow:enabled:hover { background: rgb(var(--color-bg-tertiary)); }
  .range, p, .unavailable { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
  .range { margin-right: 8px; white-space: nowrap; }
  h2 button { font-size: 19px; font-weight: 700; color: inherit; gap: 6px; }
  h2 button:hover, a:hover strong, p svg { color: var(--highlight); }
  h2 span { color: rgb(var(--color-text-tertiary)); }
  .closed { transform: rotate(-90deg); }
  .recent { display: grid; grid-auto-flow: column; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; scroll-snap-type: x mandatory; padding: 12px 0 24px; border-bottom: 1px solid var(--color-border-primary); }
  .recent.hidden { display: none; }
  article { gap: 10px; scroll-snap-align: start; min-width: 0; position: relative; }
  article + article::before { content: ""; position: absolute; left: -16px; height: 54px; border-left: 1px solid var(--color-border-primary); }
  a { flex: 1; min-width: 0; gap: 14px; border-radius: 9px; }
  a:focus-visible { outline-offset: -2px; }
  .art { width: 29%; max-width: 100px; height: 76px; border-radius: 8px; overflow: hidden; flex-shrink: 0; }
  .info { min-width: 0; }
  strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 14px; font-weight: 600; line-height: 21px; overflow-wrap: anywhere; }
  p { gap: 5px; margin-top: 5px; line-height: 18px; }
  @media (max-width: 480px) { .range { display: none; } }
</style>
