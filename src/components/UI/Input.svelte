<script lang="ts">
  import { createEventDispatcher, onMount, tick } from "svelte";

  export let label = "";
  export let ariaLabel: string | undefined = undefined;
  export let hint = "";
  export let value: string;
  export let placeholder: string = "";
  export let autofocus = false;
  export let disabled = false;

  export let bgClass = "bg-bg-primary";

  const dispatcher = createEventDispatcher<{ update: { value: string } }>();

  let input: HTMLInputElement | null = null;

  onMount(async () => {
    if (!autofocus) {
      return;
    }
    await tick();
    input?.focus();
  });
</script>

<label>
  {#if label}
    <div class="field-label text-text-primary text-body font-medium">
      {label}
      {#if hint}<span>{hint}</span>{/if}
    </div>
  {/if}
  <div
    class="ui-field w-full border-2px border-solid border-border-primary rounded transition-colors {disabled ? '' : 'focus-within:border-accent-accent'}"
  >
    <input
      bind:this={input}
      bind:value
      type="text"
      aria-label={ariaLabel ?? (!label && placeholder ? placeholder : undefined)}
      on:input={(e) => dispatcher("update", { value: e.currentTarget.value })}
      {placeholder}
      {disabled}
      class="w-full border-none outline-none rounded {bgClass} p-x-3 p-y-1 text-input text-text-primary transition-colors placeholder-ui-tertiary disabled:opacity-50 disabled:cursor-not-allowed"
    />
  </div>
</label>

<style>
  label { display: block; }
  .field-label { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin-bottom: 6px; }
  .field-label span { font-size: 12px; font-weight: 400; color: rgb(var(--color-text-tertiary)); }
</style>
