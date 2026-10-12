<svelte:options accessors />

<script lang="ts">
  import SimpleBar from "simplebar";
  import { createEventDispatcher } from "svelte";

  const dispatcher = createEventDispatcher<{ scroll: { event: Event } }>();

  export let scrollElement: HTMLElement | undefined = undefined;

  const simplebar = (node: HTMLElement) => {
    const instance = new SimpleBar(node, {
      scrollbarMinSize: 64,
    });

    const onScroll = (e: Event) => {
      dispatcher("scroll", { event: e });
    };
    instance.getScrollElement()?.addEventListener("scroll", onScroll);

    const onWheel = (e: WheelEvent) => {
      const element = instance.getScrollElement();
      if (!element || e.defaultPrevented || e.ctrlKey || e.deltaY === 0 || element.scrollWidth <= element.clientWidth) return;
      e.preventDefault();
      element.scrollBy({ left: e.deltaY * 5, behavior: "smooth" });
    };
    // A detached/reused design host can retain hover without mouseleave.
    // Listen on this strip so it cannot consume wheel input in another page.
    node.addEventListener("wheel", onWheel, { passive: false });

    const element = instance.getScrollElement();
    scrollElement = element ?? undefined;
    if (element) {
      scrollBy = (options?: ScrollToOptions | undefined) => {
        element.scrollBy(options);
      };
    }
    return {
      destroy: () => {
        node.removeEventListener("wheel", onWheel);
        instance.getScrollElement()?.removeEventListener("scroll", onScroll);
        instance.unMount();
        scrollElement = undefined;
        scrollBy = () => undefined;
      },
    };
  };

  export let scrollBy = (options?: ScrollToOptions | undefined): void => {
    console.warn("scrollBy is not initialized");
  };
</script>

<div class="w-full min-w-0">
  <div
    use:simplebar
    class="overflow-x-auto scroll-smooth"
  >
    <slot />
  </div>
</div>
