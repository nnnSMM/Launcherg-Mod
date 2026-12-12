<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";
  import APopover from "@/components/UI/APopover.svelte";
  import SortPopover from "@/components/Sidebar/SortPopover.svelte";
  import { SORT_LABELS } from "@/components/Sidebar/sort";
  import { ATTRIBUTE_LABELS } from "@/components/Sidebar/searchAttributes";
  import { query } from "@/store/query";
  import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";

  export let count: number;
  export let title = "";
  export let pinned = false;
  export let disabled = false;
  const dispatch = createEventDispatcher<{ view: boolean; top: void }>();
  export let list: boolean;
  let width = 0;
  $: active = $currentAttributes.filter(a => a.enabled);
  $: favorite = active.some(a => a.key === "like");
  $: filters = active.filter(a => a.key !== "like");
  function clear() {
    query.set("");
    for (const attr of active) toggleAttribute(attr.key);
  }
</script>

<div class="toolbar" bind:clientWidth={width} class:narrow={width < 740} class:small={width < 490}>
  <header>
    <div class="heading">
      {#if pinned}
        <button type="button" class="return-top" title="先頭へ戻る" aria-label="先頭へ戻る" on:click={() => dispatch("top")}>
          <LibraryIcon name="down" size={20} />
        </button>
      {/if}
      <h2 aria-live="polite">{title || ($query.trim() ? "検索結果" : active.length ? "絞り込み結果" : "すべてのゲーム")} <span>{count}</span></h2>
    </div>
    <div class="actions">
      <button {disabled} class="favorite" title="お気に入り" aria-label="お気に入り" aria-pressed={favorite} on:click={() => toggleAttribute("like")}>
        <LibraryIcon name="favorite" filled={favorite} />
      </button>
      <APopover focusOptions panelClass="right-0" let:close>
        <button {disabled} slot="button" let:open aria-label="絞り込み" aria-expanded={open} class:active={filters.length > 0} title="絞り込み">
          <LibraryIcon name="filter" />
          <span>絞り込み</span>
          {#if filters.length}{filters.length}{/if}
        </button>
        <div class="filters" role="group" aria-label="ゲームの絞り込み">
          {#each $currentAttributes.filter(a => a.key !== "like") as attr (attr.key)}
            {#if attr.key === "unplayed"}<h3>プレイ状態</h3>{/if}
            {#if attr.key === "nukige"}<h3>その他</h3>{/if}
            <button {disabled} aria-pressed={attr.enabled} on:click={() => { toggleAttribute(attr.key); close(null); }}>
              {ATTRIBUTE_LABELS[attr.key]}
              {#if attr.enabled}<i class="i-material-symbols-check-rounded"></i>{/if}
            </button>
          {/each}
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
      <button {disabled} class="clear" on:click={clear}>{$query.trim() ? "すべてクリア" : "条件をクリア"}</button>
    </div>
  {/if}
  {#if !title && list && width >= 740}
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
  i { font-size: 18px; }
  .actions button { transition: color 120ms ease-out, background-color 120ms ease-out; }
  .actions button:hover,.filters button:hover,.actions button[aria-expanded=true] { background: rgb(var(--color-bg-tertiary)); }
  .actions .favorite,.narrow .actions button { padding: 0 8px; }
  .narrow .actions button span,.narrow .actions span + :global(svg) { display: none; }
  .modes { padding: 3px; background: rgb(var(--color-bg-tertiary)); border-radius: 8px; margin-left: 8px; }
  .modes button { height: 30px; width: 36px; border: 0; padding: 0; border-radius: 5px; color: rgb(var(--color-text-tertiary)); }
  .modes button:hover { color: rgb(var(--color-text-primary)); }
  .modes button[aria-pressed=true] { background: rgb(var(--color-bg-secondary)); color: var(--highlight); box-shadow: 0 1px 3px #0002; }
  .favorite[aria-pressed=true],.conditions button,.actions .active { background: var(--selection); color: var(--highlight); }
  .filters { padding: 8px; width: 215px; }
  .filters h3 { padding: 6px 10px; color: rgb(var(--color-text-tertiary)); font-size: 12px; font-weight: 600; }
  .filters button { justify-content: space-between; width: 100%; }
  .filters button[aria-pressed=true] { color: rgb(var(--color-text-link)); }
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
