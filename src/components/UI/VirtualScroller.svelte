<script lang="ts">
  import { useVirtualScroller } from "@/components/UI/virtualScroller";

  export let className = "";
  export let scrollToTopOnMount = false;
  let viewport: HTMLDivElement;
  export function scrollToTop() {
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
</script>

<div
  bind:this={viewport}
  use:container={{ scrollToTop: scrollToTopOnMount }}
  class="w-full h-full overflow-y-auto {className}"
>
  <div use:header>
    <slot name="header" />
  </div>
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
</div>
