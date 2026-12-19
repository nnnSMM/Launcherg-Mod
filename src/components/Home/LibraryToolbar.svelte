<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";
  import APopover from "@/components/UI/APopover.svelte";
  import SortPopover from "@/components/Sidebar/SortPopover.svelte";
  import { SORT_LABELS } from "@/components/Sidebar/sort";
  import { ATTRIBUTE_LABELS, PLAY_STATUS_KEYS } from "@/components/Sidebar/searchAttributes";
  import { query } from "@/store/query";
  import { clearLibraryFilters, currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";

  export let count: number | null;
  export let title = "";
  export let pinned = false;
  export let disabled = false;
  const dispatch = createEventDispatcher<{ view: boolean; top: void }>();
  export let list: boolean;
  export let filterOpen = false;
  let width = 0;
  let showResults: HTMLButtonElement;
  function resetFilters() {
    showResults.focus({ preventScroll: true });
    filters.forEach(attr => toggleAttribute(attr.key));
  }
  $: active = $currentAttributes.filter(a => a.enabled);
  $: statuses = $currentAttributes.filter(a => PLAY_STATUS_KEYS.includes(a.key));
  $: favorite = active.some(a => a.key === "like");
  $: filters = active.filter(a => a.key !== "like");
</script>

<div class="toolbar" bind:clientWidth={width} class:narrow={width < 740} class:small={width < 490}>
  <header>
    <div class="heading">
      {#if pinned}
        <button type="button" class="return-top" title="先頭へ戻る" aria-label="先頭へ戻る" on:click={() => dispatch("top")}>
          <LibraryIcon name="down" size={20} />
        </button>
      {/if}
      <h2 aria-live="polite">{title || ($query.trim() ? "検索結果" : active.length ? "絞り込み結果" : "すべてのゲーム")} <span>{count ?? "—"}</span></h2>
    </div>
    <div class="actions">
      <button {disabled} class="favorite" title="お気に入り" aria-label="お気に入り" aria-pressed={favorite} on:click={() => toggleAttribute("like")}>
        <LibraryIcon name="favorite" filled={favorite} />
      </button>
      <APopover bind:open={filterOpen} focusOptions panelClass="right-0" let:close>
        <button {disabled} slot="button" let:open aria-label="絞り込み" aria-expanded={open} class:active={filters.length > 0} title="絞り込み">
          <LibraryIcon name="filter" />
          <span>絞り込み</span>
          {#if filters.length}{filters.length}{/if}
        </button>
        <div class="filters" role="group" aria-label="ゲームの絞り込み">
          <h3>プレイ状態</h3>
          <div class="states">
            {#each statuses as attr (attr.key)}
              <button type="button" {disabled} aria-pressed={attr.enabled} on:click={() => toggleAttribute(attr.key)}>
                {ATTRIBUTE_LABELS[attr.key]}
                {#if attr.enabled}<LibraryIcon name="check" size={15} />{/if}
              </button>
            {/each}
          </div>
          <h3>その他</h3>
          {#each $currentAttributes.filter(a => a.key !== "like" && !PLAY_STATUS_KEYS.includes(a.key)) as attr (attr.key)}
            <button type="button" class="option" {disabled} aria-pressed={attr.enabled} on:click={() => toggleAttribute(attr.key)}>
              <span class="mark" aria-hidden="true">{#if attr.enabled}<LibraryIcon name="check" size={14} />{/if}</span>
              {ATTRIBUTE_LABELS[attr.key]}
            </button>
          {/each}
          <div class="filter-footer">
            <button type="button" disabled={disabled || !filters.length} on:click={resetFilters}>リセット</button>
            <button bind:this={showResults} type="button" class="done" on:click={() => close(null)}>{count}本を表示</button>
          </div>
        </div>
      </APopover>
      <APopover focusOptions panelClass="right-0" let:close>
        <button {disabled} slot="button" let:open aria-expanded={open} aria-label="ゲームの並べ替え" title={SORT_LABELS[$currentSortOrder]}>
          <LibraryIcon name="sort" />
          <span>{SORT_LABELS[$currentSortOrder]}</span>
          <LibraryIcon name="down" />
        </button>
        <SortPopover bind:value={$currentSortOrder} on:close={() => close(null)} />
      </APopover>
      <div class="modes" role="group" aria-label="表示形式">
        <button {disabled} aria-label="表紙で表示" title="表紙で表示" aria-pressed={!list} on:click={() => dispatch("view", false)}>
          <LibraryIcon name="grid" />
        </button>
        <button {disabled} aria-label="リストで表示" title="リストで表示" aria-pressed={list} on:click={() => dispatch("view", true)}>
          <LibraryIcon name="list" />
        </button>
      </div>
    </div>
  </header>
  {#if active.length}
    <div class="conditions">
      {#each active as attr (attr.key)}
        <button {disabled} aria-label={ATTRIBUTE_LABELS[attr.key] + "を解除"} on:click={() => toggleAttribute(attr.key)}>
          {ATTRIBUTE_LABELS[attr.key]}<LibraryIcon name="close" />
        </button>
      {/each}
      <button {disabled} class="clear" on:click={clearLibraryFilters}>{$query.trim() ? "すべてクリア" : "条件をクリア"}</button>
    </div>
  {/if}
  {#if !title && list && count !== 0 && width >= 740}
    <div class="list-head" aria-hidden="true">
      <span>作品名</span><span>プレイ状態</span><span>プレイ時間</span><span>最終プレイ</span>
    </div>
  {/if}
</div>

<style>
  .list-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--status-column) var(--time-column) var(--played-column);
    gap: 16px;
    margin-top: 12px;
    padding: 10px 48px 0 0;
    border-top: 1px solid var(--color-border-primary);
    color: rgb(var(--color-text-tertiary));
    font-size: 12px;
    font-weight: 500;
  }
  .list-head span:nth-child(n+3) { text-align: right; }
  .toolbar { padding-bottom: 18px; }
  button:disabled { opacity: .55; }
  header,.actions,.modes,.conditions,button,h2 { display: flex; align-items: center; }
  header,.conditions,h2 { gap: 10px; flex-wrap: wrap; }
  header { justify-content: space-between; }
  h2 { font-size: 20px; font-weight: 700; }
  h2 span { font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; color: rgb(var(--color-text-tertiary)); }
  .actions { gap: 4px; }
  button {
    gap: 7px;
    font-size: 13px;
    color: rgb(var(--color-text-secondary));
    border-radius: 7px;
    background: transparent;
    height: 36px;
    padding: 0 10px;
    justify-content: center;
    white-space: nowrap;
  }
  .actions button { transition: color 120ms ease-out, background-color 120ms ease-out; }
  .actions button:hover,.filters button:enabled:hover,.actions button[aria-expanded=true] { background: rgb(var(--color-bg-tertiary)); }
  .actions .favorite,.narrow .actions button { padding: 0 8px; }
  .narrow .actions button span,.narrow .actions span + :global(svg) { display: none; }
  .modes { padding: 3px; background: rgb(var(--color-bg-tertiary)); border-radius: 8px; margin-left: 8px; }
  .modes button { height: 30px; width: 36px; border: 0; padding: 0; border-radius: 5px; color: rgb(var(--color-text-tertiary)); }
  .modes button:hover { color: rgb(var(--color-text-primary)); }
  .modes button[aria-pressed=true] { background: rgb(var(--color-bg-secondary)); color: var(--highlight); box-shadow: 0 1px 3px #0002; }
  .favorite[aria-pressed=true],.conditions button,.actions .active { background: var(--selection); color: var(--highlight); }
  .filters { padding: 14px 8px 8px; width: min(284px, calc(100vw - 20px)); }
  .filters h3 { padding: 0 8px; color: rgb(var(--color-text-secondary)); font-size: 12px; font-weight: 650; }
  .states { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 9px 6px 16px; }
  .states button { border: 1px solid var(--color-border-primary); background: rgb(var(--color-bg-primary)); }
  .states button[aria-pressed=true] { color: var(--highlight, rgb(var(--color-text-link))); background: var(--selection, rgba(var(--color-accent-primary),.16)); border-color: rgba(var(--color-accent-accent),.55); font-weight: 650; }
  .filters .option { gap: 10px; justify-content: flex-start; width: 100%; padding-inline: 8px; }
  h3 + .option { margin-top: 4px; }
  .mark {
    width: 16px; height: 16px; border-radius: 5px;
    display: grid; place-items: center;
    border: 1px solid rgba(var(--color-text-tertiary), .64);
  }
  .option[aria-pressed=true] .mark { color: white; background: var(--action, rgb(var(--color-accent-primary))); border-color: transparent; }
  .filter-footer { display: flex; align-items: center; justify-content: space-between; margin: 7px -8px -8px; padding: 10px 14px 10px 8px; border-top: 1px solid var(--color-border-primary); }
  .filter-footer .done { min-width: 104px; font-weight: 600; color: white; background: var(--action, rgb(var(--color-accent-primary))); }
  .filter-footer .done:enabled:hover { background: var(--action-hover, rgb(var(--color-accent-primary-hover))); }
  .conditions { margin-top: 12px; }
  .conditions button { font-size: 12px; height: 30px; }
  .conditions button:hover { text-decoration: underline; }
  .conditions .clear { padding: 0; background: transparent; color: rgb(var(--color-text-tertiary)); }
  @media (pointer: coarse) {
    button, .modes button { min-width: 40px; min-height: 40px; }
    .actions { gap: 2px; }
  }
  .small .actions button[aria-label="絞り込み"] span { display: inline; }
  .heading { display: flex; align-items: center; gap: 8px; }
  .return-top { padding: 0; width: 34px; border: 1px solid var(--color-border-primary); background: rgb(var(--color-bg-secondary)); }
  .return-top :global(svg) { transform: rotate(180deg); }
  .return-top:hover { color: var(--highlight); background: var(--selection); }
  @media (max-height: 480px) { .return-top { display: none; } }
  .small .heading { width: 100%; }
  .small .actions { width: 100%; }
  .small .modes { margin-left: auto; }
</style>
