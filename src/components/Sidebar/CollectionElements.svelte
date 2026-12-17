<script lang="ts">
  import CollectionElement from "@/components/Sidebar/CollectionElement.svelte";
  import type { CollectionElementsWithLabel } from "@/lib/types";
  import SimpleBar from "simplebar";
  import ADisclosure from "@/components/UI/ADisclosure.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { createEventDispatcher, tick } from "svelte";

  export let collectionElement: CollectionElementsWithLabel[];
  export let desktop = false;
  export let loading = false;
  export let error: string | null = null;
  const dispatcher = createEventDispatcher();

  // Keep a few extra rows mounted for tab navigation and fast wheel scrolling.
  const rowHeight = 40;
  const overscan = 6;
  let viewport: HTMLDivElement;
  let height = 0;
  let offset = 0;
  let expanded = new Map<string, boolean>();
  type Row = { key: string; label: string; open: boolean } |
    { key: string; game: CollectionElementsWithLabel["elements"][number] };

  function desktopRows(groups: CollectionElementsWithLabel[], state: Map<string, boolean>) {
    const rows: Row[] = [];
    for (const { label, elements } of groups) {
      if (groups.length !== 1 || label !== "すべて") {
        const open = state.get(label) ?? groups.length === 1;
        rows.push({ key: "group:" + label, label, open });
        if (!open) continue;
      }
      for (const game of elements) rows.push({ key: "game:" + game.id, game });
    }
    return rows;
  }

  $: rows = desktop ? desktopRows(collectionElement, expanded) : [];
  $: visibleCount = Math.ceil(height / rowHeight) + 2 * overscan;
  $: first = Math.max(0, Math.min(rows.length - visibleCount, Math.floor(offset / rowHeight) - overscan));
  $: visible = rows.slice(first, first + visibleCount);

  function toggleGroup(row: Row) {
    if ("label" in row) expanded = expanded.set(row.label, !row.open);
  }

  async function moveFocus(event: KeyboardEvent) {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (!item || !(event.target as HTMLElement).matches("a,button.group-toggle")) return;
    const index = Number(item.dataset.row);
    const next = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 :
      event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : null;
    if (next === null || next < 0 || next >= rows.length) return;
    event.preventDefault();
    event.stopPropagation();
    const top = item.offsetTop + (next - index) * rowHeight;
    const start = viewport.scrollTop;
    if (top < start || top + rowHeight > start + height) {
      viewport.scrollTop = top < start ? top : top + rowHeight - height;
      offset = viewport.scrollTop;
      await tick();
    }
    viewport?.querySelector<HTMLElement>(`[data-row="${next}"] :is(a,button.group-toggle)`)?.focus();
  }

  const simplebar = (node: HTMLElement) => {
    if (desktop) return;
    const instance = new SimpleBar(node, { scrollbarMinSize: 64 });
    return {
      destroy() {
        instance.unMount();
      },
    };
  };

  const emptyLabels = {
    title: "\u8868\u793a\u3067\u304d\u308b\u30b2\u30fc\u30e0\u304c\u3042\u308a\u307e\u305b\u3093",
    body: "\u691c\u7d22\u6761\u4ef6\u3084\u30d5\u30a3\u30eb\u30bf\u3092\u898b\u76f4\u3057\u3066\u304f\u3060\u3055\u3044",
  };
</script>

<div use:simplebar class="h-full overflow-y-auto" bind:this={viewport} bind:clientHeight={height}
  on:scroll={() => offset = viewport.scrollTop}>
  {#if error}
    <div class="mx-3 mt-3 rounded-lg border border-accent-error/50 bg-accent-error/10 p-3" role="alert">
      <p class="text-body3 text-accent-error">{error}</p>
      <button
        type="button"
        class="mt-2 rounded border border-accent-error/50 px-3 py-1 text-body3 text-accent-error hover:bg-accent-error/10 disabled:cursor-not-allowed disabled:opacity-50"
        on:click={() => dispatcher("retry")}
        disabled={loading}
      >
        {loading ? "読み込み中…" : "再読み込み"}
      </button>
    </div>
  {/if}
  {#if loading && !collectionElement.some(group => group.elements.length)}
    <div class="pt-2" role="status" aria-label="ゲーム一覧を読み込み中">
      {#each [72, 48, 61, 78, 55, 67, 45, 74, 51, 60] as width}
        <div class="library-item flex items-center gap-3 mx-2 px-2" style:height={rowHeight + "px"} aria-hidden="true">
          <div class="initial shrink-0 w-5 h-5"><Skeleton height="100%" /></div>
          <div class="min-w-0 flex-1"><Skeleton width={width + "%"} height="11px" /></div>
        </div>
      {/each}
    </div>
  {:else if desktop && collectionElement.length}
    <div class="desktop-rows" role="list" on:keydown={moveFocus}
      style:padding-top={8 + first * rowHeight + "px"}
      style:padding-bottom={12 + (rows.length - first - visible.length) * rowHeight + "px"}>
      {#each visible as row, i (row.key)}
        <div role="listitem" data-row={first + i} aria-posinset={first + i + 1} aria-setsize={rows.length}
          style:height={rowHeight + "px"}>
          {#if "game" in row}
            <CollectionElement collectionElement={row.game} on:update={() => dispatcher("update")} />
          {:else}
            <button type="button" class="group-toggle" aria-expanded={row.open}
              on:click={() => toggleGroup(row)}>
              <span class="truncate">{row.label}</span>
              <span class="i-material-symbols-expand-more-rounded shrink-0" class:rotate-180={row.open} />
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {:else if collectionElement.length}
    <div class="w-full pt-2 pb-3">
      {#each collectionElement as { label, elements } (label)}
        <ADisclosure {label} defaultOpen={collectionElement.length === 1}>
          {#each elements as ele (ele.id)}
            <CollectionElement
              collectionElement={ele}
              on:update={() => dispatcher("update")}
            />
          {/each}
        </ADisclosure>
      {/each}
    </div>
  {:else if error}
    <div class="flex h-full min-h-48 flex-col items-center justify-center px-6 text-center">
      <div class="i-material-symbols-error-outline-rounded mb-3 h-10 w-10 text-accent-error" />
      <div class="text-sm font-medium text-text-secondary">
        ゲーム一覧を表示できません
      </div>
    </div>
  {:else}
    <div class="flex h-full min-h-48 flex-col items-center justify-center px-6 text-center">
      <div
        class="mb-3 grid h-10 w-10 place-items-center rounded-lg border border-border-primary bg-bg-primary/30 text-text-tertiary"
      >
        <div class="i-material-symbols:search-off-rounded h-5 w-5" />
      </div>
      <div class="text-sm font-medium text-text-secondary">
        {emptyLabels.title}
      </div>
      <div class="mt-1 text-xs leading-relaxed text-text-tertiary">
        {emptyLabels.body}
      </div>
    </div>
  {/if}
</div>

<style>
  .desktop-rows { position: relative; overflow-anchor: none; }
  .group-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 36px;
    width: calc(100% - 24px);
    margin-inline: 12px;
    padding-inline: 10px;
    border-radius: 6px;
    background: transparent;
    color: rgb(var(--color-text-secondary));
    font-size: 13px;
    font-weight: 600;
  }
  .group-toggle:hover { background: rgb(var(--color-bg-tertiary)); }
</style>
