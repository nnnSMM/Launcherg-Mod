<script lang="ts">
  import { createEventDispatcher } from "svelte";

  export let value: boolean;
  export let disabled = false;

  const dispather = createEventDispatcher<{ update: { value: boolean } }>();
  $: {
    dispather("update", { value });
  }
</script>

<input
  type="checkbox"
  checked={value}
  {disabled}
  on:change={(e) => {
    if (disabled) return;
    value = e.currentTarget.checked;
  }}
/>

<style>
  input {
    width: 16px;
    height: 16px;
    accent-color: rgb(var(--color-accent-accent));
    cursor: pointer;
  }
  input:disabled { cursor: not-allowed; }
  input:focus-visible { outline: 2px solid rgb(var(--color-text-link)); outline-offset: 3px; }
</style>
