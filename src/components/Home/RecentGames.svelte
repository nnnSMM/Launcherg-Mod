<script lang="ts">
  import { createEventDispatcher, tick } from "svelte";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import LaunchButton from "./LaunchButton.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import GameArtwork from "./GameArtwork.svelte";

  export let games: CollectionElement[];
  export let shortcutId: number | null;
  export let startingIds: ReadonlySet<number>;

  export let expanded = true;
  export let loading = false;
  export let initialGameId: number | null = null;
  const dispatch = createEventDispatcher<{ position: number }>();
  let remembered = initialGameId;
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

  // The shortcut can arrive after the collection and shift every card.
  $: if (width && expanded && remembered !== null) {
    const item = games.findIndex(game => game.id === remembered);
    if (item >= 0) {
      const target = Math.min(item, last) * step;
      void tick().then(() => {
        if (viewport && expanded) viewport.scrollTo({ left: target });
      });
    }
  }

  function rememberPosition() {
    left = viewport.scrollLeft;
    const game = games[Math.round(left / step)];
    if (expanded && width && game) dispatch("position", game.id);
  }

  function trackScrollEnd(node: HTMLDivElement) {
    const reset = () => { destination = null; };
    node.addEventListener("scrollend", reset);
    return { destroy: () => node.removeEventListener("scrollend", reset) };
  }

  function goTo(target: number, animate: boolean) {
    remembered = null;
    const next = Math.min(last, Math.max(0, target));
    const smooth = animate && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    destination = smooth && Math.abs(next * step - viewport.scrollLeft) > 1 ? next : null;
    viewport.scrollTo({ left: next * step, behavior: smooth ? "smooth" : "auto" });
  }

  function moveBy(direction: number, event: MouseEvent) {
    // A second press can arrive before the browser dispatches scroll.
    const current = destination ?? Math.round(viewport.scrollLeft / step);
    goTo(current + direction, event.detail > 0);
  }

  // Touch keeps its native scrolling. Capture the pressed child so a normal
  // click still reaches its link or launch button, even with a little jitter.
  let press: { id: number; x: number; y: number; left: number } | null = null;
  let dragged = false;

  function startDrag(event: PointerEvent) {
    dragged = false;
    remembered = null;
    destination = null;
    if (!last || event.pointerType !== "mouse" || event.button !== 0) return;
    (event.target as Element).setPointerCapture(event.pointerId);
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft };
  }

  function drag(event: PointerEvent) {
    if (!press || event.pointerId !== press.id) return;
    const distance = press.x - event.clientX;
    if (!dragged && Math.hypot(distance, event.clientY - press.y) < 6) return;
    if (!dragged) dragged = true;
    viewport.scrollLeft = press.left + distance;
  }

  function endDrag(event: PointerEvent) {
    if (!press || event.pointerId !== press.id) return;
    const start = press.left;
    // Re-enabling CSS snapping can immediately rewind scrollLeft to the
    // previous card. Decide the destination from the pointer first.
    const distance = event.type === "pointerup" ? press.x - event.clientX : 0;
    press = null;
    if (!dragged) return;
    const shift = Math.abs(distance) < Math.min(52, step * 0.16)
      ? 0 : Math.sign(distance) * Math.max(1, Math.round(Math.abs(distance) / step));
    goTo(Math.round(start / step) + shift, true);
  }

  function preventDragClick(event: MouseEvent) {
    if (!dragged || !event.detail) return;
    dragged = false;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<section bind:clientWidth={width} aria-label="最近のプレイ">
  <header>
    <h2>
      <button disabled={loading} aria-expanded={expanded} on:click={() => expanded = !expanded}>
        {games.length === 1 && !games[0].lastPlayAt ? "ショートカット" : "最近のプレイ"}
        <span class:closed={!expanded}><LibraryIcon name="down" /></span>
      </button>
    </h2>
    {#if expanded && last}
      <span class="range" aria-live="polite" aria-atomic="true">{index + 1}{count > 1 ? "–" + (index + count) : ""} / {games.length}</span>
      <button type="button" class="arrow" aria-label="前の作品" disabled={index === 0} on:click={event => moveBy(-1, event)}>
        <LibraryIcon name="previous" size={20} />
      </button>
      <button type="button" class="arrow" aria-label="次の作品" disabled={index === last} on:click={event => moveBy(1, event)}>
        <LibraryIcon name="next" size={20} />
      </button>
    {/if}
  </header>
  <div class="recent" role="presentation" class:dragging={!!press && dragged} class:scrollable={last > 0} class:hidden={!expanded} bind:this={viewport} use:trackScrollEnd
    on:scroll={rememberPosition}
    on:focusin={() => destination = null} on:wheel={() => { destination = null; remembered = null; }} on:pointerdown={startDrag}
    on:pointermove={drag} on:pointerup={endDrag} on:pointercancel={endDrag} on:lostpointercapture={endDrag}
    on:click|capture={preventDragClick}
    style:gap={gap + "px"} style:grid-auto-columns={step - gap + "px"}>
    {#if loading && expanded}
      {#each Array(count) as _}
        <article aria-hidden="true">
          <div class="flex items-center gap-[14px] min-w-0 flex-1">
            <div class="art"><Skeleton height="100%" /></div>
            <div class="flex-1">
              <Skeleton width="80%" height="13px" />
              <Skeleton width="38%" height="10px" className="mt-3" />
            </div>
          </div>
          <Skeleton width="38px" height="38px" className="rounded-full" />
        </article>
      {/each}
    {/if}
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
  section { padding-bottom: 12px; }
  header, button, p, article, a { display: flex; align-items: center; }
  header { gap: 4px; }
  h2 { margin-right: auto; }
  button { background: transparent; height: 36px; border-radius: 8px; }
  .arrow {
    width: 38px;
    justify-content: center;
    border: 1px solid var(--color-border-primary);
    background: rgb(var(--color-bg-secondary));
    color: rgb(var(--color-text-primary));
  }
  .arrow + .arrow { margin-left: 2px; }
  .arrow:disabled { color: rgb(var(--color-text-tertiary)); opacity: .5; }
  .arrow:enabled:hover { background: rgb(var(--color-bg-tertiary)); }
  .arrow:enabled:active { color: var(--highlight); background: var(--selection); }
  .range, p, .unavailable { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
  .range { font-variant-numeric: tabular-nums; margin-right: 8px; white-space: nowrap; }
  h2 button { font-size: 19px; font-weight: 700; color: inherit; gap: 6px; }
  h2 button:hover, a:hover strong, p svg { color: var(--highlight); }
  h2 span { color: rgb(var(--color-text-tertiary)); }
  .closed { transform: rotate(-90deg); }
  .recent { display: grid; grid-auto-flow: column; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none !important; scroll-snap-type: x mandatory; padding: 12px 0 24px; border-bottom: 1px solid var(--color-border-primary); }
  .scrollable { user-select: none; cursor: grab; }
  .scrollable a { cursor: grab; }
  .recent.dragging { scroll-snap-type: none; }
  .recent.dragging, .recent.dragging :global(*) { cursor: grabbing; }
  .recent.hidden { display: none; }
  article { gap: 10px; scroll-snap-align: start; min-width: 0; position: relative; }
  article + article::before { content: ""; position: absolute; left: -16px; height: 54px; border-left: 1px solid var(--color-border-primary); }
  a { flex: 1; min-width: 0; gap: 14px; border-radius: 9px; }
  a:focus-visible { outline-offset: -2px; }
  .art { width: 29%; max-width: 100px; height: 76px; border-radius: 8px; overflow: hidden; flex-shrink: 0; }
  .info { min-width: 0; }
  strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 14px; font-weight: 600; line-height: 21px; overflow-wrap: anywhere; }
  p { gap: 5px; margin-top: 5px; line-height: 18px; }
  @media (pointer: coarse) { .arrow { height: 42px; width: 42px; } }
  @media (max-width: 480px) { .range { display: none; } }
</style>
