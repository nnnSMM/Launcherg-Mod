<script lang="ts">
  import CollectionElement from "@/components/Sidebar/CollectionElement.svelte";
  import type { CollectionElementsWithLabel } from "@/lib/types";
  import SimpleBar from "simplebar";
  import ADisclosure from "@/components/UI/ADisclosure.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { createEventDispatcher } from "svelte";

  export let collectionElement: CollectionElementsWithLabel[];
  export let desktop = false;
  export let loading = false;
  export let error: string | null = null;
  const dispatcher = createEventDispatcher();

  const simplebar = (node: HTMLElement) => {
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

<div use:simplebar class="h-full overflow-y-auto">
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
  {#if loading && collectionElement.length === 0}
    <div class="space-y-3 px-3 py-4" role="status" aria-label="ゲーム一覧を読み込み中">
      {#each Array(8) as _}
        <div class="flex items-center gap-3">
          <Skeleton width="1.25rem" height="1.25rem" />
          <div class="min-w-0 flex-1">
            <Skeleton width="76%" height="0.75rem" />
            <Skeleton width="42%" height="0.6rem" className="mt-1.5" />
          </div>
        </div>
      {/each}
    </div>
  {:else if collectionElement.length}
    <div class="w-full pt-2 pb-3">
      {#each collectionElement as { label, elements } (label)}
        {#if desktop && label === "すべて" && collectionElement.length === 1}
          {#each elements as ele (ele.id)}
            <CollectionElement collectionElement={ele} on:update={() => dispatcher("update")} />
          {/each}
        {:else}
        <ADisclosure {label} defaultOpen={collectionElement.length === 1}>
          {#each elements as ele (ele.id)}
            <CollectionElement
              collectionElement={ele}
              on:update={() => dispatcher("update")}
            />
          {/each}
        </ADisclosure>
        {/if}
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
