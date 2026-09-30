<script lang="ts">
  import { useVirtualScroller } from "@/components/UI/virtualScroller";

  export let className = "";
  export let scrollToTopOnMount = false;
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
