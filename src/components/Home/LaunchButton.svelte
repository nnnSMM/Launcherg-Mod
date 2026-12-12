<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";
  import type { CollectionElement } from "@/lib/types";
  import { trackingState } from "@/store/trackingState";

  export let game: CollectionElement;
  export let starting: boolean;
  export let compact = false;
  export let primary = false;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  $: running = $trackingState?.sessions.some(s => s.gameId === game.id && s.phase === "tracking");
  $: action = starting ? "起動中" : running ? "前面に表示" : "プレイ";
</script>

{#if game.exePath || game.lnkPath}
  <button type="button" class:compact class:running class:primary disabled={starting}
    aria-label={game.gamename + "を" + action} title={action}
    on:click={() => dispatch("play", { id: game.id })}>
    {#if starting || running}
      <span aria-hidden="true" class={starting ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-open-in-new-rounded"}></span>
    {:else}
      <LibraryIcon name="play" size={compact ? 17 : 20} />
    {/if}
  </button>
{/if}

<style>
  button {
    display: grid;
    place-items: center;
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: rgb(var(--color-bg-tertiary));
    color: rgb(var(--color-text-primary));
    transition: background-color .14s ease-out, color .14s ease-out, transform .14s ease-out;
  }
  span { font-size: 18px; }
  .compact { width: 32px; height: 32px; background: transparent; border: 1px solid var(--color-border-primary); color: rgb(var(--color-text-secondary)); }
  .running { color: var(--highlight); background: var(--selection); }
  .primary, button:enabled:focus-visible { background: var(--action); color: white; }
  @media (hover: hover) {
    button:enabled:hover { background: var(--action); border-color: transparent; color: white; }
    button.primary:enabled:hover { background: var(--action-hover); }
    button:enabled:active { transform: scale(.93); }
  }
  @media (pointer: coarse) { button, .compact { width: 40px; height: 40px; } }
  @media (prefers-reduced-motion: reduce) { span { animation: none; } }
  button:focus-visible { outline-offset: -4px; outline-color: white !important; }
  button:disabled { cursor: wait; opacity: .65; }
</style>
