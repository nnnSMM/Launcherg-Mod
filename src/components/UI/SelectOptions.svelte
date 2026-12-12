<script lang="ts">
  import Input from "@/components/UI/Input.svelte";
  import { useFilter, type Option } from "@/lib/filter";
  import LibraryIcon from "./LibraryIcon.svelte";
  import { createWritable } from "@/lib/utils";
  import { createEventDispatcher } from "svelte";
  import { writable } from "svelte/store";

  export let options: Option<string | number>[];
  export let title: string | undefined = undefined;
  export let enableFilter: boolean = false;
  export let showSelectedCheck = true;
  export let showSelectedBackground = true;
  export let filterPlaceholder = "";
  export let bottomCreateButtonText = "";
  export let value: string | number;

  const [writableOptions, getOptions] = createWritable(options);
  $: {
    writableOptions.set(options);
  }

  const localQuery = writable("");
  const { filtered } = useFilter(localQuery, writableOptions, getOptions, 0);

  let results: HTMLDivElement;
  $: if (results && $filtered) results.scrollTop = 0;
  function handleFilterKey(event: KeyboardEvent) {
    if (event.isComposing || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const target = results.querySelector<HTMLButtonElement>(
      event.key === "ArrowUp" ? "button:last-child" : "button:first-child",
    );
    if (event.key === "Enter") {
      if ($localQuery.trim()) target?.click();
    } else {
      target?.focus();
    }
  }

  const dispatcher = createEventDispatcher<{
    select: { value: string | number };
    create: {};
    close: {};
  }>();
</script>

<div class="choices" class:search-options={enableFilter} role="group" aria-label={title}>
  {#if title}
    <div class="caption">
      {title}
      {#if enableFilter}<span aria-live="polite">{$filtered.length}件</span>{/if}
    </div>
  {/if}
  {#if enableFilter}
    <div class="lookup" role="presentation" on:keydown={handleFilterKey}>
      <Input bind:value={$localQuery} placeholder={filterPlaceholder} bgClass="bg-bg-primary" />
      <span class="search-icon"><LibraryIcon name="search" size={16} /></span>
    </div>
  {/if}
  <div bind:this={results} class="results">
    {#each $filtered as option (option)}
      <button
        type="button"
        aria-pressed={option.value === value}
        title={option.label}
        class:marked={showSelectedBackground && value === option.value}
        on:click={() => {
          value = option.value;
          dispatcher("select", { value: option.value });
          $localQuery = "";
          dispatcher("close");
        }}
      >
        {#if option.icon}<span class="symbol {option.icon}" aria-hidden="true"></span>{/if}
        <span class="option-name">
          <span>{option.label}</span>
          {#if option.detail}<small>{option.detail}</small>{/if}
        </span>
        {#if showSelectedCheck && value === option.value}<LibraryIcon name="check" size={17} />{/if}
      </button>
    {:else}
      <p role="status">該当するゲームがありません</p>
    {/each}
  </div>
  {#if bottomCreateButtonText}
    <button type="button" class="create" on:click={() => dispatcher("create")}>
      <span class="i-iconoir-plus symbol" aria-hidden="true"></span>
      {bottomCreateButtonText}
    </button>
  {/if}
</div>

<style>
  .choices {
    width: min(208px, calc(100vw - 20px));
    display: flex;
    flex-direction: column;
    max-height: min(368px, var(--menu-height, 100vh) - 2px);
    padding: 6px;
    font-size: 13px;
  }
  .search-options { width: min(372px, calc(100vw - 20px)); }
  .caption {
    display: flex; justify-content: space-between; align-items: baseline;
    padding: 7px 10px 9px; color: rgb(var(--color-text-secondary)); font-weight: 650;
  }
  .caption span { font-weight: 500; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .lookup { position: relative; margin: 0 6px 8px; }
  .lookup :global(.ui-field) { border-radius: 7px; border-width: 1px; overflow: hidden; }
  .lookup :global(.ui-field:focus-within) { border-color: rgb(var(--color-text-link)); box-shadow: 0 0 0 2px rgba(var(--color-accent-primary), .14); }
  .lookup :global(input) { padding-left: 32px; min-height: 34px; font-size: 13px; }
  .search-icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: rgb(var(--color-text-tertiary)); pointer-events: none; }
  .results { overflow-y: auto; min-height: 44px; overscroll-behavior: contain; scrollbar-width: thin; }
  button {
    width: 100%; display: flex; align-items: center; gap: 10px; padding: 8px 10px;
    text-align: left; min-height: 37px; font-weight: 500; border-radius: 7px;
    color: rgb(var(--color-text-primary)); background: transparent; line-height: 1.45;
  }
  .option-name { flex: 1; min-width: 0; }
  .option-name > * { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .option-name small { font-size: 12px; margin-top: 2px; color: rgb(var(--color-text-tertiary)); font-weight: 400; }
  .symbol { flex: none; width: 18px; height: 18px; color: rgb(var(--color-text-tertiary)); }
  button:hover { background: rgb(var(--color-bg-tertiary)); }
  button.marked { background: var(--selection, rgba(var(--color-accent-primary), .16)); }
  button[aria-pressed=true] { color: var(--highlight, rgb(var(--color-text-link))); font-weight: 650; }
  button[aria-pressed=true] .symbol { color: inherit; }
  .create { margin-top: 6px; }
  p { margin: 0; padding: 12px 0; text-align: center; color: rgb(var(--color-text-secondary)); }
  @media (pointer: coarse) { button { min-height: 44px; } }
</style>
