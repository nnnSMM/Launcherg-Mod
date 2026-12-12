<script lang="ts">
  import type { Readable } from "svelte/store";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { playStatusLabel } from "@/lib/playStatus";
  import { formatPlayTime } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import { startingGameIds } from "@/store/startProcessMap";
  import { trackingState } from "@/store/trackingState";
  import GameArtwork from "./GameArtwork.svelte";
  import LaunchButton from "./LaunchButton.svelte";

  export let loading = false;
  export let games: CollectionElement[];
  export let list: boolean;
  export let setVirtualHeight: (value: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let containerHeight: Readable<number>;

  $: narrow = $contentsWidth < 540;
  $: gap = narrow ? 12 : 20;
  $: columns = list ? 1 : Math.max(1, Math.floor(($contentsWidth + gap) / (narrow ? 158 : 216)));
  $: width = ($contentsWidth + gap) / columns - gap;
  $: height = list ? 54 : Math.round(width * .76);
  $: row = list ? 82 : height + 92;
  $: rows = loading ? (list ? 8 : 2) : Math.ceil(games.length / columns);
  $: setVirtualHeight(rows * row);
  $: first = Math.max(0, Math.min(rows - 1, Math.floor($contentsScrollY / row) - 1));
  $: last = Math.ceil(($contentsScrollY + $containerHeight) / row) + 1;

  function navigate(event: KeyboardEvent) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.currentTarget as HTMLAnchorElement;
    const links = Array.from(link.closest(".shelf")!.querySelectorAll("a"));
    const index = links.indexOf(link);
    const delta = event.key === "ArrowDown" ? columns : event.key === "ArrowUp" ? -columns
      : event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!delta) return;
    const target = links[index + delta] ?? (event.key === "ArrowUp" && first === 0
      ? document.querySelector<HTMLInputElement>(".global-search input")
      : null);
    if (target) {
      event.preventDefault();
      target.focus();
      target.scrollIntoView?.({ block: "nearest" });
    }
  }
</script>

<div class="shelf" class:list class:narrow style:top={first * row + "px"}
  style:grid-template-columns={"repeat(" + columns + ",minmax(0,1fr))"}
  style:grid-auto-rows={row + "px"} style:column-gap={gap + "px"}>
  {#if loading}
    {#each Array(rows * columns) as _}
      <div class="placeholder" aria-hidden="true">
        <div class="cover" style:height={height + "px"}></div>
        <div class="lines"></div>
      </div>
    {/each}
  {/if}
  {#each games.slice(first * columns, last * columns) as game (game.id)}
    {@const running = $trackingState?.sessions.find(s => s.gameId === game.id && s.phase === "tracking")}
    <article>
      <a on:keydown={navigate} href={workPath(game.id,game.gamename)} use:link title={game.gamename}>
        <div class="cover" style:height={height + "px"}>
          <GameArtwork {game} />
          {#if game.likeAt && !list}
            <span class="liked" role="img" aria-label="お気に入り"><i class="i-material-symbols-favorite-rounded"></i></span>
          {/if}
          {#if running && !list}
            <span class="running">{running.isPaused ? "一時停止中" : "起動中"}</span>
          {/if}
        </div>
        <div class="caption">
          <strong>{game.gamename}</strong>
          <span>{game.brandname || "—"}</span>
        </div>
      </a>
      {#if list}
        <small>{running ? (running.isPaused ? "一時停止中" : "起動中") : playStatusLabel[game.playStatus]}<span>{formatPlayTime(game.totalPlayTimeSeconds)}</span></small>
      {/if}
      <div class="launch">
        <LaunchButton {game} compact starting={$startingGameIds.has(game.id)} on:play />
      </div>
    </article>
  {/each}
</div>

<style>
  .shelf { display: grid; position: absolute; width: 100%; }
  article { position: relative; min-width: 0; }
  a { display: block; scroll-margin-block: 10px; min-width: 0; border-radius: 9px; }
  .cover { position: relative; border-radius: 9px; overflow: hidden; background: rgb(var(--color-bg-secondary)); }
  .cover::after { content: ""; position: absolute; inset: 0; border-radius: inherit; border: 1px solid var(--color-border-primary); }
  a:hover .cover::after { border-color: rgb(var(--color-text-primary), .3); }
  .caption { min-width: 0; padding: 10px 44px 0 0; }
  .caption span,small,small span { display: block; color: rgb(var(--color-text-tertiary)); font-size: 12px; line-height: 19px; }
  .caption span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 3px; }
  strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 14px; line-height: 20px; font-weight: 600; overflow: hidden; overflow-wrap: anywhere; }
  a:hover strong { color: var(--highlight); }
  .launch { position: absolute; right: 0; bottom: 50px; }
  .liked,.running { position: absolute; top: 9px; background: #0b1221c9; color: white; border-radius: 6px; display: grid; place-items: center; }
  .liked { right: 9px; width: 26px; height: 26px; color: #ff7a99; }
  .running { left: 9px; padding: 4px 8px; font-size: 12px; }
  small { text-align: right; font-variant-numeric: tabular-nums; color: rgb(var(--color-text-secondary)); }
  .placeholder .lines { margin-top: 12px; width: 65%; height: 12px; border-radius: 4px; background: rgb(var(--color-bg-tertiary)); }
  .list .placeholder .lines { margin: 0; }
  .list .placeholder,.list article,.list a { display: flex; gap: 16px; align-items: center; }
  .list article { border-bottom: 1px solid var(--color-border-primary); }
  .list a { flex: 1; }
  .list .cover { width: 74px; flex-shrink: 0; border-radius: 6px; }
  .list .caption { padding: 0; }
  .list .launch { position: static; width: 32px; }
  .narrow strong { font-size: 13px; }
  .narrow.list article,.narrow.list a { gap: 8px; }
  .narrow.list .cover { width: 48px; }
  @media (pointer: coarse) {
    .caption { padding-right: 46px; }
    .launch { bottom: 44px; }
    .list .launch { width: 40px; }
  }
  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    .cover :global(img) { transition: transform .18s ease-out; }
    a:hover .cover :global(img) { transform: scale(1.02); }
  }
</style>
