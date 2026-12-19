<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";

  export let value: string;
  export let placeholder: string = "";
  export let ariaLabel: string | undefined = undefined;

  export let globalSearch = false;
  export let showSubmit = false;
  const dispatch = createEventDispatcher<{ submit: void; results: KeyboardEvent }>();
  function keydown(event: KeyboardEvent) {
    if (!globalSearch || event.isComposing) return;
    if (event.key === "ArrowDown" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      dispatch("results", event);
    } else if (event.key === "Enter") {
      event.preventDefault();
      dispatch("submit");
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (value) value = "";
      else input?.blur();
    }
  }

  let input: HTMLInputElement | null = null;
  const clearLabel =
    "\u691c\u7d22\u6587\u5b57\u5217\u3092\u30af\u30ea\u30a2";
</script>

<svelte:window
  on:keydown={(e) => {
    if (e.key === "/" && !e.defaultPrevented && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (!input?.getClientRects().length || e.composedPath().some(node =>
        node instanceof HTMLElement && (node.matches("input,textarea,select") || node.isContentEditable)
      )) {
        return;
      }
      e.preventDefault();
      input.focus();
      input.select();
    }
  }}
/>
<div
  class="relative min-w-0 w-full"
>
  <label
    class="group cursor-text w-full flex items-center gap-2 px-2 py-1 border border-border-primary rounded bg-transparent focus-within:border-accent-accent focus-within:ring-2 focus-within:ring-accent-accent/20 focus-within:bg-transparent transition-colors relative min-w-0"
  >
    <LibraryIcon name="search" />
    <input
      bind:this={input}
      on:keydown={keydown}
      bind:value
      {placeholder}
      aria-label={ariaLabel || placeholder}
      aria-keyshortcuts={globalSearch ? "/" : undefined}
      type="search"
      class="w-full min-w-0 flex-1 text-body2 text-text-primary bg-transparent placeholder-text-placeholder outline-none"
    />
    {#if value && globalSearch}
      <span class="shrink-0" class:w-5={!showSubmit} class:w-14={showSubmit}></span>
    {:else if globalSearch}
      <kbd aria-hidden="true">/</kbd>
    {/if}
  </label>
  {#if value !== ""}
    <button
        type="button"
        on:click={() => { value = ""; input?.focus(); }}
        aria-label={clearLabel}
        title={clearLabel}
        class="clear-search"
      ><LibraryIcon name="close" /></button>
    {#if globalSearch && showSubmit}
      <button class="submit-search" type="button" aria-label="ライブラリで検索" on:click={() => dispatch("submit")}>
        <span class="i-material-symbols-keyboard-return-rounded"></span>
      </button>
    {/if}
  {/if}
</div>
<style>
  .clear-search { background: transparent; position: absolute; right: 4px; top: 50%; transform: translateY(-50%); width: 28px; height: 28px; display: grid; place-items: center; border-radius: 6px; color: rgb(var(--color-text-tertiary)); }
  .clear-search:hover { background: rgb(var(--color-bg-button-hover)); color: rgb(var(--color-text-primary)); }
  .submit-search { position:absolute; right:36px; top:50%; transform:translateY(-50%); height:28px; width:28px; border-radius:5px; display:grid; place-items:center; background:var(--selection); color:var(--highlight); }
  .submit-search span { font-size:17px; }
</style>
