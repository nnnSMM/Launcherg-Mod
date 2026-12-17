<script lang="ts">
  import { tick } from "svelte";
  import { useVirtualScroller } from "@/components/UI/virtualScroller";

  export let className = "";
  export let initialScrollTop = 0;
  export let stickyHeight = 0;
  let restored = false;
  export let scrollToTopOnMount = false;
  let viewport: HTMLDivElement;
  export function scrollToTop() {
    restored = true;
    viewport.scrollTop = 0;
  }

  const {
    container,
    header,
    contents,
    virtualHeight,
    setVirtualHeight,
    contentsWidth,
    contentsScrollY,
    containerHeight,
    contentsScrollTo,
  } = useVirtualScroller();

  $: pinned = $contentsScrollY > 0;
  $: if (!restored && $contentsWidth && $virtualHeight) {
    restored = true;
    if (initialScrollTop > 0) void tick().then(() => {
      if (viewport) viewport.scrollTop = initialScrollTop;
    });
  }
</script>

<div
  bind:this={viewport}
  on:scroll
  use:container={{ scrollToTop: scrollToTopOnMount }}
  class="w-full h-full overflow-y-auto {className}"
  style:scroll-padding-top={stickyHeight ? stickyHeight + "px" : null}
>
  <div use:header>
    <slot name="header" />
  </div>
  <slot name="toolbar" {pinned} />
  <div
    use:contents
    class="relative transform-gpu backface-hidden"
    style="height: {$virtualHeight}px;"
  >
    <slot
      {setVirtualHeight}
      {contentsWidth}
      {contentsScrollY}
      {containerHeight}
      {contentsScrollTo}
    />
  </div>
  <slot name="footer" />
</div>
