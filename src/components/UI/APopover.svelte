<script lang="ts">
  import { tick, getContext } from "svelte";
  import { hideTooltip } from "@/lib/tooltip";
  import { nativePresentation, NATIVE_PRESENTATION_CONTEXT, type PresentationSource } from "@/lib/nativePresentation";
  const presentation = nativePresentation(getContext<PresentationSource>(NATIVE_PRESENTATION_CONTEXT));

  export let focusOptions = false;
  export let isRelativeRoot = true;
  export let panelClass = "";
  export let centered = false;
  export let placement: "auto" | "top" | "bottom" | "more-space" = "auto";

  export let open = false;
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

  $: buttonAnchor?.querySelector("button")?.setAttribute("aria-expanded", String(open));

  const options = () => Array.from(panelElement?.querySelectorAll<HTMLElement>("input:enabled, select:enabled, button:enabled") ?? []);
  const close = (_?: unknown) => {
    if (focusOptions && panelElement?.contains(document.activeElement)) {
      const trigger = buttonAnchor?.querySelector("button");
      trigger?.focus({ preventScroll: true });
      if (trigger) hideTooltip(trigger);
    }
    pointerDownStartedInside = false;
    open = false;
    positioned = false;
  };

  const updatePanelPosition = async () => {
    await tick();
    if (!open || !buttonAnchor || !panelElement) return;

    const rect = buttonAnchor.getBoundingClientRect();
    const gap = 8;
    const margin = 8;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const useTop = placement === "more-space"
      ? above > below
      : placement === "top"
        ? above >= panelElement.scrollHeight || above >= below
        : below < panelElement.scrollHeight && above > below;
    const available = Math.min(window.innerHeight - margin * 2, Math.max(0, useTop ? above : below));
    const height = Math.min(panelElement.offsetHeight, available);
    const desiredTop = useTop ? rect.top - height - gap : rect.bottom + gap;
    const top = Math.max(margin, Math.min(desiredTop, window.innerHeight - height - margin));
    const width = panelElement.offsetWidth;
    const anchor = centered
      ? rect.left + (rect.width - width) / 2
      : panelClass.includes("right-0") ? rect.right - width : rect.left;
    const left = Math.max(margin, Math.min(anchor, window.innerWidth - width - margin));

    panelStyle = `top: ${top}px; left: ${left}px; right: auto; bottom: auto; max-height: ${available}px; --menu-height: ${available}px; --menu-enter-y: ${useTop ? 4 : -4}px;`;
    positioned = true;
  };

  const toggle = async (fromEnd = false) => {
    if (open) return close();
    open = true;
    await updatePanelPosition();
    if (focusOptions) {
      await tick();
      if (!open || panelElement?.contains(document.activeElement)) return;
      const controls = options();
      if (fromEnd) controls[controls.length - 1]?.focus();
      else controls[0]?.focus({ preventScroll: true });
    }
  };

  function onPanelKey(event: KeyboardEvent) {
    if (!focusOptions || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey ||
      !["Escape", "Tab", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const controls = options();
    const index = controls.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab" && (event.shiftKey ? index === 0 : index === controls.length - 1)) {
      if (event.shiftKey) event.preventDefault();
      close();
    } else if (event.key !== "Tab" && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) && controls.length) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
        : (index + controls.length + step) % controls.length;
      controls[next].focus();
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
    if (!event.isComposing && event.key === "Escape") {
      close();
    }
  };

  function watchPanel(node: HTMLDivElement) {
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePanelPosition);
    observer?.observe(node);
    if (buttonAnchor) observer?.observe(buttonAnchor);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && node.contains(event.target)) return;
      void updatePanelPosition();
    };
    window.addEventListener("pointerdown", handleWindowPointerDown, { capture: true });
    window.addEventListener("click", handleWindowClick, { capture: true });
    window.addEventListener("resize", updatePanelPosition);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", handleKeydown);

    return {
      destroy() {
        observer?.disconnect();
        window.removeEventListener("pointerdown", handleWindowPointerDown, { capture: true });
        window.removeEventListener("click", handleWindowClick, { capture: true });
        window.removeEventListener("resize", updatePanelPosition);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("keydown", handleKeydown);
      },
    };
  }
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
    on:click={() => toggle()}
    on:keydown={(event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") close();
      if (event.key === "Enter" || event.key === " " || (focusOptions && !open && ["ArrowDown", "ArrowUp"].includes(event.key))) {
        event.preventDefault();
        toggle(event.key === "ArrowUp");
      }
    }}
  >
    <slot name="button" {open} {close} />
  </div>
  {#if open}
    <div
      bind:this={panelElement}
      use:portal={panelStyle}
      use:watchPanel
      class:invisible={!positioned}
      aria-hidden={!positioned}
      class="glass-menu-surface fixed z-10000 w-max max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain rounded-md {panelClass}"
      style={panelStyle}
      on:click|stopPropagation
      on:keydown|stopPropagation={onPanelKey}
      on:contextmenu|stopPropagation
    >
      <slot {open} {close} />
    </div>
  {/if}
</div>
