<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";
  import { folderKey } from "./importFolders";

  export let label: string;
  export let folders: Map<string, string>;
  export let selected: Set<string>;
  export let disabled: boolean;

  const dispatch = createEventDispatcher<{ change: Set<string> }>();
  let expanded = false;
  let query = "";
  $: term = expanded ? folderKey(query) || query.trim() : "";
  $: visible = term ? [...folders.keys()].filter(key => key.includes(term)) : [...folders.keys()];
  $: checked = term ? visible.filter(key => selected.has(key)).length : selected.size;

  function change(keys: string[], value: boolean) {
    if (disabled) return;
    const next = new Set(selected);
    for (const key of keys) {
      if (value) next.add(key);
      else next.delete(key);
    }
    dispatch("change", next);
  }
</script>

<div class="folder-group" role="group" aria-label={label}>
  <div class="heading">
    <button type="button" class="expand" aria-expanded={expanded} on:click={() => expanded = !expanded}>
      <LibraryIcon name={expanded ? "down" : "next"} size={16} />
      <strong>{label}</strong>
      <span>{selected.size} / {folders.size}件</span>
    </button>
    <div class="actions">
      <button type="button" disabled={disabled || checked === visible.length}
        on:click={() => change(visible, true)}>{term ? "検索結果を選択" : "すべて選択"}</button>
      <button type="button" disabled={disabled || !checked}
        on:click={() => change(visible, false)}>{term ? "検索結果を解除" : "すべて解除"}</button>
    </div>
  </div>
  {#if expanded}
    {#if folders.size > 6}
      <div class="search">
        <LibraryIcon name="search" size={16} />
        <input type="search" bind:value={query} aria-label={label + "のフォルダーを検索"} placeholder="フォルダー名・パスで検索" />
      </div>
    {/if}
    <div class="options">
      {#each visible as key (key)}
        {@const path = folders.get(key) ?? ""}
        {@const split = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1}
        <label>
          <input type="checkbox" checked={selected.has(key)} {disabled}
            on:change={event => change([key], event.currentTarget.checked)} />
          <span><span class="parent">{path.slice(0, split)}</span><strong>{path.slice(split)}</strong></span>
        </label>
      {:else}
        <p>一致するフォルダーはありません</p>
      {/each}
    </div>
  {/if}
</div>

<style>
  .folder-group { background: rgb(var(--color-bg-primary)); border-radius: 9px; border: 1px solid var(--color-border-primary); }
  .heading, .actions, button, label, .search { display: flex; align-items: center; }
  .heading { flex-wrap: wrap; padding: 4px 6px; }
  button { padding: 0 8px; min-height: 34px; border-radius: 6px; background: transparent; }
  .expand { flex: 1 0 auto; flex-wrap: wrap; gap: 6px; color: inherit; min-height: 38px; }
  .expand span { color: rgb(var(--color-text-secondary)); font-size: 12px; }
  .actions { margin-left: auto; }
  .actions button { font-size: 13px; font-weight: 550; color: rgb(var(--color-text-link)); }
  .actions button:disabled { color: rgb(var(--color-text-tertiary)); opacity: .65; cursor: default; }
  button:enabled:hover, label:hover { background: rgb(var(--color-bg-tertiary)); }
  .search { margin: 2px 12px 6px; gap: 8px; padding: 0 10px; height: 34px; border-radius: 6px; color: rgb(var(--color-text-secondary)); background: rgb(var(--color-bg-secondary)); }
  .search input { width: 100%; min-width: 0; background: transparent; color: inherit; outline: none; }
  .search:focus-within, button:focus-visible { outline: 2px solid rgb(var(--color-text-link)); }
  .options { max-height: min(32vh, 240px); overflow-y: auto; padding: 0 6px 6px; }
  label { gap: 10px; min-height: 36px; padding: 6px 10px; border-radius: 5px; font-size: 13px; cursor: pointer; }
  label span { overflow-wrap: anywhere; }
  .parent { color: rgb(var(--color-text-secondary)); }
  label input { flex: none; width: 16px; height: 16px; accent-color: rgb(var(--color-accent-accent)); }
  p { padding: 12px; text-align: center; font-size: 13px; color: rgb(var(--color-text-secondary)); }
</style>
