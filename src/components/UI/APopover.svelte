<script lang="ts">
  import { onDestroy, onMount, tick, getContext } from "svelte";
  import { hideTooltip } from "@/lib/tooltip";
  import { nativePresentation, NATIVE_PRESENTATION_CONTEXT, type PresentationSource } from "@/lib/nativePresentation";
  const presentation = nativePresentation(getContext<PresentationSource>(NATIVE_PRESENTATION_CONTEXT));

  export let focusOptions = false;
  export let isRelativeRoot = true;
  export let panelClass = "";
  export let placement: "auto" | "top" | "bottom" = "auto";

  let open = false;
  let root: HTMLDivElement | null = null;
  let buttonAnchor: HTMLDivElement | null = null;
  let panelElement: HTMLDivElement | null = null;
  let panelStyle = "";
  let positioned = false;
  let pointerDownStartedInside = false;

  const portal = (node: HTMLElement, _position?: string) => {
    const styles = presentation(node);
    document.body.appendChild(node);
    return {
      update:styles?.update,
      destroy() {
        styles?.destroy();
        node.remove();
      },
    };
  };

  const options = () => Array.from(panelElement?.querySelectorAll<HTMLElement>("input:enabled, button:enabled") ?? []);
  const close = (_?: unknown) => {
    if (focusOptions && panelElement?.contains(document.activeElement)) {
      const trigger = buttonAnchor?.querySelector("button");
      trigger?.focus({ preventScroll: true });
      if (trigger) hideTooltip(trigger);
    }
    open = false;
    positioned = false;
  };

  const updatePanelPosition = async () => {
    await tick();
    if (!open || !buttonAnchor) return;

    const rect = buttonAnchor.getBoundingClientRect();
    const gap = 8;
    const margin = 8;
    let top = rect.bottom + gap;
    let left = rect.left;

    if (panelClass.includes("right-0")) {
      const panelWidth = panelElement?.offsetWidth ?? 0;
      left = rect.right - panelWidth;
    }

    const panelHeight = panelElement?.offsetHeight ?? 0;
    const panelWidth = panelElement?.offsetWidth ?? 0;

    if (placement === "top" && panelHeight > 0) {
      top = Math.max(margin, rect.top - panelHeight - gap);
    } else if (
      placement === "auto" &&
      panelHeight > 0 &&
      top + panelHeight > window.innerHeight - margin
    ) {
      top = Math.max(margin, rect.top - panelHeight - gap);
    }

    if (panelWidth > 0) {
      left = Math.min(left, window.innerWidth - panelWidth - margin);
    }
    left = Math.max(margin, left);

    panelStyle = `top: ${top}px; left: ${left}px; right: auto; bottom: auto;`;
    positioned = true;
  };

  const toggle = async () => {
    open = !open;
    positioned = false;
    if (open) {
      await updatePanelPosition();
      if (focusOptions) {
        await tick();
        if (open) options()[0]?.focus({ preventScroll: true });
      }
    }
  };

  function onPanelKey(event: KeyboardEvent) {
    if (!focusOptions || event.isComposing) return;
    const controls = options();
    const index = controls.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab" && (event.shiftKey ? index === 0 : index === controls.length - 1)) {
      if (event.shiftKey) event.preventDefault();
      close();
    } else if (!(event.target instanceof HTMLInputElement) && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      controls[(index + controls.length + step) % controls.length]?.focus();
    }
  }

  const handleWindowPointerDown = (event: PointerEvent) => {
    pointerDownStartedInside =
      event.composedPath().some(node => node === root || node === panelElement);
  };

  const handleWindowClick = (event: MouseEvent) => {
    if (event.composedPath().some(node => node === root || node === panelElement)) {
      pointerDownStartedInside = false;
      return;
    }
    if (pointerDownStartedInside) {
      pointerDownStartedInside = false;
      return;
    }
    close();
  };

  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      close();
    }
  };

  onMount(() => {
    window.addEventListener("pointerdown", handleWindowPointerDown, { capture: true });
    window.addEventListener("click", handleWindowClick, { capture: true });
    window.addEventListener("resize", updatePanelPosition);
    window.addEventListener("scroll", updatePanelPosition, true);
    window.addEventListener("keydown", handleKeydown);
  });

  onDestroy(() => {
    window.removeEventListener("pointerdown", handleWindowPointerDown, { capture: true });
    window.removeEventListener("click", handleWindowClick, { capture: true });
    window.removeEventListener("resize", updatePanelPosition);
    window.removeEventListener("scroll", updatePanelPosition, true);
    window.removeEventListener("keydown", handleKeydown);
  });
</script>

<div
  bind:this={root}
  class={isRelativeRoot ? "relative" : ""}
  on:click|stopPropagation
  on:keydown|stopPropagation
>
  <div
    bind:this={buttonAnchor}
    class="inline-block"
    role="presentation"
    on:click={toggle}
    on:keydown={(event) => {
      if (focusOptions && event.key === "Escape") close();
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    }}
  >
    <slot name="button" {open} {close} />
  </div>
  {#if open}
    <div
      bind:this={panelElement}
      use:portal={panelStyle}
      class:invisible={!positioned}
      aria-hidden={!positioned}
      class="glass-menu-surface fixed z-10000 w-max max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto rounded-md {panelClass}"
      style={panelStyle}
      on:click|stopPropagation
      on:keydown|stopPropagation={onPanelKey}
      on:contextmenu|stopPropagation
    >
      <slot {open} {close} />
    </div>
  {/if}
</div>
