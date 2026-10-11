<script lang="ts">
  import { deleteTab, tabs, selected as selectedIndex, type Tab } from "@/store/tabs";
  import { push, location } from "svelte-spa-router";
  import { isWorkDetailRoute } from "@/lib/routeHelper";

  $: isWorkDetail = isWorkDetailRoute($location);

  export let tab: Tab;
  export let selected: boolean;
  export let isDragging: boolean = false;
  export let isPlaceholder: boolean = false;
  export let isAnyTabDragging: boolean = false;

  $: tabIcon =
    tab.type === "works"
      ? "i-material-symbols-computer-outline-rounded color-accent-accent"
      : tab.type === "memos"
      ? "i-material-symbols-drive-file-rename-outline color-accent-edit"
      : tab.type === "settings"
      ? "i-material-symbols-label-outline-rounded color-text-tertiary"
      : tab.type === "stats"
      ? "i-material-symbols-bar-chart-rounded color-accent-primary"
      : "";

  const closeWheelClick = (e: MouseEvent) => {
    if (isDragging || isPlaceholder || isAnyTabDragging) return;
    if (e.button === 1) {
      deleteTab(tab.id);
    }
  };

  const handleClick = () => {
    if (isDragging || isPlaceholder || isAnyTabDragging) return;
    // Route loading is asynchronous. Reveal the activated tab immediately,
    // instead of letting a pending frame reveal the previous selection.
    const index = $tabs.findIndex(current => current.id === tab.id);
    if (index !== -1) selectedIndex.set(index);
    
    // 現在のパス（クエリも含めて比較）
    const currentPathWithQuery = window.location.hash.replace(/^#/, "");
    if (currentPathWithQuery !== tab.path) {
      push(tab.path);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleClick();
    }
  };
</script>

<div
  role="button"
  tabindex="0"
  on:click={handleClick}
  on:keydown={handleKeyDown}
  on:mousedown={closeWheelClick}
  class="tab-container"
  class:cursor-pointer={!isAnyTabDragging && !isPlaceholder && !isDragging}
  class:cursor-grabbing={isDragging && !isPlaceholder}
  class:placeholder-style={isPlaceholder}
  class:tab-selected={selected && !isPlaceholder && !isDragging}
>
  <div
    class="tab-content-area flex items-center gap-2 px-3 h-10 transition-all border-b-1px border-r-1px border-solid border-border-primary group max-w-60 {isWorkDetail ? (selected ? 'bg-white/10 backdrop-blur-md' : 'bg-transparent') : (selected ? 'bg-bg-primary' : 'bg-bg-disabled')} {isWorkDetail && !selected && !isPlaceholder && !isDragging && !isAnyTabDragging ? 'hover:bg-white/10' : ''} {!selected && !isPlaceholder && !isDragging && !isAnyTabDragging && !isWorkDetail ? 'hover:bg-bg-primary' : ''}"
    class:border-b-transparent={(selected && !isPlaceholder && !isDragging)}
    class:ghost-appearance={isDragging}
  >
    <div class="{tabIcon} w-5 h-5 flex-shrink-0" />
    <div
      class="tab-title text-body2 whitespace-nowrap text-ellipsis overflow-hidden"
      class:text-text-primary={(selected && !isPlaceholder && !isDragging)}
      class:text-text-tertiary={((!selected || isPlaceholder || isDragging))}
    >
      {tab.title}
    </div>
    <div
      class="rounded flex items-center justify-center transition-all"
      class:hover:bg-bg-secondary={!isAnyTabDragging && !isPlaceholder}
      style="opacity: {isPlaceholder || isDragging || isAnyTabDragging ? 0 : ''};"
    >
      <button
        draggable="false"
        class="group-hover:opacity-100 focus-visible:opacity-100 opacity-0 transition-all w-5 h-5 i-iconoir-cancel focus-ring"
        class:color-text-secondary={(selected && !isPlaceholder && !isDragging)}
        class:color-text-tertiary={((!selected || isPlaceholder || isDragging))}
        aria-label={`タブ「${tab.title}」を閉じる`}
        title={`タブ「${tab.title}」を閉じる`}
        on:click|stopPropagation={() => {
            if (isDragging || isPlaceholder || isAnyTabDragging) return;
            deleteTab(tab.id);
        }}
        on:mousedown|stopPropagation
        on:keydown|stopPropagation
        tabindex={isPlaceholder || isDragging || isAnyTabDragging ? -1 : 0}
      />
    </div>
  </div>
</div>

<style>
  .tab-container {
    user-select: none;
    -webkit-user-select: none;
    -moz-user-select: none;
    -ms-user-select: none;
  }
</style>
