<script lang="ts">
  import { createEventDispatcher, getContext, tick } from "svelte";
  import { nativePresentation, NATIVE_PRESENTATION_CONTEXT, type PresentationSource } from "@/lib/nativePresentation";
  const presentation = nativePresentation(getContext<PresentationSource>(NATIVE_PRESENTATION_CONTEXT));

  export let x: number;
  export let y: number;
  export let options: { label: string; onSelect: () => void }[];
  export let disableHover = false;

  const dispatch = createEventDispatcher();

  let previous: Element | null = null;
  const closeMenu = () => dispatch("close");
  const items = () => Array.from(menu?.querySelectorAll("button") ?? []);
  function navigate(event: KeyboardEvent) {
    if (event.isComposing) return;
    const controls = items();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
      closeMenu();
    } else if (controls.length && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const index = controls.indexOf(event.target as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + controls.length) % controls.length;
      controls[next].focus();
    }
  }
  let menu: HTMLElement | null = null;
  let left = x;
  let top = y;
  let positioned = false;
  const positionMenu = async () => {
    await tick();
    if (!menu) return;
    left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
    top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
    if (!positioned) {
      positioned = true;
      await tick();
      items()[0]?.focus({ preventScroll: true });
    }
  };
  $: if (menu) { x; y; void positionMenu(); }

  // Client coordinates are relative to the window, including inside a native
  // screen part whose extension creates a different fixed-position container.
  const portalFromShadow = (node: HTMLElement) => {
    const styles = presentation(node);
    if (node.getRootNode() instanceof ShadowRoot) {
      document.body.appendChild(node);
      return { update:styles?.update, destroy() { styles?.destroy(); node.remove(); } };
    }
    return styles;
  };

  function watchMenu(node: HTMLElement) {
    const outside = (event: MouseEvent) => {
      if (!event.composedPath().includes(node)) closeMenu();
    };
    previous = document.activeElement;
    while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
    window.addEventListener("click", outside, true);
    window.addEventListener("contextmenu", closeMenu, { capture: true });
    window.addEventListener("resize", positionMenu);
    return {
      destroy() {
        window.removeEventListener("click", outside, true);
        window.removeEventListener("contextmenu", closeMenu, { capture: true });
        window.removeEventListener("resize", positionMenu);
      },
    };
  }
</script>

<div
  bind:this={menu}
  use:portalFromShadow
  use:watchMenu
  role="menu"
  tabindex="-1"
  class="glass-menu-surface pointer-events-auto fixed z-50 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-auto rounded-md p-1.5"
  class:invisible={!positioned}
  style:left={`${left}px`}
  style:top={`${top}px`}
  on:click|stopPropagation
  on:contextmenu|stopPropagation
  on:keydown|stopPropagation={navigate}
>
  <ul role="none">
    {#each options as option}
      <li role="none">
        <button type="button" role="menuitem" tabindex="-1"
          class="w-full flex items-center gap-2.5 rounded-7px text-left px-2.5 py-2 text-13px text-text-primary bg-transparent transition-colors {disableHover
            ? ''
            : 'hover:bg-bg-tertiary'}"
          on:click={() => {
            option.onSelect();
            closeMenu();
          }}
        >
          <span class="i-material-symbols-image-outline-rounded w-4 h-4 shrink-0 color-text-tertiary" aria-hidden="true"></span>
          {option.label}
        </button>
      </li>
    {/each}
  </ul>
</div>
