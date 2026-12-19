<script lang="ts">
  import LibraryIcon from "./LibraryIcon.svelte";

  export let selected: boolean | undefined = undefined;
  export let text: string;
  export let withBorderTop = false;
  export let showIcon = false;
  export let icon = "";
  export let destructive = false;
</script>

{#if withBorderTop}<div class="divider" role="separator" />{/if}
<button type="button" aria-pressed={selected} on:click class:destructive>
  {#if icon}<span class="symbol {icon}" aria-hidden="true"></span>{/if}
  <span class="name">{text}</span>
  {#if showIcon && selected}<LibraryIcon name="check" size={17} />{/if}
</button>

<style>
  .divider { height: 1px; margin: 5px 6px; background: var(--color-border-primary); }
  button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 36px;
    text-align: left;
    padding: 7px 10px;
    border-radius: 7px;
    background: transparent;
    color: rgb(var(--color-text-primary));
    font-size: 13px;
    font-weight: 500;
    line-height: 1.5;
  }
  .name { flex: 1; overflow-wrap: anywhere; }
  .symbol { flex: none; width: 17px; height: 17px; color: rgb(var(--color-text-tertiary)); }
  button:hover { background: rgb(var(--color-bg-tertiary)); }
  button:hover .symbol, button[aria-pressed=true] .symbol, button.destructive .symbol { color: inherit; }
  button[aria-pressed=true] {
    color: var(--highlight, rgb(var(--color-text-link)));
    background: var(--selection, rgba(var(--color-accent-primary), .16));
    font-weight: 650;
  }
  button.destructive { color: #ff9797; }
  :global(html[data-theme="light"]) button.destructive { color: #b52237; }
  button.destructive:hover { background: rgba(223, 61, 79, .12); }
  @media (pointer: coarse) { button { min-height: 44px; } }
</style>
