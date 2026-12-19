<script lang="ts">
  import ATab from "@/components/Tab/ATab.svelte";
  import ScrollableHorizontal from "@/components/UI/ScrollableHorizontal.svelte";
  import {
    selected,
    tabs,
    reorderTabs,
    tabStripScrollLeft,
    type Tab as TabType,
  } from "@/store/tabs";
  import { tick } from "svelte";
  import { location } from "svelte-spa-router";
  import { isWorkDetailRoute } from "@/lib/routeHelper";

  const isDemoBuild = import.meta.env.BASE_URL === "./";
  $: isWorkDetail = isWorkDetailRoute($location);

  let tabElements: HTMLElement[] = [];
  let tabScrollElement: HTMLElement | undefined;
  let revealFrame: number | undefined;
  let scrollRestored = false;
  let draggingTabId: number | null = null;
  let draggingTabIndex: number | null = null;
  let originalTabRect: DOMRect | null = null;
  let placeholderIndex: number | null = null;
  let isActuallyDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let ignoreClickAfterDrag = false;

  let showGhostTab = false;
  let ghostTabContent: TabType | null = null;
  let ghostTabLeft = 0;
  let ghostTabTop = 0;
  let ghostTabWidth = 0;
  let ghostTabHeight = 0;

  const DRAG_START_THRESHOLD = 5;

  $: isAnyTabDragging = draggingTabId !== null && isActuallyDragging;

  const handleMouseDown = (
    event: MouseEvent & { currentTarget: EventTarget & HTMLDivElement },
    tabData: TabType,
    index: number,
  ) => {
    if (event.button !== 0) return;
    resetDragState();
    ignoreClickAfterDrag = false;

    const tabElement = tabElements[index];
    if (!tabElement) return;

    // Keep the pre-click viewport; browser focus scrolling must not compete
    // with the nearest-edge reveal after activation.
    event.preventDefault();
    tabElement.querySelector<HTMLElement>(".tab-container")?.focus({ preventScroll: true });

    draggingTabId = tabData.id;
    draggingTabIndex = index;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    originalTabRect = tabElement.getBoundingClientRect();

    ghostTabContent = { ...tabData };
    ghostTabWidth = originalTabRect.width;
    ghostTabHeight = originalTabRect.height;

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const handleMouseMove = async (event: MouseEvent) => {
    if (
      draggingTabId === null ||
      draggingTabIndex === null ||
      !originalTabRect ||
      !ghostTabContent
    )
      return;
    event.preventDefault();

    if (!isActuallyDragging) {
      const deltaXFromInitialRect = event.clientX - dragStartX;
      const deltaYFromInitialRect = event.clientY - dragStartY;
      if (
        Math.sqrt(deltaXFromInitialRect ** 2 + deltaYFromInitialRect ** 2) >
        DRAG_START_THRESHOLD
      ) {
        isActuallyDragging = true;
        showGhostTab = true;
      } else {
        return;
      }
    }

    ghostTabLeft = event.clientX;
    ghostTabTop = event.clientY;

    const currentTabs = $tabs;
    if (currentTabs.length === 0 && draggingTabIndex !== 0) {
      placeholderIndex = 0;
      await tick();
      return;
    }
    if (currentTabs.length === 0 && draggingTabIndex === 0) {
      placeholderIndex = 0;
      await tick();
      return;
    }

    let newPlaceholderIndex = draggingTabIndex;
    for (let i = 0; i < currentTabs.length; i++) {
      if (i === draggingTabIndex) continue;
      const otherTabElement = tabElements[i];
      if (!otherTabElement) continue;
      const rect = otherTabElement.getBoundingClientRect();
      const otherTabMidX = rect.left + rect.width / 2;
      if (event.clientX < otherTabMidX) {
        newPlaceholderIndex = i;
        break;
      }
      newPlaceholderIndex = i + 1;
    }
    newPlaceholderIndex = Math.max(
      0,
      Math.min(currentTabs.length, newPlaceholderIndex),
    );

    if (placeholderIndex !== newPlaceholderIndex) {
      placeholderIndex = newPlaceholderIndex;
      await tick();
    }
  };

  const resetDragState = () => {
    draggingTabId = null;
    draggingTabIndex = null;
    originalTabRect = null;
    placeholderIndex = null;
    isActuallyDragging = false;
    showGhostTab = false;
    ghostTabContent = null;
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
  };

  const handleMouseUp = () => {
    if (draggingTabId === null || draggingTabIndex === null) {
      resetDragState();
      return;
    }

    ignoreClickAfterDrag = isActuallyDragging;
    if (isActuallyDragging && placeholderIndex !== null) {
      let finalNewIndex = placeholderIndex;
      if (draggingTabIndex < finalNewIndex) {
        finalNewIndex--;
      }
      if (draggingTabIndex !== finalNewIndex) {
        reorderTabs(draggingTabIndex, finalNewIndex);
      }
    }
    resetDragState();
  };

  const handleClickCapture = (event: MouseEvent) => {
    if (ignoreClickAfterDrag && event.detail > 0) {
      ignoreClickAfterDrag = false;
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    rememberTabScroll();
    scheduleSelectedTabReveal();
  };

  const handleMouseDownCapture = (event: MouseEvent) => {
    if (event.button === 0) ignoreClickAfterDrag = false;
  };

  const rememberTabScroll = () => {
    if (scrollRestored && tabScrollElement?.isConnected && tabScrollElement.clientWidth) {
      tabStripScrollLeft.set(tabScrollElement.scrollLeft);
    }
  };

  const scheduleSelectedTabReveal = () => {
    if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
    revealFrame = requestAnimationFrame(() => {
      revealFrame = undefined;
      const scroller = tabScrollElement;
      const tab = tabElements[$selected];
      if (!scroller?.isConnected || !scroller.clientWidth) { scrollRestored = false; return; }
      if (!scrollRestored) {
        scroller.scrollLeft = $tabStripScrollLeft;
        scrollRestored = true;
      }
      if (!tab?.isConnected) return;
      // Scroll only SimpleBar's viewport, after its layout is measurable.
      const tabRect = tab.getBoundingClientRect();
      const left = scroller.getBoundingClientRect().left + scroller.clientLeft;
      const right = left + scroller.clientWidth;
      const delta = tabRect.width > scroller.clientWidth || tabRect.left < left
        ? tabRect.left - left
        : tabRect.right > right ? tabRect.right - right : 0;
      if (delta) scroller.scrollLeft += delta;
      rememberTabScroll();
    });
  };

  const observeTabSize = (row: HTMLElement, scroller: HTMLElement | undefined) => {
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(scheduleSelectedTabReveal) : undefined;
    const observe = (element: HTMLElement | undefined) => {
      observer?.disconnect();
      observer?.observe(row);
      if (element) observer?.observe(element);
      scheduleSelectedTabReveal();
    };
    observe(scroller);
    return {
      update: observe,
      destroy: () => {
        rememberTabScroll();
        observer?.disconnect();
        if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
        resetDragState();
      },
    };
  };

  $: if (tabScrollElement && $selected !== -1 && $tabs.length) scheduleSelectedTabReveal();
</script>

<ScrollableHorizontal bind:scrollElement={tabScrollElement} on:scroll={rememberTabScroll}>
  <div class="grid grid-cols-[min-content_1fr] items-center">
    <div use:observeTabSize={tabScrollElement} class="flex items-center h-10 relative" style="min-height: 2.5rem;">
      {#each $tabs as tab, i (tab.id)}
        <!-- Keyboard activation is handled by ATab; capture only suppresses drag-generated mouse clicks. -->
        <!-- svelte-ignore a11y-click-events-have-key-events -->
        <div
          bind:this={tabElements[i]}
          class="tab-wrapper"
          class:is-drag-placeholder={draggingTabId === tab.id &&
            isActuallyDragging}
          style="order: {i};"
          on:mousedown={(e) => handleMouseDown(e, tab, i)}
          on:mousedown|capture={handleMouseDownCapture}
          on:click|capture={handleClickCapture}
        >
          <ATab
            {tab}
            selected={$selected === i}
            isDragging={false}
            isPlaceholder={draggingTabId === tab.id && isActuallyDragging}
            {isAnyTabDragging}
          />
        </div>
      {/each}

      {#if isActuallyDragging && placeholderIndex !== null}
        {#if placeholderIndex === $tabs.length}
          {@const lastTabElement =
            $tabs.length > 0 ? tabElements[$tabs.length - 1] : null}
          {#if lastTabElement}
            <div
              class="drop-indicator"
              style="left: {lastTabElement.offsetLeft +
                lastTabElement.offsetWidth}px;"
            ></div>
          {:else if $tabs.length === 0 || ($tabs.length === 1 && draggingTabIndex === 0)}
            <div class="drop-indicator" style="left: 0px;"></div>
          {/if}
        {:else if tabElements[placeholderIndex]}
          {@const targetElement = tabElements[placeholderIndex]}
          <div
            class="drop-indicator"
            style="left: {targetElement.offsetLeft}px;"
          ></div>
        {/if}
      {/if}
    </div>
    <div
      class="w-full h-full border-b-1px border-solid border-border-primary transition-colors duration-300 {isWorkDetail ? 'bg-accent-primary/8 border-border-primary' : 'bg-bg-disabled'}"
    />
  </div>
</ScrollableHorizontal>

{#if showGhostTab && ghostTabContent}
  <div
    class="ghost-tab"
    style="
      position: fixed;
      left: {ghostTabLeft}px;
      top: {ghostTabTop}px;
      width: {ghostTabWidth}px;
      height: {ghostTabHeight}px;
      z-index: 1000;
      pointer-events: none;
      transform: scale(1.02);
    "
  >
    <ATab tab={ghostTabContent} selected={false} isDragging={true} />
  </div>
{/if}

<style>
  .tab-wrapper {
    position: relative;
  }
  .ghost-tab {
    opacity: 0.7;
    overflow: hidden;
    background-color: #2d333b;
  }
  .drop-indicator {
    position: absolute;
    top: 0px;
    bottom: 0px;
    width: 2px;
    background-color: #d8d8d8;
    z-index: 20;
    pointer-events: none;
  }
  :global(html[data-theme="light"]) .ghost-tab { background-color: rgb(var(--color-bg-secondary)); }
  :global(html[data-theme="light"]) .drop-indicator { background-color: var(--highlight); }
</style>
