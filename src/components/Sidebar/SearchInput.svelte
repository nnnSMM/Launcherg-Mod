<script lang="ts">
  import { createEventDispatcher } from "svelte";

  export let value: string;
  export let placeholder: string = "";
  export let ariaLabel: string | undefined = undefined;

  export let globalSearch = false;
  export let showSubmit = false;
  const dispatch = createEventDispatcher<{ submit: void }>();
  function keydown(event: KeyboardEvent) {
    if (!globalSearch || event.isComposing) return;
    if (event.key === "Enter") {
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
      setTimeout(() => {
        if (input?.isConnected && input.getClientRects().length) {
          input.focus();
        }
      }, 20);
    }
  }}
/>
<div
  class="relative min-w-0 w-full"
>
  <label
    class="group cursor-text w-full flex items-center gap-2 px-2 py-1 border border-border-primary rounded bg-transparent focus-within:border-accent-accent focus-within:ring-2 focus-within:ring-accent-accent/20 focus-within:bg-transparent transition-all relative min-w-0"
  >
    <div class="w-5 h-5 i-material-symbols-search color-text-primary shrink-0" />
    <input
      bind:this={input}
      on:keydown={keydown}
      bind:value
      {placeholder}
      aria-label={ariaLabel || placeholder}
      type="search"
      class="w-full min-w-0 flex-1 text-body2 text-text-primary bg-transparent placeholder-text-placeholder transition-all outline-none"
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
        class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 i-material-symbols-cancel-outline-rounded color-text-primary"
      />
    {#if globalSearch && showSubmit}
      <button class="submit-search" type="button" aria-label="ライブラリで検索" on:click={() => dispatch("submit")}>
        <span class="i-material-symbols-keyboard-return-rounded"></span>
      </button>
    {/if}
  {/if}
</div>
<style>
  .submit-search { position:absolute; right:36px; top:50%; transform:translateY(-50%); height:24px; width:28px; border-radius:5px; display:grid; place-items:center; background:var(--selection); color:var(--highlight); }
  .submit-search span { font-size:17px; }
</style>
