<script lang="ts">
  import { onMount } from "svelte";
  import { derived, get } from "svelte/store";
  import CollectionElements from "@/components/Sidebar/CollectionElements.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { collectionElementsToOptions, useFilter } from "@/lib/filter";
  import Search from "@/components/Sidebar/Search.svelte";
  import { showSidebar } from "@/store/showSidebar";
  import { fly } from "svelte/transition";
  import { location } from "svelte-spa-router";
  import { isWorkDetailRoute } from "@/lib/routeHelper";
  import DesktopNavigation from "./DesktopNavigation.svelte";

  export let desktop = false;
  export let catalogOnly = false;
  export let rightAligned = false;
  export let redesigned = false;
  let sidebarElement: HTMLDivElement;

  const isDemoBuild = import.meta.env.BASE_URL === "./";
  $: isWorkDetail = isWorkDetailRoute($location);
  import SubHeader from "@/components/Sidebar/SubHeader.svelte";
  import {
    PLAY_STATUS_KEYS,
    type AttributeKey,
    type Attribute,
  } from "@/components/Sidebar/searchAttributes";
  import { search } from "@/components/Sidebar/search";
  import { query } from "@/store/query";
  import {
    currentSortOrder,
    currentAttributes,
    toggleAttribute,
  } from "@/store/viewSettings";
  import { reportError } from "@/lib/errors";

  onMount(() => {
    void sidebarCollectionElements.load().catch((error) => {
      reportError("sidebar.collection.load", error);
    });
  });

  const elementOptions = derived(
    sidebarCollectionElements,
    collectionElementsToOptions,
  );
  const getElementOptions = () => get(elementOptions);

  // A key press after typing must reach the current results.
  const { filtered } = useFilter(query, elementOptions, getElementOptions, desktop ? 0 : undefined);

  const playStatusAttributes = derived(
    currentAttributes,
    ($attributes: Attribute[]) =>
      $attributes.filter((attr: Attribute) =>
        PLAY_STATUS_KEYS.includes(attr.key as AttributeKey),
      ),
  );
  const otherAttributes = derived(
    currentAttributes,
    ($attributes: Attribute[]) =>
      $attributes.filter(
        (attr: Attribute) =>
          !PLAY_STATUS_KEYS.includes(attr.key as AttributeKey),
      ),
  );

  const shown = sidebarCollectionElements.shown;
  const loading = sidebarCollectionElements.loading;
  const error = sidebarCollectionElements.error;

  $: shown.set(search($filtered, $currentAttributes, $currentSortOrder));
  $: totalCount = $sidebarCollectionElements.length;
  $: shownCount = $shown.reduce(
    (total, group) => total + group.elements.length,
    0,
  );

  import { localStorageWritable } from "@/lib/utils";
  const sidebarWidth = localStorageWritable("sidebar-width", desktop ? 254 : 320);

  let isResizing = false;

  function startResize(e: MouseEvent) {
    isResizing = true;
    e.preventDefault();
  }

  function onMouseMove(e: MouseEvent) {
    if (!isResizing) return;
    let newWidth = rightAligned
      ? sidebarElement.getBoundingClientRect().right - e.clientX
      : e.clientX - sidebarElement.getBoundingClientRect().left;
    if (newWidth < 200) newWidth = 200; // min width
    if (newWidth > 800) newWidth = 800; // max width
    sidebarWidth.set(newWidth);
  }

  function onMouseUp() {
    isResizing = false;
  }
</script>

<svelte:window on:mousemove={onMouseMove} on:mouseup={onMouseUp} />

<div
  bind:this={sidebarElement}
  class="library-sidebar h-full min-h-0 relative border-solid border-border-primary flex-shrink-0 overflow-hidden transition-colors duration-300 {isWorkDetail ? 'bg-transparent border-border-primary backdrop-blur-none' : 'bg-bg-secondary'}"
  class:narrow={desktop && $sidebarWidth <= 224}
  class:border-r-1px={$showSidebar}
  style="width: {$showSidebar ? `${$sidebarWidth}px` : '0px'};"
>
  {#if $showSidebar}
    <div class="absolute inset-0 min-w-0 flex flex-col">
      {#if redesigned && !catalogOnly}<DesktopNavigation />{/if}
      <div
        class="min-h-0 min-w-0 w-full flex-1 grid grid-rows-[min-content_min-content_1fr]"
      >
        {#if desktop}
          <div class="index-heading">
            <span>{shownCount < totalCount ? "絞り込み結果" : "ゲーム一覧"}</span>
            <span class="count">{$loading && !totalCount ? "—" : shownCount}</span>
          </div>
          <div></div>
        {:else}
        <div class="min-w-0 w-full">
          <SubHeader {totalCount} {shownCount} />
        </div>
        <div class="w-full mt-2 px-2 min-w-0">
          <Search
            compact={redesigned}
            bind:query={$query}
            bind:order={$currentSortOrder}
            playStatusAttributes={$playStatusAttributes}
            otherAttributes={$otherAttributes}
            on:toggleAttributeEnabled={(e) => toggleAttribute(e.detail.key)}
          />
        </div>
        {/if}
        <div class="mt-1 min-h-0 min-w-0 w-full">
          <CollectionElements
            {desktop}
            collectionElement={$shown}
            loading={$loading}
            error={$error}
            on:update={() => sidebarCollectionElements.refetch()}
            on:retry={() => {
              void sidebarCollectionElements.load().catch((error) => {
                reportError("sidebar.collection.retry", error);
              });
            }}
          />
        </div>
      </div>
      {#if redesigned && !catalogOnly}<DesktopNavigation tools compact={!desktop} />{/if}
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div
        class="catalog-resize absolute top-0 w-1.5 h-full cursor-col-resize hover:bg-accent-primary/50 transition-colors z-50 -mr-[1px]"
        class:right-0={!rightAligned}
        class:left-0={rightAligned}
        on:mousedown={startResize}
      ></div>
    </div>
  {/if}
</div>

<style>
  .index-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 22px 0;
    color: rgb(var(--color-text-tertiary));
    font-size: 12px;
    font-weight: 600;
  }
  .count {
    padding: 1px 7px;
    min-width: 24px;
    border-radius: 6px;
    line-height: 18px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    background: rgb(var(--color-bg-tertiary));
  }
</style>
