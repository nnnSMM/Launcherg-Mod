<script lang="ts">
  import { tick } from "svelte";
  import { get, type Readable } from "svelte/store";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { playStatusFilterKey, playStatusLabel } from "@/lib/playStatus";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import { startingGameIds } from "@/store/startProcessMap";
  import { trackingState } from "@/store/trackingState";
  import GameArtwork from "./GameArtwork.svelte";
  import LaunchButton from "./LaunchButton.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";

  export let loading = false;
  export let games: CollectionElement[];
  export let list: boolean;
  export let setVirtualHeight: (value: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let contentsScrollTo: ((y: number) => void) | undefined = undefined;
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

  // Preserve the first visible work when columns or row heights change.
  // Read scroll position only on reflow, never schedule writes on scroll.
  let previousGrid: { columns: number; row: number } | undefined;
  let anchor: { index: number; fraction: number; top: number } | undefined;
  function keepPosition(columns: number, row: number) {
    const old = previousGrid;
    previousGrid = { columns, row };
    if (!old || !contentsScrollTo) return;
    const offset = get(contentsScrollY);
    if (!offset) {
      anchor = undefined;
      return;
    }
    // Keep the original work across consecutive resizes, even if it is no longer in column one.
    if (!anchor || Math.abs(offset - anchor.top) > 1) {
      anchor = {
        index: Math.floor(offset / old.row) * old.columns,
        fraction: (offset % old.row) / old.row,
        top: offset,
      };
    }
    const next = Math.round((Math.floor(anchor.index / columns) + anchor.fraction) * row);
    anchor.top = next;
    if (next !== offset) void tick().then(() => contentsScrollTo?.(next));
  }
  $: if ($contentsWidth && !loading) keepPosition(columns, row);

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
        <div class="caption flex-1">
          <Skeleton width="78%" height="13px" className="mt-1" />
          <Skeleton width="42%" height="10px" className="mt-3" />
        </div>
        {#if list && $contentsWidth >= 740}
          <Skeleton width="var(--status-column)" height="11px" />
          <Skeleton width="var(--time-column)" height="11px" />
          <Skeleton width="var(--played-column)" height="11px" />
        {/if}
        <div class="launch"><Skeleton width="32px" height="32px" className="rounded-full" /></div>
      </div>
    {/each}
  {/if}
  {#each games.slice(first * columns, last * columns) as game (game.id)}
    {@const running = $trackingState?.sessions.find(s => s.gameId === game.id && s.phase === "tracking")}
    {@const status = running ? (running.isPaused ? "一時停止中" : "起動中") : playStatusLabel[game.playStatus]}
    <article data-game-id={game.id}>
      <a on:keydown={navigate} href={workPath(game.id,game.gamename)} use:link>
        <div class="cover" style:height={height + "px"}>
          <GameArtwork {game} />
          {#if game.likeAt}
            <span class="liked" role="img" aria-label="お気に入り"><i class="i-material-symbols-favorite-rounded"></i></span>
          {/if}
          {#if running && !list}
            <span class="running">{status}</span>
          {/if}
          {#if !list}
            <div class="preview" aria-hidden="true">
              <span>{playStatusLabel[game.playStatus]}</span><span>{formatPlayTime(game.totalPlayTimeSeconds)}</span>
            </div>
          {/if}
        </div>
        <div class="caption">
          <strong title={game.gamename}>{game.gamename}</strong>
          <span>{game.brandname || "—"}</span>
        </div>
        {#if list}
          <small><span class="status" data-state={running ? "playing" : playStatusFilterKey[game.playStatus]}>{status}</span><span class="duration">{formatPlayTime(game.totalPlayTimeSeconds)}</span></small>
          {#if $contentsWidth >= 740}
            <span class="played">{formatLastPlayed(game.lastPlayAt) || "—"}</span>
          {/if}
        {/if}
      </a>
      <div class="launch">
        <LaunchButton {game} compact starting={$startingGameIds.has(game.id)} on:play />
      </div>
    </article>
  {/each}
</div>

<style>
  .shelf { display: grid; position: absolute; width: 100%; }
  article,.placeholder { position: relative; min-width: 0; }
  a { display: block; scroll-margin-block: 10px; min-width: 0; border-radius: 9px; }
  .cover { position: relative; border-radius: 9px; overflow: hidden; background: rgb(var(--color-bg-secondary)); }
  .cover::after { content: ""; position: absolute; inset: 0; border-radius: inherit; border: 1px solid var(--color-border-primary); }
  a:hover .cover::after { border-color: rgb(var(--color-text-primary), .3); }
  .caption { min-width: 0; padding: 10px 44px 0 0; }
  .caption span,small,small span { display: block; color: rgb(var(--color-text-tertiary)); font-size: 12px; line-height: 19px; }
  .caption span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 3px; }
  strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 14px; line-height: 20px; font-weight: 600; overflow: hidden; overflow-wrap: anywhere; }
  a:is(:hover, :focus-visible) strong { color: var(--highlight); }
  .preview {
    position: absolute;
    inset: auto 0 0;
    display: flex;
    justify-content: space-between;
    gap: 4px;
    padding: 28px 12px 10px;
    color: white;
    background: linear-gradient(transparent, #080e1bd9 78%);
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    opacity: 0;
    pointer-events: none;
  }
  a:focus-visible .preview { opacity: 1; }
  @media (hover: hover) { a:hover .preview { opacity: 1; } }
  .launch { position: absolute; right: 0; bottom: 50px; }
  .liked,.running { position: absolute; top: 9px; background: #0b1221c9; color: white; border-radius: 6px; display: grid; place-items: center; }
  .liked { right: 9px; width: 26px; height: 26px; color: #ff7a99; }
  .running { left: 9px; padding: 4px 8px; font-size: 12px; }
  :global(html[data-theme="light"]) .preview {
    color: rgb(var(--color-text-primary));
    background: linear-gradient(transparent, rgba(var(--color-bg-secondary), .92) 56%, rgb(var(--color-bg-secondary)));
  }
  :global(html[data-theme="light"]) :is(.liked, .running) {
    background: rgba(var(--color-bg-secondary), .94);
    box-shadow: 0 0 0 1px var(--color-border-primary);
    color: rgb(var(--color-text-primary));
  }
  :global(html[data-theme="light"]) .liked { color: rgb(var(--color-accent-error)); }
  small { text-align: right; font-variant-numeric: tabular-nums; color: rgb(var(--color-text-secondary)); }
  .placeholder .cover { background: var(--skeleton-fill); }
  .list .placeholder { border-bottom: 1px solid var(--color-border-primary); }
  .list .placeholder,.list article,.list a { display: flex; gap: 16px; align-items: center; }
  .list article { border-bottom: 1px solid var(--color-border-primary); }
  .list article:is(:hover, :focus-within)::before {
    content: "";
    position: absolute;
    inset: 2px -10px;
    border-radius: 8px;
    background: rgb(var(--color-bg-tertiary));
    pointer-events: none;
    z-index: -1;
  }
  .list .liked { top: 3px; right: 3px; width: 18px; height: 18px; font-size: 12px; border-radius: 4px; }
  .list small { flex: none; }
  .list .status { display: flex; align-items: center; justify-content: flex-end; gap: 7px; color: rgb(var(--color-text-secondary)); }
  .status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: rgb(var(--color-text-tertiary)); }
  .status[data-state="playing"]::before { background: var(--highlight); }
  .status[data-state="cleared"]::before { background: #2eaf7b; }
  .status[data-state="interrupted"]::before { background: #cf9140; }
  .played { width: var(--played-column); flex: none; text-align: right; font-size: 13px; color: rgb(var(--color-text-secondary)); }
  .list a:has(.played) small { display: flex; gap: 16px; }
  .list a:has(.played) .status { width: var(--status-column); justify-content: flex-start; font-size: 13px; }
  .list a:has(.played) .duration { width: var(--time-column); font-size: 13px; color: rgb(var(--color-text-secondary)); }
  .list a { flex: 1; }
  .list .cover { width: 74px; flex-shrink: 0; border-radius: 6px; }
  .list .caption { flex: 1; padding: 0; }
  .list .launch { position: static; width: 32px; }
  .narrow strong { font-size: 13px; }
  .narrow.list .placeholder,.narrow.list article,.narrow.list a { gap: 8px; }
  .narrow.list .cover { width: 48px; }
  @media (pointer: coarse) {
    .caption { padding-right: 46px; }
    .launch { bottom: 44px; }
    .list .launch { width: 40px; }
  }
  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    .preview { transition: opacity .14s ease-out; }
    .cover :global(img) { transition: transform .18s ease-out; }
    a:hover .cover :global(img) { transform: scale(1.02); }
  }
</style>
