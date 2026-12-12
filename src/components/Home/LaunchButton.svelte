<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import type { CollectionElement } from "@/lib/types";
  import { trackingState } from "@/store/trackingState";

  export let game: CollectionElement;
  export let starting: boolean;
  export let compact = false;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  $: running = $trackingState?.sessions.some(s => s.gameId === game.id && s.phase === "tracking");
  $: action = starting ? "起動中" : running ? "前面に表示" : "プレイ";
</script>

{#if game.exePath || game.lnkPath}
  <button type="button" class:compact class:running disabled={starting}
    aria-label={game.gamename + "を" + action} title={action}
    on:click={() => dispatch("play", { id: game.id })}>
    <span aria-hidden="true" class={starting ? "i-material-symbols-progress-activity animate-spin"
      : running ? "i-material-symbols-open-in-new-rounded" : "i-material-symbols-play-arrow-rounded"}></span>
    {#if !compact}{action}{/if}
  </button>
{/if}

<style>
  button {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    gap: 4px;
    height: 32px;
    padding: 0 14px 0 10px;
    border-radius: 7px;
    font-weight: 650;
    font-size: 13px;
    color: white;
    background: var(--action);
    transition: background .14s, color .14s;
  }
  span { font-size: 19px; }
  .compact {
    width: 32px;
    padding: 0;
    background: rgb(var(--color-bg-tertiary));
    color: rgb(var(--color-text-secondary));
  }
  .compact.running { color: var(--highlight); }
  button:hover,button:focus-visible { background: var(--action-hover); color: white; }
  button:disabled { cursor: wait; opacity: .65; }
</style>
